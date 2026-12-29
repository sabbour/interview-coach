import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { assertSetupResearchUpdate, assertSetupResult, assertSetupRequest } from './setup-chat';
import {
  assertClipboardText,
  assertAgentStatusReply,
  assertAgentStatusRequest,
  assertActivityStep,
  assertCancelPrefetchReply,
  assertCancelPrefetchRequest,
  assertCloseReply,
  assertCloseRequest,
  assertClearSetupReply,
  assertClearSetupRequest,
  assertConnectionKeyRequest,
  assertConnectionKeyResult,
  assertConnectionKeySaveRequest,
  assertConnectionKeyStatusReply,
  assertConnectionTestReply,
  assertConnectionTestRequest,
  assertCoverageReply,
  assertCoachFeedbackReply,
  assertCoachAskReply,
  assertCoachAskRequest,
  assertDiagnosticLogOpenReply,
  assertDiagnosticLogStatusReply,
  assertFoundryLocalModelStatusReply,
  assertFoundryLocalTestReply,
  assertPacketExtractReply,
  assertPacketExtractRequest,
  assertPrepareReply,
  assertPrepareRequest,
  assertPrefetchReply,
  assertPrefetchRequest,
  assertProviderSettings,
  assertReviewReply,
  assertReviewRequest,
  assertResearchBrowserBoundsRequest,
  assertResearchBrowserCloseRequest,
  assertResearchBrowserReply,
  assertResearchBrowserStatus,
  assertSkipQuestionRequest,
  assertSpeechStatusReply,
  assertSpeechStatusRequest,
  assertSpeechCaptureClientMessage,
  assertSpeechCaptureEvent,
  assertSpeechCaptureOpenRequest,
  assertSpeechCaptureStatusReply,
  assertSpeechConnectionTestRequest,
  assertSpeechSynthesizeReply,
  assertSpeechSynthesizeRequest,
  assertSubmitTurnReply,
  assertSubmitTurnRequest,
  assertWindowRequest,
  assertWindowStateReply,
  type InterviewCoachAPI,
  type SpeechCaptureEvent,
  type SpeechCaptureFinished,
  type SpeechCaptureSession,
} from './contracts';

