import { contextBridge, ipcRenderer } from 'electron';
import {
  assertAgentStatusReply,
  assertAgentStatusRequest,
  assertCloseReply,
  assertCloseRequest,
  assertConnectionKeyRequest,
  assertConnectionKeyResult,
  assertConnectionKeySaveRequest,
  assertConnectionKeyStatusReply,
  assertConnectionTestReply,
  assertConnectionTestRequest,
  assertFoundryLocalModelStatusReply,
  assertFoundryLocalTestReply,
  assertPrepareReply,
  assertPrepareRequest,
  assertProviderSettings,
  assertReviewReply,
  assertReviewRequest,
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
  type InterviewCoachAPI,
  type SpeechCaptureEvent,
  type SpeechCaptureFinished,
  type SpeechCaptureSession,
} from './contracts';

const api: InterviewCoachAPI = {
  agent: {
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
  interview: {
    prepare: async (request) => {
      assertPrepareRequest(request);
      const reply: unknown = await ipcRenderer.invoke('interview.prepare', request);
      assertPrepareReply(reply, request);
      return reply;
    },
    submitTurn: async (request) => {
      assertSubmitTurnRequest(request);
      const reply: unknown = await ipcRenderer.invoke('interview.submitTurn', request);
      assertSubmitTurnReply(reply, request);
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
          const { status, text, segments } = data;
          finished = { status, text, segments };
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

contextBridge.exposeInMainWorld('interviewCoach', api);
