import { expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ api: null as any, messages: [] as any[] }));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, api: unknown) => { state.api = api; },
  },
  ipcRenderer: {
    invoke: vi.fn(),
    postMessage: vi.fn((_channel: string, _message: unknown, ports: any[]) => {
      const port = ports[0];
      port.onmessage = ({ data }: MessageEvent<unknown>) => {
        state.messages.push(data);
        if ((data as { type?: string }).type === 'finish') {
          port.postMessage({
            type: 'finished',
            status: 'completed',
            text: 'Fixture transcript.',
            segments: [{ sequence: 0, text: 'Fixture transcript.' }],
            input: { frames: 2, bytes: 4, nonSilentFrames: 1 },
          });
        }
      };
      port.start();
      port.postMessage({ type: 'ready', backend: 'fixture' });
    }),
  },
}));

import './preload';
import { ipcRenderer } from 'electron';

it('passes sanitized setup errors through the validated bridge', async () => {
  const request = {
    requestId: 'setup-1',
    endpoint: '',
    deployment: '',
    messages: [{ role: 'user', text: 'Engineer' }],
  };
  const error = { kind: 'error', message: 'Foundry setup timed out. Retry the request.' };
  vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce(error);
  await expect(state.api.interview.setup(request)).resolves.toEqual(error);
  vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce({ ...error, raw: 'private' });
  await expect(state.api.interview.setup(request)).rejects.toThrow('Invalid setup error.');
});

it('sends the last pushed PCM sequence with finish', async () => {
  const capture = await state.api.speech.openCapture();
  capture.pushFrame(0, new Uint8Array([0, 0]));
  capture.pushFrame(1, new Uint8Array([1, 0]));

  const result = await capture.finish();

  expect(result.text).toBe('Fixture transcript.');
  expect(state.messages.map((message) => message.type)).toEqual(['frame', 'frame', 'finish']);
  expect(state.messages[2]).toEqual({ type: 'finish', lastSequence: 1 });
});
