import { describe, expect, it, vi } from 'vitest';
import {
  appendDictationText,
  createLocalDictationController,
  stopLocalRecognition,
  takeFinalDictationText,
  type LocalRecognition,
  type RecognitionConstructor,
  type RecognitionResultEvent,
} from './dictation';

function createRecognitionStub(availability = 'available') {
  let recognition: StubRecognition | null = null;
  class StubRecognition implements LocalRecognition {
    continuous = false;
    interimResults = false;
    lang = '';
    processLocally = false;
    onresult: LocalRecognition['onresult'] = null;
    onerror: LocalRecognition['onerror'] = null;
    onend: LocalRecognition['onend'] = null;
    start = vi.fn();
    stop = vi.fn();
    abort = vi.fn();

    constructor() {
      recognition = this;
    }
  }
  const available = vi.fn(async () => availability);
  const Constructor = StubRecognition as unknown as RecognitionConstructor;
  Constructor.available = available;
  return {
    Constructor,
    available,
    get recognition() {
      if (!recognition) throw new Error('Recognition has not been created.');
      return recognition;
    },
  };
}

describe('local setup dictation', () => {
  it('returns only newly finalized speech from cumulative browser results', () => {
    const first = takeFinalDictationText({
      results: [
        { 0: { transcript: 'First final' }, isFinal: true },
        { 0: { transcript: 'temporary words' }, isFinal: false },
      ],
    }, 0);
    const second = takeFinalDictationText({
      results: [
        { 0: { transcript: 'First final' }, isFinal: true },
        { 0: { transcript: 'Second final' }, isFinal: true },
      ],
    }, first.finalCount);
    const repeated = takeFinalDictationText({
      results: [
        { 0: { transcript: 'First final' }, isFinal: true },
        { 0: { transcript: 'Second final' }, isFinal: true },
      ],
    }, second.finalCount);

    expect(first).toEqual({ text: 'First final', finalCount: 1 });
    expect(second).toEqual({ text: 'Second final', finalCount: 2 });
    expect(repeated).toEqual({ text: '', finalCount: 2 });
  });

  it('appends only final speech to the latest editable draft', async () => {
    const stub = createRecognitionStub();
    let draft = 'Product manager, behavioral interview';
    const controller = createLocalDictationController({
      getConstructor: () => stub.Constructor,
      onFinalText: (text) => { draft = appendDictationText(draft, text); },
      onStatus: () => {},
      onListeningChange: () => {},
      onPendingChange: () => {},
    });

    await controller.start();
    expect(stub.available).toHaveBeenCalledWith({ langs: ['en-US'], processLocally: true });
    expect(stub.recognition.processLocally).toBe(true);

    const result = (results: Array<{ 0: { transcript: string }; isFinal: boolean }>) => {
      stub.recognition.onresult?.({ results } satisfies RecognitionResultEvent);
    };
    result([
      { 0: { transcript: 'at Acme' }, isFinal: true },
      { 0: { transcript: 'interim words' }, isFinal: false },
    ]);
    draft = `${draft} typed while listening`;
    result([
      { 0: { transcript: 'at Acme' }, isFinal: true },
      { 0: { transcript: 'interim words' }, isFinal: false },
      { 0: { transcript: 'for the platform role' }, isFinal: true },
    ]);

    expect(draft).toBe('Product manager, behavioral interview at Acme typed while listening for the platform role');
  });

  it('stops recognition and ignores late events from that capture', async () => {
    const stub = createRecognitionStub();
    const finalText = vi.fn();
    const status = vi.fn();
    const controller = createLocalDictationController({
      getConstructor: () => stub.Constructor,
      onFinalText: finalText,
      onStatus: status,
      onListeningChange: () => {},
      onPendingChange: () => {},
    });

    await controller.start();
    const oldRecognition = stub.recognition;
    controller.stop('Dictation stopped. You can continue typing.');
    oldRecognition.onresult?.({
      results: [{ 0: { transcript: 'late result' }, isFinal: true }],
    });
    oldRecognition.onerror?.({ error: 'not-allowed' });
    oldRecognition.onend?.();

    expect(oldRecognition.stop).toHaveBeenCalledOnce();
    expect(finalText).not.toHaveBeenCalled();
    expect(status).toHaveBeenLastCalledWith('Dictation stopped. You can continue typing.');
  });

  it('waits for the final browser result before ending recipient capture', async () => {
    const stub = createRecognitionStub();
    const recognition = new stub.Constructor();
    const transcripts: string[] = [];
    recognition.onresult = (event) => {
      const { text } = takeFinalDictationText(event, 0);
      if (text) transcripts.push(text);
    };
    const pending = stopLocalRecognition(recognition);
    expect(recognition.stop).toHaveBeenCalledOnce();
    expect(recognition.abort).not.toHaveBeenCalled();

    recognition.onresult?.({
      results: [{ 0: { transcript: 'Final words' }, isFinal: true }],
    });
    recognition.onend?.();
    await pending;

    expect(transcripts).toEqual(['Final words']);
  });

  it('keeps typing available when local recognition is unavailable or denied', async () => {
    const status = vi.fn();
    const unavailable = createLocalDictationController({
      getConstructor: () => null,
      onFinalText: () => {},
      onStatus: status,
      onListeningChange: () => {},
      onPendingChange: () => {},
    });
    await unavailable.start();
    expect(status).toHaveBeenLastCalledWith('Local speech recognition is unavailable. You can type instead.');

    const stub = createRecognitionStub();
    const denied = createLocalDictationController({
      getConstructor: () => stub.Constructor,
      onFinalText: () => {},
      onStatus: status,
      onListeningChange: () => {},
      onPendingChange: () => {},
    });
    await denied.start();
    stub.recognition.onerror?.({ error: 'not-allowed' });
    expect(status).toHaveBeenLastCalledWith('Microphone access was denied. You can type instead.');
  });
});
