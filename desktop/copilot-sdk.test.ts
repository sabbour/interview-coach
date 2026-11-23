import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentAssetStore } from './agent-assets';
import { AgentRuntime } from './agent-runtime';
import { createActivityRecorder } from './activity';
import {
  CopilotSdkRuntime,
  FoundryCopilotRequestHandler,
  containsPrivatePacketChunk,
  convertResponsesJsonToSseStream,
  resolveCopilotRuntimeCliPath,
} from './copilot-sdk';
import type { PublicReaderAdapter } from '@agent-core';

const tempDirs: string[] = [];
const activeRuntimes: CopilotSdkRuntime[] = [];

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeRuntimes.length > 0) {
    const runtime = activeRuntimes.pop();
    await runtime?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Copilot SDK helpers and transport invariants', () => {
  it('blocks verbatim private packet chunks while allowing public search terms', () => {
    const privateTexts = [
      'Led migration of distributed billing ledger across fourteen global regions with zero downtime.',
    ];
    expect(
      containsPrivatePacketChunk('Contoso Senior Engineer system design interview', privateTexts, 4),
    ).toBe(false);
    expect(
      containsPrivatePacketChunk('distributed billing ledger across', privateTexts, 4),
    ).toBe(true);
  });

  it('resolves unpacked copilot-runtime path for packaged builds and rejects missing prebuilds', async () => {
    expect(resolveCopilotRuntimeCliPath({ packaged: false })).toBeUndefined();
    expect(() => resolveCopilotRuntimeCliPath({ packaged: true })).toThrow(/resourcesPath/);

    const fakeResources = await makeTempDir('ic-sdk-resources-');
    expect(() => resolveCopilotRuntimeCliPath({
      packaged: true,
      resourcesPath: fakeResources,
      platform: 'win32',
      arch: 'arm64',
    })).toThrow(/Unpacked Copilot runtime was not found/);

    const prebuildDir = path.join(
      fakeResources,
      'app.asar.unpacked',
      'node_modules',
      '@github',
      'copilot-sdk-win32-arm64',
      'prebuilds',
      'win32-arm64',
    );
    await mkdir(prebuildDir, { recursive: true });
    const exePath = path.join(prebuildDir, 'copilot-runtime.exe');
    await writeFile(exePath, 'stub');
    await writeFile(path.join(prebuildDir, 'runtime.node'), 'stub');

    expect(resolveCopilotRuntimeCliPath({
      packaged: true,
      resourcesPath: fakeResources,
      platform: 'win32',
      arch: 'arm64',
    })).toBe(exePath);
  });

  it('rejects unregistered sessions in FoundryCopilotRequestHandler and converts JSON to SSE', async () => {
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

    const sseStream = convertResponsesJsonToSseStream({
      id: 'resp_1',
      status: 'completed',
      output: [{
        id: 'fc_1',
        type: 'function_call',
        call_id: 'call_1',
        name: 'submit_probe',
        arguments: '{"followUp":null}',
      }],
    }, 'gpt-6.2-sol');
    const sseText = await new Response(sseStream).text();
    expect(sseText).toContain('event: response.created');
    expect(sseText).toContain('event: response.function_call_arguments.done');
    expect(sseText).toContain('event: response.completed');
  });
});

