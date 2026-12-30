import type {
  FoundryLocalModelStatus,
  LocalRecognitionEvents,
  LocalRecognitionStream,
} from './foundry-local';
import type { DecisionRequest } from 'foundry-local-sdk';
import type { FoundryLocalChatStatusReply, FoundryLocalModelKind } from './contracts';

export type FoundryLocalWorkerRequest =
  | { id: number; method: 'initialize' | 'status' | 'download' | 'cancelDownload' | 'retry' | 'testTranscription' | 'close' }
  | { id: number; method: 'streamCreate' | 'streamStart' | 'streamFinish' | 'streamCancel'; streamId: number }
  | { id: number; method: 'streamWrite'; streamId: number; pcm: ArrayBuffer }
  | { id: number; method: 'chatDiscover'; kind: FoundryLocalModelKind }
  | { id: number; method: 'chatStart' | 'chatDownload' | 'chatRetryDownload'; modelId: string; kind: FoundryLocalModelKind }
  | { id: number; method: 'chatCancelDownload' }
  | { id: number; method: 'chatMarkToolCallingUnsupported'; modelId: string }
  | { id: number; method: 'chatDecide'; modelId: string; request: DecisionRequest }
  | { id: number; method: 'chatCancelDecision'; operationId: number };

export type FoundryLocalWorkerMessage =
  | { type: 'reply'; id: number; result?: unknown; error?: string }
  | { type: 'status'; status: FoundryLocalModelStatus }
  | { type: 'streamEvent'; streamId: number; event: 'partial' | 'final' | 'error'; text?: string };

