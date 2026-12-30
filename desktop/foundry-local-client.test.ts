import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  FoundryLocalSpeechClient,
  type FoundryLocalWorkerMessage,
  type FoundryLocalWorkerProcess,
  type FoundryLocalWorkerRequest,
} from './foundry-local-client';

class WorkerFixture extends EventEmitter {
  readonly messages: FoundryLocalWorkerRequest[] = [];
  kill = vi.fn(() => true);

  postMessage(message: FoundryLocalWorkerRequest) {
    this.messages.push(message);
  }

  reply(id: number, result?: unknown) {
    this.emit('message', { type: 'reply', id, result } satisfies FoundryLocalWorkerMessage);
  }

  spawn() {
    this.emit('spawn');
  }
}

const ready = {
  backend: 'foundry-local' as const,
  state: 'ready' as const,
  model: 'nemotron-speech-streaming-en-0.6b',
  progress: 100,
  cached: true,
  ready: true,
  message: 'Ready.',
};

describe('Foundry Local utility process client', () => {
  it('queues initialization until the worker spawns and forwards status', async () => {
    const worker = new WorkerFixture();
    const client = new FoundryLocalSpeechClient(worker as unknown as FoundryLocalWorkerProcess);
    const initialization = client.initialize();
    expect(worker.messages).toEqual([]);

    worker.spawn();
    await vi.waitFor(() => expect(worker.messages).toHaveLength(1));
    worker.reply(worker.messages[0].id, ready);
    await initialization;

    expect(client.status()).toEqual(ready);
    expect(worker.messages[0]).toMatchObject({ method: 'initialize' });
  });

  it('keeps recognition frames and events on the utility IPC contract', async () => {
    const worker = new WorkerFixture();
    const client = new FoundryLocalSpeechClient(worker as unknown as FoundryLocalWorkerProcess);
    worker.spawn();
    const creating = client.createRecognitionStream();
    await vi.waitFor(() => expect(worker.messages).toHaveLength(1));
    worker.reply(worker.messages[0].id);
    const stream = await creating;
    const partial = vi.fn();
    const started = stream.start({ partial, final: vi.fn(), error: vi.fn() });
    await vi.waitFor(() => expect(worker.messages).toHaveLength(2));
    worker.reply(worker.messages[1].id);
    await started;

    worker.emit('message', {
      type: 'streamEvent',
      streamId: 1,
      event: 'partial',
      text: 'working',
    } satisfies FoundryLocalWorkerMessage);
    stream.write(new Uint8Array([1, 2]).buffer);
    const finished = stream.finish();
    await vi.waitFor(() => expect(worker.messages).toHaveLength(3));
    worker.reply(worker.messages[2].id);
    await vi.waitFor(() => expect(worker.messages).toHaveLength(4));
    worker.reply(worker.messages[3].id);
    await finished;

    expect(partial).toHaveBeenCalledWith('working');
    expect(worker.messages.map(({ method }) => method)).toEqual([
      'streamCreate',
      'streamStart',
      'streamWrite',
      'streamFinish',
    ]);
  });

  it('keeps synchronous SDK catalog and model work in the utility process', async () => {
    const worker = new WorkerFixture();
    const client = new FoundryLocalSpeechClient(worker as unknown as FoundryLocalWorkerProcess);
    worker.spawn();
    const status = {
      endpoint: 'http://127.0.0.1:54321/v1',
      models: [{
        alias: 'model', id: 'model:1', displayName: 'Model', device: 'CPU' as const,
        defaultVariant: true, runtimeSetupRequired: false, cached: true,
        supportsToolCalling: true,
      }],
      selectedModel: null,
      serviceRunning: true,
      download: null,
    };

    const discovering = client.discover();
    await vi.waitFor(() => expect(worker.messages).toHaveLength(1));
    worker.reply(worker.messages[0].id, status);
    await expect(discovering).resolves.toEqual(status);

    expect(client.toolCallingSupport('model:1')).toBe(true);
    expect(client.toolCallingSupport('model:1', status.endpoint)).toBe(true);
    expect(worker.messages[0]).toMatchObject({ method: 'chatDiscover', kind: 'chat' });
  });

  it('cancels a utility-process Decision request with its operation ID', async () => {
    const worker = new WorkerFixture();
    const client = new FoundryLocalSpeechClient(worker as unknown as FoundryLocalWorkerProcess);
    worker.spawn();
    const controller = new AbortController();
    const pending = client.decide('decision:1', {} as never, controller.signal);
    await vi.waitFor(() => expect(worker.messages).toHaveLength(1));
    const operation = worker.messages[0];
    controller.abort();

    expect(worker.messages[1]).toMatchObject({
      method: 'chatCancelDecision',
      operationId: operation.id,
    });
    worker.emit('message', {
      type: 'reply',
      id: operation.id,
      error: 'The operation was aborted.',
    } satisfies FoundryLocalWorkerMessage);
    await expect(pending).rejects.toThrow('aborted');
  });
});