describe('CopilotSdkRuntime with real copilot-runtime', () => {
  it('executes setup tools, blocks private packet leaks, emits SessionEvent steps, and reuses conversationId', async () => {
    const userDataPath = await makeTempDir('ic-sdk-setup-');
    const reader: PublicReaderAdapter = {
      read: async ({ links }) => links.map(({ url }) => ({
        requestedUrl: url,
        url,
        title: 'Contoso Principal Engineer',
        locator: url,
        text: 'Contoso Principal Engineer owning distributed storage architecture and reliability.',
      })),
    };
    const runtime = new CopilotSdkRuntime({ userDataPath, reader });
    activeRuntimes.push(runtime);

    const requestBodies: Record<string, unknown>[] = [];
    const readUrlsByAdapter: string[] = [];
    let turnStep = 0;

    const trackedReader: PublicReaderAdapter = {
      read: async (req) => {
        for (const link of req.links) readUrlsByAdapter.push(link.url);
        return reader.read(req);
      },
    };

    const mockFetch: typeof globalThis.fetch = async (url, init) => {
      expect(String(url)).toBe('https://contoso.services.ai.azure.com/openai/v1/responses');
      expect(init?.redirect).toBe('error');
      const headers = new Headers(init?.headers);
      expect(headers.get('api-key')).toBe('secret-foundry-key');
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requestBodies.push(body);
      expect(body.store).toBe(false);
      expect(JSON.stringify(body.input)).not.toContain('ref=secret');

      // Web search sub-call uses tool_choice: 'required' and tools: [{ type: 'web_search' }]
      const tools = Array.isArray(body.tools) ? body.tools as Record<string, unknown>[] : [];
      if (tools.some((tool) => tool.type === 'web_search')) {
        return new Response(JSON.stringify({
          id: 'resp_ws',
          status: 'completed',
          output: [{
            type: 'web_search_call',
            action: { sources: [{ url: 'https://careers.contoso.com/jobs/principal-engineer' }] },
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      const toolNames = tools.map((tool) => String(tool.name ?? '')).sort();
      expect(toolNames).toEqual(['public_reader', 'read_packet', 'submit_setup_reply', 'web_search']);

      turnStep += 1;
      if (turnStep === 1) {
        // Call read_packet + leaked web_search (must be blocked)
        return new Response(JSON.stringify({
          id: 'resp_1',
          status: 'completed',
          output: [
            {
              id: 'fc_pkt',
              type: 'function_call',
              call_id: 'call_pkt',
              name: 'read_packet',
              arguments: JSON.stringify({ packetId: 'pkt-1' }),
            },
            {
              id: 'fc_leak',
              type: 'function_call',
              call_id: 'call_leak',
              name: 'web_search',
              arguments: JSON.stringify({
                query: 'built internalconsensus raft storage engine for contoso',
              }),
            },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      if (turnStep === 2) {
        // Verify leak was blocked in function_call_output, then run clean web_search + public_reader
        const serializedInput = JSON.stringify(body.input);
        expect(serializedInput).toContain('Query blocked because it contains verbatim text from a private packet.');
        return new Response(JSON.stringify({
          id: 'resp_2',
          status: 'completed',
          output: [
            {
              id: 'fc_ws',
              type: 'function_call',
              call_id: 'call_ws',
              name: 'web_search',
              arguments: JSON.stringify({ query: 'Contoso Principal Engineer system design interview' }),
            },
            {
              id: 'fc_pub',
              type: 'function_call',
              call_id: 'call_pub',
              name: 'public_reader',
              arguments: JSON.stringify({ urls: ['https://careers.contoso.com/jobs/principal-engineer'] }),
            },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      if (turnStep === 3) {
        // Invalid submit_setup_reply (plan with empty interviewType) -> self-correction stay-in-loop
        return new Response(JSON.stringify({
          id: 'resp_3',
          status: 'completed',
          output: [{
            id: 'fc_bad_sub',
            type: 'function_call',
            call_id: 'call_bad_sub',
            name: 'submit_setup_reply',
            arguments: JSON.stringify({
              kind: 'plan',
              message: 'Invalid plan missing interviewType.',
              choices: [],
              optional: false,
              role: 'Principal engineer',
              interviewType: '',
            }),
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      if (turnStep === 4) {
        // Valid question reply completes Turn 1 via terminal tool
        return new Response(JSON.stringify({
          id: 'resp_4',
          status: 'completed',
          output: [{
            id: 'fc_ok_sub',
            type: 'function_call',
            call_id: 'call_ok_sub',
            name: 'submit_setup_reply',
            arguments: JSON.stringify({
              kind: 'question',
              message: 'Which interview format should we practice?',
              choices: ['System design', 'Behavioral'],
              optional: false,
              role: '',
              interviewType: '',
            }),
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      // Turn 2 incremental continuation on same conversationId
      const turn2Input = JSON.stringify(body.input);
      expect(turn2Input).toContain('latestUserMessage');
      return new Response(JSON.stringify({
        id: 'resp_5',
        status: 'completed',
        output: [{
          id: 'fc_plan',
          type: 'function_call',
          call_id: 'call_plan',
          name: 'submit_setup_reply',
          arguments: JSON.stringify({
            kind: 'plan',
            message: 'Practice a system design interview for Contoso Principal Engineer.',
            choices: [],
            optional: false,
            role: 'Principal engineer',
            interviewType: 'System design interview',
          }),
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const recorder1 = createActivityRecorder({ kind: 'setup', requestId: 'req-1', turnIndex: 0 });
    const turn1 = await runtime.runSetupTurn({
      conversationId: 'conv-1',
      messages: [{ role: 'user', text: 'Contoso https://careers.contoso.com/jobs/principal-engineer?ref=secret' }],
      excerpts: [{
        id: 'pkt-1',
        name: 'resume.pdf',
        text: 'Built internalconsensus raft storage engine for Contoso cloud infrastructure.',
      }],
      endpoint: 'https://contoso.services.ai.azure.com',
      deployment: 'gpt-6.2-sol',
      apiKey: 'secret-foundry-key',
      activities: recorder1,
      reader: trackedReader,
      fetch: mockFetch,
    });

    expect(readUrlsByAdapter).toEqual(['https://careers.contoso.com/jobs/principal-engineer?ref=secret']);

    expect(turn1.reply.kind).toBe('question');
    expect(turn1.sources).toEqual({
      readUrls: ['careers.contoso.com/jobs/principal-engineer'],
      unreadableUrls: [],
      packetNames: ['resume.pdf'],
    });
    const stepNames = recorder1.snapshot().map((step) => `${step.name}:${step.status}`);
    expect(stepNames).toContain('setup-planner:completed');
    expect(stepNames).toContain('read-packet:completed');
    expect(stepNames).toContain('web-search:failed');
    expect(stepNames).toContain('web-search:completed');
    expect(stepNames).toContain('public-reader:completed');

    const recorder2 = createActivityRecorder({ kind: 'setup', requestId: 'req-2', turnIndex: 1 });
    const turn2 = await runtime.runSetupTurn({
      conversationId: 'conv-1',
      messages: [
        { role: 'user', text: 'Contoso https://careers.contoso.com/jobs/principal-engineer?ref=secret' },
        { role: 'assistant', text: turn1.reply.message },
        { role: 'user', text: 'System design' },
      ],
      excerpts: [{
        id: 'pkt-1',
        name: 'resume.pdf',
        text: 'Built internalconsensus raft storage engine for Contoso cloud infrastructure.',
      }],
      endpoint: 'https://contoso.services.ai.azure.com',
      deployment: 'gpt-6.2-sol',
      apiKey: 'secret-foundry-key',
      activities: recorder2,
      fetch: mockFetch,
    });

    expect(turn2.reply).toMatchObject({
      kind: 'plan',
      role: 'Principal engineer',
      interviewType: 'System design interview',
    });
    expect(requestBodies.length).toBeGreaterThanOrEqual(5);
    await runtime.clearSetupConversations();
  }, 30_000);

  it('drives AgentRuntime prepare, probe, observe, askCoach, and review end-to-end via Copilot SDK', async () => {
    const tempRoot = await makeTempDir('ic-sdk-agent-');
    const assetStore = new AgentAssetStore(
      path.resolve(process.cwd(), 'agent-assets'),
      path.join(tempRoot, 'local-assets'),
    );
    await assetStore.initialize();

    const reader: PublicReaderAdapter = {
      read: async ({ links }) => links.map(({ url }) => ({
        requestedUrl: url,
        url,
        title: 'Contoso Engineering',
        locator: url,
        text: 'Engineers design resilient distributed services and communicate clear trade-offs.',
      })),
    };
    const sdkRuntime = new CopilotSdkRuntime({
      userDataPath: path.join(tempRoot, 'userData'),
      reader,
    });
    activeRuntimes.push(sdkRuntime);

    let researchRound = 0;
    const mockFetch: typeof globalThis.fetch = async (_url, init) => {
      try {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const tools = (Array.isArray(body.tools) ? body.tools : []) as { name?: string }[];
      const toolNames = tools.map((t) => t.name);

      if (toolNames.includes('submit_role_brief')) {
        researchRound += 1;
        if (researchRound === 1) {
          return new Response(JSON.stringify({
            id: 'resp_res_1',
            status: 'completed',
            output: [
              {
                id: 'fc_rp',
                type: 'function_call',
                call_id: 'call_rp',
                name: 'read_packet',
                arguments: JSON.stringify({ packetId: 'cand-1' }),
              },
              {
                id: 'fc_pr',
                type: 'function_call',
                call_id: 'call_pr',
                name: 'public_reader',
                arguments: JSON.stringify({ urls: ['https://contoso.com/careers/eng'] }),
              },
            ],
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify({
          id: 'resp_res_2',
          status: 'completed',
          output: [{
            id: 'fc_srb',
            type: 'function_call',
            call_id: 'call_srb',
            name: 'submit_role_brief',
            arguments: JSON.stringify({
              roleScope: 'Principal distributed systems engineer',
              seniority: 'Principal',
              competencies: [{
                id: 'comp-arch',
                name: 'Distributed architecture',
                claimIds: ['emp-1', 'sup-1'],
              }],
              employerClaims: [{
                id: 'emp-1',
                text: 'Designs resilient distributed services.',
                sourceId: 'public-1',
                quote: 'design resilient distributed services',
              }],
              frameworkClaims: [],
              suppliedClaims: [{
                id: 'sup-1',
                text: 'Migrated multi-region storage.',
                sourceId: 'cand-1',
                quote: 'Migrated multi-region storage cluster',
              }],
              generalSuggestions: [],
              gaps: [],
              sourceStatus: 'grounded',
            }),
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      if (toolNames.includes('submit_question_plan')) {
        return new Response(JSON.stringify({
          id: 'resp_prep',
          status: 'completed',
          output: [{
            id: 'fc_sqp',
            type: 'function_call',
            call_id: 'call_sqp',
            name: 'submit_question_plan',
            arguments: JSON.stringify({
              questions: [{
                id: 'q-arch-1',
                text: 'Tell me about a multi-region storage trade-off you led.',
                competency: 'Distributed architecture',
                difficulty: 'advanced',
                claimIds: ['emp-1', 'sup-1'],
                generic: false,
                followUpIntent: 'Probe measurable outcome.',
                anchors: [
                  {
                    id: 'anc-decision',
                    label: 'Architecture decision',
                    coveredWhen: 'Explains the chosen design.',
                    partialWhen: 'Names the design without explaining why.',
                  },
                  {
                    id: 'anc-impact',
                    label: 'Measured impact',
                    coveredWhen: 'Shares concrete reliability outcome.',
                    partialWhen: 'Mentions outcome qualitatively without numbers.',
                  },
                ],
              }],
            }),
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      if (toolNames.includes('submit_probe')) {
        return new Response(JSON.stringify({
          id: 'resp_probe',
          status: 'completed',
          output: [{
            id: 'fc_probe',
            type: 'function_call',
            call_id: 'call_probe',
            name: 'submit_probe',
            arguments: JSON.stringify({
              followUp: {
                anchorId: 'anc-impact',
                text: 'How did you measure reliability after the rollout?',
              },
            }),
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      if (toolNames.includes('submit_observations')) {
        return new Response(JSON.stringify({
          id: 'resp_obs',
          status: 'completed',
          output: [{
            id: 'fc_obs',
            type: 'function_call',
            call_id: 'call_obs',
            name: 'submit_observations',
            arguments: JSON.stringify({
              observations: [
                {
                  anchorId: 'anc-decision',
                  rating: 'covered',
                  quote: 'chose quorum replication across three zones',
                  reason: 'Stated quorum replication choice.',
                },
                {
                  anchorId: 'anc-impact',
                  rating: 'missing',
                  quote: null,
                  reason: 'Did not state metrics.',
                },
              ],
              feedback: {
                strength: 'Clear explanation of quorum replication.',
                improvement: 'Add measurable reliability metrics.',
              },
            }),
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      if (toolNames.includes('submit_coach_reply')) {
        return new Response(JSON.stringify({
          id: 'resp_aside',
          status: 'completed',
          output: [{
            id: 'fc_aside',
            type: 'function_call',
            call_id: 'call_aside',
            name: 'submit_coach_reply',
            arguments: JSON.stringify({
              text: 'Name the design trade-off first, then quantify the reliability result.',
            }),
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      if (toolNames.includes('submit_review')) {
        const inputItems = Array.isArray(body.input) ? (body.input as Array<Record<string, unknown>>) : [];
        let obsIds: string[] = [];
        for (const item of inputItems) {
          if (item.role !== 'user') continue;
          const rawText = typeof item.content === 'string'
            ? item.content
            : Array.isArray(item.content)
              ? item.content.map((part) => (part && typeof part === 'object' ? String((part as Record<string, unknown>).text ?? '') : '')).join('\n')
              : '';
          try {
            const parsedPrompt = JSON.parse(rawText) as { observations?: Array<{ id?: string }> };
            if (Array.isArray(parsedPrompt.observations)) {
              obsIds = parsedPrompt.observations.map((obs) => String(obs.id ?? '')).filter(Boolean);
            }
          } catch {
            // Keep scanning user messages until the JSON payload is found.
          }
        }
        const firstId = obsIds[0] ?? 'turn-1:anc-decision';
        const secondId = obsIds[1] ?? firstId;
        return new Response(JSON.stringify({
          id: 'resp_rev',
          status: 'completed',
          output: [{
            id: 'fc_rev',
            type: 'function_call',
            call_id: 'call_rev',
            name: 'submit_review',
            arguments: JSON.stringify({
              keep: [{ text: 'Explained quorum replication clearly.', observationIds: [firstId] }],
              change: [{ text: 'Add concrete latency or availability metrics.', observationIds: [secondId] }],
              exercise: [{ text: 'Restate the outcome in one sentence with numbers.', observationIds: [secondId] }],
            }),
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      throw new Error(`Unexpected tools: ${JSON.stringify(tools)}`);
      } catch (err) {
        console.error('AGENT MOCK FETCH ERROR:', err);
        throw err;
      }
    };

    const agentRuntime = new AgentRuntime(assetStore, (_req, activities) => ({
      adapters: sdkRuntime.createAgentAdapters({
        endpoint: 'https://contoso.services.ai.azure.com',
        deployment: 'gpt-6.2-sol',
        apiKey: 'secret-key',
        reader,
        activities,
        fetch: mockFetch,
      }),
      backend: 'foundry',
    }), 'foundry');

    const prepActivities = createActivityRecorder({ kind: 'prepare', interviewId: 'iv-1' });
    const prepared = await agentRuntime.prepare({
      interviewId: 'iv-1',
      publicContext: { company: 'Contoso', role: 'Principal engineer' },
      approvedDomains: ['contoso.com'],
      interviewType: 'System design interview',
      brief: 'Contoso Principal Engineer',
      questionCount: 1,
      publicLinks: [{ url: 'https://contoso.com/careers/eng' }],
      privateExcerpts: [{
        id: 'cand-1',
        label: 'resume.md',
        locator: 'resume.md',
        text: 'Migrated multi-region storage cluster with zero data loss.',
      }],
      providerSettings: {
        responsesEndpoint: 'https://contoso.services.ai.azure.com',
        responsesDeployment: 'gpt-6.2-sol',
        decisionEndpoint: '',
        decisionDeployment: 'Phi-4-mini-instruct',
        decisionCoverageEnabled: false,
        speechEndpoint: '',
        speechRegion: '',
        speechLocale: 'en-US',
        speechVoice: 'en-US-Harper:MAI-Voice-2.1',
        speechCoachVoice: 'en-US-Sage:MAI-Voice-2.1',
      },
    }, prepActivities);

    expect(prepared.backend).toBe('foundry');
    expect(prepared.sourceStatus).toBe('grounded');
    expect(prepared.sourceCount).toBe(2);
    expect(prepared.questions).toHaveLength(1);
    const prepStepNames = prepActivities.snapshot().map((s) => `${s.name}:${s.status}`);
    expect(prepStepNames).toEqual([
      'interviewer/research:completed',
      'read-packet:completed',
      'public-reader:completed',
      'interviewer/prepare:completed',
    ]);

    const question = prepared.questions[0];
    const aside = await agentRuntime.askCoach({
      interviewId: 'iv-1',
      requestId: 'aside-1',
      bundleRevision: prepared.bundleRevision,
      evidenceRevision: prepared.evidenceRevision,
      rubricVersion: prepared.rubricVersion,
      question: { id: question.id, text: question.text },
      rubric: question.anchors,
      message: 'How should I structure this answer?',
    });
    expect(aside.text).toContain('quantify the reliability result');

    const turnActivities = createActivityRecorder({ kind: 'turn', interviewId: 'iv-1', turnId: 'turn-1' });
    const probe = await agentRuntime.submitTurn({
      interviewId: 'iv-1',
      turnId: 'turn-1',
      bundleRevision: prepared.bundleRevision,
      evidenceRevision: prepared.evidenceRevision,
      rubricVersion: prepared.rubricVersion,
      question: { id: question.id, text: question.text },
      rubric: question.anchors,
      committedAnswer: {
        version: 'ans-1',
        text: 'I chose quorum replication across three zones to prevent split-brain.',
      },
    }, turnActivities);
    expect(probe.status).toBe('completed');
    expect(probe.followUp?.anchorId).toBe('anc-impact');

    const reviewed = await agentRuntime.review({
      interviewId: 'iv-1',
      bundleRevision: prepared.bundleRevision,
      evidenceRevision: prepared.evidenceRevision,
      rubricVersion: prepared.rubricVersion,
    });
    expect(reviewed?.observations).toHaveLength(2);
    expect(reviewed?.review.keep[0]?.text).toContain('quorum replication');

    agentRuntime.closeInterview('iv-1');
  }, 30_000);

  it('unregisters sessionId when createSession rejects and clears sessions on close', async () => {
    const userDataPath = await makeTempDir('ic-sdk-cleanup-');
    const reader: PublicReaderAdapter = {
      read: async () => [],
    };
    const runtime = new CopilotSdkRuntime({ userDataPath, reader });
    activeRuntimes.push(runtime);

    await runtime.warmup();
    const internal = runtime as unknown as {
      requestHandler: FoundryCopilotRequestHandler;
      client: { createSession: (config: { sessionId: string }) => Promise<unknown> };
    };

    const rejectedSessionIds: string[] = [];
    const spy = vi.spyOn(internal.client, 'createSession').mockImplementation(async (config) => {
      rejectedSessionIds.push(config.sessionId);
      expect(internal.requestHandler.getSession(config.sessionId)).toBeDefined();
      throw new Error('Simulated createSession failure');
    });

    await expect(runtime.runSetupTurn({
      conversationId: 'conv-create-fail',
      messages: [{ role: 'user', text: 'Practice Contoso system design' }],
      endpoint: 'https://contoso.services.ai.azure.com',
      deployment: 'gpt-6.2-sol',
      apiKey: 'secret-foundry-key',
    })).rejects.toThrow('Simulated createSession failure');

    await expect(runtime.runSetupTurn({
      messages: [{ role: 'user', text: 'Practice stateless setup turn' }],
      endpoint: 'https://contoso.services.ai.azure.com',
      deployment: 'gpt-6.2-sol',
      apiKey: 'secret-foundry-key',
    })).rejects.toThrow('Simulated createSession failure');

    expect(rejectedSessionIds).toHaveLength(2);
    for (const id of rejectedSessionIds) {
      expect(id).toMatch(/^setup-/);
      expect(internal.requestHandler.getSession(id)).toBeUndefined();
    }
    spy.mockRestore();

    internal.requestHandler.registerSession('lingering-session', {
      endpoint: 'https://contoso.services.ai.azure.com',
      deployment: 'gpt-6.2-sol',
      apiKey: 'secret-foundry-key',
      minOutputTokens: 1024,
      deadlineMs: 5_000,
    });
    expect(internal.requestHandler.getSession('lingering-session')).toBeDefined();

    let resolvePendingCreate!: (value: unknown) => void;
    let inFlightSessionId = '';
    const disconnectSpy = vi.fn(async () => {});
    vi.spyOn(internal.client, 'createSession').mockImplementationOnce((config) => {
      inFlightSessionId = config.sessionId;
      return new Promise((resolve) => {
        resolvePendingCreate = resolve;
      });
    });

    const inFlightTurn = runtime.runSetupTurn({
      conversationId: 'conv-close-race',
      messages: [{ role: 'user', text: 'Concurrent close check' }],
      endpoint: 'https://contoso.services.ai.azure.com',
      deployment: 'gpt-6.2-sol',
      apiKey: 'secret-foundry-key',
    });

    while (!inFlightSessionId) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(internal.requestHandler.getSession(inFlightSessionId)).toBeDefined();

    await runtime.close();
    expect(internal.requestHandler.getSession('lingering-session')).toBeUndefined();

    resolvePendingCreate({ disconnect: disconnectSpy });
    await expect(inFlightTurn).rejects.toThrow('Copilot runtime is closed.');
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(internal.requestHandler.getSession(inFlightSessionId)).toBeUndefined();
  }, 30_000);
});
