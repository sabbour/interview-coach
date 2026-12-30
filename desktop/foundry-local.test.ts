import { describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import type { AudioSession, IModel, Item, ItemQueue, Request } from 'foundry-local-sdk';
import {
  FoundryLocalChatProvider,
  createFoundryLocalRecognitionStream,
  FOUNDRY_LOCAL_MODEL_ALIAS,
  FOUNDRY_LOCAL_SAMPLE_PHRASE,
  FoundryLocalRuntimeMissingError,
  FoundryLocalSpeech,
  missingFoundryLocalRuntimeFiles,
  readPcm16Wav,
  type FoundryLocalAudioSdk,
} from './foundry-local';

function fakeModel(cached: boolean, load: () => Promise<void> = async () => {}) {
  let isCached = cached;
  return {
    alias: FOUNDRY_LOCAL_MODEL_ALIAS,
    id: `${FOUNDRY_LOCAL_MODEL_ALIAS}-test`,
    path: 'fixture-cache',
    get isCached() { return isCached; },
    isLoaded: async () => cached,
    download: async (progress: (value: number) => void, signal: AbortSignal) => {
      progress(0);
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 0);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        }, { once: true });
      });
      isCached = true;
      progress(100);
    },
    load,
    unload: async () => {},
  } as unknown as IModel;
}

function fakeService(model: IModel) {
  const manager = {
    catalog: { getModel: async () => model },
    dispose: vi.fn(),
  };
  return new FoundryLocalSpeech({
    appDataPath: 'C:\\fixture',
    packaged: false,
    resourcesPath: 'C:\\resources',
    createManager: () => manager as never,
  });
}

describe('Foundry Local shared manager', () => {
  it('uses one manager for speech and chat and leaves disposal to its owner', async () => {
    const model = fakeModel(true);
    const manager = { catalog: { getModel: vi.fn(async () => model) }, dispose: vi.fn() };
    const getManager = vi.fn(() => manager as never);
    const speech = new FoundryLocalSpeech({ appDataPath: 'C:\\fixture', packaged: false, resourcesPath: 'C:\\resources', manager: getManager });
    await speech.initialize();
    await speech.close();
    expect(getManager).toHaveBeenCalledOnce();
    expect(manager.dispose).not.toHaveBeenCalled();
  });
});

async function waitForState(service: FoundryLocalSpeech, state: string) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (service.status().state === state) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`Timed out waiting for model state ${state}.`);
}

