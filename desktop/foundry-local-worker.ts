import {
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
const service = new FoundryLocalSpeech(options);
const streams = new Map<number, LocalRecognitionStream>();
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
    case 'close':
      if (statusTimer) clearInterval(statusTimer);
      for (const stream of streams.values()) await stream.cancel().catch(() => {});
      streams.clear();
      await service.close();
      return;
  }
}

port.on('message', (event) => {
  const request = event.data as FoundryLocalWorkerRequest;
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
