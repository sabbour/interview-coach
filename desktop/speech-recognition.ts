import type {
  SpeechCaptureEvent,
  SpeechCaptureFinished,
  SpeechCaptureSegment,
  SpeechCaptureStatusReply,
} from './contracts';
import { assertSpeechCaptureClientMessage } from './contracts';
import {
  MAX_SPEECH_CAPTURE_BYTES,
  MAX_SPEECH_CAPTURE_SEGMENTS,
  MAX_SPEECH_TEXT_LENGTH,
  SPEECH_CAPTURE_DRAIN_MS,
} from './contracts';
import type { LocalRecognitionStream } from './foundry-local';

export type SpeechRecognitionConfig = {
  backend: SpeechCaptureStatusReply['backend'];
  locale: string;
};

export type CapturePort = {
  postMessage: (message: SpeechCaptureEvent) => void;
  onMessage: (listener: (message: unknown) => void) => () => void;
  close: () => void;
};

export type RecognitionEvents = {
  partial: (text: string) => void;
  final: (text: string) => void;
  error: () => void;
};

export type RecognitionStream = {
  start: (events: RecognitionEvents) => Promise<void>;
  write: (pcm: ArrayBuffer) => void;
  finish: () => Promise<void>;
  cancel: () => Promise<void>;
};

export type RecognitionStreamFactory = (config: SpeechRecognitionConfig) => Promise<RecognitionStream>;

export function speechCaptureStatus(config: SpeechRecognitionConfig): SpeechCaptureStatusReply {
  return { backend: config.backend, ready: config.backend !== 'local', locale: config.locale };
}

export function foundryLocalStreamFactory(service: {
  createRecognitionStream: () => LocalRecognitionStream | Promise<LocalRecognitionStream>;
}): RecognitionStreamFactory {
  return async () => service.createRecognitionStream();
}

export function fixtureStreamFactory(): RecognitionStreamFactory {
  return async () => {
    let events: RecognitionEvents | null = null;
    let frameCount = 0;
    let signalFrames = 0;
    return {
      start: async (listeners) => { events = listeners; },
      write: (pcm) => {
        frameCount += 1;
        if (pcmHasSignal(pcm)) {
          signalFrames += 1;
          if (signalFrames === 1) events?.partial('Fixture recognition is listening.');
        }
      },
      finish: async () => {
        if (signalFrames > 0) events?.final('Fixture transcript from ordered PCM frames.');
      },
      cancel: async () => {},
    };
  };
}

function captureText(segments: readonly SpeechCaptureSegment[]) {
  return segments.map(({ text }) => text).join(' ');
}

export function pcmHasSignal(pcm: ArrayBuffer) {
  const samples = new Int16Array(pcm);
  for (const sample of samples) {
    if (Math.abs(sample) > 64) return true;
  }
  return false;
}

