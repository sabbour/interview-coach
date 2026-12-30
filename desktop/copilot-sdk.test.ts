import { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type {
  CopilotSession,
  PermissionRequest,
  CreateSessionOptions as SessionConfig,
  SessionEvent,
} from '@microsoft/copilot-sdk';
import { AgentAdapterError } from '@agent-core';
import { OPERATION_DEADLINES } from './agent-assets';
import { createActivityRecorder, runDeciderActivity } from './activity';
import { isActivitySteps } from './contracts';
import { createDecisionCoverageCache } from './decision-coverage';
import { velocityExcerpts, velocityPackets, velocityRole, velocityStage, velocityStory } from './velocity-packet-fixture';
import {
  FoundryCopilotRequestHandler,
  CopilotSdkRuntime,
  attachActivityBridge,
  containsPrivateSearchText,
  convertResponsesJsonToSseStream,
  limitResearchSources,
  parseReasoningSummary,
  resolveCopilotRuntimeCliPath,
  runFoundryLocalToolChat,
  sanitizeUrlForPrompt,
  searchFoundryPublicWeb,
  validateResearchSubmission,
  uniquePacketNames,
} from './copilot-sdk';
import { PublicFetchError } from './web-fetch';
import { testResponsesConnection } from './provider-connections';

const amazonCompany = 'Amazon Web Services';
const amazonRole = 'Principal Technical Product Manager Agentic AI';
const amazonQuery = `${amazonCompany} ${amazonRole}`;
const privateProse = 'I led the confidential migration before the internal launch';

function toolAllowlist(config: SessionConfig | undefined) {
  const allowed = config?.tools?.availableTools;
  return allowed && 'toArray' in allowed ? allowed.toArray() : allowed;
}

describe('Copilot SDK helpers and transport invariants', () => {
  it('sends local Chat Completions tools, executes arguments, and returns matching tool results', async () => {
    const requests: Record<string, unknown>[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(body);
      if (requests.length === 1) {
        return new Response(JSON.stringify({
          model: 'local-model',
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{
                id: 'call-submit-1',
                type: 'function',
                function: {
                  name: 'submit_probe',
                  arguments: JSON.stringify({ anchorId: 'anchor-1', text: 'What was the trade-off?' }),
                },
              }],
            },
          }],
        }), { headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        model: 'local-model',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Done.' } }],
      }), { headers: { 'content-type': 'application/json' } });
    });
    const handler = vi.fn(() => '{"ok":true}');

    await expect(runFoundryLocalToolChat({
      endpoint: 'http://127.0.0.1:54321/v1',
      deployment: 'local-model',
      apiKey: '',
      fetch,
      messages: [
        { role: 'system', content: 'Use the submit tool.' },
        { role: 'user', content: 'Probe this answer.' },
      ],
      tools: [{
        name: 'submit_probe',
        description: 'Submit one probe.',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: { anchorId: { type: 'string' }, text: { type: 'string' } },
          required: ['anchorId', 'text'],
        },
        handler,
      }],
      deadlineMs: 5_000,
      maxTokens: 1_024,
    })).resolves.toEqual({ content: 'Done.', providerVersion: 'local-model' });

    expect(requests[0]).toMatchObject({
      model: 'local-model',
      tool_choice: 'auto',
      tools: [{ type: 'function', function: { name: 'submit_probe' } }],
    });
    expect(handler).toHaveBeenCalledWith({
      anchorId: 'anchor-1',
      text: 'What was the trade-off?',
    });
    expect(requests[1]).toMatchObject({
      messages: expect.arrayContaining([
        expect.objectContaining({
          role: 'tool',
          tool_call_id: 'call-submit-1',
          content: '{"ok":true}',
        }),
      ]),
    });
  });

  it('preserves a local conversational reply but rejects it as a structured plan', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({
      choices: [{ message: { content: 'Private model prose' } }],
    }));
    const options = { endpoint: 'http://127.0.0.1:54321/v1', deployment: 'local-model', apiKey: '', fetch };
    const runtime = new CopilotSdkRuntime({ userDataPath: path.resolve('desktop', 'test-local-tools') });
    const { setup } = runtime.createLocalFoundryAdapters(options);
    const reply = await testResponsesConnection(options, '', fetch, setup);
    expect(reply.ok).toBe(false);
    expect(reply.message).toContain('Setup format');
    expect(reply.message).not.toContain('Private');
    await expect(setup([{ role: 'user', text: 'Practice' }])).resolves.toMatchObject({ message: 'Private model prose' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).response_format).toEqual({ type: 'json_object' });
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).not.toHaveProperty('response_format');
  });

  it('reports tool rejection and falls back to local plain chat', async () => {
    let toolAttempt = false;
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (Array.isArray(body.tools)) {
        toolAttempt = true;
        return new Response(JSON.stringify({
          error: { code: 'unsupported_parameter', param: 'tools' },
        }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      expect(toolAttempt).toBe(true);
      return new Response(JSON.stringify({
        model: 'plain-model',
        choices: [{
          finish_reason: 'stop',
          message: { role: 'assistant', content: '{"questions":[]}' },
        }],
      }), { headers: { 'content-type': 'application/json' } });
    });
    const unavailable = vi.fn();
    const runtime = new CopilotSdkRuntime({ userDataPath: path.resolve('desktop', 'test-local-tools') });
    const adapters = runtime.createLocalFoundryAdapters({
      endpoint: 'http://127.0.0.1:54321/v1',
      deployment: 'plain-model',
      apiKey: '',
      fetch,
      onToolCallingUnavailable: unavailable,
    });

    await expect(adapters.responses.create({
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
      instructions: 'Prepare questions.',
      input: '{"questionCount":0,"brief":{"competencies":[],"employerClaims":[],"frameworkClaims":[],"suppliedClaims":[]}}',
      text: {
        format: {
          type: 'json_schema',
          name: 'prepare',
          strict: true,
          schema: { type: 'object', properties: { questions: { type: 'array' } }, required: ['questions'] },
        },
      },
      maxOutputTokens: 1_024,
      store: false,
    })).resolves.toMatchObject({
      outputText: '{"questions":[]}',
      providerVersion: 'plain-model',
    });
    expect(unavailable).toHaveBeenCalledOnce();
  });

  it('bounds local Chat Completions tool rounds', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({
      choices: [{
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: randomUUID(),
            type: 'function',
            function: { name: 'repeat', arguments: '{}' },
          }],
        },
        finish_reason: 'tool_calls',
      }],
    }), { headers: { 'content-type': 'application/json' } }));

    await expect(runFoundryLocalToolChat({
      endpoint: 'http://127.0.0.1:54321/v1',
      deployment: 'local-model',
      apiKey: '',
      fetch,
      messages: [{ role: 'user', content: 'Keep going.' }],
      tools: [{
        name: 'repeat',
        description: 'Repeat once.',
        parameters: { type: 'object', additionalProperties: false },
        handler: () => '{"ok":true}',
      }],
      deadlineMs: 5_000,
      maxTokens: 1_024,
    })).rejects.toMatchObject({ code: 'invalid_output' });
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it.each(['off', 'success', 'blocked', 'budget'])('limits local research to supplied or searched sources (%s)', async (mode) => {
    const searchEnabled = mode !== 'off';
    const publicUrl = 'https://company.com/careers';
    const unlistedUrl = 'https://company.com/unlisted';
    const privateText = 'PRIVATE: my last interview covered an unreleased compensation program for executives.';
    const query = 'Company product manager interview';
    let call = 0;
    let searchCalls = 0;
    const reply = (payload: unknown) => new Response(JSON.stringify(payload), {
      headers: { 'content-type': 'application/json' },
    });
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = String(input);
      if (url.startsWith('https://html.duckduckgo.com/html/?')) {
        searchCalls++;
        expect(url).toBe('https://html.duckduckgo.com/html/?q=Company+product+manager+interview&b=&l=us-en');
        expect(init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit' });
        expect(new Headers(init?.headers).has('Authorization')).toBe(false);
        expect(new Headers(init?.headers).has('api-key')).toBe(false);
        expect(init?.body).toBeUndefined();
        if (mode === 'blocked') return new Response('Challenge', { status: 202 });
        return new Response(`<a class="result__a" href="${publicUrl}">Careers</a>
          <a class="result__a" href="https://glassdoor.com/reviews">Blocked</a>
          <a class="result__a" href="https://company.com/preview?access_token=preview">Unsafe</a>`,
        { headers: { 'content-type': 'text/html' } });
      }
      expect(url).toBe('http://127.0.0.1:54321/v1/chat/completions');
      call += 1;
      const body = JSON.parse(String(init?.body)) as { tools?: { function: { name: string } }[] };
      expect(body.tools?.map(({ function: tool }) => tool.name)).toEqual([
        ...(searchEnabled ? ['web_search'] : []),
        'web_fetch',
        'submit_role_brief',
      ]);
      const toolCall = (id: string, name: string, args: object) => ({
        id, type: 'function', function: { name, arguments: JSON.stringify(args) },
      });
      const roleBrief = {
        roleScope: 'Product manager',
        seniority: 'Senior',
        competencies: [],
        employerClaims: [{
          id: 'claim-1',
          text: 'The company expects clear decisions.',
          sourceId: 'link-1',
          quote: 'The company expects clear decisions.',
        }],
        frameworkClaims: [],
        suppliedClaims: [],
        generalSuggestions: [],
        gaps: [],
        sourceStatus: 'grounded',
      };
      const rounds = [
        ...(mode === 'budget' ? [Array.from({ length: 6 }, (_, index) =>
          toolCall(`search-${index}`, 'web_search', { query }))] : searchEnabled ? [[
          toolCall('bad-query', 'web_search', { query: privateText }),
          toolCall('empty', 'web_search', { query: '  ' }),
          toolCall('search', 'web_search', { query: `  ${query}   ` }),
          ...(mode === 'blocked' ? [toolCall('stop', 'web_search', { query })] : []),
        ]] : []),
        [
          toolCall('fetch-unlisted', 'web_fetch', { url: unlistedUrl }),
          toolCall('fetch-external', 'web_fetch', { url: 'https://outside.com/careers' }),
          toolCall('fetch-blocked', 'web_fetch', { url: 'https://glassdoor.com/reviews' }),
          toolCall('fetch-unsafe', 'web_fetch', { url: 'https://company.com/preview?access_token=preview' }),
          toolCall('fetch-ok', 'web_fetch', { url: publicUrl }),
        ],
        [toolCall('submit-1', 'submit_role_brief', roleBrief)],
      ];
      const tools = rounds[call - 1];
      if (mode === 'budget' && call === 2) {
        expect(String(init?.body)).toContain('search_limit_reached');
      } else if (searchEnabled && call === 2) {
        expect(String(init?.body)).toContain('private_data_query');
        expect(String(init?.body)).toContain('invalid_query');
        if (mode === 'blocked') expect(String(init?.body)).toContain('search_blocked');
      }
      return reply({
        model: 'local-model',
        choices: [{
          finish_reason: tools ? 'tool_calls' : 'stop',
          message: tools
            ? { role: 'assistant', content: null, tool_calls: tools }
            : { role: 'assistant', content: 'Research complete.' },
        }],
      });
    });
    const readBrowserPage = vi.fn(async (_url: URL, _options: unknown) => ({
      kind: 'page' as const,
      url: publicUrl,
      contentType: 'text/html',
      redirects: 0,
      title: 'Careers',
      text: 'The company expects clear decisions.',
      truncated: false,
    }));
    const userDataPath = path.resolve('desktop', `.test-local-research-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath, readBrowserPage });
    const adapters = runtime.createLocalFoundryAdapters({
      endpoint: 'http://127.0.0.1:54321/v1',
      deployment: 'local-model',
      apiKey: '',
      fetch,
      localWebSearch: searchEnabled,
    });

    const research = await adapters.researchWithTools!.research({
      operation: 'research',
      roleId: 'interviewer',
      roleVersion: 'role-v1',
      skillId: 'research',
      skillVersion: 'skill-v1',
      promptVersion: 'prompt-v1',
      schemaVersion: 'schema-v1',
      bundleVersion: 'bundle-v1',
      bundleRevision: 'a'.repeat(64),
      correlation: {
        operation: 'research',
        interviewId: 'interview-1',
        requestId: 'request-1',
        bundleRevision: 'a'.repeat(64),
        evidenceRevision: 'evidence-1',
      },
      instructions: 'Research the role.',
      publicContext: { company: 'Company', role: 'Product manager' },
      interviewType: 'Behavioral interview',
      publicLinks: mode === 'off' || mode === 'blocked' ? [publicUrl] : [],
      privateExcerpts: [{
        id: 'private-1',
        label: 'Private packet',
        locator: 'packet.txt',
        text: privateText,
      }],
      evidenceRevision: 'evidence-1',
      outputSchema: {
        type: 'object',
        additionalProperties: true,
      },
    });

    expect(searchCalls).toBe(mode === 'budget' ? 5 : searchEnabled ? 1 : 0);
    expect(readBrowserPage).toHaveBeenCalledOnce();
    expect(research.sources).toEqual([
      expect.objectContaining({
        id: 'link-1', url: publicUrl,
        ...(mode === 'success' || mode === 'budget' ? { searchAttempt: 1 } : {}),
      }),
    ]);
    expect(JSON.stringify(research)).not.toContain(query);
    expect(readBrowserPage.mock.calls[0]![0].href).toBe(publicUrl);
  });

  it('accepts host-verified packet claims without requiring model source-status matching', async () => {
    const schema = JSON.parse(await fs.readFile(
      path.join('agent-assets', 'schemas', 'research.output.schema.json'), 'utf8',
    ));
    const privateExcerpts = [{
      id: 'candidate',
      label: 'Candidate material',
      locator: 'candidate-material.txt',
      text: 'Led the migration program.',
    }];
    const packetAnalyses = [{
      id: 'candidate',
      name: 'Candidate material',
      status: 'analyzed',
      reason: 'One isolated packet worker analyzed this file.',
      kind: 'target_role',
      summary: 'Role evidence',
      findings: [{
        id: 'packet-candidate-1',
        sourceId: 'candidate',
        text: 'Led the migration program',
        quote: 'Led the migration program',
        packetKind: 'target_role',
        packetField: 'responsibility',
      }],
    }] as const;
    const checked = validateResearchSubmission({
      roleScope: 'Lead migration work',
      seniority: 'Senior',
      competencies: [],
      employerClaims: [],
      frameworkClaims: [],
      suppliedClaims: [],
      generalSuggestions: [],
      gaps: [],
      sourceStatus: 'grounded',
    }, schema, [], privateExcerpts, packetAnalyses, null);

    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(JSON.parse(checked.canonicalJson)).toMatchObject({
      sourceStatus: 'grounded',
      suppliedClaims: [{
        id: 'packet-candidate-1',
        sourceId: 'candidate',
        packetKind: 'target_role',
        packetField: 'responsibility',
      }],
    });
  });

  it('exempts public phrases and blocks eight private words and sensitive identifiers', () => {
    const packetText = [`${amazonCompany}, ${amazonRole}`, privateProse, 'private@example.com +1 (425) 555-0123 ORION_123'];
    const knownPublic = [amazonCompany, amazonRole, 'Hiring manager interview'];
    expect(containsPrivateSearchText(amazonQuery, packetText)).toBe(true);
    expect(containsPrivateSearchText(amazonQuery, packetText, knownPublic)).toBe(false);
    expect(containsPrivateSearchText('I led the confidential migration before the', packetText, knownPublic)).toBe(false);
    expect(containsPrivateSearchText('led the confidential migration before the internal launch', packetText, knownPublic)).toBe(true);
    for (const identifier of ['private@example.com', '+1 (425) 555-0123', 'ORION_123']) {
      expect(containsPrivateSearchText(`${amazonCompany} ${identifier}`, packetText, [...knownPublic, identifier])).toBe(true);
    }
  });

  it.each([undefined, 'duckduckgo'] as const)('routes Foundry Setup search (%s) without sending private prose', async (foundrySearch) => {
    const userDataPath = path.resolve('desktop', `.test-public-packet-search-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      if (foundrySearch === 'duckduckgo') {
        expect(new URL(String(url)).hostname).toBe('html.duckduckgo.com');
        expect(new URL(String(url)).searchParams.get('q')).toBe(amazonQuery);
        expect(new Headers(init?.headers).has('authorization')).toBe(false);
        expect(new Headers(init?.headers).has('api-key')).toBe(false);
        return new Response('<div class="no-results__message">No matches</div>', { headers: { 'content-type': 'text/html' } });
      }
      expect(new URL(String(url)).hostname).toBe('resource.services.ai.azure.com');
      expect(init?.body).toContain(amazonQuery);
      return new Response('{"output":[]}');
    });
    const searchResults: unknown[] = [];
    const client = {
      createSession: async (config: SessionConfig) => ({
        on: () => () => {},
        disconnect: async () => {},
        sendAndWait: async () => {
          expect(config.tools?.programmaticToolCalling).toEqual({ enabled: true });
          expect(toolAllowlist(config)).toContain('builtin:run_program');
          expect(toolAllowlist(config)).not.toContain('builtin:web_search');
          const tool = (name: string) => config.tools!.definitions!.find((item) => item.name === name)!;
          const invoke = (toolCallId: string) => ({
            sessionId: config.sessionId, toolCallId, signal: new AbortController().signal,
          }) as never;
          if (config.sessionId?.startsWith('packet-')) {
            await tool('submit_packet_findings').handler!({
              fileId: 'amazon-role', kind: 'target_role', summary: amazonQuery, findings: [
                { field: 'company', text: amazonCompany, quote: amazonCompany },
                { field: 'title', text: amazonRole, quote: amazonRole },
              ],
            }, invoke('findings'));
          } else {
            searchResults.push(await tool('web_search').handler!({ query: amazonQuery }, invoke('public')));
            searchResults.push(await tool('web_search').handler!({ query: privateProse }, invoke('private')));
            await tool('submit_setup_reply').handler!({
              kind: 'plan', message: `Practice for ${amazonRole}.`, role: amazonRole,
              interviewType: 'Hiring manager interview', choices: [], optional: false,
            }, invoke('reply'));
          }
          return { data: { content: '' } };
        },
      }),
      deleteSession: async () => [],
    };
    (runtime as unknown as { ensureClient: () => Promise<unknown> }).ensureClient = async () => client;
    try {
      const { sources } = await runtime.runSetupTurn({
        foundrySearch,
        messages: [{ role: 'user', text: 'Help me prepare.' }],
        excerpts: [{ id: 'amazon-role', name: 'Role.txt', text: `${amazonQuery}\n${privateProse}` }],
        endpoint: 'https://resource.services.ai.azure.com/openai/v1', deployment: 'model', apiKey: 'key', fetch,
      });
      expect(sources?.packetStatuses).toMatchObject([{ id: 'amazon-role', status: 'analyzed' }]);
      expect(searchResults).toMatchObject([
        { resultType: 'success' },
        { resultType: 'failure', error: 'private_data_query' },
      ]);
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('keeps web search out of question preparation and other structured operations', async () => {
    const userDataPath = path.resolve('desktop', `.test-prepare-search-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      runStructuredOperation: (input: never, options: never) => Promise<unknown>;
    };
    let sessionConfig: SessionConfig | undefined;
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => {
        sessionConfig = config;
        throw new Error('Session creation stopped after capturing tools.');
      }),
      deleteSession: vi.fn(async () => []),
    };
    internals.ensureClient = async () => client;
    const options = {
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'model',
      apiKey: 'key',
      searchContext: {
        company: 'Not specified',
        role: 'Platform Engineer',
        interviewType: 'System design',
      },
      privateExcerpts: [{
        id: 'packet-1',
        label: 'role.txt',
        text: 'Acme Platform Engineer System design proprietary candidate details.',
      }],
    };
    const run = async (operation: 'prepare' | 'proposeProbe' | 'observe') => {
      await expect(internals.runStructuredOperation({
        operation,
        roleId: operation === 'prepare' || operation === 'proposeProbe' ? 'interviewer' : 'coach',
        skillId: operation === 'prepare' ? 'prepare' : operation === 'proposeProbe' ? 'probe' : 'observe',
        bundleRevision: 'a'.repeat(64),
        instructions: '',
        input: JSON.stringify({ publicContext: options.searchContext }),
        maxOutputTokens: 900,
        text: { format: { schema: { type: 'object', properties: {}, required: [] } } },
      } as never, options as never)).rejects.toThrow('Session creation stopped');
      return sessionConfig;
    };

    try {
      const prepared = await run('prepare');
      const searchTool = prepared?.tools?.definitions?.find(({ name }) => name === 'web_search');
      const fetchTool = prepared?.tools?.definitions?.find(({ name }) => name === 'web_fetch');
      expect(searchTool).toBeUndefined();
      expect(fetchTool).toBeUndefined();
      expect(JSON.stringify(prepared?.systemMessage)).toContain(
        'Do not search or fetch public pages during question preparation.',
      );
      expect(JSON.stringify(prepared?.systemMessage)).toContain(
        'invoke the `prepare` skill once',
      );
      expect(JSON.stringify(prepared?.systemMessage)).not.toContain('simple-english');

      const probe = await run('proposeProbe');
      expect(probe?.tools?.definitions?.some(({ name }) => name === 'web_search')).toBe(false);
      expect(probe?.tools?.definitions?.some(({ name }) => name === 'web_fetch')).toBe(false);
      expect(JSON.stringify(probe?.systemMessage)).toContain('invoke the `probe` skill once');
      expect(JSON.stringify(probe?.systemMessage)).not.toContain('simple-english');
      const observation = await run('observe');
      expect(observation?.tools?.definitions?.some(({ name }) => name === 'web_search')).toBe(false);
      expect(observation?.tools?.definitions?.some(({ name }) => name === 'web_fetch')).toBe(false);
      expect(JSON.stringify(observation?.systemMessage)).toContain('invoke the `observe` skill once');
      expect(JSON.stringify(observation?.systemMessage)).not.toContain('simple-english');
      for (const config of [prepared, probe, observation]) {
        expect(config?.tools?.programmaticToolCalling).toEqual({ enabled: false });
        expect(toolAllowlist(config)).not.toContain('builtin:run_program');
      }
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('records research runtime startup failures without secret data', async () => {
    const entries: unknown[] = [];
    const runtime = new CopilotSdkRuntime({
      userDataPath: path.resolve('desktop', `.test-research-startup-${randomUUID()}`),
      setupFailureLog: (entry) => entries.push(entry),
    });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      runResearchWithTools: (request: never, options: never) => Promise<unknown>;
    };
    internals.ensureClient = async () => {
      throw new AgentAdapterError('provider_unavailable', 'Runtime startup failed.');
    };

    await expect(internals.runResearchWithTools({
      instructions: 'Research the supplied role.',
      publicContext: { company: 'Target Company', role: 'Target Role' },
      interviewType: 'Interview stage',
      privateExcerpts: [],
      publicLinks: [],
      evidenceRevision: 'evidence-1',
      bundleRevision: 'a'.repeat(64),
      outputSchema: { type: 'object', properties: {} },
    } as never, {
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'model',
      apiKey: 'private-test-key',
    } as never)).rejects.toThrow('Runtime startup failed.');

    expect(entries).toEqual([
      expect.objectContaining({
        operation: 'research',
        stage: 'request',
        reason: 'provider_unavailable',
        http: expect.objectContaining({ status: null }),
      }),
    ]);
    expect(JSON.stringify(entries)).not.toContain('private-test-key');
  });

  it('gives Interviewer research five bounded, reformulable searches with the requested stage', async () => {
    const userDataPath = path.resolve('desktop', `.test-research-search-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      runResearchWithTools: (request: never, options: never) => Promise<unknown>;
    };
    const requests: string[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { input?: string };
      requests.push(body.input ?? '');
      return requests.length === 1
        ? new Response('unavailable', { status: 504 })
        : new Response(JSON.stringify({
            output: requests.length === 2 ? [{
              type: 'web_search_call',
              action: {
                sources: [{
                  title: 'Blocked interview site',
                  url: 'https://%67lassdoor%2ecom%2e/Interview/blocked',
                  snippet: 'This result must not become fetchable evidence.',
                }, {
                  title: 'Candidate interview guide',
                  url: 'https://example.test/interview-guide',
                  snippet: 'Candidates take a role-focused interview.',
                }],
              },
            }] : [],
          }), { status: 200 });
    });
    let sessionConfig: SessionConfig | undefined;
    let promptInput = '';
    const results: unknown[] = [];
    const session = {
      on: () => () => {},
      disconnect: vi.fn(async () => {}),
      sendAndWait: vi.fn(async ({ prompt }: { prompt: string }) => {
        promptInput = prompt;
        const search = sessionConfig?.tools?.definitions?.find(({ name }) => name === 'web_search');
        if (!search?.handler) throw new Error('Missing research search tool.');
        const queries = [
          'Target Company Target Role Interview stage careers interview process',
          'Target Company Target Role family Interview stage careers candidate interview guide',
          'Target Company Interview stage careers interview guidance',
          'Target Role Interview stage Target Company professional interview guide',
          'Target Company Target Role Interview stage candidate interview report community',
        ];
        for (const query of queries) {
          results.push(await search.handler({ query }, {
            signal: new AbortController().signal,
          } as never));
        }
        results.push(await search.handler({ query: 'Target Company Target Role Interview stage' }, {
          signal: new AbortController().signal,
        } as never));
        return { data: { content: '' } };
      }),
    };
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => {
        sessionConfig = config;
        return session as unknown as CopilotSession;
      }),
      deleteSession: vi.fn(async () => []),
    };
    internals.ensureClient = async () => client;

    try {
      await expect(internals.runResearchWithTools({
        instructions: 'Research the supplied role and stage.',
        publicContext: { company: 'Target Company', role: 'Target Role' },
        interviewType: 'Interview stage',
        privateExcerpts: [],
        publicLinks: [],
        evidenceRevision: 'evidence-1',
        bundleRevision: 'a'.repeat(64),
        outputSchema: { type: 'object', properties: {} },
      } as never, {
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'model',
        apiKey: 'key',
        fetch,
      } as never)).rejects.toThrow('Foundry returned no completed research output.');

      const search = sessionConfig?.tools?.definitions?.find(({ name }) => name === 'web_search');
      const fetchTool = sessionConfig?.tools?.definitions?.find(({ name }) => name === 'web_fetch');
      expect(search?.description).toContain('after weak, empty, or failed results');
      expect(fetchTool?.description).toContain('Respect 403 responses');
      expect(fetchTool?.overridesBuiltInTool).toBe(true);
      expect(JSON.stringify(sessionConfig?.systemMessage)).toContain('at most 5 times');
      expect(JSON.stringify(sessionConfig?.systemMessage)).toContain('use the remaining calls');
      expect(JSON.stringify(sessionConfig?.systemMessage)).toContain('Preserve expected questions and cases as sourced findings');
      expect(JSON.stringify(sessionConfig?.systemMessage)).toContain('invoke the `research` skill once');
      expect(JSON.stringify(sessionConfig?.systemMessage)).not.toContain(
        'invoke the `dehedge`, `simple-english`, and `humanizer` skills',
      );
      expect(JSON.parse(promptInput)).toMatchObject({
        publicContext: { company: 'Target Company', role: 'Target Role' },
        stage: 'Interview stage',
      });
      expect(results[0]).toMatchObject({
        resultType: 'failure',
        textResultForLlm: expect.stringContaining('different query or scope'),
      });
      expect(results.slice(1, 5).every((result) =>
        (result as { resultType?: string }).resultType === 'success')).toBe(true);
      expect(JSON.parse((results[1] as { textResultForLlm: string }).textResultForLlm)).toMatchObject({
        searchAttempt: 2,
        query: 'Target Company Target Role family Interview stage careers candidate interview guide',
        urls: ['https://example.test/interview-guide'],
        sources: [{
          title: 'Candidate interview guide',
          url: 'https://example.test/interview-guide',
          fetchRequired: true,
          searchQuery: 'Target Company Target Role family Interview stage careers candidate interview guide',
          searchAttempt: 2,
        }],
      });
      expect(JSON.stringify(results[1])).not.toContain('glassdoor.com');
      expect(results[5]).toMatchObject({ resultType: 'failure', error: 'search_limit_reached' });
      expect(requests).toHaveLength(5);
      expect(requests[0]).toContain('Target Company Target Role Interview stage careers interview process');
      expect(requests[1]).toContain('Target Company Target Role family Interview stage careers candidate interview guide');
      expect(new Set(requests).size).toBe(5);
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('assigns stable unique names to duplicate packets', () => {
    expect(uniquePacketNames([
      { id: 'packet-1', name: 'resume.txt', text: 'first' },
      { id: 'packet-2', name: 'resume.txt', text: 'second' },
      { id: 'packet-3', name: 'resume (2).txt', text: 'third' },
    ]).map(({ name }) => name)).toEqual([
      'resume.txt',
      'resume (2).txt',
      'resume (2) (2).txt',
    ]);
  });

  it('keeps functional URL queries and clips public evidence to the shared budget', () => {
    expect(sanitizeUrlForPrompt('https://user:pass@example.com/role?view=public#summary'))
      .toBe('https://example.com/role?view=public');
    expect(sanitizeUrlForPrompt('https://example.com/role?X-Amz-Signature=secret&view=public'))
      .toBe('https://example.com/role?view=public');

    const sources = ['a', 'b', 'c'].map((id) => ({
      id,
      kind: 'employer_public' as const,
      title: id,
      locator: `https://${id}.example.com`,
      url: `https://${id}.example.com`,
      text: id.repeat(12_100),
      contentHash: 'stale',
    }));
    const retained = limitResearchSources(sources, [
      { id: 'private', label: 'Packet', locator: 'packet.txt', text: '12345' },
    ]);

    expect(retained.map(({ text }) => text.length)).toEqual([12_000, 12_000]);
    expect(retained.reduce((total, source) => total + source.text.length, 0)).toBe(24_000);
    for (const source of retained) {
      expect(source.contentHash).toBe(createHash('sha256').update(source.text).digest('hex'));
    }
  });

  it('turns bounded provider search errors into a safe typed adapter error', async () => {
    const failure = new Response(JSON.stringify({
      error: {
        code: 'unsupported_parameter',
        param: 'input[0].content',
        message: 'secret provider body with a credential',
      },
    }), {
      status: 400,
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'request-1',
      },
    });
    await expect(searchFoundryPublicWeb({
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'model',
      apiKey: 'key',
      query: 'role interview guidance',
      fetch: async () => failure,
    })).rejects.toMatchObject({
      code: 'provider_unavailable',
      status: 400,
      providerCode: 'unsupported_parameter',
      providerParam: 'input[0].content',
      message: 'Foundry rejected the request.',
    });
  });

  it('uses separate packet workers and puts Velocity Labs packet evidence ahead of generic search results', async () => {
    const userDataPath = path.resolve('desktop', `.test-research-packet-path-${randomUUID()}`);
    const genericUrl = 'https://advice.example/rounds';
    const officialUrl = 'https://velocity.example/manager-round';
    const guideUrl = 'https://velocity.example/manager-round/guide';
    const generic = 'Many employers start with a coding screen.';
    const guidance = 'In the hiring manager round, explain how you worked with other teams.';
    const method = 'Start with the decision, explain the options, and close with the result.';
    const refs = [{ ref: 'test-1', label: 'Read more' }];
    const readBrowserPage = vi.fn<import('./web-fetch').BrowserPageReader>(async (url) => ({
      kind: 'page', url: url.href, contentType: 'text/html', title: 'Interview guide',
      text: url.href === guideUrl ? `${guidance}\n${method}` : url.href === officialUrl ? 'Hiring manager round' : generic,
      truncated: false, redirects: 0,
      ...(url.href === officialUrl ? { refs } : {}),
    }));
    const interact = vi.fn(async () => ({
      requestedUrl: officialUrl, url: guideUrl, title: 'Interview guide', text: `${guidance}\n${method}`,
      contentType: 'text/html', truncated: false, retrievalMethod: 'browser' as const, refs: [],
    }));
    const endSetup = vi.fn();
    const runtime = new CopilotSdkRuntime({
      userDataPath, getBrowser: (operation) => operation === 'research'
        ? { read: readBrowserPage, interact, endSetup } : undefined,
    });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      runResearchWithTools: (request: never, options: never) => Promise<unknown>;
    };
    const files = velocityExcerpts;
    const packetConfigs: SessionConfig[] = [];
    const packetPrompts: string[] = [];
    const workdirs = new Set<string>();
    let researchPrompt: Record<string, unknown> | undefined;
    const sessions = new Set<unknown>();
    const client = {
      createSession: vi.fn(async (options: SessionConfig) => {
        if (options.sessionId?.startsWith('packet-')) packetConfigs.push(options);
        const session = {
          on: () => () => {},
          disconnect: vi.fn(async () => {}),
          sendAndWait: vi.fn(async ({ prompt }: { prompt: string }) => {
            if (options.sessionId?.startsWith('packet-')) {
              packetPrompts.push(prompt);
              const input = JSON.parse(prompt) as {
                candidateFile: { fileId: string; path: string };
              };
              expect(path.dirname(input.candidateFile.path)).toBe(options.workingDirectory);
              expect(await fs.readdir(options.workingDirectory!)).toHaveLength(1);
              workdirs.add(options.workingDirectory!);
              const source = velocityPackets.find(({ id }) => id === input.candidateFile.fileId)!;
              const submit = options.tools?.definitions?.find(({ name }) => name === 'submit_packet_findings');
              expect(await submit?.handler?.({
                fileId: source.id,
                summary: `Summary for ${source.label}`,
                kind: source.kind,
                findings: source.findings,
              }, {} as never)).toMatchObject({ resultType: 'success' });
              return { data: { content: '' } };
            }
            const tool = (name: string) => options.tools!.definitions!.find((item) => item.name === name)!;
            const invoke = (toolCallId: string) => ({
              sessionId: options.sessionId, toolCallId, signal: new AbortController().signal,
            }) as never;
            if (options.sessionId?.startsWith('setup-')) {
              expect(options.systemMessage?.content).toContain('skip stage search');
              const { packetFindings: packets } = JSON.parse(prompt);
              const [stage, role] = packets;
              expect(stage.kind).toBe('stage_prep');
              expect(role.kind).toBe('target_role');
              expect(await tool('submit_setup_reply').handler!({
                kind: 'plan', message: 'Practice the hiring manager round for Velocity Labs.',
                role: role.findings.find(({ packetField }: { packetField: string }) => packetField === 'title').text,
                interviewType: stage.findings.find(({ packetField }: { packetField: string }) => packetField === 'stage').text,
                choices: [], optional: false,
              }, invoke('setup-submit'))).toMatchObject({ resultType: 'success' });
              return { data: { content: '' } };
            }
            researchPrompt = JSON.parse(prompt) as Record<string, unknown>;
            expect(options.systemMessage?.content).toContain('Do not stop after finding the round');
            expect(prompt).not.toContain('Private note for file handling only.');
            expect(await tool('web_search').handler!({ query: 'Velocity Labs careers manager guidance' }, invoke('search')))
              .toMatchObject({ resultType: 'success' });
            expect(await tool('web_fetch').handler!({ url: genericUrl }, invoke(genericUrl)))
              .toMatchObject({ resultType: 'success' });
            const open = async (url: string) => tool('browser_open').handler!({ url }, invoke(url));
            expect(await open(guideUrl)).toMatchObject({ error: 'source_not_allowed' });
            const opened = await open(officialUrl) as { textResultForLlm: string };
            expect(JSON.parse(opened.textResultForLlm)).toMatchObject({ refs });
            const click = await tool('browser_click').handler!({ target: refs[0].ref }, invoke('click')) as { textResultForLlm: string };
            expect(interact).toHaveBeenCalledWith({ kind: 'click', target: refs[0].ref }, expect.any(Number), expect.any(AbortSignal));
            expect(JSON.parse(click.textResultForLlm)).toMatchObject({
              sourceId: 'fetch-3', url: guideUrl, text: `${guidance}\n${method}`,
              searchQuery: 'Velocity Labs careers manager guidance',
            });
            expect(await open(guideUrl)).toMatchObject({ resultType: 'success' });
            for (let index = 0; index < 8; index += 1) {
              expect(await tool('browser_snapshot').handler!({}, invoke(`snapshot-${index}`)))
                .toMatchObject({ resultType: 'success' });
            }
            expect(await open(guideUrl)).toMatchObject({ error: 'browser_action_limit' });
            expect(await tool('submit_role_brief').handler!({
              roleScope: 'Coding screen',
              seniority: 'Staff',
              stage: 'Coding screen',
              competencies: [
                { id: 'coding', name: 'Coding', claimIds: ['generic'] },
                { id: 'story', name: velocityStory, claimIds: ['candidate-story'] },
                { id: 'partners', name: 'Work with other teams', claimIds: ['official'] },
              ],
              employerClaims: [
                { id: 'generic', sourceId: 'fetch-1', text: generic, quote: generic },
                { id: 'official', sourceId: 'fetch-3', text: guidance, quote: guidance, stageGuidance: true },
              ],
              frameworkClaims: [{
                id: 'method', sourceId: 'fetch-3', text: method, quote: method, answerGuidance: true,
              }],
              suppliedClaims: [{
                id: 'candidate-story', sourceId: 'candidate', text: velocityStory,
                quote: velocityPackets[2].findings[0].quote,
              }],
              generalSuggestions: [{ id: 'fallback', text: 'Use a generic story framework.', label: 'general' }],
              gaps: [],
              sourceStatus: 'grounded',
            }, invoke('submit'))).toMatchObject({ resultType: 'success' });
            return { data: { content: '' } };
          }),
        };
        sessions.add(session);
        return session;
      }),
      deleteSession: vi.fn(async () => []),
    };
    internals.ensureClient = async () => client;

    try {
      const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({
        output: [{ type: 'web_search_call', action: { sources: [{ url: genericUrl }, { url: officialUrl }] } }],
      })));
      const options = {
        endpoint: 'https://resource.services.ai.azure.com/openai/v1', deployment: 'model', apiKey: 'key', fetch,
      };
      const setup = await runtime.runSetupTurn({
        ...options,
        messages: [{ role: 'user', text: 'Help me practice for Velocity Labs.' }],
        excerpts: files.map(({ id, label, text }) => ({ id, name: label, text })),
      });
      expect(setup).toMatchObject({ reply: { kind: 'plan', role: velocityRole, interviewType: velocityStage } });
      expect(fetch).not.toHaveBeenCalled();

      const result = await internals.runResearchWithTools({
        instructions: '',
        publicContext: { company: 'Velocity Labs', role: velocityRole },
        interviewType: null,
        privateExcerpts: files,
        publicLinks: [],
        outputSchema: JSON.parse(await fs.readFile(path.join('agent-assets', 'schemas', 'research.output.schema.json'), 'utf8')),
        evidenceRevision: 'revision-1',
      } as never, options as never) as { outputText: string };
      expect(JSON.parse(result.outputText)).toMatchObject({
        seniority: 'Principal', stage: velocityStage, roleScope: expect.stringContaining('Modernize the deployment platform'),
        competencies: [
          { name: 'Ownership of platform decisions' },
          { name: 'Work with other teams' },
          { name: 'Set priorities for platform modernization' },
        ],
        frameworkClaims: [{ id: 'method', sourceId: 'fetch-3', text: method, quote: method }],
        generalSuggestions: [],
        suppliedClaims: expect.arrayContaining([
          expect.objectContaining({ sourceId: 'stage', packetKind: 'stage_prep', packetField: 'trap', quote: velocityPackets[0].findings[4].quote }),
          expect.objectContaining({ sourceId: 'role', packetKind: 'target_role', packetField: 'title', text: velocityRole }),
          expect.objectContaining({ sourceId: 'candidate', packetKind: 'candidate_experience', packetField: 'project', text: velocityStory }),
        ]),
      });
      expect(endSetup).not.toHaveBeenCalled();
      expect(packetConfigs).toHaveLength(3);
      expect(new Set(packetConfigs.map(({ sessionId }) => sessionId)).size).toBe(3);
      expect(workdirs.size).toBe(3);
      for (const prompt of packetPrompts) {
        const own = files.find(({ id }) => JSON.parse(prompt).candidateFile.fileId === id)!;
        expect(prompt).toContain(own.label);
        for (const other of files.filter(({ id }) => id !== own.id)) {
          expect(prompt).not.toContain(other.label);
          expect(prompt).not.toContain(other.text);
        }
      }
      expect(packetConfigs.every((config) => config.skills?.directories?.length === 0)).toBe(true);
      expect(packetConfigs.every((config) =>
        config.tools?.definitions?.map(({ name }) => name).join(',') === 'submit_packet_findings')).toBe(true);
      const findings = researchPrompt?.packetFindings as { fileId: string; kind: string; findings: unknown[] }[];
      expect(findings.map(({ fileId }) => fileId)).toEqual(files.map(({ id }) => id));
      expect(findings.map(({ kind }) => kind)).toEqual(velocityPackets.map(({ kind }) => kind));
      expect(findings.map(({ findings: values }) => values.length)).toEqual(velocityPackets.map(({ findings: values }) => values.length));
      expect(researchPrompt).not.toHaveProperty('candidatePackets');
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('keeps valid packet workers when another file fails', async () => {
    const userDataPath = path.resolve('desktop', `.test-packet-worker-failure-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      analyzePacketFiles: (
        packets: readonly {
          id: string;
          name: string;
          text: string;
          extractionStatus?: 'partial';
          extractionReason?: string;
        }[],
        options: never,
        deadlineAt?: number,
      ) => Promise<{ id: string; status: string; reason: string }[]>;
    };
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => {
        const listeners = new Set<(event: SessionEvent) => void>();
        const emit = (event: unknown) => listeners.forEach((listen) => listen(event as SessionEvent));
        return {
          on: (listen: (event: SessionEvent) => void) => {
            listeners.add(listen);
            return () => listeners.delete(listen);
          },
          disconnect: vi.fn(async () => {}),
          sendAndWait: async ({ prompt }: { prompt: string }) => {
            const { candidateFile } = JSON.parse(prompt);
            expect(path.isAbsolute(candidateFile.path)).toBe(true);
            expect(path.dirname(candidateFile.path)).toBe(config.workingDirectory);
            expect(candidateFile).not.toHaveProperty('name');
            expect(config.systemMessage?.content).toContain('exact absolute `candidateFile.path`');
            expect(config.systemMessage?.content).toContain('400 or less, omit `view_range`');
            if (candidateFile.fileId === 'packet-2') {
              expect(candidateFile).toMatchObject({ displayName: 'Two.md', totalLines: 400 });
              emit({ type: 'tool.execution_start', data: {
                toolCallId: 'read', toolName: 'view', arguments: { path: candidateFile.path },
              } });
              emit({ type: 'tool.execution_complete', data: {
                toolCallId: 'read', success: false, error: { message: `Could not open private path: ${candidateFile.path}` },
              } });
              return { data: { content: '' } };
            }
            const source = `Text from ${candidateFile.fileId}.`;
            await config.tools?.definitions?.find(({ name }) => name === 'submit_packet_findings')?.handler?.({
              fileId: candidateFile.fileId,
              summary: source,
              kind: 'candidate_experience',
              findings: [{ field: 'project', text: source, quote: source }],
            }, {} as never);
            return { data: { content: '' } };
          },
        };
      }),
      deleteSession: vi.fn(async () => []),
    };
    internals.ensureClient = async () => client;
    try {
      const results = await internals.analyzePacketFiles([
        { id: 'packet-1', name: 'One.md', text: 'Text from packet-1.' },
        { id: 'packet-2', name: 'Two.md', text: 'Unreadable line\r\n'.repeat(400) },
        {
          id: 'packet-3',
          name: 'Three.md',
          text: 'Text from packet-3.',
          extractionStatus: 'partial',
          extractionReason: 'File extraction reached its size limit.',
        },
      ], {
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'model',
        apiKey: 'key',
      } as never);
      expect(results.map(({ id, status }) => [id, status])).toEqual([
        ['packet-1', 'analyzed'],
        ['packet-2', 'failed'],
        ['packet-3', 'partial'],
      ]);
      expect(results[1]?.reason).toBe('Could not read the file.');
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('does not start packet workers after the shared operation deadline', async () => {
    const userDataPath = path.resolve('desktop', `.test-packet-deadline-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      analyzePacketFiles: (
        packets: readonly { id: string; name: string; text: string }[],
        options: never,
        deadlineAt: number,
      ) => Promise<{ id: string; status: string; reason: string }[]>;
    };
    const client = {
      createSession: vi.fn(),
      deleteSession: vi.fn(async () => []),
    };
    internals.ensureClient = async () => client;
    try {
      const results = await internals.analyzePacketFiles([
        { id: 'packet-1', name: 'One.md', text: 'One.' },
        { id: 'packet-2', name: 'Two.md', text: 'Two.' },
      ], {
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'model',
        apiKey: 'key',
      } as never, Date.now() - 1);
      expect(client.createSession).not.toHaveBeenCalled();
      expect(results).toEqual([
        expect.objectContaining({ id: 'packet-1', status: 'timed_out', reason: 'Packet analysis timed out.' }),
        expect.objectContaining({ id: 'packet-2', status: 'timed_out', reason: 'Packet analysis timed out.' }),
      ]);
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('rejects packet quotes that do not belong to the bound file', async () => {
    const userDataPath = path.resolve('desktop', `.test-packet-quote-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      runPacketWorker: (
        packet: { id: string; name: string; text: string },
        options: never,
      ) => Promise<unknown>;
    };
    let failure: unknown;
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => ({
        on: () => () => {},
        disconnect: vi.fn(async () => {}),
        sendAndWait: async () => {
          failure = await config.tools?.definitions?.find(({ name }) => name === 'submit_packet_findings')?.handler?.({
            fileId: 'packet-1',
            summary: 'Invented fact.',
            kind: 'target_role',
            findings: [{ field: 'responsibility', text: 'Invented fact.', quote: 'Text from another file.' }],
          }, {} as never);
          return { data: { content: '' } };
        },
      })),
      deleteSession: vi.fn(async () => []),
    };
    internals.ensureClient = async () => client;
    try {
      await expect(internals.runPacketWorker(
        { id: 'packet-1', name: 'One.md', text: 'Text from the bound file.' },
        {
          endpoint: 'https://resource.services.ai.azure.com/openai/v1',
          deployment: 'model',
          apiKey: 'key',
        } as never,
      )).rejects.toMatchObject({ code: 'invalid_output' });
      expect(failure).toMatchObject({
        resultType: 'failure',
        error: 'invalid_packet_findings',
      });
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('splits reasoning summaries into headings and uses Thinking as the fallback', () => {
    expect(parseReasoningSummary('**Plan**\nRead the source.\n\n**Evidence**\nCompare the claim.')).toEqual([
      { heading: 'Plan', body: 'Read the source.' },
      { heading: 'Evidence', body: 'Compare the claim.' },
    ]);
    expect(parseReasoningSummary('Review the source.')).toEqual([
      { heading: 'Thinking', body: 'Review the source.' },
    ]);
    expect(parseReasoningSummary(' \n\t  ')).toEqual([]);
  });

  it('records a tool program and its child tool calls without exposing the program', () => {
    let receive!: (event: SessionEvent) => void;
    const session = {
      on: (listener: typeof receive) => { receive = listener; return () => {}; },
    } as unknown as CopilotSession;
    const recorder = createActivityRecorder({ kind: 'setup', requestId: 'setup', turnIndex: 0 });
    const bridge = attachActivityBridge(session, recorder);
    for (const [toolCallId, toolName, args] of [
      ['program', 'run_program', { code: 'private program text' }],
      ['search', 'web_search', { query: 'private query text' }],
      ['browser', 'browser_click', { target: 'private label' }],
    ] as const) {
      receive({
        type: 'tool.execution_start',
        id: toolCallId, parentId: null, timestamp: '2026-12-11T00:00:00Z',
        data: { toolCallId, toolName, arguments: args, programToolCallId: toolCallId === 'program' ? undefined : 'program' },
      } as SessionEvent);
    }
    for (const toolCallId of ['search', 'browser', 'program']) {
      receive({ type: 'tool.execution_complete', data: { toolCallId, success: true } } as SessionEvent);
    }
    const trace = recorder.snapshot();
    expect(isActivitySteps(trace)).toBe(true);
    expect(trace.map(({ name, status }) => [name, status])).toEqual([
      ['run-program', 'completed'], ['web-search', 'completed'], ['browser-interaction', 'completed'],
    ]);
    expect(JSON.stringify(trace)).not.toContain('private');
    bridge.dispose();
  });

  it('keeps streamed reasoning sections stable and deduplicates SDK and transport events', () => {
    const listeners: ((event: SessionEvent) => void)[] = [];
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
    } as unknown as CopilotSession;
    const recorder = createActivityRecorder({ kind: 'turn', interviewId: 'interview-1', turnId: 'turn-1' });
    const sessionContext: { onReasoning?: (id: string, text: string, complete: boolean) => void } = {};
    const bridge = attachActivityBridge(session, recorder, undefined, sessionContext as never);

    sessionContext.onReasoning?.('transport-1', '**Plan**\nRead', false);
    listeners[0]({
      type: 'assistant.reasoning_delta',
      data: { reasoningId: 'sdk-1', deltaContent: '**Plan**\nRead' },
    } as SessionEvent);
    listeners[0]({
      type: 'assistant.reasoning_delta',
      data: { reasoningId: 'sdk-1', deltaContent: ' the source.\n\n**Evidence**\nCompare the claim.' },
    } as SessionEvent);
    const streamed = recorder.snapshot();
    expect(streamed).toHaveLength(2);
    expect(streamed.map(({ status }) => status)).toEqual(['completed', 'running']);
    const ids = streamed.map(({ id }) => id);

    const completeText = '**Plan**\nRead the source.\n\n**Evidence**\nCompare the claim.';
    sessionContext.onReasoning?.('transport-1', completeText, true);
    listeners[0]({
      type: 'assistant.reasoning',
      data: { reasoningId: 'sdk-1', content: completeText },
    } as SessionEvent);
    expect(recorder.snapshot()).toHaveLength(2);
    expect(recorder.snapshot().map(({ id }) => id)).toEqual(ids);
    expect(recorder.snapshot().map(({ status }) => status)).toEqual(['completed', 'completed']);
    bridge.dispose();
  });

  it('keeps completed reasoning separate and finalizes incomplete sections on dispose', () => {
    const listeners: ((event: SessionEvent) => void)[] = [];
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
    } as unknown as CopilotSession;
    const recorder = createActivityRecorder({ kind: 'turn', interviewId: 'interview-1', turnId: 'turn-2' });
    const sessionContext: { onReasoning?: (id: string, text: string, complete: boolean) => void } = {};
    const bridge = attachActivityBridge(session, recorder, undefined, sessionContext as never);

    sessionContext.onReasoning?.('transport-done', '**Plan**\nSame prefix', true);
    listeners[0]({
      type: 'assistant.reasoning_delta',
      data: { reasoningId: 'sdk-new', deltaContent: '**Plan**\nSame prefix' },
    } as SessionEvent);
    expect(recorder.snapshot()).toHaveLength(2);
    expect(recorder.snapshot().map(({ status }) => status)).toEqual(['completed', 'running']);

    bridge.dispose('deadline');
    expect(recorder.snapshot().map(({ status, meta }) => ({ status, errorCode: meta?.errorCode }))).toEqual([
      { status: 'completed', errorCode: undefined },
      { status: 'failed', errorCode: 'deadline' },
    ]);
  });

  it('completes active reasoning when a session ends without an error', () => {
    const listeners: ((event: SessionEvent) => void)[] = [];
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
    } as unknown as CopilotSession;
    const recorder = createActivityRecorder({ kind: 'review', interviewId: 'interview-1' });
    const sessionContext: { onReasoning?: (id: string, text: string, complete: boolean) => void } = {};
    const bridge = attachActivityBridge(session, recorder, undefined, sessionContext as never);

    sessionContext.onReasoning?.('transport-active', '**Plan**\nReview the answer.', false);
    bridge.dispose();
    expect(recorder.snapshot()).toMatchObject([
      { status: 'completed', meta: { heading: 'Plan', body: 'Review the answer.' } },
    ]);
  });

  it('reports only web-fetch results as read or unreadable URLs', () => {
    const listeners: ((event: SessionEvent) => void)[] = [];
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
    } as unknown as CopilotSession;
    const statuses: [string, boolean][] = [];
    const bridge = attachActivityBridge(
      session,
      undefined,
      undefined,
      undefined,
      (url, success) => statuses.push([url, success]),
    );
    const emit = (event: unknown) => listeners[0](event as SessionEvent);
    emit({
      type: 'tool.execution_start',
      data: { toolCallId: 'fetch-ok', toolName: 'web_fetch', arguments: { url: 'https://example.com/read' } },
    });
    emit({ type: 'tool.execution_complete', data: { toolCallId: 'fetch-ok', success: true } });
    emit({
      type: 'tool.execution_start',
      data: { toolCallId: 'fetch-fail', toolName: 'web_fetch', arguments: { url: 'https://example.com/fail' } },
    });
    emit({ type: 'tool.execution_complete', data: { toolCallId: 'fetch-fail', success: false } });
    emit({
      type: 'tool.execution_start',
      data: { toolCallId: 'search', toolName: 'web_search', arguments: { query: 'example' } },
    });
    emit({ type: 'tool.execution_complete', data: { toolCallId: 'search', success: true } });
    emit({
      type: 'tool.execution_start',
      data: { toolCallId: 'fetch-interrupted', toolName: 'web_fetch', arguments: { url: 'https://example.com/interrupted' } },
    });
    bridge.dispose();

    expect(statuses).toEqual([
      ['https://example.com/read', true],
      ['https://example.com/fail', false],
      ['https://example.com/interrupted', false],
    ]);
  });

  it('maps tool failures to safe activity reasons', () => {
    const listeners: ((event: SessionEvent) => void)[] = [];
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
    } as unknown as CopilotSession;
    const recorder = createActivityRecorder({
      kind: 'setup',
      requestId: 'setup-failures',
      turnIndex: 0,
    });
    const bridge = attachActivityBridge(session, recorder);
    const emit = (event: unknown) => listeners[0](event as SessionEvent);
    const failures = [
      ['web_fetch', { message: 'Fetch request returned HTTP 404 for page.' }, 'HTTP 404', 'http_404'],
      ['web_fetch', { message: 'http_403' }, 'HTTP 403', 'http_403'],
      ['web_fetch', { message: 'timeout' }, 'Timed out', 'timed_out'],
      ['web_fetch', { message: 'dns_failed' }, 'DNS lookup failed', 'dns_failed'],
      ['web_fetch', { message: 'private_network_blocked' }, 'Unsafe destination blocked', 'private_network_blocked'],
      ['web_fetch', { message: 'unsafe_url' }, 'Unsafe URL', 'unsafe_url'],
      ['web_fetch', { message: 'body_too_large' }, 'Response too large', 'body_too_large'],
      ['web_fetch', { message: 'source_not_allowed' }, 'Link not from you or search', 'source_not_allowed'],
      ['web_fetch', { message: JSON.stringify({
        errorCode: 'source_not_allowed',
        url: 'https://example.com/http_404/timeout',
      }) }, 'Link not from you or search', 'source_not_allowed'],
      ['web_fetch', { message: 'unsupported_content_type' }, 'Unsupported file type', 'unsupported_content_type'],
      ['web_fetch', { message: JSON.stringify({
        errorCode: 'unsupported_content_encoding',
        url: 'https://example.com/role',
      }) }, 'Unsupported compression', 'unsupported_content_encoding'],
      ['web_fetch', { message: 'invalid_content_encoding' }, 'Invalid compressed file', 'invalid_content_encoding'],
      ['web_fetch', { message: 'empty_page' }, 'No readable page text', 'empty_page'],
      ['web_fetch', { message: 'cancelled' }, 'Page read cancelled', 'cancelled'],
      ['web_fetch', { message: 'browser_unavailable' }, 'Research browser unavailable', 'browser_unavailable'],
      ['web_fetch', { message: 'pdf_unreadable' }, 'Unreadable PDF', 'pdf_unreadable'],
      ['web_fetch', { message: 'redirect_limit' }, 'Too many redirects', 'redirect_limit'],
      ['web_fetch', { message: 'redirect_invalid' }, 'Invalid redirect', 'redirect_invalid'],
      ['web_fetch', { message: 'invalid_arguments' }, 'Invalid fetch request', 'invalid_arguments'],
      ['web_fetch', { message: 'raw secret network detail' }, 'Fetch failed', 'fetch_failed'],
      ['web_search', { message: 'search_unavailable_http_400' }, 'HTTP 400', 'http_400'],
      ['web_search', { message: 'search_unavailable_timeout' }, 'Timed out', 'timed_out'],
      ['web_search', { message: 'search_unavailable_transport' }, 'Transport error', 'transport_error'],
      ['web_search', { message: 'search_limit_reached' }, 'Limit reached', 'limit_reached'],
      ['web_search', { message: 'raw secret network detail' }, 'Search failed', 'search_failed'],
    ] as const;

    failures.forEach(([toolName, error, failureReason], index) => {
      const toolCallId = `failure-${index}`;
      emit({
        type: 'tool.execution_start',
        data: {
          toolCallId,
          toolName,
          arguments: toolName === 'web_fetch'
            ? { url: 'https://example.com/role' }
            : { query: 'Microsoft interview process' },
        },
      });
      emit({
        type: 'tool.execution_complete',
        data: { toolCallId, success: false, error },
      });
    });

    expect(recorder.snapshot().map(({ meta }) => meta?.failureReason)).toEqual(
      failures.map(([, , failureReason]) => failureReason),
    );
    expect(recorder.snapshot().map(({ meta }) => meta?.errorCode)).toEqual(
      failures.map(([, , , reasonCode]) => reasonCode),
    );
    expect(JSON.stringify(recorder.snapshot())).not.toContain('raw secret network detail');
    expect(isActivitySteps(recorder.snapshot())).toBe(true);
    bridge.dispose();
  });

  it('does not record packet-search patterns during preparation', () => {
    const listeners: ((event: SessionEvent) => void)[] = [];
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
    } as unknown as CopilotSession;
    const recorder = createActivityRecorder({ kind: 'prepare', interviewId: 'interview-1' });
    const bridge = attachActivityBridge(
      session,
      recorder,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
    );

    listeners[0]({
      type: 'tool.execution_start',
      data: {
        toolName: 'rg',
        toolCallId: 'private-search',
        arguments: { pattern: 'Jane Smith private resume text' },
      },
    } as unknown as SessionEvent);

    expect(recorder.snapshot()[0].meta).not.toHaveProperty('pattern');
    bridge.dispose();
  });

  it('uses successful web fetches for Setup source status', async () => {
    const userDataPath = path.resolve('desktop', `.test-setup-sources-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const listeners: ((event: SessionEvent) => void)[] = [];
    const emit = (event: unknown) => listeners[0](event as SessionEvent);
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
      sendAndWait: async () => {
        for (const [toolCallId, toolName, url, success] of [
          ['fetch-ok', 'web_fetch', 'https://example.com/read?token=secret', true],
          ['fetch-fail', 'web_fetch', 'https://example.com/fail?token=secret', false],
          ['fetch-agent-only', 'web_fetch', 'https://example.com/discovered?token=secret', false],
          ['search-only', 'web_search', 'https://example.com/discovered', true],
        ] as const) {
          emit({
            type: 'tool.execution_start',
            data: {
              toolCallId,
              toolName,
              arguments: toolName === 'web_fetch' ? { url } : { query: 'example' },
            },
          });
          emit({ type: 'tool.execution_complete', data: { toolCallId, success } });
        }
        return {
          data: {
            content: JSON.stringify({
              kind: 'question',
              message: 'Which role do you want to practice?',
              choices: ['Product manager'],
              optional: false,
              role: '',
              interviewType: '',
            }),
          },
        };
      },
      disconnect: async () => {},
    };
    const client = {
      createSession: vi.fn(async () => session),
      deleteSession: vi.fn(async () => []),
    };
    (runtime as unknown as { ensureClient: () => Promise<unknown> }).ensureClient = async () => client;

    try {
      const result = await runtime.runSetupTurn({
        messages: [{
          role: 'user',
          text: 'Review https://example.com/read?token=secret and https://example.com/fail?token=secret',
        }],
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'model',
        apiKey: 'key',
      } as never);
      expect(result.sources).toEqual({
        readUrls: ['example.com/read'],
        unreadableUrls: ['example.com/fail'],
        packetNames: [],
      });
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('lets Setup fetch links from the user message and refuses other links', async () => {
    const userDataPath = path.resolve('desktop', `.test-setup-user-links-${randomUUID()}`);
    const readBrowserPage = vi.fn<import('./web-fetch').BrowserPageReader>(async (url) => ({
      kind: 'page', url: url.href, contentType: 'text/html', title: 'Role', text: 'Role details.',
      truncated: false, redirects: 0,
    }));
    const nextUrl = 'https://example.test/hcmUI/jobs/350611/interview';
    const interact = vi.fn(async () => ({
      requestedUrl: userUrl, url: nextUrl, title: 'Interview', text: 'Interview details.',
      contentType: 'text/html', truncated: false, retrievalMethod: 'browser' as const,
    }));
    const runtime = new CopilotSdkRuntime({
      userDataPath, getBrowser: () => ({ read: readBrowserPage, interact, endSetup: vi.fn() }),
    });
    let sessionConfig: SessionConfig | undefined;
    const fetchResults: unknown[] = [];
    const packetUrl = 'https://jobs.example.test/role/9';
    const excerpts = ['Resume.', `Role packet: ${packetUrl}`, 'Interview notes.']
      .map((text, index) => ({ id: `packet-${index + 1}`, name: `Packet ${index + 1}.txt`, text }));
    const packetText: string[] = [];
    const userUrl = 'https://example.test/hcmUI/jobs/350611?utm_medium=jobboard&utm_source=LinkedIn';
    const session = {
      on: () => () => {},
      sendAndWait: async ({ prompt }: { prompt: string }) => {
        const { packetFindings } = JSON.parse(prompt) as {
          packetFindings: { fileId: string; findings: unknown[] }[];
        };
        expect(packetFindings).toHaveLength(3);
        const fetchTool = sessionConfig?.tools?.definitions?.find(({ name }) => name === 'web_fetch');
        if (!fetchTool?.handler) throw new Error('Missing setup fetch tool.');
        for (const url of [userUrl, 'https://other.example/hcmUI/jobs/350611', packetUrl]) {
          fetchResults.push(await fetchTool.handler({ url }, {
            sessionId: 'setup-session',
            toolCallId: `fetch-${fetchResults.length}`,
            toolName: 'web_fetch',
            signal: new AbortController().signal,
          } as never));
        }
        for (const [name, args] of [['browser_click', { target: 'Read more' }], ['browser_scroll', { direction: 'down' }]] as const) {
          const tool = sessionConfig?.tools?.definitions?.find((candidate) => candidate.name === name);
          expect(await tool?.handler?.(args, {} as never)).toMatchObject({ resultType: 'success' });
        }
        return {
          data: {
            content: JSON.stringify({
              kind: 'question',
              message: 'Which round do you want to practice?',
              choices: [],
              optional: false,
              role: '',
              interviewType: '',
            }),
          },
        };
      },
      disconnect: async () => {},
    };
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => {
        if (config.sessionId?.startsWith('packet-')) {
          return {
            on: () => () => {},
            sendAndWait: async ({ prompt }: { prompt: string }) => {
              const { candidateFile } = JSON.parse(prompt) as {
                candidateFile: { fileId: string; path: string };
              };
              packetText.push(await fs.readFile(candidateFile.path, 'utf8'));
              const source = excerpts.find(({ id }) => id === candidateFile.fileId)!;
              await config.tools?.definitions?.find(({ name }) => name === 'submit_packet_findings')?.handler?.({
                fileId: source.id,
                summary: source.text,
                kind: 'candidate_experience',
                findings: [{ field: 'project', text: source.text, quote: source.text }],
              }, {} as never);
              return { data: { content: '' } };
            },
            disconnect: async () => {},
          } as unknown as CopilotSession;
        }
        sessionConfig = config;
        return session as unknown as CopilotSession;
      }),
      deleteSession: vi.fn(async () => []),
    };
    (runtime as unknown as { ensureClient: () => Promise<unknown> }).ensureClient = async () => client;

    try {
      const result = await runtime.runSetupTurn({
        messages: [{ role: 'user', text: `Help me prepare for ${userUrl}` }],
        excerpts,
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'model',
        apiKey: 'key',
      } as never);
      expect(fetchResults[0]).toMatchObject({ resultType: 'success' });
      expect(result.sources?.readUrls).toEqual([
        'example.test/hcmUI/jobs/350611', 'jobs.example.test/role/9', 'example.test/hcmUI/jobs/350611/interview',
      ]);
      expect(interact.mock.calls.map(([action]: unknown[]) => action)).toEqual([
        { kind: 'click', target: 'Read more' }, { kind: 'scroll', direction: 'down' },
      ]);
      expect(readBrowserPage).toHaveBeenCalledTimes(2);
      expect(packetText.sort()).toEqual(excerpts.map(({ text }) => text).sort());
      expect(fetchResults[1]).toMatchObject({ resultType: 'failure', error: 'source_not_allowed' });
      expect(fetchResults[2]).toMatchObject({ resultType: 'success' });
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('opens the research browser on first use, cites explored pages, and reports read sources', async () => {
    const userDataPath = path.resolve('desktop', `.test-explored-research-${randomUUID()}`);
    const exploredUrl = 'https://atoz.amazon.work/pmt-prep';
    const jobUrl = 'https://amazon.jobs/en/jobs/123';
    const failedReads = {
      'https://amazon.jobs/en/jobs/cancelled': 'cancelled',
      'https://amazon.jobs/en/jobs/closed': 'browser_unavailable',
      'https://amazon.jobs/en/jobs/missing': 'http_404',
    } as const;
    const prep = 'Bar raisers ask about customer obsession.';
    const readBrowserPage = vi.fn<import('./web-fetch').BrowserPageReader>(async (url) => {
      const code = failedReads[url.href as keyof typeof failedReads];
      if (code) throw new PublicFetchError(code);
      return {
        kind: 'page', url: url.href, contentType: 'text/html', title: 'Job', text: 'Job details.',
        truncated: false, redirects: 0,
      };
    });
    const getBrowser = vi.fn(() => ({ read: readBrowserPage, interact: vi.fn() }));
    const runtime = new CopilotSdkRuntime({ userDataPath, getBrowser });
    const onSource = vi.fn();
    let prompt: { publicLinks: { sourceId: string; url: string; text?: string }[] } | undefined;
    let submitResult: unknown;
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => ({
        on: () => () => {},
        disconnect: async () => {},
        sendAndWait: async (message: { prompt: string }) => {
          prompt = JSON.parse(message.prompt);
          expect(config.tools?.programmaticToolCalling).toEqual({ enabled: true });
          expect(toolAllowlist(config)).toEqual(expect.arrayContaining([
            'builtin:run_program', 'custom:web_search', 'custom:web_fetch', 'custom:browser_open',
          ]));
          expect(toolAllowlist(config)).not.toContain('builtin:web_fetch');
          expect(getBrowser).not.toHaveBeenCalled();
          const tool = (name: string) => config.tools!.definitions!.find((item) => item.name === name)!;
          const invoke = { sessionId: 'research', toolCallId: 'call', signal: new AbortController().signal } as never;
          expect(await tool('web_fetch').handler!({ url: jobUrl }, invoke)).toMatchObject({ resultType: 'success' });
          for (const url of Object.keys(failedReads)) {
            expect(await tool('web_fetch').handler!({ url }, invoke)).toMatchObject({ resultType: 'failure' });
          }
          submitResult = await tool('submit_role_brief').handler!({
            roleScope: 'PM-T', seniority: 'L6', competencies: [],
            employerClaims: [{ id: 'prep', sourceId: 'link-1', text: prep, quote: prep }],
            frameworkClaims: [], suppliedClaims: [], generalSuggestions: [], gaps: [], sourceStatus: 'grounded',
          }, invoke);
          return { data: { content: '' } };
        },
      }) as unknown as CopilotSession),
      deleteSession: vi.fn(async () => []),
    };
    (runtime as unknown as { ensureClient: () => Promise<unknown> }).ensureClient = async () => client;

    try {
      await (runtime as unknown as {
        runResearchWithTools: (request: never, options: never) => Promise<unknown>;
      }).runResearchWithTools({
        instructions: '',
        publicContext: { company: 'Amazon', role: 'PM-T' },
        interviewType: 'Loop',
        privateExcerpts: [],
        publicLinks: [exploredUrl, jobUrl, ...Object.keys(failedReads)],
        evidenceRevision: 'evidence-1',
        outputSchema: JSON.parse(await fs.readFile(path.join('agent-assets', 'schemas', 'research.output.schema.json'), 'utf8')),
      } as never, {
        endpoint: 'https://resource.services.ai.azure.com/openai/v1', deployment: 'model', apiKey: 'key',
        conversationId: 'conv-1', onSource,
        exploredSources: [{
          id: 'explored-1', kind: 'employer_public', url: exploredUrl, locator: exploredUrl,
          title: 'PM-T Interview Prep', text: prep, contentHash: 'x', retrievedAt: new Date().toISOString(),
        }],
      } as never);
      expect(prompt?.publicLinks[0]).toMatchObject({ sourceId: 'link-1', url: exploredUrl, text: prep });
      expect(prompt?.publicLinks[1]).not.toHaveProperty('text');
      expect(getBrowser).toHaveBeenCalledWith('research', 'conv-1');
      expect(onSource.mock.calls).toEqual([
        [jobUrl, true],
        ['https://amazon.jobs/en/jobs/missing', false],
      ]);
      expect(submitResult).toMatchObject({ resultType: 'success' });
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('registers every Foundry search source URL for fetch and refuses annotation-only or invented URLs', async () => {
    const userDataPath = path.resolve('desktop', `.test-search-provenance-${randomUUID()}`);
    const readBrowserPage = vi.fn<import('./web-fetch').BrowserPageReader>(async (url) => ({
      kind: 'page',
      url: url.hostname === 'amazon.jobs' ? 'https://www.amazon.jobs/en/jobs/2913~sde/role' : url.href,
      contentType: 'text/html',
      title: 'Role',
      text: 'Role details.',
      truncated: false,
      redirects: url.hostname === 'amazon.jobs' ? 1 : 0,
    }));
    const runtime = new CopilotSdkRuntime({ userDataPath, readBrowserPage });
    const sourceUrls = [
      'https://amazon.jobs/en/jobs/2913%7esde/role?utm_source=search&team=a%2db',
      ...Array.from({ length: 6 }, (_, index) => `https://careers.example/guide-${index + 1}`),
    ];
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({
      output: [{
        type: 'web_search_call',
        status: 'completed',
        action: {
          type: 'search',
          query: 'Amazon SDE interview',
          sources: sourceUrls.map((url) => ({ type: 'url', url })),
        },
      }, {
        type: 'message',
        role: 'assistant',
        content: [{
          type: 'output_text',
          text: 'See https://annotation-only.example/role for more.',
          annotations: [{
            type: 'url_citation',
            url: 'https://annotation-only.example/role',
            title: 'Annotation only',
            start_index: 4,
            end_index: 40,
          }],
        }],
      }],
    }), { status: 200 }));
    let sessionConfig: SessionConfig | undefined;
    let searchResult: { urls: string[]; sources: { url: string }[] } | undefined;
    const fetchResults = new Map<string, unknown>();
    const session = {
      on: () => () => {},
      disconnect: vi.fn(async () => {}),
      sendAndWait: vi.fn(async () => {
        const tool = (name: string) => sessionConfig?.tools?.definitions?.find((candidate) => candidate.name === name);
        const invocation = (toolCallId: string) => ({
          sessionId: 'research', toolCallId, signal: new AbortController().signal,
        } as never);
        const search = await tool('web_search')!.handler!({ query: 'Amazon SDE interview' }, invocation('search-1'));
        searchResult = JSON.parse((search as { textResultForLlm: string }).textResultForLlm);
        for (const url of [
          'https://amazon.jobs/en/jobs/2913~sde/role?team=a-b',
          ...searchResult!.urls.slice(1),
          'https://annotation-only.example/role',
          'https://invented.example/role',
        ]) {
          fetchResults.set(url, await tool('web_fetch')!.handler!({ url }, invocation(`fetch-${fetchResults.size}`)));
        }
        return { data: { content: '' } };
      }),
    };
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => {
        sessionConfig = config;
        return session as unknown as CopilotSession;
      }),
      deleteSession: vi.fn(async () => []),
    };
    (runtime as unknown as { ensureClient: () => Promise<unknown> }).ensureClient = async () => client;

    try {
      await expect((runtime as unknown as {
        runResearchWithTools: (request: never, options: never) => Promise<unknown>;
      }).runResearchWithTools({
        instructions: '',
        publicContext: { company: 'Amazon', role: 'SDE' },
        interviewType: 'Loop',
        privateExcerpts: [],
        publicLinks: [],
        evidenceRevision: 'evidence-1',
        bundleRevision: 'a'.repeat(64),
        outputSchema: { type: 'object', properties: {} },
      } as never, {
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'model',
        apiKey: 'key',
        fetch,
      } as never)).rejects.toThrow('Foundry returned no completed research output.');

      expect(searchResult?.urls).toHaveLength(7);
      expect(searchResult?.sources.map(({ url }) => url)).toEqual(searchResult?.urls);
      expect(searchResult?.urls).not.toContain('https://annotation-only.example/role');
      const results = [...fetchResults.values()] as { resultType: string; error?: string }[];
      expect(results.slice(0, 7).map(({ resultType }) => resultType)).toEqual(Array(7).fill('success'));
      expect(readBrowserPage.mock.calls[0]?.[1]?.blockedRedirectHosts).toEqual(
        expect.arrayContaining(['glassdoor.com']),
      );
      expect(results.slice(7)).toEqual([
        expect.objectContaining({ resultType: 'failure', error: 'source_not_allowed' }),
        expect.objectContaining({ resultType: 'failure', error: 'source_not_allowed' }),
      ]);
      expect(readBrowserPage).toHaveBeenCalledTimes(7);
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('reports the typed web_search cause through the live activity bridge', async () => {
    const userDataPath = path.resolve('desktop', `.test-typed-search-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const recorder = createActivityRecorder({ kind: 'prepare', interviewId: 'typed-search' });
    const listeners: ((event: SessionEvent) => void)[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(
      JSON.stringify({ error: { message: 'raw secret provider detail' } }),
      { status: 503 },
    ));
    let sessionConfig: SessionConfig | undefined;
    const packet = {
      id: 'packet-1',
      label: 'Notes.md',
      text: 'AMAZON\nCandidate led the payments migration project at Contoso.',
    };
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
      disconnect: vi.fn(async () => {}),
      sendAndWait: vi.fn(async () => {
        const search = sessionConfig?.tools?.definitions?.find(({ name }) => name === 'web_search');
        for (const [toolCallId, query] of [
          ['search-1', 'Amazon Software Development Engineer interview loop'],
          ['search-2', 'Candidate led the payments migration project at Contoso'],
        ]) {
          for (const listener of listeners) {
            listener({
              type: 'tool.execution_start',
              data: { toolCallId, toolName: 'web_search', arguments: JSON.stringify({ query }) },
            } as unknown as SessionEvent);
          }
          await search!.handler!({ query }, {
            sessionId: 'research', toolCallId, signal: new AbortController().signal,
          } as never);
          for (const listener of listeners) {
            listener({
              type: 'tool.execution_complete',
              data: { toolCallId, success: false, error: { message: 'Search failed' } },
            } as unknown as SessionEvent);
          }
        }
        return { data: { content: '' } };
      }),
    };
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => {
        if (config.sessionId?.startsWith('packet-')) {
          return {
            on: () => () => {},
            disconnect: async () => {},
            sendAndWait: async () => {
              await config.tools?.definitions?.find(({ name }) => name === 'submit_packet_findings')?.handler?.({
                fileId: packet.id,
                summary: 'Notes',
                kind: 'candidate_experience',
                findings: [{ field: 'project', text: 'Payments migration', quote: 'Candidate led the payments migration project' }],
              }, {} as never);
              return { data: { content: '' } };
            },
          } as unknown as CopilotSession;
        }
        sessionConfig = config;
        return session as unknown as CopilotSession;
      }),
      deleteSession: vi.fn(async () => []),
    };
    (runtime as unknown as { ensureClient: () => Promise<unknown> }).ensureClient = async () => client;

    try {
      await expect((runtime as unknown as {
        runResearchWithTools: (request: never, options: never) => Promise<unknown>;
      }).runResearchWithTools({
        instructions: '',
        publicContext: { company: 'Amazon', role: 'SDE' },
        interviewType: 'Loop',
        privateExcerpts: [packet],
        publicLinks: [],
        evidenceRevision: 'evidence-1',
        bundleRevision: 'a'.repeat(64),
        outputSchema: { type: 'object', properties: {} },
      } as never, {
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'model',
        apiKey: 'key',
        fetch,
        activities: recorder,
      } as never)).rejects.toThrow();

      const searches = recorder.snapshot()
        .filter(({ meta }) => meta?.toolName === 'web_search')
        .map(({ meta }) => [meta?.failureReason, meta?.errorCode, meta?.failureCause?.code]);
      expect(searches).toEqual([
        ['HTTP 503', 'http_503', 'http_503'],
        ['Query had private details', 'private_data_query', 'private_data_query'],
      ]);
      expect(fetch).toHaveBeenCalledOnce();
      expect(JSON.stringify(recorder.snapshot())).not.toContain('raw secret provider detail');
      expect(isActivitySteps(recorder.snapshot())).toBe(true);
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('stores terminal packet results so a later Coach research pass starts no packet sessions', async () => {
    const userDataPath = path.resolve('desktop', `.test-packet-idempotency-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const files = ['Resume.', 'Role packet.', 'Interview notes.']
      .map((text, index) => ({ id: `packet-${index + 1}`, name: `Packet ${index + 1}.md`, label: `Packet ${index + 1}.md`, text }));
    const packetSessions: string[] = [];
    let researchPrompt: { packetFindings: { fileId: string; status: string }[] } | undefined;
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => {
        if (config.sessionId?.startsWith('packet-')) {
          packetSessions.push(config.sessionId);
          return {
            on: () => () => {},
            disconnect: async () => {},
            sendAndWait: async ({ prompt }: { prompt: string }) => {
              const { candidateFile } = JSON.parse(prompt) as { candidateFile: { fileId: string } };
              if (candidateFile.fileId === 'packet-3') {
                throw new AgentAdapterError('deadline', 'Packet worker timed out.', true);
              }
              const source = files.find(({ id }) => id === candidateFile.fileId)!;
              await config.tools?.definitions?.find(({ name }) => name === 'submit_packet_findings')?.handler?.({
                fileId: source.id,
                summary: source.text,
                kind: 'candidate_experience',
                findings: [{ field: 'project', text: source.text, quote: source.text }],
              }, {} as never);
              return { data: { content: '' } };
            },
          } as unknown as CopilotSession;
        }
        return {
          on: () => () => {},
          disconnect: async () => {},
          sendAndWait: async ({ prompt }: { prompt: string }) => {
            researchPrompt = JSON.parse(prompt);
            return { data: { content: '' } };
          },
        } as unknown as CopilotSession;
      }),
      deleteSession: vi.fn(async () => []),
    };
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      analyzePacketFiles: (packets: typeof files, options: never) => Promise<{ id: string; status: string }[]>;
      runResearchWithTools: (request: never, options: never) => Promise<unknown>;
    };
    internals.ensureClient = async () => client;
    const options = {
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'model',
      apiKey: 'key',
    } as never;

    try {
      const first = await internals.analyzePacketFiles(files, options);
      expect(first.map(({ id, status }) => [id, status])).toEqual([
        ['packet-1', 'analyzed'],
        ['packet-2', 'analyzed'],
        ['packet-3', 'timed_out'],
      ]);
      expect(packetSessions).toHaveLength(3);

      await expect(internals.runResearchWithTools({
        instructions: '',
        publicContext: { company: 'Acme', role: 'Engineer' },
        interviewType: 'Loop',
        privateExcerpts: files,
        publicLinks: [],
        evidenceRevision: 'evidence-1',
        bundleRevision: 'a'.repeat(64),
        outputSchema: { type: 'object', properties: {} },
      } as never, options)).rejects.toThrow();
      expect(packetSessions).toHaveLength(3);
      expect(researchPrompt?.packetFindings.map(({ fileId, status }) => [fileId, status])).toEqual([
        ['packet-1', 'analyzed'],
        ['packet-2', 'analyzed'],
        ['packet-3', 'timed_out'],
      ]);
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('retries a transient packet worker failure instead of caching it forever', async () => {
    const userDataPath = path.resolve('desktop', `.test-packet-retryable-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const packet = { id: 'packet-1', name: 'One.md', text: 'Candidate evidence.' };
    let attempts = 0;
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => ({
        on: () => () => {},
        disconnect: async () => {},
        sendAndWait: async () => {
          attempts += 1;
          if (attempts === 1) {
            throw new AgentAdapterError('provider_unavailable', 'Temporary provider failure.', true);
          }
          await config.tools?.definitions?.find(({ name }) => name === 'submit_packet_findings')?.handler?.({
            fileId: packet.id,
            summary: packet.text,
            kind: 'candidate_experience',
            findings: [{ field: 'project', text: packet.text, quote: packet.text }],
          }, {} as never);
          return { data: { content: '' } };
        },
      } as unknown as CopilotSession)),
      deleteSession: vi.fn(async () => []),
    };
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      analyzePacketFiles: (
        packets: readonly typeof packet[],
        options: never,
      ) => Promise<{ status: string }[]>;
    };
    internals.ensureClient = async () => client;
    const options = {
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'model',
      apiKey: 'key',
    } as never;
    try {
      await expect(internals.analyzePacketFiles([packet], options))
        .resolves.toEqual([expect.objectContaining({ status: 'failed' })]);
      await expect(internals.analyzePacketFiles([packet], options))
        .resolves.toEqual([expect.objectContaining({ status: 'analyzed' })]);
      expect(client.createSession).toHaveBeenCalledTimes(2);
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('awaits setup-session deletion when a multi-turn packet refresh fails', async () => {
    const userDataPath = path.resolve('desktop', `.test-setup-packet-failure-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const listeners: ((event: SessionEvent) => void)[] = [];
    let disconnected = false;
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
      sendAndWait: async () => ({
        data: {
          content: JSON.stringify({
            kind: 'question',
            message: 'Which role do you want to practice?',
            choices: ['Product manager'],
            optional: false,
            role: '',
            interviewType: '',
          }),
        },
      }),
      disconnect: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        disconnected = true;
      },
    };
    const client = {
      createSession: vi.fn(async () => session),
      deleteSession: vi.fn(async () => []),
    };
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      materializePackets: (sessionId: string, packets: readonly never[]) => Promise<string>;
      client: unknown;
      setupSessions: Map<string, unknown>;
    };
    internals.ensureClient = async () => client;
    internals.client = client;
    const originalMaterialize = internals.materializePackets.bind(runtime);
    let materializeCount = 0;
    let packetDirectory = '';
    internals.materializePackets = async (sessionId, packets) => {
      if (sessionId.startsWith('setup-')) materializeCount += 1;
      if (sessionId.startsWith('setup-') && materializeCount === 2) {
        throw new Error('Packet refresh failed.');
      }
      packetDirectory = await originalMaterialize(sessionId, packets);
      return packetDirectory;
    };
    const userMessage = { role: 'user' as const, text: 'Help me set up practice.' };
    const excerpt = { id: 'packet-1', name: 'Role notes', text: 'Role packet text.' };
    const firstAssistantMessage = 'Which role do you want to practice?';

    try {
      const setupPrompt = (runtime as unknown as {
        buildSetupSystemPrompt: () => string;
      }).buildSetupSystemPrompt();
      expect(setupPrompt).toContain(
        '- On the first turn, or when `packetFindings` changes, use those host-verified file findings.',
      );
      expect(setupPrompt).toContain(
        'A plan message must contain one concise sentence confirming only the company, role, and interview stage.',
      );
      expect(setupPrompt).toContain(
        '- Fetch only URLs supplied by the user or returned by web_search; do not invent or seed URLs.',
      );
      expect(setupPrompt).toContain('Respect HTTP 403 and never retry or bypass it.');
      expect(setupPrompt).toContain('Never reveal future questions, scenarios, rubric areas, competencies, or focus topics.');
      expect(setupPrompt).not.toContain('question focus');
      expect(setupPrompt).toContain('When a `stage_prep` finding names the round, skip stage search.');
      expect(setupPrompt).not.toContain('invoke the');
      await runtime.runSetupTurn({
        conversationId: 'setup-conversation',
        messages: [userMessage],
        excerpts: [excerpt],
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'model',
        apiKey: 'key',
      } as never);
      await expect(runtime.runSetupTurn({
        conversationId: 'setup-conversation',
        messages: [
          userMessage,
          { role: 'assistant', text: firstAssistantMessage },
          { role: 'user', text: 'Product manager.' },
        ],
        excerpts: [excerpt],
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'model',
        apiKey: 'key',
      } as never)).rejects.toThrow('Packet refresh failed.');
      expect(disconnected).toBe(true);
      // The unchanged packet reuses its stored analysis, so only the first turn starts a packet worker.
      expect(client.deleteSession).toHaveBeenCalledTimes(2);
      expect(internals.setupSessions.has('setup-conversation')).toBe(false);
      await expect(fs.access(packetDirectory)).rejects.toThrow();
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('returns setup contract errors to the model for correction', async () => {
    const userDataPath = path.resolve('desktop', `.test-setup-contract-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
    };
    const listeners: ((event: SessionEvent) => void)[] = [];
    const activities = createActivityRecorder({
      kind: 'setup',
      requestId: 'setup-contract',
      turnIndex: 0,
    });

    let sessionConfig: SessionConfig | undefined;
    let feedback: unknown;
    let searchLimitResult: unknown;
    const query = 'Microsoft PM interview process at Acme';
    const queries = [
      query,
      'Jane Smith jane@example.com +1 (425) 555-0199 interview',
      'https://candidate.example/private/notes?token=redacted&role=Principal Engineer',
    ];
    const searchRequestBodies: string[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      searchRequestBodies.push(String(init?.body ?? ''));
      return new Response(JSON.stringify({ output: [] }), { status: 200 });
    });
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
      disconnect: vi.fn(async () => {}),
      sendAndWait: vi.fn(async () => {
        const search = sessionConfig?.tools?.definitions?.find(({ name }) => name === 'web_search');
        if (!search?.handler) throw new Error('Missing setup search tool.');
        for (let index = 0; index < queries.length; index += 1) {
          const toolCallId = `search-${index}`;
          const searchQuery = queries[index];
          listeners.forEach((listener) => listener({
            type: 'tool.execution_start',
            data: { toolName: 'web_search', toolCallId, arguments: { query: searchQuery } },
          } as unknown as SessionEvent));
          const result = await search.handler({ query: searchQuery }, {
            sessionId: 'setup-session',
            toolCallId,
            toolName: 'web_search',
            signal: new AbortController().signal,
          } as never);
          expect(result).toMatchObject({ resultType: 'success' });
          listeners.forEach((listener) => listener({
            type: 'tool.execution_complete',
            data: { toolCallId, success: true },
          } as unknown as SessionEvent));
        }
        searchLimitResult = await search.handler({ query }, {
          sessionId: 'setup-session',
          toolCallId: 'search-limit',
          toolName: 'web_search',
          signal: new AbortController().signal,
        } as never);

        const submit = sessionConfig?.tools?.definitions?.find(({ name }) => name === 'submit_setup_reply');
        if (!submit?.handler) throw new Error('Missing setup submission tool.');
        const invalid = {
          kind: 'plan',
          message: 'A plan without a role.',
          choices: [],
          optional: false,
          role: '',
          interviewType: 'Technical',
        };
        feedback = await submit.handler(invalid, {
          sessionId: 'setup-session',
          toolCallId: 'invalid-plan',
          toolName: 'submit_setup_reply',
        } as never);
        const valid = {
          kind: 'question',
          message: 'Which role do you want to practice?',
          choices: [],
          optional: false,
          role: '',
          interviewType: '',
        };
        await submit.handler(valid, {
          sessionId: 'setup-session',
          toolCallId: 'valid-question',
          toolName: 'submit_setup_reply',
        } as never);
        return { data: { content: '' } };
      }),
    };
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => {
        sessionConfig = config;
        return session as unknown as CopilotSession;
      }),
      deleteSession: vi.fn(async () => []),
    };
    internals.ensureClient = async () => client;

    try {
      const result = await runtime.runSetupTurn({
        conversationId: 'setup-contract',
        messages: [{
          role: 'user',
          text: 'https://careers.microsoft.com/v2/global/en/home?query=product+manager',
        }],
        company: 'Not specified',
        excerpts: [{
          id: 'packet-1',
          name: 'Private notes',
          text: 'confidential roadmap program at Acme',
        }],
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'model',
        apiKey: 'key',
        fetch,
        activities,
      });
      expect(feedback).toMatchObject({
        resultType: 'failure',
        error: 'invalid_setup_reply',
      });
      expect(feedback).toMatchObject({ textResultForLlm: 'A plan reply needs a role and interview type, with no choices or optional skip.' });
      expect(searchLimitResult).toMatchObject({
        resultType: 'failure',
        error: 'search_limit_reached',
      });
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(searchRequestBodies.map((body) => JSON.parse(body).input)).toEqual(
        queries.map((searchQuery) =>
          `Search public web sources for this query: ${searchQuery}. Return relevant source titles, HTTPS URLs, and concise supporting excerpts. Prefer credible sources that directly answer the query, and do not infer missing facts.`),
      );
      expect(activities.snapshot().some(({ meta }) =>
        meta?.queryLabel === 'public role information')).toBe(true);
      expect(result.reply).toMatchObject({
        kind: 'question',
        role: '',
        interviewType: '',
      });
    } finally {
      await runtime.clearSetupConversation('setup-contract');
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('discards a Setup session that finishes creation after the conversation is cleared', async () => {
    const userDataPath = path.resolve('desktop', `.test-setup-clear-race-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      setupSessions: Map<string, unknown>;
    };
    let finishCreate!: (session: CopilotSession) => void;
    let announceCreate!: () => void;
    const creationStarted = new Promise<void>((resolve) => { announceCreate = resolve; });
    const session = {
      on: () => () => {},
      disconnect: vi.fn(async () => {}),
    } as unknown as CopilotSession;
    const client = {
      createSession: vi.fn(async () => new Promise<CopilotSession>((resolve) => {
        finishCreate = resolve;
        announceCreate();
      })),
      deleteSession: vi.fn(async () => []),
    };
    internals.ensureClient = async () => client;

    try {
      const turn = runtime.runSetupTurn({
        conversationId: 'setup-clear-race',
        messages: [{ role: 'user', text: 'Help me prepare.' }],
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'model',
        apiKey: 'key',
      });
      await creationStarted;
      await runtime.clearSetupConversation('setup-clear-race');
      finishCreate(session);

      await expect(turn).rejects.toThrow('cleared');
      expect(internals.setupSessions.has('setup-clear-race')).toBe(false);
      expect(session.disconnect).toHaveBeenCalledOnce();
      expect(client.deleteSession).toHaveBeenCalledOnce();
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('keeps packet text private across Setup turns and removes it when cleared', async () => {
    const userDataPath = path.resolve('desktop', `.test-setup-private-text-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      privateSetupTexts: Map<string, Set<string>>;
    };
    const privateText = 'Avery Chen secret@example.com led Project Orion through the private launch.';
    const privateQuery = 'Avery Chen secret@example.com';
    const searchResults: unknown[] = [];
    const searchRequestBodies: string[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      searchRequestBodies.push(String(init?.body ?? ''));
      return new Response(JSON.stringify({ output: [] }), { status: 200 });
    });
    let sessionConfig: SessionConfig | undefined;
    const session = {
      on: () => () => {},
      disconnect: vi.fn(async () => {}),
      sendAndWait: vi.fn(async () => {
        const search = sessionConfig?.tools?.definitions?.find(({ name }) => name === 'web_search');
        const submit = sessionConfig?.tools?.definitions?.find(({ name }) => name === 'submit_setup_reply');
        if (!search?.handler || !submit?.handler) throw new Error('Missing Setup tools.');
        searchResults.push(await search.handler({ query: privateQuery }, {
          sessionId: 'setup-private-text',
          toolCallId: `search-${searchResults.length}`,
          toolName: 'web_search',
          signal: new AbortController().signal,
        } as never));
        await submit.handler({
          kind: 'question',
          message: 'Which role do you want to practice?',
          choices: [],
          optional: false,
          role: '',
          interviewType: '',
        }, {
          sessionId: 'setup-private-text',
          toolCallId: `reply-${searchResults.length}`,
          toolName: 'submit_setup_reply',
        } as never);
        return { data: { content: '' } };
      }),
    };
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => {
        sessionConfig = config;
        return session as unknown as CopilotSession;
      }),
      deleteSession: vi.fn(async () => []),
    };
    internals.ensureClient = async () => client;
    const firstMessage = { role: 'user' as const, text: 'Help me prepare.' };

    try {
      await runtime.runSetupTurn({
        conversationId: 'setup-private-text',
        messages: [firstMessage],
        company: 'Acme',
        excerpts: [{ id: 'packet-1', name: 'resume.txt', text: privateText }],
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'model',
        apiKey: 'key',
        fetch,
      });
      await runtime.runSetupTurn({
        conversationId: 'setup-private-text',
        messages: [
          firstMessage,
          { role: 'assistant', text: 'Which role do you want to practice?' },
          { role: 'user', text: 'I want to practice for the Platform Engineer role.' },
        ],
        company: 'Acme',
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'model',
        apiKey: 'key',
        fetch,
      });

      expect(searchResults).toHaveLength(2);
      expect(searchResults).toEqual([
        expect.objectContaining({ resultType: 'failure', error: 'private_data_query' }),
        expect.objectContaining({ resultType: 'failure', error: 'private_data_query' }),
      ]);
      expect(fetch).not.toHaveBeenCalled();
      expect(searchRequestBodies).toEqual([]);
      expect(internals.privateSetupTexts.get('setup-private-text')).toContain(privateText);

      await runtime.clearSetupConversation('setup-private-text');
      expect(internals.privateSetupTexts.has('setup-private-text')).toBe(false);
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('records each skill once, keeps web activity labels safe, and excludes submit validators', () => {
    const listeners: ((event: SessionEvent) => void)[] = [];
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
    } as unknown as CopilotSession;
    const recorder = createActivityRecorder({ kind: 'prepare', interviewId: 'interview-1' });
    const bridge = attachActivityBridge(session, recorder);
    const emit = (event: unknown) => listeners[0](event as SessionEvent);

    emit({
      type: 'tool.execution_start',
      data: { toolCallId: 'skill-call', toolName: 'skill', arguments: { name: 'dehedge' } },
    });
    emit({
      type: 'skill.invoked',
      data: { name: 'dehedge', content: '', path: '' },
    });
    emit({
      type: 'tool.execution_complete',
      data: { toolCallId: 'skill-call', success: true },
    });
    emit({
      type: 'skill.invoked',
      data: { name: 'coach/observe', content: '', path: '' },
    });
    emit({
      type: 'skill.invoked',
      data: { name: 'coach/observe', content: '', path: '' },
    });
    emit({
      type: 'tool.execution_start',
      data: { toolCallId: 'fetch-call', toolName: 'web_fetch', arguments: { url: 'https://example.com' } },
    });
    emit({
      type: 'tool.execution_complete',
      data: { toolCallId: 'fetch-call', success: true },
    });
    emit({
      type: 'tool.execution_start',
      data: { toolCallId: 'submit-call', toolName: 'submit_probe', arguments: {} },
    });

    expect(recorder.snapshot()).toHaveLength(3);
    expect(recorder.snapshot()).toMatchObject([
      { category: 'tool', name: 'skill-invocation', meta: { toolName: 'skill', skillName: 'dehedge' } },
      { category: 'tool', name: 'skill-invocation', meta: { toolName: 'skill', skillName: 'coach/observe' } },
      { category: 'tool', name: 'web-fetch', meta: { toolName: 'web_fetch', pageLabel: 'example.com' } },
    ]);
    bridge.dispose();
  });

  it('keeps spoiler text and public search details out of prepare activity', () => {
    const listeners: ((event: SessionEvent) => void)[] = [];
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
    } as unknown as CopilotSession;
    const recorder = createActivityRecorder({ kind: 'prepare', interviewId: 'interview-1' });
    const sessionContext: { onReasoning?: (id: string, text: string, complete: boolean) => void } = {};
    const bridge = attachActivityBridge(
      session,
      recorder,
      undefined,
      sessionContext as never,
      undefined,
      undefined,
      true,
    );

    sessionContext.onReasoning?.(
      'reasoning-1',
      '**Question draft**\nDescribe the confidential system design problem.',
      true,
    );
    listeners[0]({
      type: 'tool.execution_start',
      data: {
        toolName: 'web_search',
        toolCallId: 'search-1',
        arguments: { query: 'Acme Platform Engineer system design' },
      },
    } as unknown as SessionEvent);
    listeners[0]({
      type: 'tool.execution_start',
      data: {
        toolName: 'web_fetch',
        toolCallId: 'fetch-1',
        arguments: {
          url: 'https://reader:pass@acme.example.com/interview?access_token=secret#future',
        },
      },
    } as unknown as SessionEvent);

    const steps = recorder.snapshot();
    expect(steps[0].meta).toEqual({ heading: 'Reasoning' });
    expect(JSON.stringify(steps)).not.toContain('confidential system design problem');
    expect(JSON.stringify(steps)).not.toContain('Acme Platform Engineer');
    expect(steps[1].meta).toEqual({
      toolName: 'web_search',
      queryLabel: 'company interview guidance',
    });
    expect(steps[2].meta).toEqual({
      toolName: 'web_fetch',
      pageLabel: 'example.com · Interview page',
    });
    expect(JSON.stringify(steps)).not.toContain('reader');
    expect(JSON.stringify(steps)).not.toContain('access_token');
    expect(JSON.stringify(steps)).not.toContain('#future');
    expect(JSON.stringify(steps)).not.toContain('https://');
    expect(steps.map(({ name }) => name)).toEqual(['thinking', 'web-search', 'web-fetch']);
    bridge.dispose();
  });

  it('completes nonempty reasoning sections with their last metadata after an empty completion', () => {
    const listeners: ((event: SessionEvent) => void)[] = [];
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
    } as unknown as CopilotSession;
    const recorder = createActivityRecorder({ kind: 'review', interviewId: 'interview-1' });
    const sessionContext: { onReasoning?: (id: string, text: string, complete: boolean) => void } = {};
    const bridge = attachActivityBridge(session, recorder, undefined, sessionContext as never);

    sessionContext.onReasoning?.('transport-empty-completion', '**Evidence**\nRead the source.', false);
    sessionContext.onReasoning?.('transport-empty-completion', ' \n\t ', true);
    expect(recorder.snapshot()).toMatchObject([
      {
        status: 'completed',
        meta: { heading: 'Evidence', body: 'Read the source.' },
      },
    ]);

    sessionContext.onReasoning?.('empty-completion-only', '   ', true);
    expect(recorder.snapshot()).toHaveLength(1);
    sessionContext.onReasoning?.('done-only', '**Plan**\nCompare the options.', true);
    expect(recorder.snapshot()).toHaveLength(2);
    expect(recorder.snapshot()[1]).toMatchObject({
      status: 'completed',
      meta: { heading: 'Plan', body: 'Compare the options.' },
    });
    bridge.dispose();
  });

  it('records exact skill-file reads as skill activities and deduplicates either event order', () => {
    const skillFile = path.join(process.cwd(), 'agent-assets', 'skills', 'prepare', 'SKILL.md');
    const wildcardPath = path.join(process.cwd(), 'agent-assets', 'skills', 'prepare', '*.md');
    for (const invokedFirst of [false, true]) {
      const listeners: ((event: SessionEvent) => void)[] = [];
      const session = {
        on: (listener: (event: SessionEvent) => void) => {
          listeners.push(listener);
          return () => {};
        },
      } as unknown as CopilotSession;
      const recorder = createActivityRecorder({
        kind: 'turn',
        interviewId: 'interview-1',
        turnId: `skill-turn-${invokedFirst}`,
      });
      const bridge = attachActivityBridge(session, recorder);
      const emit = (event: unknown) => listeners[0](event as SessionEvent);
      const invokeSkill = () => emit({
        type: 'skill.invoked',
        data: { name: 'prepare', content: '', path: '' },
      });
      const readSkill = (toolCallId: string, targetPath: string) => {
        emit({
          type: 'tool.execution_start',
          data: { toolCallId, toolName: 'view', arguments: { path: targetPath } },
        });
        emit({ type: 'tool.execution_complete', data: { toolCallId, success: true } });
      };

      if (invokedFirst) invokeSkill();
      readSkill('skill-file', skillFile);
      if (!invokedFirst) invokeSkill();
      readSkill('wildcard-file', wildcardPath);

      const steps = recorder.snapshot();
      expect(steps.filter(({ name }) => name === 'skill-invocation')).toHaveLength(1);
      expect(steps.filter(({ name }) => name === 'read-file')).toHaveLength(1);
      expect(steps.find(({ name }) => name === 'skill-invocation')).toMatchObject({
        category: 'tool',
        meta: { toolName: 'skill', skillName: 'prepare' },
      });
      bridge.dispose();
    }
  });

  it('finds exact skill-file paths in every supported view argument', () => {
    const listeners: ((event: SessionEvent) => void)[] = [];
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
    } as unknown as CopilotSession;
    const recorder = createActivityRecorder({
      kind: 'turn',
      interviewId: 'interview-1',
      turnId: 'skill-argument-turn',
    });
    const bridge = attachActivityBridge(session, recorder);
    const argumentNames = ['path', 'filePath', 'file_path', 'fileName'] as const;
    argumentNames.forEach((argumentName, index) => {
      const toolCallId = `skill-file-${index}`;
      const filePath = path.join(
        process.cwd(),
        'agent-assets',
        'skills',
        `prepare-${index}`,
        'SKILL.md',
      );
      listeners[0]({
        type: 'tool.execution_start',
        data: {
          toolCallId,
          toolName: 'view',
          arguments: { [argumentName]: filePath },
        },
      } as SessionEvent);
      listeners[0]({
        type: 'tool.execution_complete',
        data: { toolCallId, success: true },
      } as SessionEvent);
    });

    expect(recorder.snapshot().filter(({ name }) => name === 'skill-invocation')).toMatchObject([
      { meta: { skillName: 'prepare-0' } },
      { meta: { skillName: 'prepare-1' } },
      { meta: { skillName: 'prepare-2' } },
      { meta: { skillName: 'prepare-3' } },
    ]);
    expect(recorder.snapshot().filter(({ name }) => name === 'read-file')).toHaveLength(0);
    bridge.dispose();
  });

  it('strips packet paths and records decider activity once per shared turn', async () => {
    const listeners: ((event: SessionEvent) => void)[] = [];
    const session = {
      on: (listener: (event: SessionEvent) => void) => {
        listeners.push(listener);
        return () => {};
      },
    } as unknown as CopilotSession;
    const recorder = createActivityRecorder({ kind: 'turn', interviewId: 'interview-1', turnId: 'turn-1' });
    const bridge = attachActivityBridge(
      session,
      recorder,
      undefined,
      undefined,
      undefined,
      new Map([['1-resume.txt', 'Candidate resume']]),
    );
    const emit = (event: unknown) => listeners[0](event as SessionEvent);

    emit({
      type: 'tool.execution_start',
      data: {
        toolCallId: 'mapped-view',
        toolName: 'view',
        arguments: { path: path.join(process.cwd(), 'AppData', 'Interview Coach', '1-resume.txt') },
      },
    });
    emit({ type: 'tool.execution_complete', data: { toolCallId: 'mapped-view', success: true } });
    emit({
      type: 'tool.execution_start',
      data: {
        toolCallId: 'plain-view',
        toolName: 'view',
        arguments: { path: path.join(process.cwd(), 'AppData', 'Interview Coach', 'notes.txt') },
      },
    });
    emit({ type: 'tool.execution_complete', data: { toolCallId: 'plain-view', success: true } });

    await runDeciderActivity(recorder, async () => 'covered');
    emit({
      type: 'tool.execution_start',
      data: { toolCallId: 'decider-call', toolName: 'decider', arguments: {} },
    });
    emit({ type: 'tool.execution_complete', data: { toolCallId: 'decider-call', success: true } });
    expect(recorder.snapshot().filter(({ name }) => name === 'read-file')).toMatchObject([
      { name: 'read-file', meta: { fileName: 'Candidate resume' } },
      { name: 'read-file', meta: { fileName: 'notes.txt' } },
    ]);
    expect(recorder.snapshot().filter(({ name }) => name === 'decider')).toHaveLength(1);
    expect(JSON.stringify(recorder.snapshot())).not.toContain('AppData');
    bridge.dispose();

    const secondListeners: ((event: SessionEvent) => void)[] = [];
    const secondSession = {
      on: (listener: (event: SessionEvent) => void) => {
        secondListeners.push(listener);
        return () => {};
      },
    } as unknown as CopilotSession;
    const secondRecorder = createActivityRecorder({
      kind: 'turn',
      interviewId: 'interview-1',
      turnId: 'turn-2',
    });
    const secondBridge = attachActivityBridge(secondSession, secondRecorder);
    secondListeners[0]({
      type: 'tool.execution_start',
      data: { toolCallId: 'decider-call', toolName: 'decider', arguments: {} },
    } as SessionEvent);
    await runDeciderActivity(secondRecorder, async () => 'covered');
    secondListeners[0]({
      type: 'tool.execution_complete',
      data: { toolCallId: 'decider-call', success: true },
    } as SessionEvent);
    expect(secondRecorder.snapshot().filter(({ name }) => name === 'decider')).toHaveLength(1);
    secondBridge.dispose();
  });

  it('approves only skills, HTTPS URLs, and reads inside packet or skill directories', async () => {
    const assetRoot = path.join(process.cwd(), 'agent-assets');
    const packetDirectory = path.join(assetRoot, 'agents');
    const runtime = new CopilotSdkRuntime({
      userDataPath: path.join(process.cwd(), 'runtime-test-data'),
      assetRoot,
    });
    const config = (runtime as unknown as {
      buildByokSessionConfig: (params: never) => SessionConfig;
    }).buildByokSessionConfig({
      sessionId: 'permission-test',
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'model',
      apiKey: 'key',
      maxOutputTokens: 4096,
      systemPrompt: '',
      tools: [],
      packetDirectory,
      workingDirectory: packetDirectory,
    } as never);
    expect(config.inference?.reasoningSummary).toBe('detailed');
    expect(config.events?.streaming).toBe(true);
    expect(config.skills?.directories).toEqual([
      path.join(assetRoot, 'skills'),
    ]);
    expect(config.filesystem?.additionalDirectories).toEqual([
      packetDirectory,
      path.join(assetRoot, 'skills'),
    ]);
    expect(config.skills?.enabled).toBe(true);
    expect(config.enableConfigDiscovery).toBe(false);
    expect(config.instructions?.skipCustomInstructions).toBe(true);
    expect(config.state?.memory).toEqual({ enabled: false });
    expect(toolAllowlist(config)).toEqual(['builtin:skill', 'builtin:view', 'builtin:rg', 'builtin:glob']);
    const duplicateDirectoryConfig = (runtime as unknown as {
      buildByokSessionConfig: (params: never) => SessionConfig;
    }).buildByokSessionConfig({
      sessionId: 'permission-duplicate-test',
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'model',
      apiKey: 'key',
      maxOutputTokens: 4096,
      systemPrompt: '',
      tools: [],
      packetDirectory: path.join(assetRoot, 'skills'),
      workingDirectory: path.join(assetRoot, 'skills'),
    } as never);
    expect(duplicateDirectoryConfig.filesystem?.additionalDirectories).toEqual([
      path.join(assetRoot, 'skills'),
    ]);
    const decide = config.permissions!.onRequest!;
    const invocation = { sessionId: 'permission-test' } as Parameters<typeof decide>[1];
    const result = async (request: PermissionRequest) => decide(request, invocation);

    expect(await result({ kind: 'custom-tool', toolName: 'skill', toolDescription: 'Load skill' }))
      .toEqual({ kind: 'approve-once' });
    expect(await result({ kind: 'custom-tool', toolName: 'run_program', toolDescription: 'Run tool program' }))
      .toMatchObject({ kind: 'reject' });
    expect(await result({ kind: 'url', url: 'https://example.com:8443/path', intention: 'Fetch page' }))
      .toEqual({ kind: 'approve-once' });
    expect(await result({
      kind: 'url',
      url: 'https://example.com/path',
      intention: 'Fetch page',
      requestSandboxBypass: true,
    })).toMatchObject({ kind: 'reject' });
    expect(await result({ kind: 'url', url: 'http://example.com', intention: 'Fetch page' }))
      .toMatchObject({ kind: 'reject' });
    expect(await result({ kind: 'url', url: 'https://user:pass@example.com', intention: 'Fetch page' }))
      .toMatchObject({ kind: 'reject' });
    expect(await result({ kind: 'url', url: 'not a URL', intention: 'Fetch page' }))
      .toMatchObject({ kind: 'reject' });
    expect(await result({ kind: 'read', path: path.join(packetDirectory, 'coach.agent.md'), intention: 'Read packet' }))
      .toEqual({ kind: 'approve-once' });
    expect(await result({
      kind: 'read',
      path: path.join(packetDirectory, 'coach.agent.md'),
      intention: 'Read packet',
      requestSandboxBypass: true,
    })).toMatchObject({ kind: 'reject' });
    expect(await result({
      kind: 'read',
      path: path.join(assetRoot, 'skills'),
      intention: 'Read skill',
    })).toEqual({ kind: 'approve-once' });
    expect(await result({
      kind: 'read',
      path: path.join(assetRoot, 'finishing-skills'),
      intention: 'Read skill',
    })).toMatchObject({ kind: 'reject' });
    expect(await result({ kind: 'read', path: path.join(assetRoot, 'README.md'), intention: 'Read outside scope' }))
      .toMatchObject({ kind: 'reject' });
    expect(await result({
      kind: 'read',
      path: path.join(packetDirectory, 'coach.agent.md'),
      resolvedPath: path.join(assetRoot, 'README.md'),
      intention: 'Read redirected outside scope',
    })).toMatchObject({ kind: 'reject' });
    expect(await result({ kind: 'custom-tool', toolName: 'other', toolDescription: 'Other tool' }))
      .toMatchObject({ kind: 'reject' });
    expect(await result({
      kind: 'shell',
      canOfferSessionApproval: false,
      commands: [],
      fullCommandText: 'echo blocked',
      hasWriteFileRedirection: false,
      intention: 'Run shell',
      possiblePaths: [],
      possibleUrls: [],
    })).toMatchObject({ kind: 'reject' });
    expect(await result({
      kind: 'write',
      canOfferSessionApproval: false,
      diff: '',
      fileName: path.join(packetDirectory, 'output.txt'),
      intention: 'Write file',
    })).toMatchObject({ kind: 'reject' });
  });

  it('approves the program wrapper in opted-in sessions without granting child permissions', async () => {
    const runtime = new CopilotSdkRuntime({ userDataPath: path.resolve('build', 'test-runtime') });
    const { permissions } = (runtime as unknown as {
      buildByokSessionConfig: (params: never) => SessionConfig;
    }).buildByokSessionConfig({
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      tools: [],
      enableSkills: false,
      programmaticToolCalling: true,
    } as never);
    const request = permissions!.onRequest!;
    const invocation = {} as Parameters<typeof request>[1];
    expect(await request({ kind: 'custom-tool', toolName: 'run_program', toolDescription: 'Run tool program' }, invocation))
      .toEqual({ kind: 'approve-once' });
    expect(await request({ kind: 'custom-tool', toolName: 'unlisted_tool', toolDescription: 'Unlisted tool' }, {
      ...invocation, programToolCallId: 'parent',
    })).toMatchObject({ kind: 'reject' });
  });

  it('omits unconfigured Decision calls and cleans packet files after session creation fails', async () => {
    const userDataPath = path.join(process.cwd(), 'runtime-test-data');
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      materializePackets: (sessionId: string, packets: readonly never[]) => Promise<string>;
      runStructuredOperation: (input: never, options: never) => Promise<unknown>;
    };
    const activities = createActivityRecorder({
      kind: 'turn',
      interviewId: 'interview-disabled-decision',
      turnId: 'turn-disabled-decision',
    });
    const directories: string[] = [];
    const materialize = internals.materializePackets.bind(runtime);
    internals.materializePackets = async (sessionId, packets) => {
      const directory = await materialize(sessionId, packets);
      directories.push(directory);
      return directory;
    };
    let sessionConfig: SessionConfig | undefined;
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => {
        sessionConfig = config;
        throw new Error('Session creation failed.');
      }),
      deleteSession: vi.fn(async () => []),
    };
    internals.ensureClient = async () => client;

    try {
      await expect(internals.runStructuredOperation({
        operation: 'observe',
        roleId: 'coach',
        skillId: 'coach/observe',
        instructions: '',
        input: 'Assess this answer.',
        maxOutputTokens: 4096,
        text: { format: { schema: { type: 'object', properties: {} } } },
      } as never, {
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'test-deployment',
        apiKey: 'test-key',
        activities,
      } as never)).rejects.toThrow('Session creation failed.');
      expect(directories).toHaveLength(1);
      await expect(fs.access(directories[0])).rejects.toThrow();
      expect(client.deleteSession).toHaveBeenCalledTimes(1);
      expect(sessionConfig?.tools?.definitions?.some(({ name }) => name === 'decider')).toBe(false);
      expect(JSON.stringify(sessionConfig?.systemMessage)).not.toContain('Call `decider`');
      expect(activities.snapshot().some(({ name }) => name === 'decision-api')).toBe(false);
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('syncs packet files without deleting the live directory and cleans staged files after a write error', async () => {
    const userDataPath = path.resolve('desktop', `.test-packet-sync-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const materialize = (runtime as unknown as {
      materializePackets: (sessionId: string, packets: readonly never[]) => Promise<string>;
    }).materializePackets.bind(runtime);
    try {
      const directory = await materialize('packet-sync', [
        { id: 'existing', text: 'Old contents.' },
        { id: 'stale', text: 'Remove after refresh.' },
      ] as never);
      await materialize('packet-sync', [
        { id: 'existing', text: 'Updated contents.' },
        { id: 'new', text: 'New packet.' },
      ] as never);
      expect(await fs.readFile(path.join(directory, '1-existing.txt'), 'utf8'))
        .toBe('Updated contents.');
      await expect(fs.access(path.join(directory, '2-stale.txt'))).rejects.toThrow();
      expect(await fs.readFile(path.join(directory, '2-new.txt'), 'utf8')).toBe('New packet.');

      await expect(materialize('packet-sync', [
        { id: 'replacement', text: 'Staged but not committed.' },
        { id: 'invalid', text: {} },
      ] as never)).rejects.toThrow();
      expect(await fs.readFile(path.join(directory, '1-existing.txt'), 'utf8'))
        .toBe('Updated contents.');
      expect(await fs.readFile(path.join(directory, '2-new.txt'), 'utf8')).toBe('New packet.');
      expect((await fs.readdir(directory)).some((name) => name.endsWith('.tmp'))).toBe(false);
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('rolls back every packet replacement when a later rename fails', async () => {
    const userDataPath = path.resolve('desktop', `.test-packet-rollback-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const materialize = (runtime as unknown as {
      materializePackets: (sessionId: string, packets: readonly never[]) => Promise<string>;
    }).materializePackets.bind(runtime);
    const originalRename = fs.rename.bind(fs);
    let failSecondRename = false;
    const renameSpy = vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (failSecondRename
        && path.basename(String(source)).includes('2-second.txt')
        && path.basename(String(source)).endsWith('.tmp')) {
        throw Object.assign(new Error('Simulated packet rename failure.'), { code: 'EIO' });
      }
      await originalRename(source, destination);
    });
    try {
      const directory = await materialize('packet-rollback', [
        { id: 'first', text: 'First committed version.' },
        { id: 'second', text: 'Second committed version.' },
      ] as never);

      failSecondRename = true;
      await expect(materialize('packet-rollback', [
        { id: 'first', text: 'First replacement.' },
        { id: 'second', text: 'Second replacement.' },
      ] as never)).rejects.toThrow('Simulated packet rename failure.');

      expect(await fs.readFile(path.join(directory, '1-first.txt'), 'utf8'))
        .toBe('First committed version.');
      expect(await fs.readFile(path.join(directory, '2-second.txt'), 'utf8'))
        .toBe('Second committed version.');
      expect((await fs.readdir(directory)).sort()).toEqual(['1-first.txt', '2-second.txt']);
    } finally {
      renameSpy.mockRestore();
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('registers the decider only for coach observations and hides provider details', async () => {
    const userDataPath = path.resolve('desktop', `.test-decider-tool-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      runStructuredOperation: (input: never, options: never) => Promise<unknown>;
    };
    const cache = createDecisionCoverageCache();
    const coverageAnchor = {
      id: 'context',
      label: 'Context',
      coveredWhen: 'Names the situation and goal.',
      partialWhen: 'Names only the situation.',
    };
    const summary = {
      model: 'Decision-1',
      coveredAnchorIds: ['context'],
      anchors: [{
        anchorId: 'context',
        label: 'Context',
        choice: 'covered' as const,
        ['confidence']: 0.9,
        coveredProbability: 0.9,
      }],
    };
    const classify = vi.spyOn(cache, 'classify').mockResolvedValue(summary);
    let sessionConfig: SessionConfig | undefined;
    let toolResult: unknown;
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => {
        sessionConfig = config;
        const tool = config.tools?.definitions?.find(({ name }) => name === 'decider');
        if (!tool?.handler) throw new Error('Decider tool is missing.');
        toolResult = await tool.handler({}, {
          sessionId: 'observe-session',
          toolCallId: 'decider-call',
          toolName: 'decider',
          arguments: {},
        });
        throw new Error('Stopped after tool call.');
      }),
      deleteSession: vi.fn(async () => []),
    };
    internals.ensureClient = async () => client;

    try {
      await expect(internals.runStructuredOperation({
        operation: 'observe',
        roleId: 'coach',
        skillId: 'coach/observe',
        bundleRevision: 'bundle-revision',
        schemaVersion: 'observe-v1',
        instructions: '',
        input: JSON.stringify({
          turn: {
            question: { id: 'question-1', text: 'Describe a launch.' },
            committedAnswer: { version: 'answer-1', text: 'I led a launch.' },
            rubric: [coverageAnchor],
          },
        }),
        maxOutputTokens: 4096,
        text: { format: { schema: { type: 'object', properties: {} } } },
      } as never, {
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'foundry-model',
        apiKey: 'foundry-key',
        decider: {
          scopeId: 'interview-1',
          endpoint: 'https://resource.cognitiveservices.azure.com/openai/v1/',
          model: 'Decision-1',
          apiKey: 'decision-key',
          cache,
        },
      } as never)).rejects.toThrow('Stopped after tool call.');

      const tool = sessionConfig?.tools?.definitions?.find(({ name }) => name === 'decider');
      expect(tool).toMatchObject({
        name: 'decider',
        skipPermission: true,
        defer: 'never',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false,
        },
      });
      const availableTools = toolAllowlist(sessionConfig);
      expect(availableTools).not.toContain('builtin:decider');
      expect(availableTools).toContain('custom:decider');
      expect(tool?.description).not.toMatch(/Decision-1|model/i);
      expect(JSON.stringify(sessionConfig?.systemMessage)).toContain(
        'Call `decider` once to inspect advisory rubric coverage signals before calling `submit_observations`.',
      );
      expect(classify).toHaveBeenCalledWith(expect.objectContaining({
        scopeId: 'interview-1',
        question: 'Describe a launch.',
        answer: 'I led a launch.',
        anchors: [coverageAnchor],
      }));
      expect(toolResult).toMatchObject({ resultType: 'success' });
      expect(JSON.stringify(toolResult)).not.toMatch(/Decision-1|model/i);
      if (!toolResult || typeof toolResult !== 'object' || !('textResultForLlm' in toolResult)) {
        throw new Error('The decider returned no tool output.');
      }
      expect(JSON.parse(String(toolResult.textResultForLlm))).toEqual({
        coveredAnchorIds: ['context'],
        anchors: summary.anchors,
      });

      classify.mockRejectedValue(new Error('Private provider error.'));
      const failedResult = await tool!.handler!({}, {
        sessionId: 'observe-session',
        toolCallId: 'decider-call-2',
        toolName: 'decider',
        arguments: {},
      });
      expect(failedResult).toMatchObject({
        resultType: 'failure',
        textResultForLlm: 'Advisory rubric coverage signal is unavailable. Assess anchors directly from committedAnswer.text.',
        error: 'decider_unavailable',
      });
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('loads structured-operation skills from the pinned bundle snapshot', async () => {
    const userDataPath = path.resolve('desktop', `.test-pinned-skills-${randomUUID()}`);
    const assetRoot = path.join(userDataPath, 'profile');
    const revision = 'a'.repeat(64);
    const snapshotRoot = path.join(userDataPath, 'agent-snapshots', revision);
    await fs.mkdir(path.join(snapshotRoot, 'skills'), { recursive: true });
    await fs.mkdir(path.join(snapshotRoot, 'finishing-skills'), { recursive: true });
    const runtime = new CopilotSdkRuntime({ userDataPath, assetRoot });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      runStructuredOperation: (input: never, options: never) => Promise<unknown>;
    };
    let sessionConfig: SessionConfig | undefined;
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => {
        sessionConfig = config;
        throw new Error('Session creation failed.');
      }),
      deleteSession: vi.fn(async () => []),
    };
    internals.ensureClient = async () => client;

    try {
      await expect(internals.runStructuredOperation({
        operation: 'observe',
        roleId: 'coach',
        skillId: 'observe',
        bundleRevision: revision,
        instructions: '',
        input: 'Assess this answer.',
        maxOutputTokens: 4096,
        text: { format: { schema: { type: 'object', properties: {} } } },
      } as never, {
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'test-deployment',
        apiKey: 'test-key',
      } as never)).rejects.toThrow('Session creation failed.');
      expect(sessionConfig?.skills?.directories).toEqual([
        path.join(snapshotRoot, 'skills'),
      ]);
      expect(sessionConfig?.skills?.directories).not.toContain(path.join(assetRoot, 'skills'));
      expect(JSON.stringify(sessionConfig?.systemMessage)).toContain('invoke the `observe` skill once');
      expect(JSON.stringify(sessionConfig?.systemMessage)).not.toContain('simple-english');

      await expect(internals.runStructuredOperation({
        operation: 'review',
        roleId: 'coach',
        skillId: 'review',
        schemaVersion: 'coach-aside-v1',
        bundleRevision: revision,
        instructions: '',
        input: '{}',
        maxOutputTokens: 4096,
        text: { format: { schema: { type: 'object', properties: {} } } },
      } as never, {
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'test-deployment',
        apiKey: 'test-key',
      } as never)).rejects.toThrow('Session creation failed.');
      expect(sessionConfig?.skills?.directories).toEqual([]);
      expect(JSON.stringify(sessionConfig?.systemMessage)).not.toContain('invoke the');
      expect(sessionConfig?.tools?.programmaticToolCalling).toEqual({ enabled: false });
      expect(toolAllowlist(sessionConfig)).not.toContain('builtin:run_program');
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('resolves staged ARM64 and x64 runtimes for source and packaged builds', () => {
    const resourcesPath = path.resolve('release', 'resources');
    for (const arch of ['arm64', 'x64']) {
      expect(resolveCopilotRuntimeCliPath({ platform: 'win32', arch })).toBe(
        path.resolve('build', 'copilot-cli', `win32-${arch}`, 'copilot.exe'),
      );
      expect(resolveCopilotRuntimeCliPath({ packaged: true, resourcesPath, platform: 'win32', arch })).toBe(
        path.join(resourcesPath, 'copilot-cli', 'copilot.exe'),
      );
    }
    expect(() => resolveCopilotRuntimeCliPath({ packaged: true })).toThrow(/resourcesPath/);
  });

  it('rejects unregistered sessions and converts function and reasoning output to SSE', async () => {
    const handler = new FoundryCopilotRequestHandler();
    const res = await (handler as unknown as {
      sendRequest: (req: Request, ctx: { sessionId?: string }) => Promise<Response>;
    }).sendRequest(
      new Request('https://example.services.ai.azure.com/openai/v1/responses', {
        method: 'POST',
        body: JSON.stringify({ input: 'hi' }),
      }),
      { sessionId: 'unknown-session' },
    );
    expect(res.status).toBe(403);

    const stream = convertResponsesJsonToSseStream({
      id: 'resp_1',
      status: 'completed',
      output: [
        {
          id: 'reasoning_1',
          type: 'reasoning',
          summary: [{ type: 'summary_text', text: '**Plan**\\nCheck the evidence.' }],
        },
        {
          id: 'fc_1',
          type: 'function_call',
          call_id: 'call_1',
          name: 'submit_probe',
          arguments: '{"followUp":null}',
        },
      ],
    }, 'gpt-6.2-sol');
    const sseText = await new Response(stream).text();
    expect(sseText).toContain('event: response.created');
    expect(sseText).toContain('event: response.reasoning_summary_text.delta');
    expect(sseText).toContain('event: response.function_call_arguments.done');
    expect(sseText).toContain('event: response.completed');
  });

  it('adds reasoning summaries, retries one rejected request, and caches deployments without reasoning support', async () => {
    const bodies: Record<string, unknown>[] = [];
    const onReasoning = vi.fn();
    const handler = new FoundryCopilotRequestHandler();
    handler.registerSession('session-1', {
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'test-deployment',
      apiKey: 'test-key',
      minOutputTokens: 4096,
      deadlineMs: 10_000,
      reasoningEffort: 'low',
      onReasoning,
      fetch: vi.fn(async (_input, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (bodies.length === 1) return new Response('unsupported reasoning', { status: 400 });
        return new Response(JSON.stringify({
          status: 'completed',
          output: [{
            id: 'reasoning-json',
            type: 'reasoning',
            summary: [{ type: 'summary_text', text: '**Check**\nReview the claim.' }],
          }],
        }), { headers: { 'content-type': 'application/json' } });
      }),
    } as never);

    const send = (handler as unknown as {
      sendRequest: (req: Request, ctx: { sessionId?: string }) => Promise<Response>;
    }).sendRequest.bind(handler);
    const makeRequest = () => new Request('https://resource.services.ai.azure.com/openai/v1/responses', {
      method: 'POST',
      headers: { accept: 'application/json' },
      body: JSON.stringify({ stream: false }),
    });

    const first = await send(makeRequest(), { sessionId: 'session-1' });
    expect(first.status).toBe(200);
    expect(bodies).toHaveLength(2);
    expect(bodies[0].reasoning).toEqual({ effort: 'low', summary: 'auto' });
    expect(bodies[1]).not.toHaveProperty('reasoning');
    expect(onReasoning).toHaveBeenCalledWith(
      'reasoning-json',
      '**Check**\nReview the claim.',
      true,
    );

    const second = await send(makeRequest(), { sessionId: 'session-1' });
    expect(second.status).toBe(200);
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).not.toHaveProperty('reasoning');
  });

  it('retries only transient research and prepare failures, honoring Retry-After', async () => {
    const userDataPath = path.resolve('desktop', `.test-provider-retries-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const internals = runtime as unknown as {
      retryProviderOperation: (
        operation: 'research' | 'prepare',
        run: (deadlineMs: number) => Promise<string>,
      ) => Promise<string>;
    };
    try {
      for (const operation of ['research', 'prepare'] as const) {
        let attempts = 0;
        await expect(internals.retryProviderOperation(operation, async (deadlineMs) => {
          expect(deadlineMs).toBeGreaterThan(0);
          attempts += 1;
          if (attempts === 1) {
            throw new AgentAdapterError('rate_limited', 'Rate limited.', true, 0);
          }
          return 'recovered';
        })).resolves.toBe('recovered');
        expect(attempts).toBe(2);
      }

      let boundedAttempts = 0;
      await expect(internals.retryProviderOperation('prepare', async () => {
        boundedAttempts += 1;
        throw new AgentAdapterError('provider_unavailable', 'Unavailable.', true, 0);
      })).rejects.toMatchObject({ code: 'provider_unavailable' });
      expect(boundedAttempts).toBe(3);

      let contractAttempts = 0;
      await expect(internals.retryProviderOperation('research', async () => {
        contractAttempts += 1;
        throw new AgentAdapterError('invalid_output', 'Invalid contract.', false);
      })).rejects.toMatchObject({ code: 'invalid_output' });
      expect(contractAttempts).toBe(1);
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('clears recovered provider errors and accepts valid submitted probe output', async () => {
    const userDataPath = path.resolve('desktop', `.test-recovered-probe-${randomUUID()}`);
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      requestHandler: FoundryCopilotRequestHandler;
      runStructuredOperation: (input: never, options: never) => Promise<unknown>;
    };
    let sessionConfig: SessionConfig | undefined;
    const session = {
      on: () => () => {},
      disconnect: vi.fn(async () => {}),
      sendAndWait: vi.fn(async () => {
        const sessionId = sessionConfig?.sessionId;
        if (!sessionId) throw new Error('Missing SDK session ID.');
        const makeRequest = () => new Request('https://resource.services.ai.azure.com/openai/v1/responses', {
          method: 'POST',
          headers: { accept: 'application/json' },
          body: JSON.stringify({ stream: false }),
        });
        const failed = await (internals.requestHandler as unknown as {
          sendRequest: (req: Request, ctx: { sessionId?: string }) => Promise<Response>;
        }).sendRequest(makeRequest(), { sessionId });
        expect(failed.status).toBe(429);
        const recovered = await (internals.requestHandler as unknown as {
          sendRequest: (req: Request, ctx: { sessionId?: string }) => Promise<Response>;
        }).sendRequest(makeRequest(), { sessionId });
        expect(recovered.status).toBe(200);
        expect(internals.requestHandler.getSession(sessionId)).toMatchObject({
          lastError: undefined,
          lastProviderError: undefined,
        });
        const submit = sessionConfig?.tools?.definitions?.find(({ name }) => name === 'submit_probe');
        if (!submit?.handler) throw new Error('Missing probe submission tool.');
        await submit.handler({ followUp: null }, {
          sessionId,
          toolCallId: 'valid-probe',
          toolName: 'submit_probe',
          signal: new AbortController().signal,
        } as never);
        return { data: { content: '' } };
      }),
    };
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => {
        sessionConfig = config;
        return session;
      }),
      deleteSession: vi.fn(async () => []),
    };
    internals.ensureClient = async () => client;
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: {
        code: 'rate_limit_exceeded',
        message: 'temporary provider response',
      } }), { status: 429, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: 'completed',
        output: [],
      }), { headers: { 'content-type': 'application/json' } }));

    try {
      await expect(internals.runStructuredOperation({
        operation: 'proposeProbe',
        roleId: 'interviewer',
        skillId: 'probe',
        bundleRevision: 'a'.repeat(64),
        instructions: '',
        input: JSON.stringify({
          allowedAnchorIds: [],
          followUpPolicy: { followUpsUsed: 0, maxFollowUpsPerQuestion: 1 },
        }),
        maxOutputTokens: 500,
        text: { format: { schema: {
          type: 'object',
          properties: { followUp: { type: ['object', 'null'] } },
          required: ['followUp'],
          additionalProperties: false,
        } } },
      } as never, {
        endpoint: 'https://resource.services.ai.azure.com/openai/v1',
        deployment: 'model',
        apiKey: 'key',
        fetch,
      } as never)).resolves.toMatchObject({
        outputText: '{"followUp":null}',
      });
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('preserves an existing reasoning summary in the outgoing request', async () => {
    let outgoing: Record<string, unknown> | undefined;
    const handler = new FoundryCopilotRequestHandler();
    handler.registerSession('session-reasoning-summary', {
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'test-deployment',
      apiKey: 'test-key',
      minOutputTokens: 4096,
      deadlineMs: 10_000,
      reasoningEffort: 'low',
      fetch: vi.fn(async (_input, init?: RequestInit) => {
        outgoing = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({ status: 'completed', output: [] }), {
          headers: { 'content-type': 'application/json' },
        });
      }),
    } as never);

    const response = await (handler as unknown as {
      sendRequest: (req: Request, ctx: { sessionId?: string }) => Promise<Response>;
    }).sendRequest(
      new Request('https://resource.services.ai.azure.com/openai/v1/responses', {
        method: 'POST',
        headers: { accept: 'application/json' },
        body: JSON.stringify({ reasoning: { summary: 'detailed' } }),
      }),
      { sessionId: 'session-reasoning-summary' },
    );
    expect(response.status).toBe(200);
    expect(outgoing?.reasoning).toEqual({ summary: 'detailed', effort: 'low' });
  });

  it('uses the overall remaining research budget for each Foundry request', async () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const handler = new FoundryCopilotRequestHandler();
    handler.registerSession('session-research-timeout', {
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'test-deployment',
      apiKey: 'test-key',
      minOutputTokens: 4096,
      deadlineMs: OPERATION_DEADLINES.research,
      deadlineAt: Date.now() + OPERATION_DEADLINES.research,
      fetch: vi.fn(async () => new Response(JSON.stringify({ status: 'completed', output: [] }))),
    } as never);
    try {
      await vi.advanceTimersByTimeAsync(1_000);
      await (handler as unknown as {
        sendRequest: (req: Request, ctx: { sessionId?: string }) => Promise<Response>;
      }).sendRequest(
        new Request('https://resource.services.ai.azure.com/openai/v1/responses', {
          method: 'POST',
          headers: { accept: 'application/json' },
          body: JSON.stringify({}),
        }),
        { sessionId: 'session-research-timeout' },
      );
      expect(timeout).toHaveBeenCalledWith(OPERATION_DEADLINES.research - 1_000);
    } finally {
      timeout.mockRestore();
      vi.useRealTimers();
    }
  });

  it('uses streamed transport reasoning when the completed output item has an empty summary', async () => {
    const onReasoning = vi.fn();
    const handler = new FoundryCopilotRequestHandler();
    handler.registerSession('session-sse-reasoning', {
      endpoint: 'https://resource.services.ai.azure.com/openai/v1',
      deployment: 'test-deployment',
      apiKey: 'test-key',
      minOutputTokens: 4096,
      deadlineMs: 10_000,
      onReasoning,
      fetch: vi.fn(async () => new Response([
        'data: {"type":"response.reasoning_summary_text.delta","item_id":"reasoning-sse","delta":"**Plan**\\nRead the source."}',
        'data: {"type":"response.output_item.done","output_index":0,"item":{"id":"reasoning-sse","type":"reasoning","summary":[]}}',
        'data: {"type":"response.completed","response":{"status":"completed"}}',
        '',
      ].join('\n'), { headers: { 'content-type': 'text/event-stream' } })),
    } as never);

    const response = await (handler as unknown as {
      sendRequest: (req: Request, ctx: { sessionId?: string }) => Promise<Response>;
    }).sendRequest(
      new Request('https://resource.services.ai.azure.com/openai/v1/responses', {
        method: 'POST',
        headers: { accept: 'text/event-stream' },
        body: JSON.stringify({}),
      }),
      { sessionId: 'session-sse-reasoning' },
    );
    await response.text();
    expect(onReasoning).toHaveBeenLastCalledWith(
      'reasoning-sse',
      '**Plan**\nRead the source.',
      true,
    );
  });
});
