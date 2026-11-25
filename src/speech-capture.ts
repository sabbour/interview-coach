import type {
  SpeechCaptureEvent,
  SpeechCaptureFinished,
  SpeechCaptureSegment,
  SpeechCaptureSession,
} from '../desktop/contracts';
import {
  microphoneAudioConstraints,
  microphoneStartErrorMessage,
} from './microphones';
import { appendDictationText } from './dictation';

export type CommittedSpeechSegment = SpeechCaptureSegment & {
  start: number;
  end: number;
  draft: string;
};

export type StartAudioCapture = (
  sendFrame: (pcm: Uint8Array) => void,
  deviceId?: string,
) => Promise<() => Promise<void>>;

export function isCompletedEmptyCapture(result: SpeechCaptureFinished | null) {
  return result?.status === 'completed' && !result.text.trim();
}

export function appendMissingCaptureText(
  draft: string,
  initialDraft: string,
  transcript: string,
) {
  const text = transcript.trim();
  if (!text) return draft;

  const capturedInDraft = draft.startsWith(initialDraft)
    ? draft.slice(initialDraft.length).trim()
    : '';
  if (capturedInDraft.includes(text) || draft.includes(text)) return draft;
  if (text.startsWith(capturedInDraft)) {
    const missing = text.slice(capturedInDraft.length).trim();
    return missing ? appendDictationText(draft, missing) : draft;
  }
  if (draft.trimEnd().endsWith(text)) return draft;
  return appendDictationText(draft, text);
}

export function reconcileCaptureSegments(
  draft: string,
  initialDraft: string,
  emittedSegments: readonly CommittedSpeechSegment[],
  result: SpeechCaptureFinished,
) {
  if (result.segments.length === 0) {
    return appendMissingCaptureText(draft, initialDraft, result.text);
  }
  const resultText = result.text.trim();
  if (resultText && draft.trimEnd().endsWith(resultText)) return draft;

  const emittedBySequence = new Map(emittedSegments.map((segment) => [segment.sequence, segment]));
  const replacements: { start: number; end: number; text: string }[] = [];
  const additions: string[] = [];
  for (const segment of result.segments) {
    const emitted = emittedBySequence.get(segment.sequence);
    if (!emitted) {
      additions.push(segment.text);
      continue;
    }
    if (emitted.text === segment.text) continue;

    const range = remapCaptureRange(emitted.draft, draft, emitted.start, emitted.end);
    if (range) {
      replacements.push({ ...range, text: segment.text });
    } else {
      additions.push(segment.text);
    }
  }
  let nextDraft = draft;
  for (const replacement of replacements.sort((left, right) => right.start - left.start)) {
    nextDraft = `${nextDraft.slice(0, replacement.start)}${replacement.text}${nextDraft.slice(replacement.end)}`;
  }
  for (const addition of additions) nextDraft = appendDictationText(nextDraft, addition);
  return nextDraft;
}

function remapCaptureRange(
  previousDraft: string,
  currentDraft: string,
  start: number,
  end: number,
) {
  let prefix = 0;
  const prefixLimit = Math.min(previousDraft.length, currentDraft.length);
  while (prefix < prefixLimit && previousDraft[prefix] === currentDraft[prefix]) prefix += 1;

  let suffix = 0;
  const suffixLimit = Math.min(previousDraft.length - prefix, currentDraft.length - prefix);
  while (suffix < suffixLimit
    && previousDraft[previousDraft.length - 1 - suffix] === currentDraft[currentDraft.length - 1 - suffix]) {
    suffix += 1;
  }

  const oldEditEnd = previousDraft.length - suffix;
  const newEditEnd = currentDraft.length - suffix;
  if (prefix >= end) return { start, end };
  if (oldEditEnd <= start) {
    const delta = newEditEnd - oldEditEnd;
    return { start: start + delta, end: end + delta };
  }
  return null;
}