const api: InterviewCoachAPI = {
  clipboard: {
    writeText: async (text) => {
      assertClipboardText(text);
      if (await ipcRenderer.invoke('clipboard.writeText', text) !== true) {
        throw new TypeError('Invalid clipboard response.');
      }
    },
  },
  diagnostics: {
    status: async () => {
      assertWindowRequest(undefined);
      const reply: unknown = await ipcRenderer.invoke('diagnostics.status');
      assertDiagnosticLogStatusReply(reply);
      return reply;
    },
    openLogsFolder: async () => {
      assertWindowRequest(undefined);
      const reply: unknown = await ipcRenderer.invoke('diagnostics.openLogsFolder');
      assertDiagnosticLogOpenReply(reply);
      return reply;
    },
  },
  ...(process.platform === 'win32' ? {
    desktopWindow: {
      minimize: async () => {
        assertWindowRequest(undefined);
        const reply: unknown = await ipcRenderer.invoke('window.minimize');
        assertWindowStateReply(reply);
        return reply;
      },
      toggleMaximize: async () => {
        assertWindowRequest(undefined);
        const reply: unknown = await ipcRenderer.invoke('window.toggleMaximize');
        assertWindowStateReply(reply);
        return reply;
      },
      close: async () => {
        assertWindowRequest(undefined);
        const reply: unknown = await ipcRenderer.invoke('window.close');
        assertWindowStateReply(reply);
        return reply;
      },
      state: async () => {
        assertWindowRequest(undefined);
        const reply: unknown = await ipcRenderer.invoke('window.state');
        assertWindowStateReply(reply);
        return reply;
      },
      onStateChange: (listener) => {
        const handler = (_event: IpcRendererEvent, state: unknown) => {
          assertWindowStateReply(state);
          listener(state);
        };
        ipcRenderer.on('window.stateChanged', handler);
        return () => ipcRenderer.removeListener('window.stateChanged', handler);
      },
    },
  } : {}),
  agent: {
    onActivity: (listener) => {
      const handler = (_event: IpcRendererEvent, step: unknown) => {
        try {
          assertActivityStep(step);
        } catch {
          // An invalid display step is dropped so that it cannot break the interview.
          return;
        }
        listener(step);
      };
      ipcRenderer.on('agent.activity', handler);
      return () => ipcRenderer.removeListener('agent.activity', handler);
    },
    status: async () => {
      assertAgentStatusRequest(undefined);
      const reply: unknown = await ipcRenderer.invoke('agent.status');
      assertAgentStatusReply(reply);
      return reply;
    },
    restoreDefaults: async () => {
      assertAgentStatusRequest(undefined);
      const reply: unknown = await ipcRenderer.invoke('agent.restoreDefaults');
      assertAgentStatusReply(reply);
      return reply;
    },
  },
  researchBrowser: {
    setSetupActive: async (active) => {
      if (typeof active !== 'boolean') throw new TypeError('Invalid Setup state.');
      await ipcRenderer.invoke('researchBrowser.setupActive', active);
    },
    setBounds: async (request) => {
      assertResearchBrowserBoundsRequest(request);
      const reply: unknown = await ipcRenderer.invoke('researchBrowser.bounds', request);
      assertResearchBrowserReply(reply);
      if (!('active' in (reply as object))) throw new TypeError('Invalid research browser bounds response.');
      return reply as { active: true };
    },
    close: async (request) => {
      assertResearchBrowserCloseRequest(request);
      const reply: unknown = await ipcRenderer.invoke('researchBrowser.close', request);
      assertResearchBrowserReply(reply);
      if (!('closed' in (reply as object))) throw new TypeError('Invalid research browser close response.');
      return reply as { closed: true };
    },
    onStatus: (listener) => {
      const handler = (_event: IpcRendererEvent, status: unknown) => {
        try {
          assertResearchBrowserStatus(status);
        } catch {
          return;
        }
        listener(status);
      };
      ipcRenderer.on('researchBrowser.status', handler);
      return () => ipcRenderer.removeListener('researchBrowser.status', handler);
    },
  },
  interview: {
    setup: async (request) => {
      assertSetupRequest(request);
      const reply: unknown = await ipcRenderer.invoke('interview.setup', request);
      assertSetupResult(reply);
      return reply;
    },
    onSetupResearch: (listener) => {
      const handler = (_event: IpcRendererEvent, update: unknown) => {
        try {
          assertSetupResearchUpdate(update);
        } catch {
          return;
        }
        listener(update);
      };
      ipcRenderer.on('setup.research', handler);
      return () => ipcRenderer.removeListener('setup.research', handler);
    },
    clearSetup: async (request) => {
      assertClearSetupRequest(request);
      const reply: unknown = await ipcRenderer.invoke('interview:clear-setup', request);
      assertClearSetupReply(reply);
      return reply;
    },
    extractPacket: async (request) => {
      if (!(request?.bytes instanceof Uint8Array)) {
        throw new TypeError('Invalid interview packet request.');
      }
      const normalized = { name: request.name, bytes: request.bytes.slice() };
      assertPacketExtractRequest(normalized);
      const reply: unknown = await ipcRenderer.invoke('interview.extractPacket', normalized);
      assertPacketExtractReply(reply);
      return reply;
    },
    prepare: async (request) => {
      assertPrepareRequest(request);
      const reply: unknown = await ipcRenderer.invoke('interview.prepare', request);
      assertPrepareReply(reply, request);
      return reply;
    },
    prefetch: async (request) => {
      assertPrefetchRequest(request);
      const reply: unknown = await ipcRenderer.invoke('interview.prefetch', request);
      assertPrefetchReply(reply, request);
      return reply;
    },
    cancelPrefetch: async (request) => {
      assertCancelPrefetchRequest(request);
      const reply: unknown = await ipcRenderer.invoke('interview.cancelPrefetch', request);
      assertCancelPrefetchReply(reply, request);
      return reply;
    },
    skipQuestion: async (request) => {
      assertSkipQuestionRequest(request);
      if (await ipcRenderer.invoke('interview.skipQuestion', request) !== true) {
        throw new TypeError('Invalid skip question response.');
      }
    },
    submitTurn: async (request) => {
      assertSubmitTurnRequest(request);
      const reply: unknown = await ipcRenderer.invoke('interview.submitTurn', request);
      assertSubmitTurnReply(reply, request);
      return reply;
    },
    coverage: async (request) => {
      assertSubmitTurnRequest(request);
      const reply: unknown = await ipcRenderer.invoke('interview.coverage', request);
      assertCoverageReply(reply, request);
      return reply;
    },
    coachFeedback: async (request) => {
      assertSubmitTurnRequest(request);
      const reply: unknown = await ipcRenderer.invoke('interview.coachFeedback', request);
      assertCoachFeedbackReply(reply, request);
      return reply;
    },
    askCoach: async (request) => {
      assertCoachAskRequest(request);
      const reply: unknown = await ipcRenderer.invoke('interview.askCoach', request);
      assertCoachAskReply(reply, request);
      return reply;
    },
    review: async (request) => {
      assertReviewRequest(request);
      const reply: unknown = await ipcRenderer.invoke('interview.review', request);
      assertReviewReply(reply, request);
      return reply;
    },
    close: async (request) => {
      assertCloseRequest(request);
      const reply: unknown = await ipcRenderer.invoke('interview.close', request);
      assertCloseReply(reply);
      return reply;
    },
  },
  speech: {
    status: async (request) => {
      assertSpeechStatusRequest(request);
      const reply: unknown = await ipcRenderer.invoke('speech.status', request);
      assertSpeechStatusReply(reply);
      return reply;
    },
    synthesize: async (request) => {
      assertSpeechSynthesizeRequest(request);
      const reply: unknown = await ipcRenderer.invoke('speech.synthesize', request);
      assertSpeechSynthesizeReply(reply);
      return reply;
    },
    captureStatus: async () => {
      const reply: unknown = await ipcRenderer.invoke('speech.captureStatus');
      assertSpeechCaptureStatusReply(reply);
      return reply;
    },
    openCapture: async () => {
      assertSpeechCaptureOpenRequest(undefined);
      const channel = new MessageChannel();
      const port = channel.port2;
      const listeners = new Set<(event: SpeechCaptureEvent) => void>();
      let resolveReady!: () => void;
      let rejectReady!: (error: Error) => void;
      let resolveOperation: ((result: SpeechCaptureFinished) => void) | null = null;
      let rejectOperation: ((error: Error) => void) | null = null;
      let finished: SpeechCaptureFinished | null = null;
      let failed = false;
      let settled = false;
      let lastPushedSequence = -1;
      const ready = new Promise<void>((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
      });

      const close = () => {
        if (settled) return;
        settled = true;
        port.close();
      };
      const fail = (error: Error) => {
        if (failed || finished) return;
        failed = true;
        rejectReady(error);
        rejectOperation?.(error);
        for (const listener of listeners) {
          try { listener({ type: 'error', code: 'unavailable' }); } catch { /* Capture listeners are isolated. */ }
        }
        close();
      };
      port.onmessage = ({ data }: MessageEvent<unknown>) => {
        try {
          assertSpeechCaptureEvent(data);
        } catch {
          fail(new Error('Speech capture returned an invalid response.'));
          return;
        }
        for (const listener of listeners) {
          try { listener(data); } catch { /* Capture listeners are isolated. */ }
        }
        if (data.type === 'ready') resolveReady();
        if (data.type === 'error') {
          failed = true;
          const error = new Error(`Speech capture stopped (${data.code}). Typed input is still available.`);
          rejectReady(error);
          rejectOperation?.(error);
          close();
          return;
        }
        if (data.type === 'finished') {
          const { status, text, segments, input } = data;
          finished = { status, text, segments, input };
          resolveOperation?.(finished);
          close();
        }
      };
      port.start();
      try {
        ipcRenderer.postMessage('speech.capture', undefined, [channel.port1]);
      } catch {
        close();
        throw new Error('Speech capture could not start.');
      }
      await ready;

      const send = (message: unknown) => {
        if (failed || finished) throw new Error('Speech capture is no longer active.');
        assertSpeechCaptureClientMessage(message);
        port.postMessage(message);
      };
      const runOperation = (message: { type: 'finish'; lastSequence: number } | { type: 'cancel' }) => {
        if (finished) return Promise.resolve(finished);
        if (failed) return Promise.reject(new Error('Speech capture stopped.'));
        if (resolveOperation) return new Promise<SpeechCaptureFinished>((resolve, reject) => {
          const previousResolve = resolveOperation!;
          const previousReject = rejectOperation;
          resolveOperation = (result) => { previousResolve(result); resolve(result); };
          rejectOperation = (error) => { previousReject?.(error); reject(error); };
        });
        return new Promise<SpeechCaptureFinished>((resolve, reject) => {
          resolveOperation = resolve;
          rejectOperation = reject;
          try { send(message); } catch (error) { reject(error as Error); }
        });
      };

      const session: SpeechCaptureSession = {
        onEvent: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        pushFrame: (sequence, pcm) => {
          if (!(pcm instanceof Uint8Array)) throw new TypeError('Invalid PCM frame.');
          const copy = pcm.slice();
          const message = { type: 'frame' as const, sequence, pcm: copy.buffer };
          send(message);
          lastPushedSequence = sequence;
        },
        finish: () => runOperation({ type: 'finish', lastSequence: lastPushedSequence }),
        cancel: () => runOperation({ type: 'cancel' }),
      };
      return session;
    },
  },
  foundryLocal: {
    status: async () => {
      const reply: unknown = await ipcRenderer.invoke('foundryLocal.status');
      assertFoundryLocalModelStatusReply(reply);
      return reply;
    },
    download: async () => {
      const reply: unknown = await ipcRenderer.invoke('foundryLocal.download');
      assertFoundryLocalModelStatusReply(reply);
      return reply;
    },
    cancelDownload: async () => {
      const reply: unknown = await ipcRenderer.invoke('foundryLocal.cancelDownload');
      assertFoundryLocalModelStatusReply(reply);
      return reply;
    },
    retry: async () => {
      const reply: unknown = await ipcRenderer.invoke('foundryLocal.retry');
      assertFoundryLocalModelStatusReply(reply);
      return reply;
    },
    testTranscription: async () => {
      const reply: unknown = await ipcRenderer.invoke('foundryLocal.testTranscription');
      assertFoundryLocalTestReply(reply);
      return reply;
    },
    chatModels: (kind) => ipcRenderer.invoke('foundryLocal.chatModels', kind) as Promise<
      import('./contracts').FoundryLocalChatStatusReply
    >,
    startChatModel: (modelAlias, kind) => ipcRenderer.invoke(
      'foundryLocal.startChatModel',
      modelAlias,
      kind,
    ) as Promise<import('./contracts').FoundryLocalChatStatusReply>,
    downloadChatModel: (modelId, kind) => ipcRenderer.invoke(
      'foundryLocal.downloadChatModel',
      modelId,
      kind,
    ) as Promise<import('./contracts').FoundryLocalChatStatusReply>,
    cancelChatModelDownload: () => ipcRenderer.invoke(
      'foundryLocal.cancelChatModelDownload',
    ) as Promise<import('./contracts').FoundryLocalChatStatusReply>,
    retryChatModelDownload: (modelId, kind) => ipcRenderer.invoke(
      'foundryLocal.retryChatModelDownload',
      modelId,
      kind,
    ) as Promise<import('./contracts').FoundryLocalChatStatusReply>,
    testDecisionModel: async (modelId) => {
      const reply: unknown = await ipcRenderer.invoke('foundryLocal.testDecisionModel', modelId);
      assertConnectionTestReply(reply);
      return reply;
    },
  },
  connections: {
    defaults: async () => {
      const reply: unknown = await ipcRenderer.invoke('connections.defaults');
      assertProviderSettings(reply);
      return reply;
    },
    keyStatus: async (request) => {
      assertConnectionKeyRequest(request);
      const reply: unknown = await ipcRenderer.invoke('connection.keyStatus', request);
      assertConnectionKeyStatusReply(reply);
      return reply;
    },
    saveKey: async (request) => {
      assertConnectionKeySaveRequest(request);
      const reply: unknown = await ipcRenderer.invoke('connection.saveKey', request);
      assertConnectionKeyResult(reply);
      return reply;
    },
    removeKey: async (request) => {
      assertConnectionKeyRequest(request);
      const reply: unknown = await ipcRenderer.invoke('connection.removeKey', request);
      assertConnectionKeyResult(reply);
      return reply;
    },
    testResponses: async (request) => {
      assertConnectionTestRequest(request);
      const reply: unknown = await ipcRenderer.invoke('connections.testResponses', request);
      assertConnectionTestReply(reply);
      return reply;
    },
    testDecision: async (request) => {
      assertConnectionTestRequest(request);
      const reply: unknown = await ipcRenderer.invoke('connections.testDecision', request);
      assertConnectionTestReply(reply);
      return reply;
    },
    testSpeech: async (request) => {
      assertSpeechConnectionTestRequest(request);
      const reply: unknown = await ipcRenderer.invoke('connections.testSpeech', request);
      assertConnectionTestReply(reply);
      return reply;
    },
  },
};

if (typeof window !== 'undefined') {
  window.addEventListener('error', () => {
    ipcRenderer.send('diagnostics.rendererFailure', { reason: 'window_error' });
  });
  window.addEventListener('unhandledrejection', () => {
    ipcRenderer.send('diagnostics.rendererFailure', { reason: 'unhandled_rejection' });
  });
}

contextBridge.exposeInMainWorld('interviewCoach', api);
