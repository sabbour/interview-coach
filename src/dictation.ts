export type RecognitionResultEvent = {
  results: ArrayLike<{
    0: { transcript: string };
    isFinal: boolean;
  }>;
};

export type LocalRecognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  processLocally?: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
};

export type RecognitionConstructor = {
  new (): LocalRecognition;
  available?: (options: {
    langs: string[];
    processLocally: boolean;
  }) => Promise<string>;
};

export type DictationController = {
  isActive: () => boolean;
  start: () => Promise<void>;
  stop: (status?: string) => void;
  dispose: () => void;
};

export function stopLocalRecognition(recognition: LocalRecognition, timeoutMs = 750) {
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    const onEnd = recognition.onend;
    const onError = recognition.onerror;
    const settle = () => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      if (recognition.onend === handleEnd) recognition.onend = onEnd;
      if (recognition.onerror === handleError) recognition.onerror = onError;
      resolve();
    };
    const handleEnd = () => {
      onEnd?.();
      settle();
    };
    const handleError = (event: { error: string }) => {
      onError?.(event);
      settle();
    };
    recognition.onend = handleEnd;
    recognition.onerror = handleError;
    timer = setTimeout(settle, timeoutMs);
    try {
      recognition.stop();
    } catch {
      settle();
    }
  });
}

export function recognitionConstructor(): RecognitionConstructor | null {
  const speechWindow = window as typeof window & {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition ?? null;
}

export function appendDictationText(draft: string, transcript: string) {
  const text = transcript.trim();
  if (!text) return draft;
  if (!draft || /\s$/.test(draft)) return `${draft}${text}`;
  return `${draft} ${text}`;
}

export function takeFinalDictationText(event: RecognitionResultEvent, previousFinalCount: number) {
  const finalResults = Array.from(event.results)
    .filter((result) => result.isFinal)
    .map((result) => result[0].transcript.trim())
    .filter(Boolean);
  return {
    text: finalResults.slice(previousFinalCount).join(' '),
    finalCount: finalResults.length,
  };
}

export function createLocalDictationController({
  getConstructor,
  onFinalText,
  onStatus,
  onListeningChange,
  onPendingChange,
}: {
  getConstructor: () => RecognitionConstructor | null;
  onFinalText: (text: string) => void;
  onStatus: (status: string) => void;
  onListeningChange: (listening: boolean) => void;
  onPendingChange: (pending: boolean) => void;
}): DictationController {
  let recognition: LocalRecognition | null = null;
  let pending = false;
  let generation = 0;
  let finalResultCount = 0;

  const isActive = () => pending || recognition !== null;

  const clearState = () => {
    pending = false;
    onPendingChange(false);
    onListeningChange(false);
  };

  const stop = (status?: string) => {
    if (!isActive()) return;
    generation += 1;
    const activeRecognition = recognition;
    recognition = null;
    clearState();
    try {
      activeRecognition?.stop();
    } catch {
      // Recognition can already be stopped by the browser.
    }
    if (status) onStatus(status);
  };

  const dispose = () => {
    generation += 1;
    const activeRecognition = recognition;
    recognition = null;
    pending = false;
    try {
      activeRecognition?.stop();
    } catch {
      // Recognition can already be stopped by the browser.
    }
  };

  const start = async () => {
    if (isActive()) return;
    const request = ++generation;
    pending = true;
    onPendingChange(true);
    onStatus('Checking local speech recognition…');

    const fail = (message: string) => {
      if (request !== generation) return;
      clearState();
      onStatus(message);
    };

    try {
      const Constructor = getConstructor();
      if (!Constructor?.available) {
        fail('Local speech recognition is unavailable. You can type instead.');
        return;
      }

      const availability = await Constructor.available({
        langs: ['en-US'],
        processLocally: true,
      });
      if (request !== generation) return;
      if (availability !== 'available') {
        fail('Local speech recognition is unavailable. You can type instead.');
        return;
      }

      const nextRecognition = new Constructor();
      if (!('processLocally' in nextRecognition)) {
        fail('This browser cannot keep speech recognition on-device. You can type instead.');
        return;
      }
      nextRecognition.processLocally = true;
      if (!nextRecognition.processLocally) {
        fail('On-device recognition could not start. You can type instead.');
        return;
      }

      nextRecognition.lang = 'en-US';
      nextRecognition.continuous = true;
      nextRecognition.interimResults = true;
      finalResultCount = 0;
      recognition = nextRecognition;
      nextRecognition.onresult = (event) => {
        if (request !== generation || recognition !== nextRecognition) return;
        const next = takeFinalDictationText(event, finalResultCount);
        finalResultCount = next.finalCount;
        if (next.text) onFinalText(next.text);
      };
      nextRecognition.onerror = (event) => {
        if (request !== generation || recognition !== nextRecognition) return;
        recognition = null;
        clearState();
        onStatus(event.error === 'not-allowed'
          ? 'Microphone access was denied. You can type instead.'
          : 'Local dictation stopped. You can type instead.');
      };
      nextRecognition.onend = () => {
        if (request !== generation || recognition !== nextRecognition) return;
        recognition = null;
        clearState();
        onStatus('Dictation stopped. You can type or start again.');
      };
      nextRecognition.start();
      if (request !== generation || recognition !== nextRecognition) return;
      pending = false;
      onPendingChange(false);
      onListeningChange(true);
      onStatus('Listening');
    } catch (error) {
      if (request === generation) recognition = null;
      const denied = error instanceof Error && error.name === 'NotAllowedError';
      fail(denied
        ? 'Microphone access was denied. You can type instead.'
        : 'Dictation could not start. You can type instead.');
    }
  };

  return { isActive, start, stop, dispose };
}
