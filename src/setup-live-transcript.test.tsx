// @vitest-environment happy-dom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { IModel } from 'foundry-local-sdk';
import { afterEach, expect, it, vi } from 'vitest';
import type { InterviewCoachAPI } from '../desktop/contracts';
import { DEFAULT_PROVIDER_SETTINGS } from './preferences';
import type { FoundryLocalAudioSdk } from '../desktop/foundry-local';
import type { CapturePort, SpeechCaptureManager } from '../desktop/speech-recognition';

const state = vi.hoisted(() => ({
  api: null as InterviewCoachAPI | null,
  manager: null as SpeechCaptureManager | null,
}));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, api: InterviewCoachAPI) => { state.api = api; },
  },
  ipcRenderer: {
    invoke: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
    postMessage: (channel: string, _request: unknown, ports: MessagePort[]) => {
      if (channel !== 'speech.capture' || !state.manager) throw new Error(`Unexpected channel ${channel}.`);
      state.manager.open(domCapturePort(ports[0]));
    },
  },
}));

function domCapturePort(port: MessagePort): CapturePort {
  return {
    postMessage: (message) => port.postMessage(message),
    onMessage: (listener) => {
      const receive = (event: MessageEvent<unknown>) => listener(event.data);
      port.addEventListener('message', receive);
      port.start();
      return () => port.removeEventListener('message', receive);
    },
    close: () => port.close(),
  };
}

// Each PCM frame releases one burst of kind "none" token deltas, as the real Nemotron stream does.
function nemotronShapedSdk(bursts: string[][]): FoundryLocalAudioSdk {
  const tokens = bursts.flat();
  const pending: string[] = [];
  let wake: (() => void) | null = null;
  let frame = 0;
  const notify = () => {
    wake?.();
    wake = null;
  };
  const queue = {
    finished: false,
    push: () => {
      pending.push(...(bursts[frame] ?? []));
      frame += 1;
      notify();
    },
    markFinished: () => {
      queue.finished = true;
      notify();
    },
    dispose: () => {},
  };
  const stream = {
    response: Promise.resolve({
      finishReason: 'stop',
      output: [{
        type: 'speechResult',
        text: tokens.join(''),
        segments: tokens.map((text) => ({ type: 'speechSegment', kind: 'none', text })),
      }],
    }),
    async *[Symbol.asyncIterator]() {
      while (true) {
        while (pending.length > 0) {
          yield { type: 'speechSegment', kind: 'none', text: pending.shift()!, utteranceStart: false, words: [] };
        }
        if (queue.finished) return;
        await new Promise<void>((resolve) => { wake = resolve; });
      }
    },
  };
  return {
    audioSession: () => ({ processStreamingRequest: () => stream, dispose: () => {} }),
    itemQueue: () => queue,
    request: () => ({
      addItem(this: object) { return this; },
      setOptions(this: object) { return this; },
    }),
    audioDescriptor: () => ({ type: 'audio' }),
    bytes: (data: Uint8Array) => ({ type: 'bytes', data }),
  } as unknown as FoundryLocalAudioSdk;
}

function voicedFrame() {
  const frame = new Uint8Array(640);
  for (let index = 0; index < frame.length; index += 2) frame[index + 1] = index % 4 === 0 ? 0x20 : 0xe0;
  return frame;
}

async function waitFor(check: () => boolean, label: string) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

let root: Root | null = null;

it('keeps the setup draft until the candidate allows the selected custom inference endpoint', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM
    .setURL('app://interview-coach/index.html');
  const endpoint = 'https://model.example/v1';
  const settings = { ...DEFAULT_PROVIDER_SETTINGS, modelProvider: 'custom', customEndpoint: endpoint,
    customDeployment: 'synthetic-model', responsesEndpoint: 'https://inactive.example/v1' };
  const setup = vi.fn(async () => ({ kind: 'question', message: 'Which stage?', choices: ['Technical'],
    optional: false, role: '', interviewType: '', activities: [] }));
  window.interviewCoach = {
    connections: { defaults: async () => settings, keyStatus: async () => ({ configured: false }) },
    agent: { onActivity: () => () => {} },
    interview: { setup }, foundryLocal: { status: async () => null },
    speech: { status: async () => null, captureStatus: async () => null },
  } as unknown as InterviewCoachAPI;
  const container = document.createElement('div');
  document.body.append(container);
  const { default: App } = await import('./App');
  root = createRoot(container);
  await act(async () => root!.render(createElement(App)));
  const draft = container.querySelector<HTMLTextAreaElement>('#setup-draft')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, 'Synthetic interview brief');
    draft.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const click = (selector: string) => act(async () => container.querySelector<HTMLElement>(selector)!.click());
  await click('.send-button');
  expect(setup).not.toHaveBeenCalled();
  expect(draft.value).toBe('Synthetic interview brief');
  await click('.setup-settings-button');
  await click('section[aria-labelledby=model-provider-title] input[type=checkbox]');
  await click('.settings-brand-bar .brand');
  await click('.send-button');
  expect(setup).toHaveBeenCalledWith(expect.objectContaining({
    provider: 'custom', endpoint, deployment: 'synthetic-model',
    messages: [{ role: 'user', text: 'Synthetic interview brief' }],
  }));
  expect(container.querySelector('.setup-choice')?.textContent).toBe('Technical');
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = '';
  delete window.interviewCoach;
});

