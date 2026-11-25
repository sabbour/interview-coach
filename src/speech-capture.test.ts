import { describe, expect, it, vi } from 'vitest';
import type {
  SpeechCaptureEvent,
  SpeechCaptureFinished,
  SpeechCaptureSession,
} from '../desktop/contracts';
import { appendDictationText } from './dictation';
import {
  appendMissingCaptureText,
  createDesktopCaptureLifecycle,
  isCompletedEmptyCapture,
} from './speech-capture';

function createCaptureStub() {
  const listeners = new Set<(event: SpeechCaptureEvent) => void>();
  const calls: string[] = [];
  let frame: ((pcm: Uint8Array) => void) | null = null;
  const result: SpeechCaptureFinished = {
    status: 'completed',
    text: 'first segment second segment',
    segments: [
      { sequence: 0, text: 'first segment' },
      { sequence: 1, text: 'second segment' },
    ],
    input: { frames: 2, bytes: 4, nonSilentFrames: 1 },
  };
  const session: SpeechCaptureSession = {
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    pushFrame: vi.fn((sequence, _pcm) => calls.push(`frame:${sequence}`)),
    finish: vi.fn(async () => {
      calls.push('finish');
      listeners.forEach((listener) => listener({ type: 'final', sequence: 0, text: 'first segment' }));
      listeners.forEach((listener) => listener({ type: 'final', sequence: 1, text: 'second segment' }));
      return result;
    }),
    cancel: vi.fn(async () => {
      calls.push('cancel');
      return {
        status: 'cancelled' as const,
        text: '',
        segments: [],
        input: { frames: 2, bytes: 4, nonSilentFrames: 0 },
      };
    }),
  };
  return {
    calls,
    frame: () => frame,
    listeners,
    session,
    startAudio: vi.fn(async (sendFrame: (pcm: Uint8Array) => void) => {
      frame = sendFrame;
      sendFrame(new Uint8Array([0, 0]));
      sendFrame(new Uint8Array([1, 0]));
      return async () => { calls.push('stop-audio'); };
    }),
  };
}

describe('Home and call speech capture lifecycle', () => {
  it('adds finished capture text to the draft without duplicating emitted final segments', () => {
    expect(appendMissingCaptureText('', '', 'captured words from microphone'))
      .toBe('captured words from microphone');
    expect(appendMissingCaptureText(
      'Typed words. captured',
      'Typed words. ',
      'captured words from microphone',
    )).toBe('Typed words. captured words from microphone');
    expect(appendMissingCaptureText(
      'Typed words. captured words from microphone',
      'Typed words. ',
      'captured words from microphone',
    )).toBe('Typed words. captured words from microphone');
  });

  it('identifies completed captures that contain no speech', () => {
    expect(isCompletedEmptyCapture({
      status: 'completed',
      text: '   ',
      segments: [],
      input: { frames: 2, bytes: 4, nonSilentFrames: 0 },
    })).toBe(true);
    expect(isCompletedEmptyCapture({
      status: 'completed',
      text: 'Captured words',
      segments: [{ sequence: 0, text: 'Captured words' }],
      input: { frames: 2, bytes: 4, nonSilentFrames: 2 },
    })).toBe(false);
    expect(isCompletedEmptyCapture({
      status: 'deadline',
      text: '',
      segments: [],
      input: { frames: 2, bytes: 4, nonSilentFrames: 1 },
    })).toBe(false);
    expect(isCompletedEmptyCapture(null)).toBe(false);
  });

  it('orders frames, appends final segments to typed text, then drains before finishing', async () => {
    const stub = createCaptureStub();
    let draft = 'Typed before dictation.';
    const lifecycle = createDesktopCaptureLifecycle({
      openCapture: async () => stub.session,
      startAudio: stub.startAudio,
      onFinalText: (text) => { draft = appendDictationText(draft, text); },
      onError: vi.fn(),
    });

    await lifecycle.start();
    expect(stub.session.pushFrame).toHaveBeenNthCalledWith(1, 0, new Uint8Array([0, 0]));
    expect(stub.session.pushFrame).toHaveBeenNthCalledWith(2, 1, new Uint8Array([1, 0]));
    const result = await lifecycle.finish();

    expect(draft).toBe('Typed before dictation. first segment second segment');
    expect(result.status).toBe('completed');
    expect(stub.calls).toEqual(['frame:0', 'frame:1', 'stop-audio', 'finish']);
    expect(lifecycle.isActive()).toBe(false);
  });

  it('cancels without submitting and ignores late recognition callbacks', async () => {
    const stub = createCaptureStub();
    const onFinalText = vi.fn();
    const onError = vi.fn();
    let stop: (() => Promise<void>) | undefined;
    const lifecycle = createDesktopCaptureLifecycle({
      openCapture: async () => stub.session,
      startAudio: async (sendFrame) => {
        stop = await stub.startAudio(sendFrame);
        return stop;
      },
      onFinalText,
      onError,
    });

    await lifecycle.start();
    await lifecycle.cancel();
    stub.listeners.forEach((listener) => listener({ type: 'final', sequence: 0, text: 'late result' }));

    expect(stub.session.cancel).toHaveBeenCalledOnce();
    expect(stub.session.finish).not.toHaveBeenCalled();
    expect(onFinalText).not.toHaveBeenCalled();
    expect(stop).toBeDefined();
    expect(lifecycle.isActive()).toBe(false);
  });

  it('keeps typing available when microphone capture fails', async () => {
    const onError = vi.fn();
    const lifecycle = createDesktopCaptureLifecycle({
      openCapture: async () => { throw new Error('device denied'); },
      startAudio: vi.fn(),
      onFinalText: vi.fn(),
      onError,
    });
    await expect(lifecycle.start()).rejects.toThrow('device denied');
    expect(onError).toHaveBeenCalledWith('The microphone could not start. Check the selected microphone, then retry.');
    expect(lifecycle.isActive()).toBe(false);
  });

  it('reports Windows permission denial before opening the desktop capture IPC session', async () => {
    const permissionError = Object.assign(new Error('permission denied'), {
      name: 'NotAllowedError',
    });
    const openCapture = vi.fn(async () => createCaptureStub().session);
    const onError = vi.fn();
    const lifecycle = createDesktopCaptureLifecycle({
      openCapture,
      startAudio: vi.fn(async () => { throw permissionError; }),
      onFinalText: vi.fn(),
      onError,
    });

    await expect(lifecycle.start()).rejects.toBe(permissionError);

    expect(openCapture).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(
      'Windows blocked microphone access. Open Windows Settings > Privacy & security > Microphone, allow microphone access, then retry.',
    );
    expect(lifecycle.isActive()).toBe(false);
  });
});
