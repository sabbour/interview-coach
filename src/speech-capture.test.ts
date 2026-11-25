import { describe, expect, it, vi } from 'vitest';
import type {
  SpeechCaptureEvent,
  SpeechCaptureFinished,
  SpeechCaptureSegment,
  SpeechCaptureSession,
} from '../desktop/contracts';
import { appendDictationText } from './dictation';
import {
  appendMissingCaptureText,
  createDesktopCaptureLifecycle,
  isCompletedEmptyCapture,
  reconcileCaptureSegments,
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
      listeners.forEach((listener) => listener({ type: 'finished', ...result }));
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
    expect(appendMissingCaptureText(
      'Typed words. captured words from microphone',
      'Typed words. captured words from microphone',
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

  it('shows changing interim text without committing it, then commits the final segments once', async () => {
    const stub = createCaptureStub();
    const draftStart = 'Typed before dictation.';
    let draft = draftStart;
    const partials: string[] = [];
    const finalSegments: SpeechCaptureSegment[] = [];
    const lifecycle = createDesktopCaptureLifecycle({
      openCapture: async () => stub.session,
      startAudio: stub.startAudio,
      onPartialText: (text) => partials.push(text),
      onFinalText: (text, sequence) => {
        finalSegments.push({ text, sequence });
        draft = appendDictationText(draft, text);
      },
      onError: vi.fn(),
    });

    await lifecycle.start();
    const emit = [...stub.listeners][0];
    emit?.({ type: 'partial', text: 'first seg' });
    emit?.({ type: 'partial', text: 'first segment, still changing' });
    expect(partials).toEqual(['first seg', 'first segment, still changing']);
    expect(draft).toBe(draftStart);

    await lifecycle.finish();

    expect(draft).toBe('Typed before dictation. first segment second segment');
    expect(finalSegments).toEqual([
      { sequence: 0, text: 'first segment' },
      { sequence: 1, text: 'second segment' },
    ]);
    expect(partials.at(-1)).toBe('');
  });

  it('reconciles finished segments without duplicating emitted words or losing edits', () => {
    const initialDraft = 'Typed before dictation.';
    const firstDraft = `${initialDraft} first segment`;
    const emittedSegments = [{
      sequence: 0,
      text: 'first segment',
      start: initialDraft.length + 1,
      end: firstDraft.length,
      draft: firstDraft,
    }];
    const result: SpeechCaptureFinished = {
      status: 'completed',
      text: 'first segment second segment',
      segments: [
        { sequence: 0, text: 'first segment' },
        { sequence: 1, text: 'second segment' },
      ],
      input: { frames: 2, bytes: 4, nonSilentFrames: 1 },
    };

    expect(reconcileCaptureSegments(
      `${initialDraft} first segment typed after speaking`,
      initialDraft,
      emittedSegments,
      result,
    )).toBe(`${initialDraft} first segment typed after speaking second segment`);
    expect(reconcileCaptureSegments(
      `${initialDraft} first segment second segment`,
      initialDraft,
      result.segments.map((segment, index) => ({
        ...segment,
        start: index === 0 ? initialDraft.length + 1 : initialDraft.length + 16,
        end: index === 0 ? initialDraft.length + 14 : initialDraft.length + 29,
        draft: index === 0 ? firstDraft : `${firstDraft} second segment`,
      })),
      result,
    )).toBe(`${initialDraft} first segment second segment`);
    expect(reconcileCaptureSegments(
      `${initialDraft} first segment second segment`,
      initialDraft,
      emittedSegments,
      result,
    )).toBe(`${initialDraft} first segment second segment`);
    expect(reconcileCaptureSegments(
      `${initialDraft} first partial typed after speaking`,
      initialDraft,
      [{
        sequence: 0,
        text: 'first partial',
        start: initialDraft.length + 1,
        end: initialDraft.length + 14,
        draft: `${initialDraft} first partial`,
      }],
      { ...result, text: 'first finalized second segment', segments: [
        { sequence: 0, text: 'first finalized' },
        result.segments[1],
      ] },
    )).toBe(`${initialDraft} first finalized typed after speaking second segment`);
    expect(reconcileCaptureSegments(
      initialDraft,
      initialDraft,
      [],
      { ...result, segments: [
        { sequence: 0, text: 'Yes.' },
        { sequence: 1, text: 'Yes.' },
      ], text: 'Yes. Yes.' },
    )).toBe(`${initialDraft} Yes. Yes.`);
    const repeatedDraft = `${initialDraft} Yes. Yes.`;
    expect(reconcileCaptureSegments(
      repeatedDraft,
      initialDraft,
      [
        {
          sequence: 0,
          text: 'Yes.',
          start: initialDraft.length + 1,
          end: initialDraft.length + 5,
          draft: `${initialDraft} Yes.`,
        },
        {
          sequence: 1,
          text: 'Yes.',
          start: initialDraft.length + 6,
          end: initialDraft.length + 10,
          draft: repeatedDraft,
        },
      ],
      { ...result, segments: [
        { sequence: 0, text: 'Yes.' },
        { sequence: 1, text: 'No.' },
      ], text: 'Yes. No.' },
    )).toBe(`${initialDraft} Yes. No.`);
    const threeDraft = `${initialDraft} Yes. Yes. Yes.`;
    expect(reconcileCaptureSegments(
      threeDraft,
      initialDraft,
      [
        {
          sequence: 0,
          text: 'Yes.',
          start: initialDraft.length + 1,
          end: initialDraft.length + 5,
          draft: `${initialDraft} Yes.`,
        },
        {
          sequence: 1,
          text: 'Yes.',
          start: initialDraft.length + 6,
          end: initialDraft.length + 10,
          draft: `${initialDraft} Yes. Yes.`,
        },
        {
          sequence: 2,
          text: 'Yes.',
          start: initialDraft.length + 11,
          end: initialDraft.length + 15,
          draft: threeDraft,
        },
      ],
      { ...result, segments: [
        { sequence: 0, text: 'No.' },
        { sequence: 1, text: 'No.' },
        { sequence: 2, text: 'Yes.' },
      ], text: 'No. No. Yes.' },
    )).toBe(`${initialDraft} No. No. Yes.`);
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
    const lateListener = [...stub.listeners][0];
    await lifecycle.cancel();
    lateListener?.({ type: 'partial', text: 'late partial' });
    lateListener?.({ type: 'final', sequence: 0, text: 'late result' });

    expect(stub.session.cancel).toHaveBeenCalledOnce();
    expect(stub.session.finish).not.toHaveBeenCalled();
    expect(onFinalText).not.toHaveBeenCalled();
    expect(stop).toBeDefined();
    expect(lifecycle.isActive()).toBe(false);
  });

  it('rejects out-of-order final segments and ignores later callbacks', async () => {
    const stub = createCaptureStub();
    const onFinalText = vi.fn();
    const onError = vi.fn();
    const lifecycle = createDesktopCaptureLifecycle({
      openCapture: async () => stub.session,
      startAudio: stub.startAudio,
      onFinalText,
      onError,
    });

    await lifecycle.start();
    const listener = [...stub.listeners][0];
    listener?.({ type: 'final', sequence: 1, text: 'second segment' });
    listener?.({ type: 'final', sequence: 0, text: 'first segment' });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onError).toHaveBeenCalledWith(
      'Speech recognition returned an out-of-order segment. Type the rest of your answer.',
    );
    expect(onFinalText).not.toHaveBeenCalled();
    expect(stub.session.cancel).toHaveBeenCalledOnce();
    expect(lifecycle.isActive()).toBe(false);
  });

  it('ignores callbacks that arrive after the capture finishes', async () => {
    const stub = createCaptureStub();
    const onPartialText = vi.fn();
    const onFinalText = vi.fn();
    const lifecycle = createDesktopCaptureLifecycle({
      openCapture: async () => stub.session,
      startAudio: stub.startAudio,
      onPartialText,
      onFinalText,
      onError: vi.fn(),
    });

    await lifecycle.start();
    const lateListener = [...stub.listeners][0];
    await lifecycle.finish();
    const partialCount = onPartialText.mock.calls.length;
    lateListener?.({ type: 'partial', text: 'too late' });
    lateListener?.({ type: 'final', sequence: 2, text: 'too late' });

    expect(onPartialText).toHaveBeenCalledTimes(partialCount);
    expect(onFinalText).toHaveBeenCalledTimes(2);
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
