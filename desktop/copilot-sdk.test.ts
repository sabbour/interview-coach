import { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type {
  CopilotSession,
  PermissionRequest,
  PermissionRequestResult,
  SessionConfig,
  SessionEvent,
} from '@github/copilot-sdk';
import { createActivityRecorder, runDeciderActivity } from './activity';
import { createDecisionCoverageCache } from './decision-coverage';
import {
  FoundryCopilotRequestHandler,
  CopilotSdkRuntime,
  attachActivityBridge,
  containsPrivatePacketChunk,
  convertResponsesJsonToSseStream,
  limitResearchSources,
  parseReasoningSummary,
  resolveCopilotRuntimeCliPath,
  sanitizeUrlForPrompt,
} from './copilot-sdk';

describe('Copilot SDK helpers and transport invariants', () => {
  it('blocks verbatim private packet chunks while allowing public search terms', () => {
    const privateTexts = [
      'Led migration of distributed billing ledger across fourteen global regions with zero downtime.',
    ];
    expect(containsPrivatePacketChunk('Contoso Senior Engineer system design interview', privateTexts, 4)).toBe(false);
    expect(containsPrivatePacketChunk('distributed billing ledger across', privateTexts, 4)).toBe(true);
  });

  it('keeps functional URL queries and clips public evidence to the shared budget', () => {
    expect(sanitizeUrlForPrompt('https://user:pass@example.com/role?view=public#summary'))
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

    expect(retained.map(({ text }) => text.length)).toEqual([12_000, 11_995]);
    expect(retained.reduce((total, source) => total + source.text.length, 0) + 5).toBe(24_000);
    for (const source of retained) {
      expect(source.contentHash).toBe(createHash('sha256').update(source.text).digest('hex'));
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
        messages: [{ role: 'user', text: 'Help me set up practice.' }],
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

  it('records each skill once, retains tool arguments, and excludes submit validators', () => {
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
      { category: 'tool', name: 'web-fetch', meta: { toolName: 'web_fetch', url: 'https://example.com' } },
    ]);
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
      buildByokSessionConfig: (params: never) => { onPermissionRequest?: (
        request: PermissionRequest,
        invocation: { sessionId: string },
      ) => Promise<PermissionRequestResult>; skillDirectories?: string[]; reasoningSummary?: string;
      streaming?: boolean; availableTools?: { toArray: () => string[] };
    };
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
    expect(config.reasoningSummary).toBe('detailed');
    expect(config.streaming).toBe(true);
    expect(config.skillDirectories).toEqual([
      path.join(assetRoot, 'skills'),
      path.join(assetRoot, 'finishing-skills'),
    ]);
    expect(config.availableTools!.toArray().some((name) => name.includes('web_search'))).toBe(false);
    expect(config.availableTools!.toArray()).not.toContain('builtin:decider');
    expect(config.availableTools!.toArray()).not.toContain('custom:decider');
    const decide = config.onPermissionRequest!;
    const invocation = { sessionId: 'permission-test' };
    const result = async (request: PermissionRequest) => decide(request, invocation);

    expect(await result({ kind: 'custom-tool', toolName: 'skill', toolDescription: 'Load skill' }))
      .toEqual({ kind: 'approve-once' });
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
    })).toEqual({ kind: 'approve-once' });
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

  it('removes materialized packet files when an operation fails to create its session', async () => {
    const userDataPath = path.join(process.cwd(), 'runtime-test-data');
    const runtime = new CopilotSdkRuntime({ userDataPath });
    const internals = runtime as unknown as {
      ensureClient: () => Promise<unknown>;
      materializePackets: (sessionId: string, packets: readonly never[]) => Promise<string>;
      runStructuredOperation: (input: never, options: never) => Promise<unknown>;
    };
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
      } as never)).rejects.toThrow('Session creation failed.');
      expect(directories).toHaveLength(1);
      await expect(fs.access(directories[0])).rejects.toThrow();
      expect(client.deleteSession).toHaveBeenCalledTimes(1);
      expect(sessionConfig?.tools?.some(({ name }) => name === 'decider')).toBe(false);
      expect(JSON.stringify(sessionConfig?.systemMessage)).not.toContain('Call `decider`');
    } finally {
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
        confidence: 0.9,
        coveredProbability: 0.9,
      }],
    };
    const classify = vi.spyOn(cache, 'classify').mockResolvedValue(summary);
    let sessionConfig: SessionConfig | undefined;
    let toolResult: unknown;
    const client = {
      createSession: vi.fn(async (config: SessionConfig) => {
        sessionConfig = config;
        const tool = config.tools?.find(({ name }) => name === 'decider');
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

      const tool = sessionConfig?.tools?.find(({ name }) => name === 'decider');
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
      const availableTools = Array.isArray(sessionConfig?.availableTools)
        ? sessionConfig.availableTools
        : sessionConfig?.availableTools?.toArray();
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
    let sessionConfig: { skillDirectories?: string[] } | undefined;
    const client = {
      createSession: vi.fn(async (config: { skillDirectories?: string[] }) => {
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
      expect(sessionConfig?.skillDirectories).toEqual([
        path.join(snapshotRoot, 'skills'),
        path.join(snapshotRoot, 'finishing-skills'),
      ]);
      expect(sessionConfig?.skillDirectories).not.toContain(path.join(assetRoot, 'skills'));
    } finally {
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it('resolves unpacked runtime paths only for packaged builds', () => {
    expect(resolveCopilotRuntimeCliPath({ packaged: false })).toBeUndefined();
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
});
