import {
  FoundryLocalChatProvider,
  FoundryLocalSpeech,
  type LocalRecognitionStream,
} from './foundry-local';
import type {
  FoundryLocalWorkerMessage,
  FoundryLocalWorkerRequest,
} from './foundry-local-client';

type WorkerOptions = ConstructorParameters<typeof FoundryLocalSpeech>[0];
const port = process.parentPort;
if (!port) throw new Error('Foundry Local worker requires an Electron utility process.');

let rawOptions = '';
for (const argument of process.argv.slice(2)) {
  if (argument.startsWith('--options=')) rawOptions = argument.slice('--options='.length);
}
const options = JSON.parse(rawOptions) as WorkerOptions;
const chat = new FoundryLocalChatProvider(options);
const service = new FoundryLocalSpeech({ ...options, manager: () => chat.getManager() });
const streams = new Map<number, LocalRecognitionStream>();
const decisions = new Map<number, AbortController>();
let lastStatus = '';
let statusTimer: ReturnType<typeof setInterval> | null = null;

function send(message: FoundryLocalWorkerMessage) {
  port.postMessage(message);
}

function sendStatus(force = false) {
  const status = service.status();
  const serialized = JSON.stringify(status);
  if (force || serialized !== lastStatus) {
    lastStatus = serialized;
    send({ type: 'status', status });
  }
  if (status.state !== 'initializing' && status.state !== 'downloading' && status.state !== 'loading') {
    if (statusTimer) clearInterval(statusTimer);
    statusTimer = null;
  }
}

function watchStatus() {
  sendStatus(true);
  if (!statusTimer) statusTimer = setInterval(sendStatus, 250);
}

async function handle(request: FoundryLocalWorkerRequest): Promise<unknown> {
  switch (request.method) {
    case 'initialize':
      watchStatus();
      await service.initialize();
      sendStatus(true);
      return service.status();
    case 'status':
      return service.status();
    case 'download':
      watchStatus();
      return service.startDownload();
    case 'cancelDownload':
      return service.cancelDownload();
    case 'retry':
      watchStatus();
      return service.retry();
    case 'testTranscription':
      return service.testTranscription();
    case 'streamCreate':
      streams.set(request.streamId, service.createRecognitionStream());
      return;
    case 'streamStart': {
      const stream = streams.get(request.streamId);
      if (!stream) throw new Error('Recognition stream is unavailable.');
      await stream.start({
        partial: (text) => send({ type: 'streamEvent', streamId: request.streamId, event: 'partial', text }),
        final: (text) => send({ type: 'streamEvent', streamId: request.streamId, event: 'final', text }),
        error: () => send({ type: 'streamEvent', streamId: request.streamId, event: 'error' }),
      });
      return;
    }
    case 'streamWrite': {
      const stream = streams.get(request.streamId);
      if (!stream) throw new Error('Recognition stream is unavailable.');
      stream.write(request.pcm);
      return;
    }
    case 'streamFinish': {
      const stream = streams.get(request.streamId);
      if (!stream) throw new Error('Recognition stream is unavailable.');
      await stream.finish();
      streams.delete(request.streamId);
      return;
    }
    case 'streamCancel': {
      await streams.get(request.streamId)?.cancel();
      streams.delete(request.streamId);
      return;
    }
    case 'chatDiscover':
      return chat.discover(request.kind, true);
    case 'chatStart':
      return chat.start(request.modelId, request.kind);
    case 'chatDownload':
      return chat.download(request.modelId, request.kind);
    case 'chatCancelDownload':
      return chat.cancelDownload();
    case 'chatRetryDownload':
      return chat.retryDownload(request.modelId, request.kind);
    case 'chatMarkToolCallingUnsupported':
      chat.markToolCallingUnsupported(request.modelId);
      return;
    case 'chatDecide': {
      const controller = new AbortController();
      decisions.set(request.id, controller);
      try {
        return await chat.decide(request.modelId, request.request, controller.signal);
      } finally {
        decisions.delete(request.id);
      }
    }
    case 'close':
      if (statusTimer) clearInterval(statusTimer);
      for (const stream of streams.values()) await stream.cancel().catch(() => {});
      streams.clear();
      for (const controller of decisions.values()) controller.abort();
      await service.close();
      chat.close();
      return;
  }
}

port.on('message', (event) => {
  const request = event.data as FoundryLocalWorkerRequest;
  if (request.method === 'chatCancelDecision') {
    decisions.get(request.operationId)?.abort();
    return;
  }
  void handle(request).then(
    (result) => send({ type: 'reply', id: request.id, result }),
    (error) => send({
      type: 'reply',
      id: request.id,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
});

sendStatus(true);
