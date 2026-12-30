import { describe, expect, it, vi } from 'vitest';
import { AgentAdapterError } from '@agent-core';
import {
  prepareFailureMessage,
  setupFailureMessage,
  testResponsesConnection,
  testDecisionConnection,
  testSpeechConnection,
} from './provider-connections';
import { createFoundryAdapters } from './foundry';

describe('synthetic cloud connection tests', () => {
  it('tests custom chat and Decision using their own model, token, and reply contract', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      const body = JSON.parse(String(init?.body));
      expect(String(url)).toBe(`https://provider.example/tenant/${body.model}/chat/completions`);
      expect(init?.redirect).toBe('error');
      expect(new Headers(init?.headers).get('authorization')).toBe(body.model === 'chat' ? null : 'Bearer synthetic');
      expect(body).not.toHaveProperty('tools');
      const value = body.model === 'chat' ? { kind: 'plan', choices: [], optional: false, message: 'Start practice.', role: 'product manager', company: 'Alpine', interviewType: 'phone screen' }
        : { criterion_0: { type: 'choice', choice: 'covered', confidence: 0.9, probabilities: { covered: 0.9, missing: 0.1 } } };
      return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(value) } }] });
    });
    const custom = { endpoint: 'https://provider.example/tenant/chat', deployment: 'chat', provider: 'custom' } as const;
    expect(await testResponsesConnection(custom, '', fetch)).toMatchObject({ ok: true });
    expect(await testDecisionConnection({ ...custom, endpoint: 'https://provider.example/tenant/judge', deployment: 'judge' }, 'synthetic', fetch))
      .toMatchObject({ ok: true });
    expect(await testDecisionConnection(custom, '', fetch)).toMatchObject({ ok: false });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('tests Foundry Local through the same keyless Chat Completions route used by operations', async () => {
    const fetch = vi.fn(async (input, init) => {
      expect(String(input)).toBe('http://127.0.0.1:54722/v1/chat/completions');
      expect(new Headers(init?.headers).get('authorization')).toBeNull();
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body).toMatchObject({
        model: 'qwen3-vl-8b-instruct',
        stream: false,
        response_format: { type: 'json_object' },
      });
      expect(body).not.toHaveProperty('tools');
      return new Response(JSON.stringify({
        model: 'qwen3-vl-8b-instruct-generic-cpu:2',
        choices: [{
          finish_reason: 'stop',
          message: { content: JSON.stringify({
            role: 'product manager', company: 'Alpine', interviewType: 'phone screen',
          }) },
        }],
      }), { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;

    await expect(testResponsesConnection({
      endpoint: 'http://127.0.0.1:54722/v1/chat/completions',
      deployment: 'qwen3-vl-8b-instruct',
    }, '', fetch)).resolves.toEqual({
      ok: true,
      backend: 'foundry',
      message: 'This model completed a sample Setup on this PC.',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects a well-formed local reply that misses the sample employer', async () => {
    const fetch = vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify({
      role: 'product manager', company: 'Other', interviewType: 'phone screen',
    }) } }] }));
    const result = await testResponsesConnection({ endpoint: 'http://localhost:5000', deployment: 'test' }, '', fetch);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('sample role, employer, and stage') });
  });

  it('tests the selected Setup route across local, Azure, and local again', async () => {
    const local = { endpoint: 'http://127.0.0.1:54722/v1', deployment: 'local-model' };
    const azure = { endpoint: 'https://example.services.ai.azure.com', deployment: 'cloud' };
    const routes: string[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      const body = JSON.parse(String(init?.body));
      routes.push(`${new URL(String(url)).hostname}:${body.model}`);
      if (body.model === 'cloud') {
        return Response.json({ status: 'completed', output_text: body.instructions.startsWith('Return only')
          ? '{"ok":true}' : '{"kind":"question","message":"Which stage?","choices":[],"optional":false,"role":"","interviewType":""}' });
      }
      return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
    });
    for (const target of [local, azure, local]) {
      const apiKey = target === azure ? 'test-key' : '';
      const result = await testResponsesConnection(target, apiKey, fetch);
      expect(result.ok).toBe(target === azure);
      const setup = createFoundryAdapters({ ...target, apiKey, fetch }).setup([{ role: 'user', text: 'Practice' }]);
      if (target === azure) await expect(setup).resolves.toMatchObject({ kind: 'question' });
      else await expect(setup).resolves.toMatchObject({ kind: 'question', message: '{"ok":true}' });
    }
    expect(routes).toEqual(['127.0.0.1:local-model', '127.0.0.1:local-model',
      'example.services.ai.azure.com:cloud', 'example.services.ai.azure.com:cloud',
      '127.0.0.1:local-model', '127.0.0.1:local-model']);
  });

  it.each([400, 500])('reports a local context rejection without the provider message (HTTP %i)', async (status) => {
    const fetch = vi.fn(async () => Response.json({
      error: { message: "private text exceeds the model's maximum context length of 4096 tokens" },
    }, { status }));
    const result = await testResponsesConnection({ endpoint: 'http://localhost:5000', deployment: 'test' }, '', fetch);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('context limit');
    expect(result.message).toContain(`HTTP ${status}`);
    expect(result.message).not.toContain('private');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('uses the API key header and returns no key on failure', async () => {
    const apiKey = 'do-not-return-this-key';
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      expect(new Headers(init?.headers).has('api-key')).toBe(false);
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${apiKey}`);
      return new Response('private provider response', { status: 401 });
    }) as unknown as typeof globalThis.fetch;

    const result = await testResponsesConnection({
      endpoint: 'https://resource.cognitiveservices.azure.com',
      deployment: 'synthetic-model',
    }, apiKey, fetch);

    expect(result).toMatchObject({ ok: false, error: 'key_required' });
    expect(JSON.stringify(result)).not.toContain(apiKey);
    expect(JSON.stringify(result)).not.toContain('private provider response');
  });

  it('rejects invalid endpoints before it sends a synthetic request', async () => {
    const fetch = vi.fn() as unknown as typeof globalThis.fetch;
    const result = await testResponsesConnection({
      endpoint: 'https://example.net',
      deployment: 'synthetic-model',
    }, 'unused-key', fetch);

    expect(result).toMatchObject({ ok: false, error: 'endpoint_invalid' });
    expect(JSON.stringify(result)).not.toContain('unused-key');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['https://resource.services.ai.azure.com/openai/v1',
      'https://resource.services.ai.azure.com/openai/v1/responses'],
    ['https://resource.services.ai.azure.com/api/projects/interview-coach',
      'https://resource.services.ai.azure.com/api/projects/interview-coach/openai/v1/responses'],
  ])('keeps the minimal connection probe and sends one format-free setup request at %s', async (endpoint, responsesUrl) => {
    const options = {
      endpoint,
      deployment: 'gpt-6.2-sol',
    };
    const bodies: Record<string, unknown>[] = [];
    const plan = {
      kind: 'plan', message: 'Practice a technical interview.', choices: [],
      optional: false, role: 'Engineer', interviewType: 'Technical interview',
    };
    const fetch = vi.fn(async (input, init) => {
      expect(String(input)).toBe(responsesUrl);
      expect(new Headers(init?.headers).get('x-stainless-retry-count')).toBe('0');
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (bodies.at(-1)?.text) {
        return new Response(JSON.stringify({
          error: { code: 'invalid_value', param: 'text.format', message: 'private provider details' },
        }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        id: 'response-1',
        object: 'response',
        status: 'completed',
        output: [{ type: 'message', content: [{
          type: 'output_text',
          text: bodies.at(-1)?.input === 'Synthetic connection test.'
            ? '{"ok":true}'
            : JSON.stringify(plan),
        }] }],
      }), { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    const result = await testResponsesConnection(options, 'unused-key', fetch);

    expect(result).toEqual({
      ok: true,
      backend: 'foundry',
      message: 'Foundry connection works.',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(bodies[0]).toEqual({
      model: 'gpt-6.2-sol',
      store: false,
      instructions: 'Return only the JSON object {"ok":true}.',
      input: 'Synthetic connection test.',
      max_output_tokens: 1024,
    });
    await expect(createFoundryAdapters({ ...options, apiKey: 'unused-key', fetch })
      .setup([{ role: 'user', text: 'Engineer' }])).resolves.toEqual(plan);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(bodies[1]).toMatchObject({
      model: 'gpt-6.2-sol', store: false, max_output_tokens: 8192,
    });
    expect(Object.keys(bodies[1]).sort()).toEqual([
      'input', 'instructions', 'max_output_tokens', 'model', 'store',
    ]);
    expect(bodies[1].input).toBeTypeOf('string');
    expect(bodies[1].instructions).toEqual(expect.stringContaining('Match this JSON schema:'));
    expect(bodies[1].tools).toBeUndefined();
  });

  it.each([
    [{ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] },
      'Foundry used the response token limit before it returned a reply. Retry the request.', 2],
    [{ status: 'completed', output: [] },
      'Foundry did not return a completed setup reply. Retry the request. (HTTP 200)', 3],
    [{ status: 'completed', output_text: 'private-invalid-output' },
      'Foundry returned an invalid setup reply. Retry the request. (HTTP 200)', 2],
    [{ status: 'completed', output_text: '{"kind":"plan"}' },
      'Foundry returned an invalid setup reply. Retry the request. (HTTP 200)', 2],
    [{ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'private refusal' }] }] },
      'Foundry did not return a completed setup reply. Retry the request. (HTTP 200)', 2],
    [{ status: 'completed', output_text: JSON.stringify({
      kind: 'plan', message: 'Practice.', choices: [], optional: false,
      role: 'Engineer', interviewType: 'Technical', extra: 'private extra field',
    }) }, 'Foundry returned an invalid setup reply. Retry the request. (HTTP 200)', 2],
    [{ status: 'completed', output_text: JSON.stringify({
      kind: 'plan', message: 'Practice.', choices: [], optional: 'false',
      role: 'Engineer', interviewType: 'Technical',
    }) }, 'Foundry returned an invalid setup reply. Retry the request. (HTTP 200)', 2],
    [{ status: 'completed', output_text: '```json\n{"kind":"plan"}\n```' },
      'Foundry returned an invalid setup reply. Retry the request. (HTTP 200)', 2],
  ])('keeps connection success separate from unusable setup output', async (payload, message, expectedCalls) => {
    let requestCount = 0;
    const fetch = vi.fn(async () => {
      requestCount += 1;
      return new Response(JSON.stringify(requestCount === 1
        ? { status: 'completed', output_text: '{"ok":true}' }
        : payload), { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    const options = { endpoint: 'https://resource.services.ai.azure.com', deployment: 'test' };
    const result = await testResponsesConnection(options, 'private-key', fetch);
    expect(result).toEqual({
      ok: true, backend: 'foundry', message: 'Foundry connection works.',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain('private');
    try {
      await createFoundryAdapters({ ...options, apiKey: 'private-key', fetch }).setup([{ role: 'user', text: 'Engineer' }]);
      expect.fail('Setup accepted unusable output.');
    } catch (error) {
      expect(setupFailureMessage(error)).toBe(message);
    }
    expect(fetch).toHaveBeenCalledTimes(expectedCalls);
  });

  it.each([
    [{ status: 'incomplete', incomplete_details: { reason: 'other' }, output: [] },
      'Foundry did not return a completed setup reply. Retry the request.'],
    [{ status: 'completed', output_text: 'private-invalid-output' },
      'Foundry returned an invalid setup reply. Retry the request.'],
  ])('adds only safe response diagnostics to setup output errors', async (setupPayload, message) => {
    let requestCount = 0;
    const fetch = vi.fn(async () => {
      requestCount += 1;
      const payload = requestCount === 1
        ? { status: 'completed', output_text: '{"ok":true}' }
        : setupPayload;
      return new Response(JSON.stringify(payload), {
        headers: {
          'content-type': 'application/json',
          'x-request-id': 'foundry-request-1',
        },
      });
    }) as unknown as typeof globalThis.fetch;
    const options = { endpoint: 'https://resource.services.ai.azure.com/openai/v1', deployment: 'test' };
    const result = await testResponsesConnection(options, 'private-key', fetch);
    expect(result).toMatchObject({ ok: true, backend: 'foundry' });

    const error: unknown = await createFoundryAdapters({
      ...options, apiKey: 'private-key', fetch,
    }).setup([{ role: 'user', text: 'Engineer' }]).catch((error: unknown) => error);

    expect(setupFailureMessage(error)).toBe(
      `${message} (HTTP 200; request ID foundry-request-1)`,
    );
    expect(setupFailureMessage(error)).not.toContain('private');
    expect(JSON.stringify(result)).not.toContain('foundry-request-1');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ status: 'incomplete', incomplete_details: { reason: 'other' }, output: [] },
      'Foundry did not return a completed connection test reply. Retry the request. (HTTP 200; request ID conn-request-1)'],
    [{ status: 'completed', output_text: 'private-invalid-output' },
      'Foundry returned an invalid connection test reply. Retry the request. (HTTP 200; request ID conn-request-1)'],
  ])('uses connection test reply wording when connection tests fail on model output', async (payload, expectedMessage) => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(payload), {
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'conn-request-1',
      },
    })) as unknown as typeof globalThis.fetch;
    const result = await testResponsesConnection({
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'gpt-6.2-sol',
    }, 'private-key', fetch);
    expect(result).toEqual({
      ok: false,
      backend: 'foundry',
      error: 'provider_unavailable',
      message: expectedMessage,
    });
    expect(result.message).not.toContain('setup reply');
    expect(result.message).not.toContain('private');
  });

  it('shows a timeout as a retryable setup error with no hidden retry', async () => {
    const fetch = vi.fn(async () => { throw new DOMException('private-key', 'AbortError'); }) as unknown as typeof globalThis.fetch;
    const adapter = createFoundryAdapters({
      endpoint: 'https://resource.services.ai.azure.com', deployment: 'test', apiKey: 'private-key', fetch,
    });
    const error: unknown = await adapter.setup([{ role: 'user', text: 'Engineer' }]).catch((error: unknown) => error);
    expect(error).toMatchObject({ code: 'deadline' });
    expect(setupFailureMessage(error)).toBe('Foundry setup timed out. Retry the request.');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('distinguishes rejected Foundry requests from missing routes', async () => {
    for (const [status, message] of [
      [400, 'Foundry rejected the request. Check the endpoint route and deployment settings. (HTTP 400; request ID foundry-request-1)'],
      [404, 'The Foundry endpoint or deployment was not found. Check the project endpoint and deployment name. (HTTP 404; request ID foundry-request-1)'],
    ] as const) {
      const result = await testResponsesConnection({
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'gpt-6.2-sol',
      }, 'unused-key', vi.fn(async () => new Response('', {
        status,
        headers: { 'x-request-id': 'foundry-request-1' },
      })) as unknown as typeof globalThis.fetch);

      expect(result.message).toBe(message);
      expect(result.error).toBe('provider_unavailable');
    }
  });

  it('gives Speech-specific endpoint and voice guidance', async () => {
    const input = {
      endpoint: 'https://eastus.tts.speech.microsoft.com',
      region: 'eastus',
      locale: 'en-US',
      voice: 'en-US-Harper:MAI-Voice-2.1',
    };
    const rejected = await testSpeechConnection(
      input,
      'unused-key',
      vi.fn(async () => new Response('', { status: 400 })) as unknown as typeof globalThis.fetch,
    );
    expect(rejected.message).toBe(
      'Speech rejected the request. Check the endpoint, region, key, and MAI-Voice-2.1 voice ID.',
    );
    expect(rejected.message).not.toContain('deployment');

    const missing = await testSpeechConnection(
      input,
      'unused-key',
      vi.fn(async () => new Response('', { status: 404 })) as unknown as typeof globalThis.fetch,
    );
    expect(missing.message).toBe(
      'The Speech endpoint was not found. Check the regional host and `/cognitiveservices/v1` route.',
    );
  });

  it('shows only allowlisted Foundry 400 diagnostics', async () => {
    const privateMessage = 'Do not expose provider response details.';
    const result = await testResponsesConnection({
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'gpt-6.2-sol',
    }, 'unused-key', vi.fn(async () => new Response(JSON.stringify({
      error: {
        message: privateMessage,
        code: 'unsupported_parameter',
        param: 'text.format',
        type: 'invalid_request_error',
      },
    }), {
      status: 400,
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'foundry-request-1',
      },
    })) as unknown as typeof globalThis.fetch);

    expect(result.message).toBe(
      'Foundry rejected the request. Check the endpoint route and deployment settings. '
      + '(HTTP 400; request ID foundry-request-1; code unsupported_parameter; parameter text.format)',
    );
    expect(JSON.stringify(result)).not.toContain(privateMessage);
  });

  it.each([
    'text.format.type', 'text.format.name', 'text.format.strict', 'text.format.schema',
    'input[0].role', 'input[0].content', 'input[1].role', 'input[1].content',
    'input.0.role', 'input.0.content', 'input.1.role', 'input.1.content',
    'text.format.schema.properties.private-field',
    'input[2].content',
    'input[0].content private-key',
    'text.format.schema\nprivate-key',
    undefined,
  ])('filters nested parameter %s in connection and setup errors', async (param) => {
    const allowed = param !== undefined && !param.includes('private')
      && param !== 'input[2].content';
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      error: {
        message: 'private provider response',
        code: 'invalid_value',
        param,
        type: 'invalid_request_error',
      },
    }), {
      status: 400,
      headers: { 'content-type': 'application/json', 'x-request-id': 'foundry-request-1' },
    })) as unknown as typeof globalThis.fetch;
    const options = { endpoint: 'https://resource.services.ai.azure.com/openai/v1', deployment: 'test' };
    const expected = 'Foundry rejected the request. Check the endpoint route and deployment settings. '
      + '(HTTP 400; request ID foundry-request-1; code invalid_value'
      + (allowed ? `; parameter ${param}` : '') + ')';

    const result = await testResponsesConnection(options, 'private-key', fetch);
    expect(result.message).toBe(expected);
    expect(fetch).toHaveBeenCalledTimes(1);

    const error: unknown = await createFoundryAdapters({ ...options, apiKey: 'private-key', fetch })
      .setup([{ role: 'user', text: 'Engineer' }]).catch((error: unknown) => error);
    expect(setupFailureMessage(error)).toBe(expected);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(expected).not.toContain('private');
  });

  it('maps interview preparation errors to actionable setup guidance without exposing raw strings', () => {
    expect(prepareFailureMessage(new Error('Foundry endpoint, deployment, and key are required. private-secret')))
      .toBe('Add a Foundry endpoint, deployment, and saved API key in Settings to start a tailored interview.');
    expect(prepareFailureMessage(new AgentAdapterError('credential_required', 'private-secret', false)))
      .toBe('Foundry rejected the API key, or no key is saved. Save a key in Settings, then try again.');
    expect(prepareFailureMessage(new AgentAdapterError('rate_limited', 'private-secret', true)))
      .toBe('Foundry rate-limited the request. Wait a moment, then select Start practice again.');
    expect(prepareFailureMessage(new AgentAdapterError('deadline', 'private-secret', true)))
      .toBe('Interview preparation timed out. Select Start practice to try again.');
    expect(prepareFailureMessage(new AgentAdapterError(
      'invalid_input',
      'Model input exceeds the request size limit.',
      false,
    ))).toBe('The researched interview plan is too large to prepare. Remove a packet or shorten the setup details, then try again.');
    expect(prepareFailureMessage(new AgentAdapterError(
      'invalid_input',
      '$.brief.stage: is not allowed',
      false,
    ))).toBe('The agent profiles are out of date. Install the latest Interview Coach update, then try again.');
    expect(prepareFailureMessage(new AgentAdapterError('invalid_output', 'private-secret', false)))
      .toBe('Foundry returned an incomplete interview plan. Select Start practice to try again.');
    expect(prepareFailureMessage(new AgentAdapterError('provider_unavailable', 'Foundry output token budget was exhausted.', true)))
      .toBe('Foundry reached the response token limit during preparation. Select Start practice to try again.');
    expect(prepareFailureMessage(new Error('unexpected private provider payload')))
      .toBe('Interview preparation failed. Your setup plan is unchanged. Select Start practice to try again.');
  });
});