describe('Foundry Local model lifecycle', () => {
  it('discovers cached chat models and derives the Chat Completions endpoint', async () => {
    const load = vi.fn(async () => {});
    const model = {
      id: 'qwen3-vl-8b-instruct-generic-cpu:2',
      alias: 'qwen3-vl-8b-instruct',
      variants: [],
      info: {
        alias: 'qwen3-vl-8b-instruct',
        name: 'qwen3-vl-8b-instruct',
        displayName: 'Qwen3 VL 8B Instruct',
        task: 'chat-completion',
        deviceType: 'CPU',
      },
      isCached: true,
      supportsToolCalling: false,
      isLoaded: vi.fn(async () => false),
      load,
    };
    const manager = {
      discoverEps: () => [],
      catalog: {
        getModels: vi.fn(async () => [model]),
        getModel: vi.fn(async () => model),
        getModelVariant: vi.fn(async () => model),
      },
      urls: ['http://127.0.0.1:54722/v1'],
      isWebServiceRunning: false,
      startWebService: vi.fn(() => {
        manager.isWebServiceRunning = true;
      }),
      stopWebService: vi.fn(),
      dispose: vi.fn(),
    };
    const provider = new FoundryLocalChatProvider({
      appDataPath: 'C:\\fixture',
      packaged: false,
      resourcesPath: 'C:\\resources',
      createManager: () => manager as never,
    });

    const discovered = await provider.discover();
    expect(discovered.models).toEqual([{
      alias: 'qwen3-vl-8b-instruct',
      id: 'qwen3-vl-8b-instruct-generic-cpu:2',
      displayName: 'Qwen3 VL 8B Instruct',
      device: 'CPU',
      defaultVariant: true,
      runtimeSetupRequired: false,
      cached: true,
      supportsToolCalling: false,
    }]);
    await expect(provider.start('qwen3-vl-8b-instruct-generic-cpu:2')).resolves.toMatchObject({
      endpoint: 'http://127.0.0.1:54722/v1',
      selectedModel: 'qwen3-vl-8b-instruct-generic-cpu:2',
      serviceRunning: true,
      download: null,
    });
    expect(load).toHaveBeenCalledOnce();
    expect(manager.startWebService).toHaveBeenCalledOnce();
    expect(manager.catalog.getModels).toHaveBeenCalledOnce();
    await expect(provider.start(model.id, 'chat')).resolves.toMatchObject({ endpoint: 'http://127.0.0.1:54722/v1', models: [expect.objectContaining({ id: model.id })] });
    expect(manager.catalog.getModels).toHaveBeenCalledOnce();
  });

  it('keeps true, false, and missing tool capability metadata distinct', async () => {
    const variant = (id: string, supportsToolCalling: boolean | null, deviceType = 'CPU', executionProvider?: string) => ({
      id,
      alias: 'catalog-model',
      info: { alias: 'catalog-model', displayName: id, task: 'chat-completion', deviceType, executionProvider },
      variants: [],
      isCached: id === 'tool-ready' || id === 'gpu-variant',
      supportsToolCalling,
      isLoaded: async () => false,
      load: vi.fn(async () => {}),
    });
    const gpu = variant('gpu-variant', true, 'GPU', 'WebGPUExecutionProvider');
    const npu = variant('npu-variant', false, 'NPU', 'QNNExecutionProvider');
    const decision = { ...gpu, id: 'decision-variant', info: { ...gpu.info, task: 'decision' } };
    const model = variant('catalog-model', null);
    model.info.task = 'embedding';
    model.variants = [
      variant('tool-ready', true),
      variant('plain-only', false),
      variant('unknown', null),
      gpu,
      npu,
      variant('unsupported-nvidia', true, 'GPU', 'CUDAExecutionProvider'),
      { ...gpu, id: 'unrelated-embedding', info: { ...gpu.info, task: 'embedding' } },
    ] as never;
    let gpuRegistered = false;
    const manager = {
      catalog: { getModels: async () => [model, decision], getModelVariant: async (id: string) => {
        if (id === gpu.id) return gpu;
        throw new Error('Unexpected model ID.');
      } },
      discoverEps: () => [
        { name: 'WebGpuExecutionProvider', isRegistered: gpuRegistered },
        { name: 'QNNExecutionProvider', isRegistered: true },
      ],
      downloadAndRegisterEps: vi.fn(async () => {
        gpuRegistered = true;
        return { success: true };
      }),
      urls: ['http://127.0.0.1:54722/v1'],
      isWebServiceRunning: true,
    };
    const provider = new FoundryLocalChatProvider({
      appDataPath: 'C:\\fixture',
      packaged: false,
      resourcesPath: 'C:\\resources',
      createManager: () => manager as never,
    });

    const status = await provider.discover();
    expect(status.models.filter((item) => item.defaultVariant).map((item) => item.id)).toEqual(['tool-ready']);
    expect((await provider.discover('decision')).models).toMatchObject([{ id: decision.id, defaultVariant: true }]);
    expect(status.models.find((item) => item.id === 'unsupported-nvidia')).toMatchObject({
      runtimeUnavailable: true, executionProvider: 'CUDAExecutionProvider', defaultVariant: false,
    });
    expect(status.models.filter((item) => !item.runtimeUnavailable).map(({ id, device, cached, supportsToolCalling, runtimeSetupRequired }) =>
      [id, device, cached, supportsToolCalling, runtimeSetupRequired])).toEqual([
      ['gpu-variant', 'GPU', true, true, true],
      ['tool-ready', 'CPU', true, true, false],
      ['npu-variant', 'NPU', false, false, false],
      ['plain-only', 'CPU', false, false, false],
      ['unknown', 'CPU', false, null, false],
    ]);
    expect(manager.downloadAndRegisterEps).not.toHaveBeenCalled();
    await expect(provider.start(gpu.id)).resolves.toMatchObject({ selectedModel: gpu.id });
    expect(manager.downloadAndRegisterEps).toHaveBeenCalledWith(['WebGpuExecutionProvider']);
    expect(gpu.load).toHaveBeenCalledOnce();
    expect(provider.toolCallingSupport('catalog-model')).toBeNull();
    expect(provider.toolCallingSupport('tool-ready')).toBe(true);
    expect(provider.toolCallingSupport('tool-ready', 'http://127.0.0.1:54722/v1/chat/completions')).toBe(true);
    expect(provider.toolCallingSupport('tool-ready', 'http://127.0.0.1:54723/v1/chat/completions')).toBeNull();
    expect(provider.toolCallingSupport('plain-only')).toBe(false);
    expect(provider.toolCallingSupport('unknown')).toBeNull();
    provider.markToolCallingUnsupported('tool-ready');
    expect(provider.toolCallingSupport('tool-ready')).toBe(false);
  });

  it('downloads a model with progress and cancels through the SDK', async () => {
    let cached = false;
    let downloadCount = 0;
    const model = {
      id: 'downloadable',
      alias: 'downloadable',
      info: { alias: 'downloadable', displayName: 'Downloadable', task: 'chat-completion' },
      variants: [],
      get isCached() { return cached; },
      supportsToolCalling: true,
      download: vi.fn(async (progress: (value: number) => void, signal: AbortSignal) => {
        downloadCount += 1;
        progress(25);
        await (downloadCount === 1
          ? Promise.resolve()
          : new Promise<void>((_resolve, reject) => signal.addEventListener(
              'abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true },
            )));
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        cached = true;
        progress(100);
      }),
    };
    const manager = {
      discoverEps: () => [],
      catalog: {
        getModels: vi.fn(async () => [model]),
        getModelVariant: vi.fn(async () => model),
      },
      urls: [],
      isWebServiceRunning: false,
    };
    const provider = new FoundryLocalChatProvider({
      appDataPath: 'C:\\fixture',
      packaged: false,
      resourcesPath: 'C:\\resources',
      createManager: () => manager as never,
    });

    const started = await provider.download('downloadable');
    expect(started.download).toMatchObject({
      modelId: 'downloadable',
      state: 'downloading',
      progress: 100,
    });
    await vi.waitFor(() => expect(provider.discover()).resolves.toMatchObject({
      download: { state: 'completed', progress: 100 },
    }));

    cached = false;
    const pendingDownload = await provider.download('downloadable');
    expect(pendingDownload.models[0].cached).toBe(false);
    await provider.cancelDownload();
    await vi.waitFor(() => expect(provider.discover()).resolves.toMatchObject({
      download: { state: 'cancelled' },
    }));
  });

  it('bundles the spoken test as 16 kHz mono 16-bit PCM', async () => {
    const pcm = await readPcm16Wav(path.resolve('public', 'audio', 'transcription-test.wav'));
    expect(pcm.byteLength).toBeGreaterThan(10_000);
    expect(pcm.byteLength % 2).toBe(0);
  });

  it('loads a cached model before reporting ready', async () => {
    const load = vi.fn(async () => {});
    const service = fakeService(fakeModel(true, load));
    await service.initialize();
    expect(load).toHaveBeenCalledOnce();
    expect(service.status()).toMatchObject({
      backend: 'foundry-local',
      state: 'ready',
      cached: true,
      ready: true,
    });
  });

  it('downloads with progress, loads, and supports cancellation', async () => {
    const service = fakeService(fakeModel(false));
    await service.initialize();
    expect(service.status().state).toBe('not-downloaded');
    service.startDownload();
    await waitForState(service, 'ready');
    expect(service.status()).toMatchObject({ cached: true, ready: true, progress: 100 });

    const pending = fakeService(fakeModel(false));
    await pending.initialize();
    pending.startDownload();
    pending.cancelDownload();
    await waitForState(pending, 'not-downloaded');
    expect(pending.status().ready).toBe(false);
  });

  it('keeps a failed model unavailable until retry succeeds', async () => {
    let attempts = 0;
    const service = fakeService(fakeModel(true, async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('native failure');
    }));
    await service.initialize();
    expect(service.status()).toMatchObject({ state: 'error', ready: false });
    expect(service.status().message).toContain('Reason: native failure.');
    service.retry();
    await waitForState(service, 'ready');
    expect(attempts).toBe(2);
  });

  it('names the missing Windows runtime files', () => {
    const libraryPath = 'C:\\app\\prebuilds\\win32-arm64';
    const present = new Set([path.join(libraryPath, 'foundry_local.dll')]);
    expect(missingFoundryLocalRuntimeFiles(libraryPath, 'win32', (file) => present.has(file)))
      .toEqual(['onnxruntime.dll', 'onnxruntime-genai.dll']);
    expect(missingFoundryLocalRuntimeFiles(libraryPath, 'linux', () => false)).toEqual([]);
  });

  it('shows the native load cause and recovers on retry', async () => {
    const libraryPath = 'C:\\app\\prebuilds\\win32-arm64';
    const failures: Error[] = [
      new FoundryLocalRuntimeMissingError(['onnxruntime-genai.dll']),
      new Error(`Failed to configure native loader: Failed to pre-load native library at ${libraryPath}\\foundry_local.dll: `
        + `LoadLibraryExW failed for '${libraryPath}\\foundry_local.dll': The specified procedure could not be found. (code 127)`),
    ];
    const manager = { catalog: { getModel: async () => fakeModel(true) }, dispose: vi.fn() };
    const service = new FoundryLocalSpeech({
      appDataPath: 'C:\\fixture',
      packaged: true,
      resourcesPath: 'C:\\resources',
      createManager: () => {
        const failure = failures.shift();
        if (failure) throw failure;
        return manager as never;
      },
    });

    await service.initialize();
    expect(service.status()).toMatchObject({ state: 'error', ready: false });
    expect(service.status().message).toBe(
      'Local speech files are missing: onnxruntime-genai.dll. Reinstall Interview Coach. Then select Retry in Settings.',
    );

    service.retry();
    await waitForState(service, 'error');
    expect(service.status().message).toBe(
      'Local speech could not load foundry_local.dll. Reason: The specified procedure could not be found. (code 127) '
        + 'Reinstall Interview Coach. Then select Retry in Settings.',
    );

    service.retry();
    await waitForState(service, 'ready');
    expect(service.status()).toMatchObject({ cached: true, ready: true });
  });

  it('fails the transcription test when no expected words are returned', async () => {
    const queue = {
      finished: false,
      push: vi.fn(),
      markFinished() { queue.finished = true; },
      dispose: vi.fn(),
    };
    const stream = {
      response: Promise.resolve({ finishReason: 'stop', output: [{ type: 'speechResult', text: '', segments: [] }] }),
      async *[Symbol.asyncIterator]() {},
    };
    const session = { processStreamingRequest: () => stream, dispose: vi.fn() };
    const request = {
      addItem: vi.fn(function addItem(this: object) { return this; }),
      setOptions: vi.fn(function setOptions(this: object) { return this; }),
    };
    const service = new FoundryLocalSpeech({
      appDataPath: 'C:\\fixture',
      packaged: false,
      resourcesPath: 'C:\\resources',
      samplePcmPath: path.resolve('public', 'audio', 'transcription-test.wav'),
      createManager: () => ({
        catalog: { getModel: async () => fakeModel(true) },
        dispose: vi.fn(),
      }) as never,
      audioSdk: {
        audioSession: () => session,
        itemQueue: () => queue,
        request: () => request,
        audioDescriptor: () => ({ type: 'audio' }),
        bytes: (data: Uint8Array) => ({ type: 'bytes', data }),
      } as unknown as FoundryLocalAudioSdk,
    });

    await service.initialize();
    await expect(service.testTranscription()).rejects.toThrow('no expected words');
  }, 10_000);

  it('accepts the expected spoken sample transcript', async () => {
    const queue = {
      finished: false,
      push: vi.fn(),
      markFinished() { queue.finished = true; },
      dispose: vi.fn(),
    };
    const stream = {
      response: Promise.resolve({
        finishReason: 'stop',
        output: [{ type: 'speechResult', text: FOUNDRY_LOCAL_SAMPLE_PHRASE, segments: [{ kind: 'final' }] }],
      }),
      async *[Symbol.asyncIterator]() {},
    };
    const service = new FoundryLocalSpeech({
      appDataPath: 'C:\\fixture',
      packaged: false,
      resourcesPath: 'C:\\resources',
      samplePcmPath: path.resolve('public', 'audio', 'transcription-test.wav'),
      createManager: () => ({
        catalog: { getModel: async () => fakeModel(true) },
        dispose: vi.fn(),
      }) as never,
      audioSdk: {
        audioSession: () => ({ processStreamingRequest: () => stream, dispose: vi.fn() }),
        itemQueue: () => queue,
        request: () => ({
          addItem: vi.fn(function addItem(this: object) { return this; }),
          setOptions: vi.fn(function setOptions(this: object) { return this; }),
        }),
        audioDescriptor: () => ({ type: 'audio' }),
        bytes: (data: Uint8Array) => ({ type: 'bytes', data }),
      } as unknown as FoundryLocalAudioSdk,
    });

    await service.initialize();
    await expect(service.testTranscription()).resolves.toMatchObject({
      ok: true,
      transcript: FOUNDRY_LOCAL_SAMPLE_PHRASE,
      finalSegments: 1,
    });
  }, 10_000);
});