class ActiveCapture {
  private readonly segments: SpeechCaptureSegment[] = [];
  private readonly removeMessageListener: () => void;
  private stream: RecognitionStream | null = null;
  private state: 'opening' | 'active' | 'finishing' | 'draining' | 'closed' = 'opening';
  private expectedFrameSequence = 0;
  private receivedBytes = 0;
  private nonSilentFrames = 0;
  private pendingFinishSequence: number | null = null;
  private finishTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly port: CapturePort,
    private readonly config: SpeechRecognitionConfig,
    private readonly makeStream: RecognitionStreamFactory,
    private readonly onClosed: () => void,
    private readonly drainMs: number,
  ) {
    this.removeMessageListener = port.onMessage((message) => { void this.onMessage(message); });
  }

  async start() {
    try {
      const stream = await this.makeStream(this.config);
      this.stream = stream;
      if (this.state !== 'opening') {
        await stream.cancel();
        return;
      }
      await stream.start({
        partial: (text) => this.partial(text),
        final: (text) => this.final(text),
        error: () => this.fail('unavailable'),
      });
      if (this.state !== 'opening') {
        await stream.cancel();
        return;
      }
      this.state = 'active';
      this.port.postMessage({
        type: 'ready',
        backend: this.config.backend as 'foundry-local' | 'fixture',
      });
    } catch {
      this.fail('unavailable');
    }
  }

  private partial(text: string) {
    if ((this.state !== 'active' && this.state !== 'finishing')
      || !text || text.length > MAX_SPEECH_TEXT_LENGTH) return;
    this.port.postMessage({ type: 'partial', text });
  }

  private final(text: string) {
    if ((this.state !== 'active' && this.state !== 'finishing' && this.state !== 'draining')
      || !text || text.length > MAX_SPEECH_TEXT_LENGTH
      || this.segments.length >= MAX_SPEECH_CAPTURE_SEGMENTS) {
      this.fail('too_large');
      return;
    }
    const segment = { sequence: this.segments.length, text: text.trim() };
    const next = [...this.segments, segment];
    if (!segment.text || captureText(next).length > MAX_SPEECH_TEXT_LENGTH) {
      this.fail('too_large');
      return;
    }
    this.segments.push(segment);
    this.port.postMessage({ type: 'final', ...segment });
  }

  private onMessage(value: unknown) {
    if (this.state !== 'active' && this.state !== 'finishing') return;
    if (value === null || value === undefined) return;
    try {
      assertSpeechCaptureClientMessage(value);
    } catch {
      this.fail('invalid_frame');
      return;
    }
    if (value.type === 'finish') {
      if (this.state !== 'active') {
        this.fail('invalid_frame');
        return;
      }
      this.finish(value.lastSequence);
      return;
    }
    if (value.type === 'cancel') {
      void this.cancelFromHost();
      return;
    }
    if (value.sequence !== this.expectedFrameSequence) {
      this.fail('out_of_order');
      return;
    }
    if (this.state === 'finishing' && value.sequence > this.pendingFinishSequence!) {
      this.fail('out_of_order');
      return;
    }
    this.expectedFrameSequence += 1;
    this.receivedBytes += value.pcm.byteLength;
    if (this.receivedBytes > MAX_SPEECH_CAPTURE_BYTES) {
      this.fail('too_large');
      return;
    }
    const copy = value.pcm.slice(0);
    if (pcmHasSignal(copy)) this.nonSilentFrames += 1;
    try {
      this.stream?.write(copy);
    } catch {
      this.fail('unavailable');
      return;
    }
    if (this.state === 'finishing'
      && this.expectedFrameSequence === this.pendingFinishSequence! + 1) this.drainAfterFrames();
  }

  private finish(lastSequence: number) {
    if (this.state !== 'active' || !this.stream) return;
    if (lastSequence + 1 < this.expectedFrameSequence) {
      this.fail('out_of_order');
      return;
    }
    this.state = 'finishing';
    this.pendingFinishSequence = lastSequence;
    if (this.expectedFrameSequence === lastSequence + 1) {
      this.drainAfterFrames();
      return;
    }
    this.finishTimer = setTimeout(() => {
      if (this.state !== 'finishing') return;
      this.state = 'draining';
      void this.stream?.cancel().catch(() => {});
      this.complete('deadline');
    }, this.drainMs);
  }

  private drainAfterFrames() {
    if (this.state !== 'finishing' || this.pendingFinishSequence === null
      || this.expectedFrameSequence !== this.pendingFinishSequence + 1 || !this.stream) return;
    if (this.finishTimer) clearTimeout(this.finishTimer);
    this.finishTimer = null;
    this.pendingFinishSequence = null;
    this.state = 'draining';
    void this.drain().then((finished) => this.complete(finished ? 'completed' : 'deadline'));
  }

  private async drain() {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), this.drainMs);
    });
    const finish = Promise.resolve().then(() => this.stream!.finish()).then(() => true, () => false);
    const completed = await Promise.race([finish, timeout]);
    clearTimeout(timer!);
    if (!completed) {
      await Promise.race([
        this.stream?.cancel().catch(() => {}) ?? Promise.resolve(),
        new Promise<void>((resolve) => setTimeout(resolve, 1_000)),
      ]);
    }
    return completed;
  }

  async cancelFromHost() {
    if (this.state === 'closed') return;
    if (this.finishTimer) clearTimeout(this.finishTimer);
    this.finishTimer = null;
    this.state = 'draining';
    await Promise.race([
      this.stream?.cancel().catch(() => {}) ?? Promise.resolve(),
      new Promise<void>((resolve) => setTimeout(resolve, 1_000)),
    ]);
    this.complete('cancelled');
  }

  private fail(code: Extract<SpeechCaptureEvent, { type: 'error' }>['code']) {
    if (this.state === 'closed') return;
    if (this.finishTimer) clearTimeout(this.finishTimer);
    this.finishTimer = null;
    this.state = 'closed';
    this.port.postMessage({ type: 'error', code });
    void this.stream?.cancel().catch(() => {});
    this.cleanup();
  }

  private complete(status: SpeechCaptureFinished['status']) {
    if (this.state === 'closed') return;
    if (this.finishTimer) clearTimeout(this.finishTimer);
    this.finishTimer = null;
    this.state = 'closed';
    const segments = [...this.segments];
    this.port.postMessage({
      type: 'finished',
      status,
      text: captureText(segments),
      segments,
      input: {
        frames: this.expectedFrameSequence,
        bytes: this.receivedBytes,
        nonSilentFrames: this.nonSilentFrames,
      },
    });
    this.cleanup();
  }

  private cleanup() {
    this.removeMessageListener();
    this.port.close();
    this.onClosed();
  }
}

export class SpeechCaptureManager {
  private active: ActiveCapture | null = null;
  private readonly makeStream: RecognitionStreamFactory;

  constructor(
    private readonly getConfig: () => SpeechRecognitionConfig,
    options: {
      streamFactory: RecognitionStreamFactory;
      drainMs?: number;
    },
  ) {
    this.makeStream = options.streamFactory;
    this.drainMs = options.drainMs ?? SPEECH_CAPTURE_DRAIN_MS;
  }

  private readonly drainMs: number;

  status() {
    return speechCaptureStatus(this.getConfig());
  }

  open(port: CapturePort) {
    const config = this.getConfig();
    if (config.backend === 'local') {
      port.postMessage({ type: 'error', code: 'unavailable' });
      port.close();
      return;
    }
    if (this.active) {
      port.postMessage({ type: 'error', code: 'busy' });
      port.close();
      return;
    }
    const capture = new ActiveCapture(
      port,
      config,
      this.makeStream,
      () => {
        if (this.active === capture) this.active = null;
      },
      this.drainMs,
    );
    this.active = capture;
    void capture.start();
  }

  async cancelActive() {
    const active = this.active;
    if (!active) return;
    await active.cancelFromHost();
  }
}
