import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ResponsesRequest } from '@agent-core';
import {
  adapterError, completedOutputText, createFoundryAdapters, normalizeFoundryEndpoint,
  parseRetryAfterMs,
  testFoundryResponsesConnection, unwrapJsonCodeFence,
} from './foundry';
import { setupSchema } from './setup-chat';
import {
  createDiagnosticLog, createSetupFailureLog, DIAGNOSTIC_LOG_FILENAME,
  DIAGNOSTIC_LOG_PREVIOUS_FILENAME, diagnosticErrorSummary, SETUP_LOG_MAX_BYTES, setupHttpSummary, setupResponseSummary,
  type FoundrySetupFailure,
} from './foundry-setup-log';

const request: ResponsesRequest = {
  operation: 'prepare',
  roleId: 'interviewer',
  roleVersion: 'role-v1',
  skillId: 'prepare',
  skillVersion: 'skill-v1',
  promptVersion: 'prompt-v1',
  schemaVersion: 'schema-v1',
  bundleVersion: 'bundle-v1',
  bundleRevision: 'a'.repeat(64),
  correlation: {
    operation: 'prepare',
    interviewId: 'interview-1',
    requestId: 'request-1',
    bundleRevision: 'a'.repeat(64),
    evidenceRevision: `sha256:${'b'.repeat(64)}`,
  },
  instructions: 'Editable role instructions',
  input: '{"role":"Product manager"}',
  text: {
    format: {
      type: 'json_schema',
      name: 'prepare_output',
      strict: true,
      schema: { type: 'object', properties: { questions: { type: 'array' } } },
    },
  },
  maxOutputTokens: 800,
  store: false,
};

