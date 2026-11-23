import { describe, expect, it, vi } from 'vitest';
import {
  SpeechCaptureManager,
  fixtureStreamFactory,
  pcmHasSignal,
  speechCaptureStatus,
  type CapturePort,
  type RecognitionStream,
  type SpeechRecognitionConfig,
} from './speech-recognition';

class TestPort implements CapturePort {
  readonly events: unknown[] = [];
  private listener: ((message: unknown) => void) | null = null;
  closed = false;

  postMessage(message: unknown) {
    this.events.push(message);
  }

  onMessage(listener: (message: unknown) => void) {
    this.listener = listener;
    return () => { this.listener = null; };
  }

  send(message: unknown) {
    this.listener?.(message);
  }

  close() {
    this.closed = true;
  }

  async waitFor(predicate: (message: any) => boolean) {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const found = this.events.find(predicate);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    throw new Error('Timed out waiting for capture event.');
  }
}

function config(): SpeechRecognitionConfig {
  return { backend: 'foundry-local', locale: 'en-US' };
}

function streamFactory(stream: RecognitionStream) {
  return async () => stream;
}

describe('Foundry Local speech capture transport', () => {
  it('reports input signal without retaining PCM samples', () => {
    expect(pcmHasSignal(new Int16Array(8).buffer)).toBe(false);
    expect(pcmHasSignal(new Int16Array([0, 65, 0, 0]).buffer)).toBe(true);
  });

  it('distinguishes silent and non-silent PCM when recognition returns no words', async () => {
    for (const [pcm, nonSilentFrames] of [
      [new Int16Array(8), 0],
      [new Int16Array([0, 128, 0, 0]), 1],
    ] as const) {
      const stream: RecognitionStream = {
        start: async () => {},
        write: () => {},
        finish: async () => {},
        cancel: async () => {},
      };
      const manager = new SpeechCaptureManager(() => config(), {
        streamFactory: streamFactory(stream),
      });
      const port = new TestPort();
      manager.open(port);
      await port.waitFor((event) => (event as any).type === 'ready');
      port.send({ type: 'frame', sequence: 0, pcm: pcm.buffer });
      port.send({ type: 'finish', lastSequence: 0 });
      const finished = await port.waitFor((event) => (event as any).type === 'finished') as any;

      expect(finished).toMatchObject({
        status: 'completed',
        text: '',
        segments: [],
        input: { frames: 1, bytes: pcm.byteLength, nonSilentFrames },
      });
    }
  });

  it('uses the loaded local model or reports browser-local fallback without Azure routing', () => {
    expect(speechCaptureStatus(config())).toEqual({
      backend: 'foundry-local',
      ready: true,
      locale: 'en-US',
    });
    expect(speechCaptureStatus({ backend: 'local', locale: 'en-US' })).toEqual({
      backend: 'local',
      ready: false,
      locale: 'en-US',
    });
    expect(speechCaptureStatus({ backend: 'fixture', locale: 'en-US' })).toMatchObject({ ready: true });
  });

  it('keeps deterministic fixture capture isolated to the fixture factory', async () => {
    const manager = new SpeechCaptureManager(
      () => ({ backend: 'fixture', locale: 'en-US' }),
      { streamFactory: fixtureStreamFactory() },
    );
    const port = new TestPort();
    manager.open(port);
    await port.waitFor((event) => (event as any).type === 'ready');
    port.send({ type: 'frame', sequence: 0, pcm: new Int16Array([128, 128]).buffer });
    port.send({ type: 'finish', lastSequence: 0 });
    const finished = await port.waitFor((event) => (event as any).type === 'finished') as any;
    expect(finished.text).toBe('Fixture transcript from ordered PCM frames.');
  });

  it('accepts ordered PCM frames and sequences final segments before completion', async () => {
    const written: number[] = [];
    let events: Parameters<RecognitionStream['start']>[0] | null = null;
    const stream: RecognitionStream = {
      start: async (listeners) => { events = listeners; },
      write: (pcm) => {
        written.push(pcm.byteLength);
        events?.partial(`interim ${written.length}`);
      },
      finish: async () => {
        events?.final('first');
        events?.final('second');
      },
      cancel: async () => {},
    };
    const manager = new SpeechCaptureManager(() => config(), {
      streamFactory: streamFactory(stream),
    });

    const port = new TestPort();
    manager.open(port);
    await port.waitFor((event) => (event as any).type === 'ready');
    port.send({ type: 'finish', lastSequence: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(port.events.some((event: any) => event.type === 'finished')).toBe(false);
    port.send({ type: 'frame', sequence: 0, pcm: new ArrayBuffer(4) });
    port.send({ type: 'frame', sequence: 1, pcm: new ArrayBuffer(8) });
    const finished = await port.waitFor((event) => (event as any).type === 'finished') as any;

    expect(written).toEqual([4, 8]);
    expect(finished).toMatchObject({
      status: 'completed',
      text: 'first second',
      segments: [{ sequence: 0, text: 'first' }, { sequence: 1, text: 'second' }],
      input: { frames: 2, bytes: 12, nonSilentFrames: 0 },
    });
    expect(port.events.filter((event: any) => event.type === 'final').map((event: any) => event.sequence))
      .toEqual([0, 1]);
    expect(port.events.map((event: any) => event.type)).toEqual([
      'ready', 'partial', 'partial', 'final', 'final', 'finished',
    ]);
  });

  it('allows only one capture, rejects out-of-order frames, and ignores late frames', async () => {
    const write = vi.fn();
    const stream: RecognitionStream = {
      start: async () => {},
      write,
      finish: async () => {},
      cancel: async () => {},
    };
    const manager = new SpeechCaptureManager(() => config(), {
      streamFactory: streamFactory(stream),
    });
    const first = new TestPort();
    manager.open(first);
    await first.waitFor((event) => (event as any).type === 'ready');
    const second = new TestPort();
    manager.open(second);
    expect(await second.waitFor((event) => (event as any).type === 'error')).toEqual({
      type: 'error',
      code: 'busy',
    });

    first.send({ type: 'frame', sequence: 1, pcm: new ArrayBuffer(4) });
    await first.waitFor((event) => (event as any).code === 'out_of_order');
    first.send({ type: 'frame', sequence: 0, pcm: new ArrayBuffer(4) });
    expect(write).not.toHaveBeenCalled();
    expect(first.closed).toBe(true);
  });

  it('waits for the final drain and returns the deadline with captured segments', async () => {
    let finish!: () => void;
    const stream: RecognitionStream = {
      start: async () => {},
      write: () => {},
      finish: () => new Promise<void>((resolve) => { finish = resolve; }),
      cancel: async () => {},
    };
    const manager = new SpeechCaptureManager(() => config(), {
      streamFactory: streamFactory(stream),
      drainMs: 5,
    });
    const port = new TestPort();
    manager.open(port);
    await port.waitFor((event) => (event as any).type === 'ready');
    port.send({ type: 'finish', lastSequence: -1 });
    const result = await port.waitFor((event) => (event as any).type === 'finished') as any;
    finish();
    expect(result.status).toBe('deadline');
  });

  it('does not complete a finish request before the recognizer drains', async () => {
    let finish!: () => void;
    const stream: RecognitionStream = {
      start: async () => {},
      write: () => {},
      finish: () => new Promise<void>((resolve) => { finish = resolve; }),
      cancel: async () => {},
    };
    const manager = new SpeechCaptureManager(() => config(), {
      streamFactory: streamFactory(stream),
      drainMs: 100,
    });
    const port = new TestPort();
    manager.open(port);
    await port.waitFor((event) => (event as any).type === 'ready');
    port.send({ type: 'finish', lastSequence: -1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(port.events.some((event: any) => event.type === 'finished')).toBe(false);
    finish();
    const result = await port.waitFor((event) => (event as any).type === 'finished') as any;
    expect(result.status).toBe('completed');
  });

  it('returns a deadline if frames named by finish never arrive', async () => {
    const cancel = vi.fn(async () => {});
    const stream: RecognitionStream = {
      start: async () => {},
      write: () => {},
      finish: async () => {},
      cancel,
    };
    const manager = new SpeechCaptureManager(() => config(), {
      streamFactory: streamFactory(stream),
      drainMs: 5,
    });
    const port = new TestPort();
    manager.open(port);
    await port.waitFor((event) => (event as any).type === 'ready');
    port.send({ type: 'finish', lastSequence: 0 });

    const result = await port.waitFor((event) => (event as any).type === 'finished') as any;
    expect(result.status).toBe('deadline');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('cancels without retaining audio and ignores frames after cancellation', async () => {
    const write = vi.fn();
    const stream: RecognitionStream = {
      start: async () => {},
      write,
      finish: async () => {},
      cancel: async () => {},
    };
    const manager = new SpeechCaptureManager(() => config(), {
      streamFactory: streamFactory(stream),
    });
    const port = new TestPort();
    manager.open(port);
    await port.waitFor((event) => (event as any).type === 'ready');
    port.send({ type: 'frame', sequence: 0, pcm: new ArrayBuffer(4) });
    port.send({ type: 'cancel' });
    const cancelled = await port.waitFor((event) => (event as any).type === 'finished') as any;
    port.send({ type: 'frame', sequence: 1, pcm: new ArrayBuffer(4) });

    expect(cancelled).toMatchObject({
      status: 'cancelled',
      text: '',
      segments: [],
      input: { frames: 1, bytes: 4, nonSilentFrames: 0 },
    });
    expect(write).toHaveBeenCalledOnce();
    expect(port.closed).toBe(true);
  });
});