export type FoundryLocalWorkerProcess = {
  on(event: 'spawn', listener: () => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  on(event: 'message', listener: (message: FoundryLocalWorkerMessage) => void): unknown;
  postMessage(message: FoundryLocalWorkerRequest): void;
  kill(): boolean;
};

type PendingRequest = {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
};
type FoundryLocalRequestWithoutId<T = FoundryLocalWorkerRequest> =
  T extends FoundryLocalWorkerRequest ? Omit<T, 'id'> : never;

export class FoundryLocalSpeechClient {
  private readonly ready: Promise<void>;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly streams = new Map<number, LocalRecognitionEvents>();
  private readonly toolCallingByModel = new Map<string, boolean | null>();
  private nextRequestId = 0;
  private nextStreamId = 0;
  private closed = false;
  private closePromise: Promise<void> | null = null;
  private currentChatStatus: FoundryLocalChatStatusReply | null = null;
  private currentStatus: FoundryLocalModelStatus = {
    backend: 'unavailable',
    state: 'initializing',
    model: 'nemotron-speech-streaming-en-0.6b',
    progress: null,
    cached: false,
    ready: false,
    message: 'Checking the local model.',
  };

  constructor(private readonly worker: FoundryLocalWorkerProcess) {
    this.ready = new Promise<void>((resolve, reject) => {
      worker.on('spawn', resolve);
      worker.on('exit', (code) => {
        const error = new Error(`Foundry Local worker exited with code ${code}.`);
        for (const request of this.pending.values()) request.reject(error);
        this.pending.clear();
        if (!this.closed) {
          this.currentStatus = {
            ...this.currentStatus,
            backend: 'unavailable',
            state: 'error',
            ready: false,
            message: 'The local transcription worker stopped. Select Retry in Settings.',
          };
        }
        reject(error);
      });
      worker.on('message', (message) => this.receive(message));
    });
  }

  status() {
    return this.currentStatus;
  }

  async initialize() {
    this.currentStatus = await this.request<FoundryLocalModelStatus>({ method: 'initialize' });
  }

  async startDownload() {
    this.currentStatus = await this.request<FoundryLocalModelStatus>({ method: 'download' });
    return this.currentStatus;
  }

  async cancelDownload() {
    this.currentStatus = await this.request<FoundryLocalModelStatus>({ method: 'cancelDownload' });
    return this.currentStatus;
  }

  async retry() {
    this.currentStatus = await this.request<FoundryLocalModelStatus>({ method: 'retry' });
    return this.currentStatus;
  }

  async testTranscription() {
    return this.request<{ ok: true; transcript: string; finalSegments: number }>({ method: 'testTranscription' });
  }

  async discover(kind: FoundryLocalModelKind = 'chat') {
    return this.chatRequest({ method: 'chatDiscover', kind });
  }

  async start(modelId: string, kind: FoundryLocalModelKind = 'chat') {
    return this.chatRequest({ method: 'chatStart', modelId, kind });
  }

  async download(modelId: string, kind: FoundryLocalModelKind = 'chat') {
    return this.chatRequest({ method: 'chatDownload', modelId, kind });
  }

  async cancelChatDownload() {
    return this.chatRequest({ method: 'chatCancelDownload' });
  }

  async retryDownload(modelId: string, kind: FoundryLocalModelKind = 'chat') {
    return this.chatRequest({ method: 'chatRetryDownload', modelId, kind });
  }

  async decide(modelId: string, request: DecisionRequest, signal: AbortSignal) {
    signal.throwIfAborted();
    await this.ready;
    const operationId = ++this.nextRequestId;
    const abort = () => this.worker.postMessage({
      id: -operationId,
      method: 'chatCancelDecision',
      operationId,
    });
    signal.addEventListener('abort', abort, { once: true });
    try {
      return await new Promise<Awaited<ReturnType<import('./foundry-local').FoundryLocalChatProvider['decide']>>>(
        (resolve, reject) => {
          this.pending.set(operationId, {
            resolve: (result) => resolve(result as never),
            reject,
          });
          this.worker.postMessage({ id: operationId, method: 'chatDecide', modelId, request });
        },
      );
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  toolCallingSupport(modelId: string, endpoint?: string) {
    if (endpoint !== undefined && (!this.currentChatStatus?.serviceRunning
      || (endpoint !== this.currentChatStatus.endpoint && endpoint !== `${this.currentChatStatus.endpoint}/chat/completions`))) return null;
    return this.toolCallingByModel.get(modelId) ?? null;
  }

  markToolCallingUnsupported(modelId: string) {
    this.toolCallingByModel.set(modelId, false);
    void this.request({ method: 'chatMarkToolCallingUnsupported', modelId }).catch(() => {});
  }

  async createRecognitionStream(): Promise<LocalRecognitionStream> {
    const streamId = ++this.nextStreamId;
    await this.request<void>({ method: 'streamCreate', streamId });
    let writes = Promise.resolve();
    return {
      start: async (events) => {
        this.streams.set(streamId, events);
        await this.request<void>({ method: 'streamStart', streamId });
      },
      write: (pcm) => {
        writes = writes.then(() => this.request<void>({ method: 'streamWrite', streamId, pcm }));
      },
      finish: async () => {
        await writes;
        await this.request<void>({ method: 'streamFinish', streamId });
        this.streams.delete(streamId);
      },
      cancel: async () => {
        await writes.catch(() => {});
        await this.request<void>({ method: 'streamCancel', streamId });
        this.streams.delete(streamId);
      },
    };
  }

  async close() {
    if (this.closePromise) return this.closePromise;
    this.closePromise = (async () => {
      if (this.closed) return;
      try {
        await Promise.race([
          this.request<void>({ method: 'close' }),
          new Promise<void>((resolve) => setImmediate(resolve)),
        ]);
      } finally {
        this.closed = true;
        this.worker.kill();
      }
    })();
    return this.closePromise;
  }

  private async chatRequest(request: FoundryLocalRequestWithoutId) {
    const result = await this.request<FoundryLocalChatStatusReply>(request);
    this.currentChatStatus = result;
    if (request.method === 'chatDiscover' && request.kind === 'chat') {
      this.toolCallingByModel.clear();
      for (const model of result.models) this.toolCallingByModel.set(model.id, model.supportsToolCalling);
    }
    if (request.method === 'chatStart' && request.kind === 'chat') {
      for (const model of result.models) this.toolCallingByModel.set(model.id, model.supportsToolCalling);
    }
    return result;
  }

  private async request<T>(
    request: FoundryLocalRequestWithoutId,
  ): Promise<T> {
    await this.ready;
    if (this.closed) throw new Error('Foundry Local worker is closed.');
    const id = ++this.nextRequestId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (result) => resolve(result as T),
        reject,
      });
      this.worker.postMessage({ ...request, id } as FoundryLocalWorkerRequest);
    });
  }

  private receive(message: FoundryLocalWorkerMessage) {
    if (message.type === 'status') {
      this.currentStatus = message.status;
      return;
    }
    if (message.type === 'streamEvent') {
      const events = this.streams.get(message.streamId);
      if (!events) return;
      if (message.event === 'partial') events.partial(message.text ?? '');
      else if (message.event === 'final') events.final(message.text ?? '');
      else events.error();
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    if (message.error) pending.reject(new Error(message.error));
    else pending.resolve(message.result);
  }
}