export function createDesktopCaptureLifecycle(options: {
  openCapture: () => Promise<SpeechCaptureSession>;
  startAudio: StartAudioCapture;
  onFinalText: (text: string, sequence: number) => void;
  onPartialText?: (text: string) => void;
  onError: (message: string) => void;
}) {
  let state: 'idle' | 'starting' | 'active' | 'finishing' | 'cancelling' | 'closed' = 'idle';
  let session: SpeechCaptureSession | null = null;
  let stopAudio: (() => Promise<void>) | null = null;
  let removeListener: (() => void) | null = null;
  let frameSequence = 0;
  let segmentSequence = 0;
  const pendingFrames: Uint8Array[] = [];
  const isStopped = () => state === 'closed' || state === 'cancelling';

  const sendFrame = (pcm: Uint8Array) => {
    if (state === 'active' && session) {
      session.pushFrame(frameSequence, pcm);
      frameSequence += 1;
    } else if (state === 'starting') {
      if (pendingFrames.length >= 20) {
        options.onError('Speech capture took too long to start. Type your answer instead.');
        void cancel();
        return;
      }
      pendingFrames.push(pcm.slice());
    }
  };

  const cleanup = async () => {
    removeListener?.();
    removeListener = null;
    await stopAudio?.().catch(() => {});
    stopAudio = null;
    state = 'closed';
  };

  const handleEvent = (event: SpeechCaptureEvent) => {
    if (state === 'closed' || state === 'cancelling') return;
    if (event.type === 'partial') {
      if (state === 'active' || state === 'finishing') options.onPartialText?.(event.text);
    } else if (event.type === 'final') {
      if (event.sequence !== segmentSequence) {
        options.onError('Speech recognition returned an out-of-order segment. Type the rest of your answer.');
        void cancel();
        return;
      }
      segmentSequence += 1;
      options.onPartialText?.('');
      options.onFinalText(event.text, event.sequence);
    } else if (event.type === 'finished') {
      options.onPartialText?.('');
      state = 'closed';
    } else if (event.type === 'error') {
      options.onPartialText?.('');
      options.onError('Speech recognition stopped. Type or continue from the captured text.');
      void cancel();
    }
  };

  const start = async () => {
    if (state !== 'idle') throw new Error('Speech capture has already started.');
    state = 'starting';
    try {
      const stop = await options.startAudio(sendFrame);
      stopAudio = stop;
      if (state !== 'starting') {
        await stop();
        return;
      }
      session = await options.openCapture();
      if (state !== 'starting') {
        await session.cancel();
        return;
      }
      removeListener = session.onEvent(handleEvent);
      state = 'active';
      for (const pcm of pendingFrames.splice(0)) sendFrame(pcm);
    } catch (error) {
      options.onError(microphoneStartErrorMessage(error));
      await cancel();
      throw error;
    }
  };

  const finish = async (): Promise<SpeechCaptureFinished> => {
    if (!session || state !== 'active') throw new Error('Speech capture is not active.');
    state = 'finishing';
    try {
      await stopAudio?.();
      stopAudio = null;
      return await session.finish();
    } catch (error) {
      if (!isStopped()) {
        state = 'closed';
        options.onPartialText?.('');
        options.onError('Speech recognition could not finish. Type or continue from the captured text.');
      }
      throw error;
    } finally {
      await cleanup();
    }
  };

  const cancel = async () => {
    if (state === 'closed') return;
    state = 'cancelling';
    options.onPartialText?.('');
    try {
      await stopAudio?.();
      stopAudio = null;
      await session?.cancel();
    } catch {
      // Capture may already have stopped after a provider or renderer error.
    } finally {
      await cleanup();
    }
  };

  return {
    start,
    finish,
    cancel,
    isActive: () => state === 'starting' || state === 'active' || state === 'finishing' || state === 'cancelling',
  };
}

export async function startPcmAudioWorklet(
  sendFrame: (pcm: Uint8Array) => void,
  deviceId = '',
): Promise<() => Promise<void>> {
  const fixture = (window as typeof window & {
    __interviewCoachAudioCaptureFixture?: StartAudioCapture;
  }).__interviewCoachAudioCaptureFixture;
  if (fixture) return fixture(sendFrame, deviceId);
  const media = await navigator.mediaDevices.getUserMedia({
    audio: microphoneAudioConstraints(deviceId),
  });
  let context: AudioContext | null = null;
  let node: AudioWorkletNode | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let mute: GainNode | null = null;
  try {
    context = new AudioContext();
    await context.audioWorklet.addModule('/speech-capture-worklet.js');
    source = context.createMediaStreamSource(media);
    node = new AudioWorkletNode(context, 'interview-coach-pcm16-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
    });
    mute = context.createGain();
    mute.gain.value = 0;
    node.port.onmessage = ({ data }: MessageEvent<{ pcm?: Int16Array } | { type?: string }>) => {
      if ('type' in data && data.type === 'stopped') return;
      const pcm = 'pcm' in data ? data.pcm : undefined;
      if (pcm instanceof Int16Array) {
        sendFrame(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
      }
    };
    source.connect(node);
    node.connect(mute);
    mute.connect(context.destination);
    await context.resume();

    return async () => {
      if (node) {
        const stopped = new Promise<void>((resolve) => {
          const previous = node!.port.onmessage;
          const onStopped = (event: MessageEvent<{ type?: string }>) => {
            previous?.call(node!.port, event);
            if (event.data.type === 'stopped') resolve();
          };
          node!.port.onmessage = onStopped;
          setTimeout(resolve, 250);
        });
        node.port.postMessage('stop');
        await stopped;
      }
      source?.disconnect();
      node?.disconnect();
      mute?.disconnect();
      media.getTracks().forEach((track) => track.stop());
      await context?.close().catch(() => {});
    };
  } catch (error) {
    source?.disconnect();
    node?.disconnect();
    mute?.disconnect();
    media.getTracks().forEach((track) => track.stop());
    await context?.close().catch(() => {});
    throw error;
  }
}