it('shows live Foundry Local words in the Setup composer before Stop, then adds the final text once', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM
    .setURL('app://interview-coach/index.html');
  const [{ createFoundryLocalRecognitionStream }, { SpeechCaptureManager: Manager }] = await Promise.all([
    import('../desktop/foundry-local'),
    import('../desktop/speech-recognition'),
  ]);
  state.manager = new Manager(() => ({ backend: 'foundry-local', locale: 'en-US' }), {
    streamFactory: async () => createFoundryLocalRecognitionStream({} as IModel, nemotronShapedSdk([
      [' Th', 'is', ' s', 'am', 'ple'],
      [' v', 'o', 'ice', ' rec', 'ord'],
      ['ing'],
    ])),
  });
  await import('../desktop/preload');
  const preload = state.api!;
  let finishSetup!: (reply: {
    kind: 'question';
    message: string;
    choices: string[];
    optional: boolean;
    role: string;
    interviewType: string;
    activities: [];
  }) => void;
  window.interviewCoach = {
    agent: { onActivity: () => () => {} },
    connections: { defaults: () => Promise.reject(new Error('Not used.')) },
    foundryLocal: { status: () => Promise.reject(new Error('Not used.')) },
    interview: {
      setup: () => new Promise((resolve) => { finishSetup = resolve; }),
    },
    speech: {
      captureStatus: async () => ({ backend: 'foundry-local', ready: true, locale: 'en-US' }),
      status: () => Promise.reject(new Error('Not used.')),
      openCapture: preload.speech.openCapture,
    },
  } as unknown as InterviewCoachAPI;
  let sendFrame: ((pcm: Uint8Array) => void) | null = null;
  Object.assign(window, {
    __interviewCoachAudioCaptureFixture: async (send: (pcm: Uint8Array) => void) => {
      sendFrame = send;
      return async () => {};
    },
  });
  const { default: App } = await import('./App');
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(App)));

  const draft = () => container.querySelector<HTMLTextAreaElement>('#setup-draft')!;
  const type = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft(), value);
      draft().dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const micButton = () => container.querySelector<HTMLButtonElement>('.setup-dictation-button')!;
  const interim = () => container.querySelector('.capture-interim span')?.textContent ?? null;

  await type('Staff engineer.');
  await waitFor(() => micButton().getAttribute('aria-label') === 'Start voice dictation', 'the mic button');
  await act(async () => micButton().click());
  await waitFor(() => micButton().getAttribute('aria-label') === 'Stop dictation' && sendFrame !== null, 'listening');

  await act(async () => sendFrame!(voicedFrame()));
  await waitFor(() => interim() === 'This sample', 'the first live words');
  await type('Staff engineer. Platform team.');
  await act(async () => sendFrame!(voicedFrame()));
  await waitFor(() => interim() === 'This sample voice record', 'more live words');
  await act(async () => sendFrame!(voicedFrame()));
  await waitFor(() => interim() === 'This sample voice recording', 'the last live words');
  expect(draft().value).toBe('Staff engineer. Platform team.');

  await act(async () => micButton().click());
  await waitFor(() => micButton().getAttribute('aria-label') === 'Start voice dictation', 'dictation to stop');

  expect(draft().value).toBe('Staff engineer. Platform team. This sample voice recording');
  expect(container.querySelector('.capture-interim')).toBeNull();

  await type('Product manager for an **AI team**');
  await act(async () => container.querySelector<HTMLButtonElement>('.send-button')!.click());
  await waitFor(
    () => Boolean(container.querySelector('.setup-chat-message--assistant .setup-chat-wait')),
    'pending Setup assistant state',
  );
  const pendingAssistant = container.querySelector('.setup-chat-message--assistant')!;
  expect(pendingAssistant.classList.contains('setup-chat-message--assistant')).toBe(true);

  await act(async () => finishSetup({
    kind: 'question',
    message: 'Which interview stage do you want to practice?\n\n- *Technical*\n- `Behavioral`\n\n[Job posting](https://example.com/jobs/1)',
    choices: [],
    optional: false,
    role: '',
    interviewType: '',
    activities: [],
  }));
  await waitFor(
    () => container.textContent?.includes('Which interview stage do you want to practice?') === true,
    'completed Setup assistant state',
  );
  expect(
    [...container.querySelectorAll('.setup-chat-message--assistant')]
      .every((element) => element.classList.contains('setup-chat-message--assistant')),
  ).toBe(true);
  expect(container.querySelector('.setup-chat-message--user .markdown-body strong')?.textContent).toBe('AI team');
  const reply = container.querySelector('.setup-chat-message--assistant .markdown-body')!;
  expect(reply.querySelector('p')?.textContent).toBe('Which interview stage do you want to practice?');
  expect(reply.querySelector('li em')?.textContent).toBe('Technical');
  expect(reply.querySelector('li code')?.textContent).toBe('Behavioral');
  expect(reply.querySelector('a')?.href).toBe('https://example.com/jobs/1');
});