describe('Foundry Local PCM session', () => {
  it('uses completed response text when the SDK emits no final stream segments', async () => {
    let finishQueue!: () => void;
    const queue = {
      finished: false,
      push: vi.fn(),
      markFinished: () => {
        queue.finished = true;
        finishQueue();
      },
      dispose: vi.fn(),
    };
    const fakeStream = {
      response: Promise.resolve({
        finishReason: 'stop',
        output: [{
          type: 'speechResult',
          text: FOUNDRY_LOCAL_SAMPLE_PHRASE,
          segments: [{ kind: 'final' }],
        }],
      }),
      async *[Symbol.asyncIterator]() {
        await new Promise<void>((resolve) => { finishQueue = resolve; });
      },
    };
    const session = {
      processStreamingRequest: () => fakeStream,
      dispose: vi.fn(),
    };
    const sdk = {
      audioSession: () => session,
      itemQueue: () => queue,
      request: () => ({
        addItem: vi.fn(function addItem(this: object) { return this; }),
        setOptions: vi.fn(function setOptions(this: object) { return this; }),
      }),
      audioDescriptor: () => ({ type: 'audio' }),
      bytes: (data: Uint8Array) => ({ type: 'bytes', data }),
    } as unknown as FoundryLocalAudioSdk;
    const stream = createFoundryLocalRecognitionStream({} as IModel, sdk);
    const finals: string[] = [];

    await stream.start({
      partial: () => {},
      final: (text) => finals.push(text),
      error: () => { throw new Error('unexpected recognition error'); },
    });
    stream.write(new Uint8Array([0, 128]).buffer);
    await stream.finish();

    expect(finals).toEqual([FOUNDRY_LOCAL_SAMPLE_PHRASE]);
  });

  it('shows live words from streamed token deltas before the final text', async () => {
    // Shape captured from nemotron-speech-streaming-en-0.6b: kind "none" token deltas, no partial or final items.
    const deltas = [' Th', 'is', ' s', 'am', 'ple', ' v', 'o', 'ice'];
    let finishQueue!: () => void;
    const queue = {
      finished: false,
      push: vi.fn(),
      markFinished: () => {
        queue.finished = true;
        finishQueue();
      },
      dispose: vi.fn(),
    };
    const fakeStream = {
      response: Promise.resolve({
        finishReason: 'stop',
        output: [{
          type: 'speechResult',
          text: ' This sample voice',
          segments: deltas.map((text) => ({ type: 'speechSegment', kind: 'none', text })),
        }],
      }),
      async *[Symbol.asyncIterator]() {
        for (const text of deltas) {
          yield { type: 'speechSegment', kind: 'none', text, utteranceStart: false, words: [] };
        }
        await new Promise<void>((resolve) => { finishQueue = resolve; });
      },
    };
    const sdk = {
      audioSession: () => ({ processStreamingRequest: () => fakeStream, dispose: vi.fn() }),
      itemQueue: () => queue,
      request: () => ({
        addItem: vi.fn(function addItem(this: object) { return this; }),
        setOptions: vi.fn(function setOptions(this: object) { return this; }),
      }),
      audioDescriptor: () => ({ type: 'audio' }),
      bytes: (data: Uint8Array) => ({ type: 'bytes', data }),
    } as unknown as FoundryLocalAudioSdk;
    const stream = createFoundryLocalRecognitionStream({} as IModel, sdk);
    const events: string[] = [];

    await stream.start({
      partial: (text) => events.push(`partial:${text}`),
      final: (text) => events.push(`final:${text}`),
      error: () => events.push('error'),
    });
    stream.write(new Uint8Array([0, 128]).buffer);
    await vi.waitFor(() => expect(events).toHaveLength(deltas.length));

    expect(events).toEqual([
      'partial:Th',
      'partial:This',
      'partial:This s',
      'partial:This sam',
      'partial:This sample',
      'partial:This sample v',
      'partial:This sample vo',
      'partial:This sample voice',
    ]);

    await stream.finish();

    expect(events.slice(deltas.length)).toEqual(['final:This sample voice']);
  });

  it('sends PCM to the streaming queue and returns final segments in order', async () => {
    let finishQueue!: () => void;
    const frameBytes: Uint8Array[] = [];
    const queue = {
      finished: false,
      push: (item: { data?: Uint8Array }) => {
        if (item.data) frameBytes.push(item.data);
      },
      markFinished: () => {
        queue.finished = true;
        finishQueue();
      },
      dispose: vi.fn(),
    };
    const fakeStream = {
      response: Promise.resolve({ finishReason: 'stop', output: [] }),
      async *[Symbol.asyncIterator]() {
        await new Promise<void>((resolve) => { finishQueue = resolve; });
        yield { type: 'speechSegment', kind: 'partial', text: 'I shipped', utteranceStart: true, words: [] };
        yield { type: 'speechSegment', kind: 'final', text: 'I shipped the change.', utteranceStart: true, words: [] };
        yield { type: 'speechSegment', kind: 'final', text: 'It improved adoption.', utteranceStart: false, words: [] };
      },
    };
    const session = {
      processStreamingRequest: () => fakeStream,
      dispose: vi.fn(),
    };
    const request = {
      addItem: vi.fn(function addItem(this: object) { return this; }),
      setOptions: vi.fn(function setOptions(this: object) { return this; }),
    };
    const sdk = {
      audioSession: () => session,
      itemQueue: () => queue,
      request: () => request,
      audioDescriptor: () => ({ type: 'audio' }),
      bytes: (data: Uint8Array) => ({ type: 'bytes', data }),
    } as unknown as FoundryLocalAudioSdk;
    const stream = createFoundryLocalRecognitionStream({} as IModel, sdk);
    const events: string[] = [];

    await stream.start({
      partial: (text) => events.push(`partial:${text}`),
      final: (text) => events.push(`final:${text}`),
      error: () => events.push('error'),
    });
    stream.write(new Uint8Array([0, 0, 1, 0]).buffer);
    stream.write(new Uint8Array([2, 0, 3, 0]).buffer);
    await stream.finish();

    expect(frameBytes.map((frame) => [...frame])).toEqual([[0, 0, 1, 0], [2, 0, 3, 0]]);
    expect(events).toEqual([
      'partial:I shipped',
      'final:I shipped the change.',
      'final:It improved adoption.',
    ]);
    expect(queue.dispose).toHaveBeenCalledOnce();
    expect(session.dispose).toHaveBeenCalledOnce();
  });
});
