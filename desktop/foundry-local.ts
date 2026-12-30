import path from 'node:path';
import { cpus, freemem, homedir, totalmem } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { existsSync, readdirSync } from 'node:fs';
import { readFile, readdir, stat, statfs } from 'node:fs/promises';
import {
  AudioSession,
  DecisionSession,
  FoundryLocalManager,
  Item,
  ItemQueue,
  Request,
  type DecisionRequest,
  type IModel,
  type StreamingResponse,
} from 'foundry-local-sdk';
import type { FoundryLocalChatStatusReply, FoundryLocalModelKind } from './contracts';

export const FOUNDRY_LOCAL_MODEL_ALIAS = 'nemotron-speech-streaming-en-0.6b';
export const FOUNDRY_LOCAL_SAMPLE_RATE = 16_000;
export const FOUNDRY_LOCAL_SAMPLE_PHRASE = 'This sample voice recording is used for testing speech recognition systems.';
export type FoundryLocalModelStatus = {
  backend: 'foundry-local' | 'fixture' | 'unavailable';
  state: 'initializing' | 'not-downloaded' | 'downloading' | 'loading' | 'ready' | 'error';
  model: string;
  downloadMb?: number;
  progress: number | null;
  cached: boolean;
  ready: boolean;
  message: string;
};
export type LocalRecognitionEvents = {
  partial: (text: string) => void;
  final: (text: string) => void;
  error: () => void;
};
export type LocalRecognitionStream = {
  start: (events: LocalRecognitionEvents) => Promise<void>;
  write: (pcm: ArrayBuffer) => void;
  finish: () => Promise<void>;
  cancel: () => Promise<void>;
};
export type FoundryLocalAudioSdk = {
  audioSession: (model: IModel) => AudioSession;
  itemQueue: () => ItemQueue;
  request: () => Request;
  audioDescriptor: typeof Item.audioDescriptor;
  bytes: typeof Item.bytes;
};
const defaultAudioSdk: FoundryLocalAudioSdk = {
  audioSession: (model) => new AudioSession(model),
  itemQueue: () => new ItemQueue(),
  request: () => new Request(),
  audioDescriptor: Item.audioDescriptor,
  bytes: Item.bytes,
};
const SAMPLE_RATE = 16_000;
const FRAME_SAMPLES = 320;

