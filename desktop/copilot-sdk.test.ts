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
    expect(parseReasoningSummary(' \n\t  ')).toEqual([]);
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
      materializeCount += 1;
      if (materializeCount === 2) throw new Error('Packet refresh failed.');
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
        'When `availablePackets` is nonempty, use `view` to read every listed path before calling `submit_setup_reply`.',
      );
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
      expect(client.deleteSession).toHaveBeenCalledTimes(1);
      expect(internals.setupSessions.has('setup-conversation')).toBe(false);
      await expect(fs.access(packetDirectory)).rejects.toThrow();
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
      buildByokSessionConfig: (params: never) => { onPermissionRequest?: (
        request: PermissionRequest,
        invocation: { sessionId: string },
      ) => Promise<PermissionRequestResult>; skillDirectories?: string[]; additionalDirectories?: string[];
      enableSkills?: boolean; enableConfigDiscovery?: boolean; skipCustomInstructions?: boolean;
      memory?: { enabled: boolean }; reasoningSummary?: string;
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
    expect(config.additionalDirectories).toEqual([
      packetDirectory,
      path.join(assetRoot, 'skills'),
      path.join(assetRoot, 'finishing-skills'),
    ]);
    expect(new Set(config.additionalDirectories!).size).toBe(config.additionalDirectories!.length);
    expect(config.enableSkills).toBe(true);
    expect(config.enableConfigDiscovery).toBe(false);
    expect(config.skipCustomInstructions).toBe(true);
    expect(config.memory).toEqual({ enabled: false });
    expect(config.availableTools!.toArray().some((name) => name.includes('web_search'))).toBe(false);
    expect(config.availableTools!.toArray()).not.toContain('builtin:decider');
    expect(config.availableTools!.toArray()).not.toContain('custom:decider');
    const duplicateDirectoryConfig = (runtime as unknown as {
      buildByokSessionConfig: (params: never) => { additionalDirectories?: string[] };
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
    expect(duplicateDirectoryConfig.additionalDirectories).toEqual([
      path.join(assetRoot, 'skills'),
      path.join(assetRoot, 'finishing-skills'),
    ]);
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
