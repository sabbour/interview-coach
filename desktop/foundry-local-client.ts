import type {
  FoundryLocalModelStatus,
  LocalRecognitionEvents,
  LocalRecognitionStream,
} from './foundry-local';

export type FoundryLocalWorkerRequest =
  | { id: number; method: 'initialize' | 'status' | 'download' | 'cancelDownload' | 'retry' | 'testTranscription' | 'close' }
  | { id: number; method: 'streamCreate' | 'streamStart' | 'streamFinish' | 'streamCancel'; streamId: number }
  | { id: number; method: 'streamWrite'; streamId: number; pcm: ArrayBuffer };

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
  private nextRequestId = 0;
  private nextStreamId = 0;
  private closed = false;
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
