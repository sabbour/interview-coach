import { expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ api: null as any, messages: [] as any[] }));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, api: unknown) => { state.api = api; },
  },
  ipcRenderer: {
    invoke: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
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
import { createActivityRecorder } from './activity';

it('writes clipboard text through the validated desktop bridge', async () => {
  vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce(true);
  await expect(state.api.clipboard.writeText('# Interview Plan')).resolves.toBeUndefined();
  expect(ipcRenderer.invoke).toHaveBeenLastCalledWith('clipboard.writeText', '# Interview Plan');

  vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce(false);
  await expect(state.api.clipboard.writeText('# Interview Plan')).rejects.toThrow('Invalid clipboard response.');
  await expect(state.api.clipboard.writeText('')).rejects.toThrow('Invalid clipboard text.');
});

it('forwards validated diagnostic status and folder open replies', async () => {
  const status = {
    directory: String.raw`C:\Users\candidate\AppData\Roaming\Interview Coach\logs`,
    filename: String.raw`C:\Users\candidate\AppData\Roaming\Interview Coach\logs\foundry-setup-errors.jsonl`,
    writeError: null,
  };
  vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce(status);
  await expect(state.api.diagnostics.status()).resolves.toEqual(status);
  expect(ipcRenderer.invoke).toHaveBeenLastCalledWith('diagnostics.status');

  vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce({ ok: true, message: 'The logs folder is open.' });
  await expect(state.api.diagnostics.openLogsFolder()).resolves.toEqual({
    ok: true,
    message: 'The logs folder is open.',
  });
  expect(ipcRenderer.invoke).toHaveBeenLastCalledWith('diagnostics.openLogsFolder');

  vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce({ ...status, private: 'key' });
  await expect(state.api.diagnostics.status()).rejects.toThrow('Invalid diagnostic log status.');
});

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

it('drops an invalid activity step without stopping later steps', () => {
  const listener = vi.fn();
  const unsubscribe = state.api.agent.onActivity(listener);
  const handler = vi.mocked(ipcRenderer.on).mock.calls.at(-1)![1] as (event: unknown, step: unknown) => void;
  const step = createActivityRecorder({ kind: 'turn', interviewId: 'interview-1', turnId: 'turn-1' })
    .start('tool', 'decision-api', { decisionStatus: 'called' })
    .complete();

  expect(() => handler({}, { ...step, name: 'unknown-step' })).not.toThrow();
  handler({}, step);

  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener).toHaveBeenCalledWith(step);
  unsubscribe();
  expect(ipcRenderer.removeListener).toHaveBeenCalledWith('agent.activity', handler);
});

it('forwards valid Setup research updates and drops invalid ones', () => {
  const listener = vi.fn();
  const unsubscribe = state.api.interview.onSetupResearch(listener);
  const handler = vi.mocked(ipcRenderer.on).mock.calls.at(-1)![1] as (event: unknown, update: unknown) => void;
  const update = {
    conversationId: 'setup-1', status: 'running', readUrls: ['atoz.amazon.work/pmt-prep'], unreadableUrls: [],
  };

  handler({}, { ...update, readUrls: ['example.com/a?token=x'] });
  handler({}, update);

  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener).toHaveBeenCalledWith(update);
  unsubscribe();
  expect(ipcRenderer.removeListener).toHaveBeenCalledWith('setup.research', handler);
});

it('rejects Coach feedback for another answer', async () => {
  const request = {
    interviewId: 'interview-1',
    turnId: 'turn-1',
    question: { id: 'q1', text: 'Tell me about a project.' },
    rubric: [{ id: 'impact', label: 'Impact', coveredWhen: 'result', partialWhen: 'some result' }],
    committedAnswer: { version: 'answer-1', text: 'The result was measurable.' },
    evidenceRevision: `sha256:${'b'.repeat(64)}`,
    bundleRevision: 'a'.repeat(64),
    rubricVersion: 'rubric-v1',
  };
  const reply = {
    key: { interviewId: 'interview-1', turnId: 'turn-1', answerVersion: 'answer-1', questionId: 'q1' },
    bundleRevision: request.bundleRevision,
    evidenceRevision: request.evidenceRevision,
    rubricVersion: request.rubricVersion,
    status: 'ready',
    feedback: { strength: 'You named the result.', improvement: null, missedOpportunities: [] },
  };
  vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce(reply);
  await expect(state.api.interview.coachFeedback(request)).resolves.toEqual(reply);
  vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce({ ...reply, key: { ...reply.key, answerVersion: 'answer-0' } });
  await expect(state.api.interview.coachFeedback(request)).rejects.toThrow('Invalid Coach feedback response.');
});

it('waits for a validated skip acknowledgement before the renderer advances', async () => {
  const request = {
    interviewId: 'interview-1',
    questionId: 'q1',
    bundleRevision: 'a'.repeat(64),
    evidenceRevision: 'evidence-1',
    rubricVersion: 'rubric-1',
  };
  vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce(true).mockResolvedValueOnce(undefined);
  await expect(state.api.interview.skipQuestion(request)).resolves.toBeUndefined();
  expect(ipcRenderer.invoke).toHaveBeenLastCalledWith('interview.skipQuestion', request);
  await expect(state.api.interview.skipQuestion(request)).rejects.toThrow('Invalid skip question response.');
  await expect(state.api.interview.skipQuestion({ ...request, questionId: '' }))
    .rejects.toThrow('Invalid skip question request.');
});