describe('Foundry Responses adapter', () => {
  it('selects custom wire APIs and sends only custom transport headers', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      seen.push({ url: String(input), init: init! });
      return seen.length === 1
        ? Response.json({ choices: [{
            finish_reason: 'stop',
            message: { role: 'assistant', content: '{"questions":[]}' },
          }] })
        : Response.json({
            status: 'completed',
            output: [{ type: 'message', content: [{ type: 'output_text', text: '{"questions":[]}' }] }],
          });
    });
    const common = {
      provider: 'custom' as const,
      endpoint: 'https://api.example/v1',
      deployment: 'model-1',
      apiKey: 'secret-key',
      headers: { 'X-Tenant': 'tenant-1' },
      fetch,
    };

    await createFoundryAdapters({ ...common, wireApi: 'completions' }).responses.create(request);
    await createFoundryAdapters({ ...common, wireApi: 'responses' }).responses.create(request);

    expect(seen.map(({ url }) => url)).toEqual([
      'https://api.example/v1/chat/completions',
      'https://api.example/v1/responses',
    ]);
    for (const { init } of seen) {
      expect(init.method).toBe('POST');
      const headers = new Headers(init.headers);
      expect(headers.get('x-tenant')).toBe('tenant-1');
      expect(headers.get('authorization')).toBe('Bearer secret-key');
      expect(headers.get('content-type')).toBe('application/json');
      expect(JSON.stringify(init.body)).not.toContain('secret-key');
    }
    expect(JSON.parse(String(seen[0].init.body))).toMatchObject({
      model: 'model-1',
      stream: false,
      max_tokens: 8192,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system' }, { role: 'user', content: request.input }],
    });
    expect(JSON.parse(String(seen[1].init.body))).toMatchObject({
      model: 'model-1',
      input: request.input,
      max_output_tokens: 8192,
      store: false,
      text: request.text,
    });
    expect(JSON.parse(String(seen[1].init.body))).not.toHaveProperty('messages');
  });

  it('rejects custom Responses output that does not satisfy the current schema', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      status: 'completed',
      output_text: '{"questions":3}',
    }));
    await expect(createFoundryAdapters({
      provider: 'custom', wireApi: 'responses', endpoint: 'https://api.example/v1',
      deployment: 'model-1', apiKey: 'secret-key', fetch,
    }).responses.create(request)).rejects.toMatchObject({
      code: 'invalid_output',
      message: 'Custom endpoint returned invalid structured output.',
    });
  });

  it('rejects unsafe custom Inference headers before sending', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(createFoundryAdapters({
      provider: 'custom', endpoint: 'https://api.example/v1',
      deployment: 'model-1', apiKey: 'secret-key',
      headers: { 'X-Forwarded-For': '127.0.0.1' }, fetch,
    }).responses.create(request)).rejects.toMatchObject({
      code: 'provider_unavailable',
      message: 'Custom endpoint is unavailable.',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('requires custom practice replies to match the active operation schema and never accepts tool calls', async () => {
    const complete = (content: unknown, extra = {}) => Response.json({ choices: [{
      finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(content), ...extra },
    }] });
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(complete({ questions: [] }))
      .mockResolvedValueOnce(complete({ questions: 3 }))
      .mockResolvedValueOnce(complete({ questions: [] }, { tool_calls: [{}] }))
      .mockResolvedValueOnce(new Response('sensitive provider message', { status: 302, headers: { location: 'https://other.example' } }));
    const setupFailureLog = vi.fn();
    const { responses } = createFoundryAdapters({ provider: 'custom', endpoint: 'https://api.example/projects/one/openapi',
      deployment: 'vendor/model', apiKey: 'test-key', fetch, setupFailureLog });
    await expect(responses.create(request)).resolves.toMatchObject({ outputText: '{"questions":[]}' });
    for (let index = 0; index < 2; index++) await expect(responses.create(request)).rejects.toMatchObject({ code: 'invalid_output' });
    await expect(responses.create(request)).rejects.toThrow('Redirect rejected.');
    for (const [url, init] of fetch.mock.calls) {
      expect(String(url)).toBe('https://api.example/projects/one/openapi/chat/completions');
      expect(init?.redirect).toBe('error');
      expect(init?.body).not.toContain('test-key');
    }
    expect(setupFailureLog).not.toHaveBeenCalled();
  });

  it('keeps hosted Foundry on the Responses API without local Chat Completions tools', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      expect(String(input)).toContain('/openai/v1/responses');
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body).not.toHaveProperty('tools');
      expect(body).not.toHaveProperty('messages');
      return new Response(JSON.stringify({
        id: 'response-1',
        status: 'completed',
        model: 'hosted-model',
        output_text: '{"questions":[]}',
      }), { headers: { 'content-type': 'application/json' } });
    });
    const adapters = createFoundryAdapters({
      endpoint: 'https://resource.services.ai.azure.com',
      deployment: 'hosted-model',
      apiKey: 'test-key',
      fetch,
    });

    await expect(adapters.responses.create(request)).resolves.toMatchObject({
      outputText: '{"questions":[]}',
      providerVersion: 'hosted-model',
    });
  });

  it('parses Retry-After seconds and dates for transient retries', () => {
    expect(parseRetryAfterMs('1.5', 0)).toBe(1_500);
    expect(parseRetryAfterMs('Thu, 01 Jan 1970 00:00:02 GMT', 0)).toBe(2_000);
    expect(parseRetryAfterMs('invalid', 0)).toBeUndefined();
    expect(adapterError(429, null, null, null, '2').retryAfterMs).toBe(2_000);
  });

  it('uses non-empty top-level text, then falls back to nested message text', () => {
    const reject = vi.fn();
    expect(completedOutputText({
      status: 'completed',
      output_text: ' \n ',
      output: [{
        type: 'output_message',
        content: [{ type: 'text', text: ' nested reply \n' }],
      }],
    }, reject)).toBe(' nested reply \n');
    expect(reject).not.toHaveBeenCalled();
    expect(completedOutputText({
      status: 'completed',
      output_text: ' top-level reply ',
      output: [],
    })).toBe(' top-level reply ');
  });

  it('retries once only after HTTP 200 completed empty output', async () => {
    let calls = 0;
    const fetch = vi.fn(async () => {
      calls += 1;
      return new Response(JSON.stringify(calls === 1
        ? { status: 'completed', output: [] }
        : { status: 'completed', output_text: JSON.stringify({
          kind: 'question', message: 'What type?', choices: ['Technical'],
          optional: false, role: '', interviewType: '',
        }) }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof globalThis.fetch;
    await expect(createFoundryAdapters({
      endpoint: 'https://resource.services.ai.azure.com',
      deployment: 'test-model',
      apiKey: 'test-key',
      fetch,
    }).setup([{ role: 'user', text: 'Engineer' }])).resolves.toMatchObject({ kind: 'question' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ status: 'completed', output: [] }, 'output_empty'],
    [{ status: 'completed', output: [{ type: 'message', content: [
      { type: 'output_text', text: ' \n ' },
    ] }] }, 'empty_output_text'],
    [{ status: 'completed', output: [{ type: 'reasoning' }] }, 'output_text_missing'],
  ] as const)('reports empty output as %s', (payload, expected) => {
    const reject = vi.fn();
    expect(completedOutputText(payload, reject)).toBeNull();
    expect(reject).toHaveBeenCalledWith(expected);
  });

  it('unwraps one complete JSON fence and rejects oversized or surrounded output', () => {
    expect(unwrapJsonCodeFence('\uFEFF ```json\n {"ok":true} \n``` ')).toBe('{"ok":true}');
    expect(unwrapJsonCodeFence('{"ok":true}')).toBe('{"ok":true}');
    expect(() => unwrapJsonCodeFence('```json\n{"ok":true}\n``` trailing')).toThrow();
    expect(() => unwrapJsonCodeFence('```json\n``` ```json\n```')).toThrow();
    expect(() => unwrapJsonCodeFence('x'.repeat(32_001))).toThrow();
  });

  it('tests the connection with a parsed synthetic JSON reply, 1024-token budget, retry, and request diagnostics', async () => {
    let body: Record<string, unknown> | undefined;
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({
        status: 'completed',
        output_text: '```json\n{"ok":true}\n```',
      }), { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    await testFoundryResponsesConnection({
      endpoint: 'https://resource.services.ai.azure.com',
      deployment: 'test-model',
      apiKey: 'test-key',
      fetch,
    });
    expect(body).toMatchObject({
      store: false,
      instructions: expect.stringContaining('{"ok":true}'),
      input: 'Synthetic connection test.',
      max_output_tokens: 1024,
    });
    expect(body?.text).toBeUndefined();

    let retryCalls = 0;
    const retryFetch = vi.fn(async () => {
      retryCalls += 1;
      return new Response(JSON.stringify(retryCalls === 1
        ? { status: 'completed', output: [] }
        : { status: 'completed', output_text: '{"ok":true}' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof globalThis.fetch;
    await testFoundryResponsesConnection({
      endpoint: 'https://resource.services.ai.azure.com',
      deployment: 'test-model',
      apiKey: 'test-key',
      fetch: retryFetch,
    });
    expect(retryFetch).toHaveBeenCalledTimes(2);

    const emptyFetch = vi.fn(async () => new Response(JSON.stringify({
      status: 'completed', output: [],
    }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'x-request-id': 'conn-req-2' },
    })) as unknown as typeof globalThis.fetch;
    await expect(testFoundryResponsesConnection({
      endpoint: 'https://resource.services.ai.azure.com',
      deployment: 'test-model',
      apiKey: 'test-key',
      fetch: emptyFetch,
    })).rejects.toMatchObject({
      status: 200,
      reason: 'incomplete_output',
      requestId: 'conn-req-2',
    });
    expect(emptyFetch).toHaveBeenCalledTimes(2);
  });

  it('clears diagnostics from the first empty-output attempt before retrying', async () => {
    const entries: FoundrySetupFailure[] = [];
    let calls = 0;
    const fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ status: 'completed', output: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-request-id': 'stale-req-1' },
        });
      }
      throw new TypeError('second-attempt-transport-failure');
    }) as unknown as typeof globalThis.fetch;
    const adapters = createFoundryAdapters({
      endpoint: 'https://resource.services.ai.azure.com',
      deployment: 'test-model',
      apiKey: 'test-key',
      fetch,
      setupFailureLog: (entry) => entries.push(entry),
    });
    await expect(adapters.setup([{ role: 'user', text: 'Engineer' }])).rejects.toBeInstanceOf(Error);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      stage: 'request',
      reason: 'transport_failed',
      http: { status: null, requestId: null },
    });
  });

  it.each([
    [{ object: 'response', output: [{ type: 'message', status: 'completed', role: 'assistant',
      content: [{ type: 'output_text', text: 'private-reply', annotations: [] }] }] }, 'output', 'response_status_missing'],
    [{ status: null, output_text: 'private-reply' }, 'output', 'response_status_null'],
    [{ status: 'failed', error: { code: 'server_error', message: 'private-provider-detail' },
      output_text: 'private-reply' }, 'output', 'response_not_completed'],
    [{ status: 'incomplete', incomplete_details: { reason: 'content_filter' },
      output_text: 'private-reply' }, 'output', 'response_incomplete'],
    [{ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' },
      output_text: 'private-reply' }, 'output', 'token_limit'],
    [{ status: 'completed', output_text: '', output: [{ type: 'message', status: 'completed',
      content: [{ type: 'output_text', text: 'private-reply' }] }] }, 'json', 'invalid_json'],
    [{ status: 'completed' }, 'output', 'output_missing'],
    [{ status: 'completed', output: [] }, 'output', 'output_empty'],
    [{ status: 'completed', output: [{ type: 'message', status: 'completed',
      content: [{ type: 'refusal', refusal: 'private-refusal' }] }] }, 'output', 'refusal'],
    [{ object: 'response', status: 'completed', output: [{ type: 'output_message', status: 'completed',
      content: [{ type: 'output_text', text: 'private-reply' }] }] }, 'json', 'invalid_json'],
    [{ status: 'completed', output_text: 'private-invalid-json' }, 'json', 'invalid_json'],
    [{ status: 'completed', output_text: '{"kind":"private-invalid-schema"}' }, 'schema', 'invalid_schema'],
  ])('logs the exact rejected Setup branch without payload text: %s', async (payload, stage, reason) => {
    const entries: FoundrySetupFailure[] = [];
    const fetch = vi.fn(async () => new Response(JSON.stringify(payload), {
      status: 201, headers: { 'content-type': 'application/json', 'apim-request-id': '08949aa7-64eb-47d9-b285-9540b08526ef' },
    })) as unknown as typeof globalThis.fetch;
    const adapters = createFoundryAdapters({
      endpoint: 'https://resource.services.ai.azure.com', deployment: 'private-deployment',
      apiKey: 'private-key', fetch, setupFailureLog: (entry) => entries.push(entry),
    });
    await expect(adapters.setup([{ role: 'user', text: 'private-interview-draft' }])).rejects.toMatchObject({
      code: 'provider_unavailable',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      timestamp: expect.any(String), stage, reason,
      http: { status: 201, requestId: '08949aa7-64eb-47d9-b285-9540b08526ef' },
    });
    expect(JSON.stringify(entries)).not.toContain('private');
    expect(JSON.stringify(entries)).not.toContain('resource.services.ai.azure.com');
    if (stage === 'schema') expect(entries[0].replyShape).toMatchObject({
      kind: 'other', missingFields: ['message', 'choices', 'optional', 'role', 'interviewType'],
    });
  });

  it('records HTTP errors, decode errors, and transport failures once with safe provider detail', async () => {
    for (const [response, reason, httpStatus] of [
      [() => new Response(JSON.stringify({ error: {
        code: 'invalid_value', param: 'text.format',
        message: 'Unsupported text.format. private-key https://private.example/private-draft',
      } }), { status: 400, headers: { 'content-type': 'application/json',
        'x-request-id': '08949aa7-64eb-47d9-b285-9540b08526ef' } }), 'request_failed', 400],
      [() => new Response('private-malformed-body', { status: 200,
        headers: { 'content-type': 'application/json' } }), 'response_decode_failed', 200],
      [() => { throw new TypeError('private-transport-error'); }, 'transport_failed', null],
      [() => { throw new DOMException('private-timeout-error', 'AbortError'); }, 'timeout', null],
    ] as const) {
      const entries: FoundrySetupFailure[] = [];
      const fetch = vi.fn(async () => response()) as unknown as typeof globalThis.fetch;
      const adapters = createFoundryAdapters({
        endpoint: 'https://resource.services.ai.azure.com', deployment: 'test', apiKey: 'private-key', fetch,
        setupFailureLog: (entry) => entries.push(entry),
      });
      await expect(adapters.setup([{ role: 'user', text: 'private-draft' }])).rejects.toBeInstanceOf(Error);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ stage: 'request', reason, http: { status: httpStatus } });
      if (httpStatus === 400) expect(entries[0].http.providerError).toMatchObject({
        code: 'invalid_value', parameter: 'text.format', detailCategories: ['unsupported_parameter', 'format'],
        messageLength: expect.any(Number),
      });
      if (httpStatus === null) expect(entries[0].transport).toMatchObject({
        name: reason === 'timeout' ? 'APIConnectionTimeoutError' : 'APIConnectionError',
      });
      expect(JSON.stringify(entries)).not.toContain('private');
    }
  });

  it('logs multipart structure and redacts a request ID that matches a credential', async () => {
    const requestId = '08949aa7-64eb-47d9-b285-9540b08526ef';
    const entries: FoundrySetupFailure[] = [];
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      object: 'response', status: 'incomplete', incomplete_details: { reason: 'content_filter' },
      output: [
        { type: 'reasoning', status: 'completed' },
        { type: 'message', role: 'assistant', status: 'incomplete', content: [
          { type: 'output_text', text: 'private-part-one' },
          { type: 'output_text', text: 'private-part-two' },
          { type: 'refusal', refusal: 'private-refusal' },
        ] },
      ],
    }), { headers: { 'content-type': 'application/json', 'x-request-id': requestId } })) as unknown as typeof globalThis.fetch;
    await expect(createFoundryAdapters({
      endpoint: 'https://resource.services.ai.azure.com', deployment: 'test', apiKey: requestId, fetch,
      setupFailureLog: (entry) => entries.push(entry),
    }).setup([{ role: 'user', text: 'private-draft' }])).rejects.toMatchObject({ reason: 'incomplete_output' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      reason: 'response_incomplete', http: { requestId: null },
      response: { status: 'incomplete', incompleteReason: 'content_filter', outputCount: 2, outputPresent: true,
        outputItems: [
          { type: 'reasoning', status: 'completed' },
          { type: 'message', status: 'incomplete', contentCount: 3, content: [
            { type: 'output_text', textLength: 16 },
            { type: 'output_text', textLength: 16 },
            { type: 'refusal', refusalLength: 15 },
          ] },
        ] },
    });
    expect(JSON.stringify(entries)).not.toContain('private');
    expect(JSON.stringify(entries)).not.toContain(requestId);
  });

  it('bounds nested summaries and omits unknown fields, states, identifiers, and content', () => {
    const summary = setupResponseSummary({
      status: 'private-state', privateField: 'private-data',
      error: { code: 'private-code', param: 'private-param', message: 'private-message' },
      output: Array.from({ length: 22 }, () => ({
        type: 'private-type', status: 'private-state', role: 'private-role', phase: 'private-phase',
        content: Array.from({ length: 12 }, () => ({ type: 'private-type', text: 'private-reply', refusal: 'private-refusal' })),
      })),
    });
    expect(summary).toMatchObject({
      status: 'other', outputCount: 22, omittedOutputCount: 2,
      outputItems: expect.arrayContaining([expect.objectContaining({
        type: 'other', contentCount: 12, omittedContentCount: 2,
      })]),
    });
    expect(JSON.stringify(summary)).not.toContain('private');
    expect(setupHttpSummary(400, 'private-request-id')).toMatchObject({ requestId: null, requestIdPresent: true });
  });

  it('records fixed error categories without raw messages or credentials', () => {
    const error = new TypeError('private-key timed out at https://private.example/interview-answer');
    const summary = diagnosticErrorSummary(error);

    expect(summary).toMatchObject({ name: 'TypeError', detailCategories: ['timeout'] });
    expect(JSON.stringify(summary)).not.toContain('private');
    expect(JSON.stringify(summary)).not.toContain('https://');
  });

  it('writes bounded local records, rotates before the cap, and preserves errors if logging fails', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'interview-coach-setup-log-'));
    const directory = path.join(root, 'logs');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const filename = path.join(directory, DIAGNOSTIC_LOG_FILENAME);
      const previous = path.join(directory, DIAGNOSTIC_LOG_PREVIOUS_FILENAME);
      const diagnosticLog = createDiagnosticLog(directory);
      const log = diagnosticLog.write;
      expect(existsSync(directory)).toBe(true);
      const entry: FoundrySetupFailure = {
        timestamp: '2026-11-22T08:00:00.000Z', stage: 'output', reason: 'response_status_missing',
        http: setupHttpSummary(200), response: setupResponseSummary({ output_text: 'private-reply' }),
      };
      log(entry);
      expect(JSON.parse(readFileSync(filename, 'utf8'))).toEqual(entry);
      expect(readFileSync(filename, 'utf8')).not.toContain('private');
      writeFileSync(filename, ' '.repeat(SETUP_LOG_MAX_BYTES));
      writeFileSync(previous, 'previous');
      log(entry);
      expect(statSync(filename).size).toBeLessThanOrEqual(SETUP_LOG_MAX_BYTES);
      expect(statSync(previous).size).toBe(SETUP_LOG_MAX_BYTES);
      log(entry);
      expect(readFileSync(filename, 'utf8').trim().split('\n')).toHaveLength(2);
      expect(diagnosticLog.status()).toEqual({ directory, filename, writeError: null });
      log({
        timestamp: '2026-11-22T08:00:00.000Z',
        component: 'app',
        stage: 'process',
        outcome: 'failed',
        reason: 'private-answer',
        details: { platform: 'private-platform', route: 'local_tools', deployment: 'private-model' },
        error: diagnosticErrorSummary({ name: 'FoundryResponseError', status: 500, reason: 'private-reason', message: 'private-answer' }),
      });
      const contents = readFileSync(filename, 'utf8');
      expect(contents).not.toContain('private');
      expect(contents).not.toContain('private-platform');
      expect(JSON.parse(contents.trim().split('\n').at(-1)!)).toMatchObject({
        details: { route: 'local_tools' }, error: { status: 500 },
      });
      const blockedLog = createDiagnosticLog(filename);
      blockedLog.write(entry);
      blockedLog.write(entry);
      expect(blockedLog.status().writeError).toBe('directory_unavailable');
      expect(consoleError).toHaveBeenCalledTimes(1);
      const legacyLog = createSetupFailureLog(directory);
      legacyLog(entry);
      expect(JSON.parse(readFileSync(filename, 'utf8').trim().split('\n').at(-1)!)).toEqual(entry);
      const adapters = createFoundryAdapters({
        endpoint: 'https://resource.services.ai.azure.com', deployment: 'test', apiKey: 'unused-key',
        fetch: vi.fn(async () => new Response(JSON.stringify({ status: 'completed', output: [] }), {
          headers: { 'content-type': 'application/json' },
        })) as unknown as typeof globalThis.fetch,
        setupFailureLog: () => { throw new Error('private-log-error'); },
      });
      await expect(adapters.setup([{ role: 'user', text: 'Engineer' }])).rejects.toMatchObject({
        reason: 'incomplete_output', message: 'Foundry returned no setup response.',
      });
    } finally {
      consoleError.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    'https://resource.services.ai.azure.com',
    'https://resource.services.ai.azure.com/api/projects/interview-coach',
  ])('sends top-level setup instructions and string input at %s', async (endpoint) => {
    let body: Record<string, unknown> | undefined;
    const setupFailureLog = vi.fn();
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.instructions).toContain(JSON.stringify(setupSchema));
      expect(body.input).toBe(JSON.stringify([{ role: 'user', text: 'Engineer https://example.com/job' }]));
      return new Response(JSON.stringify({
        status: 'completed',
        output_text: JSON.stringify({
          kind: 'question', message: 'What type?', choices: ['Technical'],
          optional: false, role: '', interviewType: '',
        }),
      }), { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    const adapter = createFoundryAdapters({
      endpoint,
      deployment: 'test', apiKey: 'secret-key', fetch, setupFailureLog,
    });
    const reply = await adapter.setup([{
      role: 'user', text: 'Engineer https://example.com/job?token=private',
    }]);
    expect(reply.kind).toBe('question');
    expect(body?.store).toBe(false);
    expect(body?.tools).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('private');
    expect(JSON.stringify(body)).not.toContain('secret-key');
    expect(body?.text).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(setupFailureLog).not.toHaveBeenCalled();
  });

  it('normalizes resource, project, and full Responses URLs once', () => {
    const root = normalizeFoundryEndpoint('https://resource.services.ai.azure.com/');
    const base = normalizeFoundryEndpoint(
      'https://resource.services.ai.azure.com/openai/v1',
    );
    const project = normalizeFoundryEndpoint(
      'https://resource.services.ai.azure.com/api/projects/interview-coach',
    );
    const full = normalizeFoundryEndpoint(
      'https://resource.services.ai.azure.com/api/projects/interview-coach/openai/v1/responses',
    );
    const duplicated = normalizeFoundryEndpoint(
      'https://resource.services.ai.azure.com/api/projects/interview-coach/openai/v1/openai/v1/responses',
    );
    expect(root.pathname).toBe('/openai/v1/responses');
    expect(base.pathname).toBe('/openai/v1/responses');
    expect(project.pathname).toBe('/api/projects/interview-coach/openai/v1/responses');
    expect(base.href).toBe(root.href);
    expect(full.href).toBe(project.href);
    expect(duplicated.href).toBe(project.href);
  });

  it('normalizes explicit loopback endpoints to the Chat Completions route', () => {
    expect(normalizeFoundryEndpoint('http://127.0.0.1:54722').href)
      .toBe('http://127.0.0.1:54722/v1/chat/completions');
    expect(normalizeFoundryEndpoint('http://localhost:54722/v1/').href)
      .toBe('http://localhost:54722/v1/chat/completions');
    expect(normalizeFoundryEndpoint('http://[::1]:54722/v1/chat/completions').href)
      .toBe('http://[::1]:54722/v1/chat/completions');
    expect(() => normalizeFoundryEndpoint('http://127.0.0.2:54722')).toThrow('invalid');
    expect(() => normalizeFoundryEndpoint('http://example.com:54722/v1/chat/completions')).toThrow('invalid');
    expect(() => normalizeFoundryEndpoint('http://127.0.0.1:54722/v1/responses')).toThrow('route');
  });

  it.each([
    'qwen3-vl-8b-instruct',
    'qwen3-vl-8b-instruct-generic-cpu:2',
  ])('sends local %s unchanged through Chat Completions without a key or tools', async (model) => {
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('http://127.0.0.1:54722/v1/chat/completions');
      expect(init?.redirect).toBe('error');
      expect(new Headers(init?.headers).get('authorization')).toBeNull();
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body).toEqual({
        model,
        messages: [
          { role: 'system', content: expect.stringContaining(JSON.stringify(request.text.format.schema)) },
          { role: 'user', content: request.input },
        ],
        max_tokens: 8192,
        stream: false,
      });
      expect(body).not.toHaveProperty('tools');
      expect(body).not.toHaveProperty('response_format');
      return new Response(JSON.stringify({
        model,
        choices: [{
          finish_reason: 'stop',
          message: { role: 'assistant', content: '{"questions":[]}' },
        }],
      }), { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    const adapters = createFoundryAdapters({
      endpoint: 'http://127.0.0.1:54722/v1/chat/completions',
      deployment: model,
      apiKey: '',
      fetch,
    });

    await expect(adapters.responses.create(request)).resolves.toEqual({
      outputText: '{"questions":[]}',
      providerVersion: model,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('sends conversation turns directly and requests editable model fields only on review', async () => {
    let body: Record<string, unknown> | undefined;
    const details = { role: 'Engineer', company: 'Alpine', interviewType: 'Technical' };
    const adapters = createFoundryAdapters({
      endpoint: 'http://localhost:54722',
      deployment: 'qwen3-vl-8b-instruct',
      apiKey: '',
      fetch: vi.fn(async (_input, init?: RequestInit) => {
        body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: body.response_format
            ? JSON.stringify(details) : 'What part of the interview would you like to practice?' } }],
        }), { headers: { 'content-type': 'application/json' } });
      }) as unknown as typeof globalThis.fetch,
    });

    const messages = [
      { role: 'user' as const, text: 'Use the attached posting from Alpines.' },
      { role: 'assistant' as const, text: 'Technical interview at Alpine?' },
    ];
    const references = { packetExcerpts: [{ id: '1', name: 'job.txt', text: 'Engineer opening.' }] };
    const turns = [...messages, { role: 'user' as const, text: 'Technical please.' }];
    await expect(adapters.setup(turns, references)).resolves.toMatchObject({
      kind: 'question', message: 'What part of the interview would you like to practice?', choices: [],
    });
    expect(body?.response_format).toBeUndefined();
    expect(body?.messages).toEqual([expect.objectContaining({ role: 'system' }),
      { role: 'user', content: expect.stringContaining('Engineer opening.') },
      { role: 'assistant', content: messages[1].text }, { role: 'user', content: 'Technical please.' }]);
    await expect(adapters.setup(turns, { ...references, reviewPlan: true }))
      .resolves.toMatchObject({ kind: 'plan', ...details });
    expect(body).not.toHaveProperty('tools');
    expect(body?.response_format).toEqual({ type: 'json_object' });
  });

  it('reinforces exact answer quotes for Coach observations', async () => {
    let body: Record<string, unknown> | undefined;
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({
        status: 'completed',
        output_text: '{}',
        model: 'test-deployment',
      }), { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    const adapters = createFoundryAdapters({
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'gpt-6.2-sol',
      apiKey: 'test-key',
      fetch,
    });

    await adapters.responses.create({ ...request, operation: 'observe' });

    expect(body?.input).toBe(request.input);
    expect(body?.instructions).toContain('copy a short contiguous quote exactly');
    expect(body?.instructions).toContain('Preserve its original case and punctuation');
    expect(body?.instructions).toContain('set quote to null');
  });

  it('sends string input with schema instructions and keeps credentials out of the body', async () => {
    let sent: { url: string; headers: Headers; body: Record<string, unknown> } | undefined;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      sent = {
        url: String(input),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      };
      return new Response(JSON.stringify({
        status: 'completed',
        output_text: '{"questions":[]}',
        model: 'gpt-6.2-sol',
      }), { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    const adapters = createFoundryAdapters({
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'gpt-6.2-sol',
      apiKey: 'test-key',
      fetch,
    });

    await expect(adapters.responses.create(request)).resolves.toEqual({
      outputText: '{"questions":[]}',
      providerVersion: 'gpt-6.2-sol',
    });
    expect(sent?.url).toBe('https://resource.services.ai.azure.com/openai/v1/responses');
    expect(sent?.headers.has('api-key')).toBe(false);
    expect(sent?.headers.get('authorization')).toBe('Bearer test-key');
    expect(sent?.headers.get('x-stainless-retry-count')).toBe('0');
    expect(sent?.body).toMatchObject({
      model: 'gpt-6.2-sol',
      store: false,
      instructions: expect.stringContaining(JSON.stringify(request.text.format.schema)),
      input: request.input,
      max_output_tokens: 8192,
    });
    expect(sent?.body.text).toBeUndefined();
    expect(JSON.stringify(sent?.body)).not.toContain('test-key');

    await adapters.responses.create({ ...request, maxOutputTokens: 12_000 });
    expect(sent?.body.max_output_tokens).toBe(12_000);
  });

  it('rejects redirects without exposing the API key', async () => {
    const apiKey = 'do-not-return-this-key';
    const adapters = createFoundryAdapters({
      endpoint: 'https://resource.cognitiveservices.azure.com',
      deployment: 'test-deployment',
      apiKey,
      fetch: vi.fn(async (_input, init?: RequestInit) => {
        expect(init?.redirect).toBe('error');
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${apiKey}`);
        expect(new Headers(init?.headers).has('api-key')).toBe(false);
        throw new TypeError('redirect mode is set to error');
      }) as unknown as typeof globalThis.fetch,
    });

    await expect(adapters.responses.create(request)).rejects.toMatchObject({
      code: 'provider_unavailable',
      message: 'Redirect rejected.',
    });
  });

  it('includes sanitized reference data in setup input and logs structured prepare failures without raw content', async () => {
    let setupBody: Record<string, unknown> | undefined;
    const entries: FoundrySetupFailure[] = [];
    const adapters = createFoundryAdapters({
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'gpt-6.2-sol',
      apiKey: 'secret-key',
      setupFailureLog: (entry) => entries.push(entry),
      fetch: vi.fn(async (_input, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (String(parsed.instructions).includes('Help the user plan interview practice.')) {
          setupBody = parsed;
          return new Response(JSON.stringify({
            status: 'completed',
            output_text: JSON.stringify({
              kind: 'plan',
              message: 'Practice a systems design interview for Principal Engineer.',
              choices: [],
              optional: false,
              role: 'Principal Engineer at Contoso',
              interviewType: 'System design',
            }),
          }), { headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify({
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          output_text: 'private-partial-plan',
        }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-request-id': '08949aa7-64eb-47d9-b285-9540b08526ef' },
        });
      }) as unknown as typeof globalThis.fetch,
    });

    const reply = await adapters.setup(
      [{ role: 'user', text: 'Use https://careers.contoso.com/jobs/7?token=private' }],
      {
        publicPages: [{
          url: 'https://user:pw@careers.contoso.com/jobs/7?token=private#apply',
          title: 'Principal Engineer',
          text: 'Design globally distributed storage.',
        }],
        packetExcerpts: [{
          id: 'packet-1',
          name: 'resume.pdf',
          text: 'Led consensus engine migration.',
        }],
      },
    );
    expect(reply.kind).toBe('plan');
    const serialized = JSON.parse(String(setupBody?.input)) as Record<string, unknown>;
    expect(serialized).toEqual({
      messages: [{ role: 'user', text: 'Use https://careers.contoso.com/jobs/7' }],
      publicPages: [{
        url: 'https://careers.contoso.com/jobs/7',
        title: 'Principal Engineer',
        text: 'Design globally distributed storage.',
      }],
      packetExcerpts: [{
        id: 'packet-1',
        name: 'resume.pdf',
        text: 'Led consensus engine migration.',
      }],
    });
    expect(JSON.stringify(setupBody)).not.toContain('private');

    await expect(adapters.responses.create({
      ...request,
      operation: 'research',
      input: '{"secretCandidateNote":"private-candidate-text"}',
    })).rejects.toMatchObject({
      code: 'provider_unavailable',
      reason: 'max_output_tokens',
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      operation: 'research',
      stage: 'output',
      reason: 'token_limit',
      http: { status: 200, requestId: '08949aa7-64eb-47d9-b285-9540b08526ef' },
    });
    expect(JSON.stringify(entries)).not.toContain('private');
  });
});