it('shows live Setup research status and sources under the Setup plan', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let conversationId = '';
  let pushResearch!: Parameters<InterviewCoachAPI['interview']['onSetupResearch']>[0];
  window.interviewCoach = {
    agent: { onActivity: () => () => {} },
    connections: { defaults: () => Promise.reject(new Error('Not used.')) },
    foundryLocal: { status: () => Promise.reject(new Error('Not used.')) },
    interview: {
      onSetupResearch: (listener: typeof pushResearch) => {
        pushResearch = listener;
        return () => {};
      },
      setup: async (request: { conversationId: string }) => {
        conversationId = request.conversationId;
        return {
          kind: 'plan', message: 'Practice the PM-T loop at Amazon.', choices: [], optional: false,
          role: 'PM-T', interviewType: 'Loop', company: 'Amazon', activities: [],
        };
      },
    },
    speech: {
      captureStatus: async () => ({ backend: 'foundry-local', ready: false, locale: 'en-US' }),
      status: () => Promise.reject(new Error('Not used.')),
    },
  } as unknown as InterviewCoachAPI;
  const { default: App } = await import('./App');
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(App)));

  const draft = container.querySelector<HTMLTextAreaElement>('#setup-draft')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, 'PM-T at Amazon');
    draft.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => container.querySelector<HTMLButtonElement>('.send-button')!.click());
  await waitFor(() => container.textContent?.includes('Practice the PM-T loop at Amazon.') === true, 'the Setup plan');
  const startPractice = () => container.querySelector<HTMLButtonElement>('.setup-start-button');
  expect(startPractice()).not.toBeNull();
  expect(startPractice()!.disabled).toBe(false);

  await act(async () => pushResearch({ conversationId: 'other', status: 'failed', readUrls: [], unreadableUrls: [] }));
  expect(container.querySelector('.setup-research')).toBeNull();
  await act(async () => pushResearch({
    conversationId, status: 'running', readUrls: ['atoz.amazon.work/pmt-prep'], unreadableUrls: ['amazon.jobs/en/jobs/123'],
  }));
  const research = () => container.querySelector('.setup-research')?.textContent ?? '';
  await waitFor(() => research().includes('Researching role\u2026'), 'the running research status');
  expect(startPractice()).toBeNull();
  expect(research()).toContain('Read: atoz.amazon.work/pmt-prep');
  expect(research()).toContain('Cannot read: amazon.jobs/en/jobs/123');
  await act(async () => pushResearch({
    conversationId,
    status: 'completed',
    readUrls: ['atoz.amazon.work/pmt-prep'],
    unreadableUrls: ['amazon.jobs/en/jobs/123'],
  }));
  await waitFor(() => research().includes('Research captured 1 source.'), 'the completed research status');
  expect(startPractice()).not.toBeNull();
  expect(startPractice()!.disabled).toBe(false);
  await act(async () => pushResearch({
    conversationId, status: 'running', readUrls: [], unreadableUrls: [],
  }));
  await waitFor(() => research().includes('Researching role\u2026'), 'the restarted research status');
  expect(startPractice()).toBeNull();
  await act(async () => pushResearch({
    conversationId, status: 'failed', readUrls: [], unreadableUrls: [],
  }));
  await waitFor(() => research().includes('Research failed.'), 'the failed research status');
  expect(startPractice()).not.toBeNull();
  expect(startPractice()!.disabled).toBe(false);
});