async function windowsAccelerators() {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return {};
  const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const { stdout } = await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command', `
      $ErrorActionPreference = 'Stop'
      [Console]::OutputEncoding = [Text.Encoding]::UTF8
      $gpu = Get-CimInstance Win32_VideoController -Filter "Status='OK'"
      $npu = Get-CimInstance Win32_PnPEntity -Filter "Status='OK' AND (PNPClass='ComputeAccelerator' OR PNPClass='NeuralProcessor')"
      @{ gpu = $gpu.Name -join ', '; npu = $npu.Name -join ', ' } | ConvertTo-Json -Compress
    `], { windowsHide: true, timeout: 5000 });
    const devices = JSON.parse(stdout);
    return { gpu: String(devices.gpu || ''), npu: String(devices.npu || '') };
  } catch {
    console.warn('Windows could not report the GPU and NPU.');
    return {};
  }
}

async function cachedModelBytes(directory: string) {
  const files = await readdir(directory, { recursive: true, withFileTypes: true });
  let bytes = 0;
  for (const file of files) {
    if (file.isFile()) bytes += (await stat(path.join(file.parentPath, file.name))).size;
  }
  return bytes;
}

export class FoundryLocalChatProvider {
  private accelerators?: ReturnType<typeof windowsAccelerators>;
  private cacheDir = '';
  private manager: FoundryLocalManager | null = null;
  private readonly selectedModels = new Map<FoundryLocalModelKind, string>();
  private readonly starts = new Map<string, Promise<FoundryLocalChatStatusReply>>();
  private readonly toolCallingByModel = new Map<string, boolean | null>();
  private readonly toolCallingOverrides = new Map<string, boolean>();
  private downloadController: AbortController | null = null;
  private downloadModelId: string | null = null;
  private downloadStatus: FoundryLocalChatStatusReply['download'] = null;
  private downloadKind: FoundryLocalModelKind = 'chat';

  constructor(private readonly options: {
    appDataPath: string;
    packaged: boolean;
    resourcesPath: string;
    createManager?: (config: Parameters<typeof FoundryLocalManager.create>[0]) => FoundryLocalManager;
    modelCacheDir?: string;
  }) {}

  getManager() {
    if (this.manager) return this.manager;
    const createManager = this.options.createManager ?? createFoundryLocalManager;
    const dataPath = path.join(this.options.appDataPath, 'foundry-local');
    this.cacheDir = this.options.modelCacheDir ?? modelCacheForPicker(path.join(dataPath, 'models'));
    this.manager = createManager({
      appName: 'InterviewCoach',
      appDataDir: dataPath,
      modelCacheDir: this.cacheDir,
      logsDir: path.join(dataPath, 'logs'),
      libraryPath: resolveFoundryLocalLibraryPath(this.options),
      useSharedHost: true,
      disableNonessentialTelemetry: true,
      logLevel: 'error',
    });
    return this.manager;
  }

  private executionProviders(manager: FoundryLocalManager) {
    return new Map(manager.discoverEps().map((provider) => [provider.name.toLowerCase(), provider]));
  }

  private modelRuntime(model: IModel, providers: ReturnType<FoundryLocalChatProvider['executionProviders']>) {
    const { runtime, deviceType, executionProvider } = model.info;
    const device = runtime?.deviceType ?? deviceType;
    const provider = (runtime?.executionProvider ?? executionProvider)?.toLowerCase();
    const ep = provider ? providers.get(provider) : undefined;
    return {
      device,
      ep,
      compatible: (device !== 'GPU' && device !== 'NPU') || Boolean(ep),
    };
  }

  async discover(kind: FoundryLocalModelKind = 'chat', includeHardware = false): Promise<FoundryLocalChatStatusReply> {
    const manager = this.getManager();
    const executionProviders = this.executionProviders(manager);
    const models = await manager.catalog.getModels();
    const variants = models.flatMap((model) => {
      const modelVariants = model.variants;
      const choices = (modelVariants.length ? modelVariants : [model]).flatMap((choice) => {
        if (!matchesModelTask(choice, kind, model)) return [];
        const { device, ep, compatible } = this.modelRuntime(choice, executionProviders);
        const { fileSizeMb, executionProvider, runtime, contextLength } = choice.info;
        return [{
          alias: choice.alias || choice.info.alias || model.alias || model.info.alias,
          id: choice.id,
          displayName: choice.info.displayName || model.info.displayName || choice.alias,
          device: device === 'GPU' || device === 'NPU' || device === 'CPU' ? device : null,
          runtimeSetupRequired: ep?.isRegistered === false,
          ...(!compatible ? { runtimeUnavailable: true } : {}),
          executionProvider: runtime?.executionProvider ?? executionProvider,
          downloadMb: fileSizeMb && fileSizeMb > 0 ? fileSizeMb : undefined,
          contextLength: contextLength && contextLength > 0 ? contextLength : undefined,
          cached: choice.isCached,
          supportsToolCalling: this.toolCallingOverrides.get(choice.id) ?? choice.supportsToolCalling ?? null,
        }];
      });
      const available = choices.filter((choice) => !choice.runtimeUnavailable);
      const preferred = available.find((choice) => choice.id === model.id && choice.cached)
        ?? available.find((choice) => choice.cached)
        ?? available.find((choice) => choice.id === model.id)
        ?? available[0] ?? choices[0];
      return choices.map((choice) => ({ ...choice, defaultVariant: choice === preferred }));
    })
      .filter((model, index, all) => model.id && all.findIndex((other) => other.id === model.id) === index)
      .sort((a, b) => Number(b.cached) - Number(a.cached)
        || Number(a.device === 'CPU') - Number(b.device === 'CPU')
        || a.alias.localeCompare(b.alias));
    if (kind === 'chat') {
      this.toolCallingByModel.clear();
      for (const model of variants) this.toolCallingByModel.set(model.id, model.supportsToolCalling);
    }
    const status = this.status(kind, variants);
    if (includeHardware || this.accelerators) {
      this.accelerators ??= windowsAccelerators();
      const disk = await statfs(existsSync(this.cacheDir) ? this.cacheDir : path.dirname(this.cacheDir))
        .catch(() => undefined);
      status.hardware = {
        ...await this.accelerators,
        cpu: cpus()[0]?.model || process.arch,
        freeRam: freemem(), totalRam: totalmem(),
        freeDisk: disk ? disk.bavail * disk.bsize : undefined,
      };
      for (const variant of status.models) {
        if (status.download?.state === 'downloading') break;
        if (!variant.cached) continue;
        try {
          const model = await manager.catalog.getModelVariant(variant.id);
          variant.cachedBytes = await cachedModelBytes(model.path);
        } catch {
          console.warn('Foundry Local could not measure the cached model files.');
        }
      }
    }
    return status;
  }

  private status(kind: FoundryLocalModelKind, models: FoundryLocalChatStatusReply['models'] = []): FoundryLocalChatStatusReply {
    const manager = this.getManager();
    return {
      endpoint: this.endpoint(manager.urls), models, selectedModel: this.selectedModels.get(kind) ?? null,
      serviceRunning: manager.isWebServiceRunning,
      download: this.downloadKind === kind ? this.downloadStatus : null,
    };
  }

  private async loadModel(modelId: string, kind: FoundryLocalModelKind) {
    const manager = this.getManager();
    const model = await manager.catalog.getModelVariant(modelId);
    if (!matchesModelTask(model, kind)) throw new TypeError('The model does not support this task.');
    const { device, ep, compatible } = this.modelRuntime(model, this.executionProviders(manager));
    if (!compatible) throw new TypeError(`No compatible ${device} runtime was found.`);
    if (!model.isCached) {
      throw new TypeError('The selected model is not downloaded.');
    }
    if (ep?.isRegistered === false) {
      const result = await manager.downloadAndRegisterEps([ep.name]);
      if (!result.success) throw new TypeError(`The ${device} runtime could not be installed.`);
    }
    if (!await model.isLoaded()) await model.load();
    return model;
  }

  start(modelId: string, kind: FoundryLocalModelKind = 'chat'): Promise<FoundryLocalChatStatusReply> {
    const key = `${kind}:${modelId}`;
    const pending = this.starts.get(key);
    if (pending) return pending;
    const operation = this.loadModel(modelId, kind).then(async (model) => {
      const manager = this.getManager();
      if (kind === 'chat') {
        if (!manager.isWebServiceRunning) manager.startWebService();
        if (!this.endpoint(manager.urls)) throw new TypeError('Foundry Local did not expose a loopback endpoint.');
      }
      this.selectedModels.set(kind, model.id);
      if (kind === 'chat') this.toolCallingByModel.set(model.id, this.toolCallingOverrides.get(model.id)
        ?? model.supportsToolCalling ?? null);
      const device = model.info.runtime?.deviceType ?? model.info.deviceType;
      return this.status(kind, [{
        alias: model.alias || model.info.alias, id: model.id, displayName: model.info.displayName || model.info.name || model.alias,
        device: device === 'GPU' || device === 'NPU' || device === 'CPU' ? device : null,
        defaultVariant: true, runtimeSetupRequired: false, cached: true,
        supportsToolCalling: this.toolCallingOverrides.get(model.id) ?? model.supportsToolCalling ?? null,
      }]);
    }).finally(() => { this.starts.delete(key); });
    this.starts.set(key, operation);
    return operation;
  }

  async decide(modelId: string, request: DecisionRequest, signal: AbortSignal) {
    signal.throwIfAborted();
    const model = await this.loadModel(modelId, 'decision');
    signal.throwIfAborted();
    const session = new DecisionSession(model);
    try {
      return await session.decide(request, { signal });
    } finally {
      session.dispose();
    }
  }

  toolCallingSupport(modelId: string, endpoint?: string): boolean | null {
    if (endpoint !== undefined) {
      if (!this.manager?.isWebServiceRunning) return null;
      const base = this.endpoint(this.manager.urls);
      if (!base || (endpoint !== base && endpoint !== `${base}/chat/completions`)) return null;
    }
    return this.toolCallingByModel.get(modelId) ?? null;
  }

  markToolCallingUnsupported(modelId: string) {
    this.toolCallingOverrides.set(modelId, false);
    this.toolCallingByModel.set(modelId, false);
  }

  async download(modelId: string, kind: FoundryLocalModelKind = 'chat'): Promise<FoundryLocalChatStatusReply> {
    const manager = this.getManager();
    const model = await manager.catalog.getModelVariant(modelId);
    if (!matchesModelTask(model, kind)) throw new TypeError('The model does not support this task.');
    const { device, compatible } = this.modelRuntime(model, this.executionProviders(manager));
    if (!compatible) throw new TypeError(`No compatible ${device} runtime was found.`);
    if (model.isCached) return this.discover(kind);
    if (this.downloadController) throw new TypeError('A Foundry Local model download is already active.');
    const controller = new AbortController();
    this.downloadController = controller;
    this.downloadModelId = model.id || modelId;
    this.downloadKind = kind;
    this.downloadStatus = {
      modelId: this.downloadModelId,
      state: 'downloading',
      progress: 0,
      message: 'Downloading the model.',
    };
    void model.download((progress) => {
      if (this.downloadController !== controller) return;
      this.downloadStatus = {
        modelId: this.downloadModelId!,
        state: 'downloading',
        progress: Math.max(0, Math.min(100, progress)),
        message: 'Downloading the model.',
      };
    }, controller.signal).then(() => {
      if (this.downloadController !== controller) return;
      this.downloadStatus = {
        modelId: this.downloadModelId!,
        state: 'completed',
        progress: 100,
        message: 'Model download completed.',
      };
      this.downloadController = null;
    }).catch(() => {
      if (this.downloadController !== controller) return;
      this.downloadStatus = {
        modelId: this.downloadModelId!,
        state: controller.signal.aborted ? 'cancelled' : 'error',
        progress: controller.signal.aborted ? null : 0,
        message: controller.signal.aborted
          ? 'Model download stopped.'
          : 'The model could not be downloaded.',
      };
      this.downloadController = null;
    });
    return this.discover(kind);
  }

  async cancelDownload() {
    this.downloadController?.abort();
    return this.discover(this.downloadKind);
  }

  async retryDownload(modelId: string, kind: FoundryLocalModelKind = 'chat') {
    return this.download(modelId, kind);
  }

  close() {
    this.downloadController?.abort();
    this.downloadController = null;
    this.downloadModelId = null;
    if (!this.manager) return;
    if (this.manager.isWebServiceRunning) this.manager.stopWebService();
    this.manager.dispose();
    this.manager = null;
    this.selectedModels.clear();
  }

  private endpoint(urls: readonly string[]) {
    for (const candidate of urls) {
      try {
        const url = new URL(candidate);
        if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost' && url.hostname !== '[::1]') continue;
        url.pathname = '/v1';
        url.search = '';
        url.hash = '';
        return url.href;
      } catch {
        // Ignore non-URL values exposed by native discovery.
      }
    }
    return '';
  }
}

function matchesModelTask(model: IModel, kind: FoundryLocalModelKind, parent?: IModel) {
  const task = (model.info.task || parent?.info.task)?.toLowerCase() ?? '';
  if (kind === 'decision') return task === 'decision';
  return task.includes('chat') || task === 'coding'
    || !!(model.capabilities ?? parent?.capabilities)?.toLowerCase().includes('chat');
}

function modelCacheForPicker(previous: string) {
  if (existsSync(previous) && readdirSync(previous, { withFileTypes: true }).some((publisher) =>
    publisher.isDirectory() && readdirSync(path.join(previous, publisher.name), { withFileTypes: true }).some((entry) =>
      entry.isDirectory() && !entry.name.startsWith(`${FOUNDRY_LOCAL_MODEL_ALIAS}-`)))) {
    return previous;
  }
  return path.join(homedir(), '.foundry', 'cache', 'models');
}

export function resolveFoundryLocalLibraryPath(options: {
  packaged: boolean;
  resourcesPath: string;
  platform?: NodeJS.Platform;
  arch?: string;
}) {
  const packageRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    '..',
    'node_modules',
    'foundry-local-sdk',
  );
  const runtimeRoot = options.packaged
    ? path.join(options.resourcesPath, 'app.asar.unpacked', 'node_modules', 'foundry-local-sdk')
    : packageRoot;
  return path.join(
    runtimeRoot,
    'prebuilds',
    `${options.platform ?? process.platform}-${options.arch ?? process.arch}`,
  );
}

// foundry_local.dll needs these exact ONNX Runtime files next to it. If they are missing,
// Windows loads other copies from PATH and the load fails with code 127.
const WINDOWS_RUNTIME_FILES = ['foundry_local.dll', 'onnxruntime.dll', 'onnxruntime-genai.dll'];

export function missingFoundryLocalRuntimeFiles(
  libraryPath: string,
  platform: NodeJS.Platform = process.platform,
  exists: (filePath: string) => boolean = existsSync,
) {
  if (platform !== 'win32') return [];
  return WINDOWS_RUNTIME_FILES.filter((name) => !exists(path.join(libraryPath, name)));
}

export class FoundryLocalRuntimeMissingError extends Error {
  constructor(readonly missing: string[]) {
    super(`Missing local speech files: ${missing.join(', ')}.`);
    this.name = 'FoundryLocalRuntimeMissingError';
  }
}

function createFoundryLocalManager(config: Parameters<typeof FoundryLocalManager.create>[0]) {
  const missing = missingFoundryLocalRuntimeFiles(config.libraryPath ?? '');
  if (missing.length) throw new FoundryLocalRuntimeMissingError(missing);
  return FoundryLocalManager.create(config);
}

const REINSTALL_ACTION = 'Reinstall Interview Coach. Then select Retry in Settings.';
const RETRY_ACTION = 'Select Retry in Settings.';

function sentence(text: string) {
  return /[.!?)]$/.test(text) ? text : `${text}.`;
}

export function foundryLocalErrorMessage(error: unknown, summary: string) {
  if (error instanceof FoundryLocalRuntimeMissingError) {
    return `Local speech files are missing: ${error.missing.join(', ')}. ${REINSTALL_ACTION}`;
  }
  const detail = (error instanceof Error ? error.message : String(error ?? ''))
    .replace(/\s+/g, ' ')
    .trim();
  if (/native (?:library|loader)|LoadLibrary|dlopen/i.test(detail)) {
    const file = detail.match(/([^\\/'"\s:]+\.(?:dll|dylib|so(?:\.\d+)*))/i)?.[1] ?? 'the speech runtime';
    const reason = detail.split(/:\s+/).pop()?.trim() ?? '';
    const cause = reason && reason !== detail ? ` Reason: ${sentence(reason)}` : '';
    return `Local speech could not load ${file}.${cause} ${REINSTALL_ACTION}`;
  }
  if (!detail) return `${summary} ${RETRY_ACTION}`;
  const short = detail.length > 240 ? `${detail.slice(0, 237)}...` : detail;
  return `${summary} Reason: ${sentence(short)} ${RETRY_ACTION}`;
}

export async function readPcm16Wav(filePath: string) {
  const bytes = await readFile(filePath);
  if (bytes.byteLength < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF'
    || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('The transcription sample is not a WAV file.');
  }
  let offset = 12;
  let format: { channels: number; sampleRate: number; bits: number } | null = null;
  let data: Buffer | null = null;
  while (offset + 8 <= bytes.byteLength) {
    const id = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > bytes.byteLength) throw new Error('The transcription sample is truncated.');
    if (id === 'fmt ') {
      if (size < 16) throw new Error('The transcription sample has an invalid format chunk.');
      const audioFormat = bytes.readUInt16LE(start);
      if (audioFormat !== 1) throw new Error('The transcription sample must contain PCM audio.');
      format = {
        channels: bytes.readUInt16LE(start + 2),
        sampleRate: bytes.readUInt32LE(start + 4),
        bits: bytes.readUInt16LE(start + 14),
      };
    } else if (id === 'data') {
      data = bytes.subarray(start, start + size);
    }
    offset = start + size + (size % 2);
  }
  if (!format || !data
    || format.channels !== 1
    || format.sampleRate !== SAMPLE_RATE
    || format.bits !== 16
    || data.byteLength === 0
    || data.byteLength % 2 !== 0) {
    throw new Error('The transcription sample must be 16 kHz mono 16-bit PCM.');
  }
  return new Uint8Array(data);
}

function expectedTranscriptWords(text: string) {
  const normalized = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return FOUNDRY_LOCAL_SAMPLE_PHRASE.toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .every((word) => normalized.split(' ').includes(word));
}

export function createFoundryLocalRecognitionStream(
  model: IModel,
  sdk: FoundryLocalAudioSdk = defaultAudioSdk,
): LocalRecognitionStream {
  let audioSession: AudioSession | null = null;
  let queue: ItemQueue | null = null;
  let stream: StreamingResponse | null = null;
  let consumer: Promise<void> | null = null;
  let controller: AbortController | null = null;
  let listeners: LocalRecognitionEvents | null = null;
  let finalCount = 0;
  let hypothesis = '';

  const emitResponseResults = async () => {
    if (!stream) return;
    const response = await stream.response;
    if (finalCount > 0) return;
    for (const item of response.output) {
      if (item.type !== 'speechResult') continue;
      for (const segment of item.segments) {
        if (segment.kind !== 'final' || typeof segment.text !== 'string') continue;
        const text = segment.text.trim();
        if (!text) continue;
        finalCount += 1;
        listeners?.final(text);
      }
      if (finalCount === 0 && item.text.trim()) {
        finalCount += 1;
        listeners?.final(item.text.trim());
      }
    }
    if (response.finishReason === 'error') throw new Error('Foundry Local recognition failed.');
  };

  const cleanup = () => {
    queue?.dispose();
    queue = null;
    audioSession?.dispose();
    audioSession = null;
    stream = null;
    controller = null;
  };

  return {
    async start(events) {
      if (audioSession) throw new Error('Recognition stream is already active.');
      listeners = events;
      audioSession = sdk.audioSession(model);
      queue = sdk.itemQueue();
      controller = new AbortController();
      const request = sdk.request()
        .addItem(sdk.audioDescriptor('pcm', SAMPLE_RATE, 1))
        .addItem(queue)
        .setOptions({ additionalOptions: { language: 'en' } });
      stream = audioSession.processStreamingRequest(request, { signal: controller.signal });
      consumer = (async () => {
        try {
          for await (const item of stream!) {
            if (item.type !== 'speechSegment') continue;
            if (item.kind === 'final') {
              hypothesis = '';
              const text = item.text.trim();
              if (!text) continue;
              finalCount += 1;
              listeners?.final(text);
              continue;
            }
            // Streaming Nemotron sends kind "none" token deltas such as " Th", "is"; partial text is cumulative.
            hypothesis = item.kind === 'partial' ? item.text : `${hypothesis}${item.text}`;
            const text = hypothesis.trim();
            if (text) listeners?.partial(text);
          }
          await emitResponseResults();
        } catch {
          if (!controller?.signal.aborted) listeners?.error();
        }
      })();
    },
    write(pcm) {
      if (!queue || queue.finished) throw new Error('Recognition stream is not accepting audio.');
      queue.push(sdk.bytes(new Uint8Array(pcm)));
    },
    async finish() {
      if (!queue || !consumer) throw new Error('Recognition stream is not active.');
      queue.markFinished();
      await consumer;
      cleanup();
    },
    async cancel() {
      if (!queue) return;
      controller?.abort();
      queue.markFinished();
      await consumer?.catch(() => {});
      cleanup();
    },
  };
}

export class FoundryLocalSpeech {
  private manager: FoundryLocalManager | null = null;
  private model: IModel | null = null;
  private initialization: Promise<void> | null = null;
  private operation: Promise<void> | null = null;
  private downloadController: AbortController | null = null;
  private state: FoundryLocalModelStatus['state'];
  private progress: number | null = null;
  private message = 'Checking the local model.';

  constructor(
    private readonly options: {
      appDataPath: string;
      packaged: boolean;
      resourcesPath: string;
      forceFixture?: boolean;
      createManager?: (config: Parameters<typeof FoundryLocalManager.create>[0]) => FoundryLocalManager;
      manager?: () => FoundryLocalManager;
      audioSdk?: FoundryLocalAudioSdk;
      samplePcmPath?: string;
    },
  ) {
    this.state = options.forceFixture ? 'ready' : 'initializing';
    if (options.forceFixture) this.message = 'Fixture voice and transcription are active.';
  }

  status(): FoundryLocalModelStatus {
    const backend = this.options.forceFixture
      ? 'fixture'
      : this.state === 'ready'
        ? 'foundry-local'
        : 'unavailable';
    const size = this.model?.info?.fileSizeMb;
    return {
      backend,
      state: this.state,
      model: FOUNDRY_LOCAL_MODEL_ALIAS,
      ...(size && Number.isFinite(size) && size > 0 ? { downloadMb: size } : {}),
      progress: this.progress,
      cached: this.options.forceFixture ? false : Boolean(this.model?.isCached),
      ready: this.state === 'ready',
      message: this.message,
    };
  }

  initialize() {
    if (this.options.forceFixture) return Promise.resolve();
    if (this.initialization) return this.initialization;
    this.initialization = this.loadCachedModel();
    return this.initialization;
  }

  private async getModel() {
    if (this.model) return this.model;
    if (!this.manager) {
      if (this.options.manager) {
        this.manager = this.options.manager();
      } else {
        const createManager = this.options.createManager ?? createFoundryLocalManager;
        const dataPath = path.join(this.options.appDataPath, 'foundry-local');
        this.manager = createManager({
          appName: 'InterviewCoach',
          appDataDir: dataPath,
          modelCacheDir: path.join(dataPath, 'models'),
          logsDir: path.join(dataPath, 'logs'),
          libraryPath: resolveFoundryLocalLibraryPath(this.options),
          useSharedHost: true,
          disableNonessentialTelemetry: true,
          logLevel: 'error',
        });
      }
    }
    this.model = await this.manager.catalog.getModel(FOUNDRY_LOCAL_MODEL_ALIAS);
    return this.model;
  }

  private async loadCachedModel() {
    try {
      const model = await this.getModel();
      if (!model.isCached) {
        this.state = 'not-downloaded';
        this.message = 'Download Nemotron Speech Streaming to enable on-device transcription.';
        return;
      }
      this.state = 'loading';
      this.message = 'Loading the cached transcription model.';
      await model.load();
      this.state = 'ready';
      this.message = 'Nemotron Speech Streaming is ready on this PC.';
    } catch (error) {
      this.state = 'error';
      this.message = foundryLocalErrorMessage(error, 'Foundry Local could not start.');
    }
  }

  startDownload() {
    if (this.options.forceFixture || this.state === 'ready' || this.operation) return this.status();
    this.state = 'downloading';
    this.progress = 0;
    this.message = 'Downloading Nemotron Speech Streaming.';
    this.downloadController = new AbortController();
    this.operation = this.downloadAndLoad(this.downloadController.signal).finally(() => {
      this.operation = null;
      this.downloadController = null;
    });
    return this.status();
  }

  private async downloadAndLoad(signal: AbortSignal) {
    try {
      await this.initialize();
      const model = await this.getModel();
      if (!model.isCached) {
        this.state = 'downloading';
        this.message = 'Downloading Nemotron Speech Streaming.';
        await model.download((progress) => {
          if (signal.aborted) return;
          this.progress = Math.max(0, Math.min(100, progress));
        }, signal);
      }
      if (signal.aborted) {
        this.state = model.isCached ? 'not-downloaded' : 'not-downloaded';
        this.progress = null;
        this.message = 'Download stopped. You can try again.';
        return;
      }
      this.state = 'loading';
      this.message = 'Loading Nemotron Speech Streaming.';
      await model.load();
      this.state = 'ready';
      this.progress = 100;
      this.message = 'Nemotron Speech Streaming is ready on this PC.';
    } catch (error) {
      this.state = signal.aborted ? 'not-downloaded' : 'error';
      this.progress = null;
      this.message = signal.aborted
        ? 'Download stopped. You can try again.'
        : foundryLocalErrorMessage(error, 'The model could not be downloaded or loaded.');
    }
  }

  cancelDownload() {
    this.downloadController?.abort();
    return this.status();
  }

  retry() {
    if (this.options.forceFixture || this.operation) return this.status();
    const controller = new AbortController();
    this.downloadController = controller;
    this.state = 'loading';
    this.message = 'Retrying the local transcription model.';
    this.operation = this.downloadAndLoad(controller.signal).finally(() => {
      this.operation = null;
      this.downloadController = null;
    });
    return this.status();
  }

  async testTranscription() {
    await this.initialize();
    if (this.options.forceFixture) {
      return { ok: true as const, transcript: 'Fixture transcription completed.', finalSegments: 1 };
    }
    if (this.state !== 'ready' || !this.model) throw new Error('The local transcription model is not ready.');
    if (!this.options.samplePcmPath) throw new Error('The transcription sample is unavailable.');
    const samplePcm = await readPcm16Wav(this.options.samplePcmPath);
    const model = this.model;
    const sdk = this.options.audioSdk ?? defaultAudioSdk;
    const audioSession = sdk.audioSession(model);
    const queue = sdk.itemQueue();
    const request = sdk.request()
      .addItem(sdk.audioDescriptor('pcm', SAMPLE_RATE, 1))
      .addItem(queue)
      .setOptions({ additionalOptions: { language: 'en' } });
    const controller = new AbortController();
    const stream = audioSession.processStreamingRequest(request, { signal: controller.signal });
    let transcript = '';
    let finalSegments = 0;
    try {
      const inference = (async () => {
        for await (const item of stream) {
          if (item.type === 'speechSegment' && item.kind === 'final') {
            transcript = [transcript, item.text].filter(Boolean).join(' ').slice(0, 4_000);
            finalSegments += 1;
          }
        }
        const response = await stream.response;
        for (const item of response.output) {
          if (item.type === 'speechResult') {
            transcript = item.text.slice(0, 4_000);
            finalSegments = item.segments.length;
          }
        }
        if (response.finishReason === 'error') throw new Error('Transcription test failed.');
      })();
      const frameBytes = FRAME_SAMPLES * 2;
      for (let offset = 0; offset < samplePcm.byteLength; offset += frameBytes) {
        queue.push(sdk.bytes(samplePcm.subarray(offset, Math.min(offset + frameBytes, samplePcm.byteLength))));
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      queue.markFinished();
      await inference;
      if (!expectedTranscriptWords(transcript)) {
        throw new Error(`The transcription sample returned no expected words: "${transcript.trim()}"`);
      }
      return { ok: true as const, transcript, finalSegments };
    } finally {
      queue.dispose();
      audioSession.dispose();
    }
  }

  createRecognitionStream(): LocalRecognitionStream {
    if (this.options.forceFixture) throw new Error('Fixture capture is supplied separately.');
    if (this.state !== 'ready' || !this.model) throw new Error('The local transcription model is not ready.');
    return createFoundryLocalRecognitionStream(this.model, this.options.audioSdk);
  }

  async close() {
    this.downloadController?.abort();
    await this.operation?.catch(() => {});
    await this.model?.unload().catch(() => {});
    if (!this.options.manager) this.manager?.dispose();
    this.manager = null;
    this.model = null;
  }
}

export async function runFoundryLocalSpike(options: {
  appDataPath: string;
  packaged: boolean;
  resourcesPath: string;
  samplePcmPath: string;
  onProgress?: (progress: number) => void;
}) {
  const libraryPath = resolveFoundryLocalLibraryPath(options);
  const dataPath = path.join(options.appDataPath, 'foundry-local');
  const manager = createFoundryLocalManager({
    appName: 'InterviewCoach',
    appDataDir: dataPath,
    modelCacheDir: path.join(dataPath, 'models'),
    logsDir: path.join(dataPath, 'logs'),
    libraryPath,
    useSharedHost: true,
    disableNonessentialTelemetry: true,
    logLevel: 'error',
  });
  let model: IModel | null = null;
  let session: AudioSession | null = null;
  let queue: ItemQueue | null = null;
  try {
    model = await manager.catalog.getModel(FOUNDRY_LOCAL_MODEL_ALIAS);
    const cachedBefore = model.isCached;
    if (!cachedBefore) {
      await model.download(options.onProgress, AbortSignal.timeout(90 * 60_000));
    }
    await model.load();
    session = new AudioSession(model);
    queue = new ItemQueue();
    const request = new Request()
      .addItem(Item.audioDescriptor('pcm', SAMPLE_RATE, 1))
      .addItem(queue)
      .setOptions({ additionalOptions: { language: 'en' } });
    const stream = session.processStreamingRequest(request);
    const transcript = { text: '', finalSegments: 0 };
    const inference = (async () => {
      for await (const item of stream) {
        if (item.type === 'speechSegment') {
          if (item.kind === 'partial') transcript.text = item.text;
          if (item.kind === 'final') {
            transcript.text = [transcript.text, item.text].filter(Boolean).join(' ').slice(-4_000);
            transcript.finalSegments += 1;
          }
        } else if (item.type === 'speechResult') {
          transcript.text = item.text.slice(0, 4_000);
          transcript.finalSegments = item.segments.length;
        }
      }
      const response = await stream.response;
      for (const item of response.output) {
        if (item.type !== 'speechResult') continue;
        transcript.text = item.text.slice(0, 4_000);
        transcript.finalSegments = item.segments.filter((segment) => segment.kind === 'final').length;
      }
      return { finishReason: response.finishReason, outputCount: response.output.length };
    })();

    const samplePcm = await readPcm16Wav(options.samplePcmPath);
    const frameBytes = FRAME_SAMPLES * 2;
    for (let offset = 0; offset < samplePcm.byteLength; offset += frameBytes) {
      queue.push(Item.bytes(samplePcm.subarray(offset, Math.min(offset + frameBytes, samplePcm.byteLength))));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    queue.markFinished();
    const response = await inference;
    const loaded = await model.isLoaded();
    if (!loaded || response.finishReason === 'error') {
      throw new Error('Foundry Local PCM inference did not complete successfully.');
    }
    const expectedWordsMatched = expectedTranscriptWords(transcript.text);
    return {
      model: model.alias,
      modelId: model.id,
      modelPath: model.path,
      cachePath: path.join(options.appDataPath, 'foundry-local', 'models'),
      libraryPath,
      cachedBefore,
      cachedAfter: model.isCached,
      loaded,
      inference: {
        sampleRate: SAMPLE_RATE,
        channels: 1,
        pcmBytes: samplePcm.byteLength,
        finishReason: response.finishReason,
        outputCount: response.outputCount,
        finalSegments: transcript.finalSegments,
        text: transcript.text,
        expectedWordsMatched,
      },
    };
  } finally {
    queue?.dispose();
    session?.dispose();
    if (model) await model.unload().catch(() => {});
    manager.dispose();
  }
}
