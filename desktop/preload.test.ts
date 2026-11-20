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
          });
        }
      };
      port.start();
      port.postMessage({ type: 'ready', backend: 'fixture' });
    }),
  },
}));

import './preload';

it('sends the last pushed PCM sequence with finish', async () => {
  const capture = await state.api.speech.openCapture();
  capture.pushFrame(0, new Uint8Array([0, 0]));
  capture.pushFrame(1, new Uint8Array([1, 0]));

  const result = await capture.finish();

  expect(result.text).toBe('Fixture transcript.');
  expect(state.messages.map((message) => message.type)).toEqual(['frame', 'frame', 'finish']);
  expect(state.messages[2]).toEqual({ type: 'finish', lastSequence: 1 });
});
