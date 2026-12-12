// @vitest-environment happy-dom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ActivityStep } from '../desktop/activity';
import type { ResearchBrowserStatus } from '../desktop/browser-page-reader';
import type {
  CoachAskReply,
  CoachAskRequest,
  CoachFeedbackReply,
  InterviewCoachAPI,
  PrepareReply,
  PrepareRequest,
  ProbeReply,
  SpeechCaptureEvent,
  SpeechCaptureFinished,
  SpeechSynthesizeReply,
  SpeechSynthesizeRequest,
  SubmittedTurn,
} from '../desktop/contracts';
import { SUBMIT_TURN_REJECTED_MESSAGE } from '../desktop/contracts';
import * as attempts from './attempts';
import { practiceQuestionToApp } from './interview-agent';

const QUESTION = 'Tell me about a rule you changed for residents.';
const FOLLOW_UP = 'What do residents see when the rules do not answer their question?';
const APPROACH = 'Start with the rule you changed, then name the result for residents.';
const FOLLOW_UP_APPROACH = 'Say what residents see first, then give them one next action.';
const FEEDBACK = 'Add the step for questions the rules do not answer.';
const REVISIONS = {
  bundleRevision: 'b'.repeat(64),
  evidenceRevision: 'e'.repeat(64),
  rubricVersion: 'rubric-1',
};
const ANCHORS = [
  { id: 'decision', label: 'Decision', coveredWhen: 'decision', partialWhen: 'Name the decision.' },
  { id: 'unanswered', label: 'Unanswered rules', coveredWhen: 'unanswered', partialWhen: 'Say what happens.' },
];
const PRACTICE_QUESTION = {
  id: 'question-1',
  text: QUESTION,
  competency: 'Judgment',
  difficulty: 'intermediate' as const,
  claimIds: [],
  generic: true,
  followUpIntent: null,
  anchors: ANCHORS,
};
const ROLE_BRIEF: PrepareReply['roleBrief'] = {
  roleScope: 'Product manager',
  seniority: 'Senior',
  competencies: [],
  employerClaims: [],
  suppliedClaims: [],
  generalSuggestions: [],
  gaps: [],
  sourceStatus: 'general_only',
};

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

class FakeAudio {
  static played: string[] = [];
  static textForSize: (size: number) => string = () => '';
  onplay: (() => void) | null = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  src: string;

  constructor(src = '') {
    this.src = src;
  }

  play() {
    FakeAudio.played.push(FakeAudio.textForSize(Number(this.src.split(':').pop())));
    this.onplay?.();
    window.setTimeout(() => this.onended?.(), 10);
    return Promise.resolve();
  }

  pause() {}

  load() {}

  removeAttribute() {
    this.src = '';
  }
}

async function waitFor(check: () => boolean, label: string) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

async function settle(ms = 120) {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

function buttonNamed(container: Element, label: string) {
  return [...container.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent?.trim() === label)!;
}

async function typeDraft(container: Element, text: string) {
  const draft = container.querySelector<HTMLTextAreaElement>('#answer-draft')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, text);
    draft.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function resumePausedLoop(container: Element, index = 0) {
  const toggle = container.querySelector<HTMLButtonElement>('.loops-toggle')!;
  if (toggle.getAttribute('aria-expanded') === 'false') await act(async () => toggle.click());
  await act(async () => container.querySelectorAll<HTMLButtonElement>('.loop-row')[index].click());
}

let root: Root | null = null;
const originalAudio = window.Audio;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM
    .setURL('app://interview-coach/index.html');
  const stored = new Map<string, string>([['interview-coach-settings', JSON.stringify({
    interviewerVoiceURI: 'mai-voice-2',
    coachVoiceURI: 'mai-voice-2',
  })]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
  });
  FakeAudio.played = [];
  Object.assign(window, { Audio: FakeAudio });
  URL.createObjectURL = (blob: Blob) => `blob:fixture:${blob.size}`;
  URL.revokeObjectURL = () => {};
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = '';
  delete window.interviewCoach;
  Object.assign(window, { Audio: originalAudio });
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type SetupBrowserTestControls = {
  emit: (status: ResearchBrowserStatus) => Promise<void>;
  container: Element;
};

async function startCall({
  feedback = null as string | null, holdTurn = false, rejectTurns = 0, failFirstProbe = false,
  feedbackOnce = false, noFollowUp = false,
  savedAttempt = null as attempts.SavedAttempt | null,
  prefetch = undefined as InterviewCoachAPI['interview']['prefetch'] | undefined,
  openCapture = undefined as InterviewCoachAPI['speech']['openCapture'] | undefined,
  beforePrepareReply = undefined as (() => Promise<void>) | undefined,
  beforeStart = undefined as ((browser: SetupBrowserTestControls) => Promise<void>) | undefined,
  duringPrepare = undefined as ((browser: SetupBrowserTestControls) => Promise<void>) | undefined,
} = {}) {
  let browserListener: ((status: ResearchBrowserStatus) => void) | null = null;
  const researchBrowser = {
    setSetupActive: vi.fn(async (_active: boolean) => {}),
    onStatus: vi.fn((listener: (status: ResearchBrowserStatus) => void) => {
      browserListener = listener;
      return () => { browserListener = null; };
    }),
    setBounds: vi.fn(async () => ({ ok: true })),
    close: vi.fn(async () => ({ ok: true })),
  };
  const synthesized: string[] = [];
  const heldSpeech = new Map<string, Deferred<void>>();
  const coachRequests: { request: CoachAskRequest; reply: Deferred<string> }[] = [];
  const submittedTurns: SubmittedTurn[] = [];
  const turnGate = holdTurn ? deferred<void>() : null;
  const skipQuestion = vi.fn(async () => {});
  const cancelPrefetch = vi.fn<InterviewCoachAPI['interview']['cancelPrefetch']>(
    async ({ interviewId, sequence }) => ({ interviewId, sequence, cancelled: true }),
  );
  const coachFeedback = vi.fn(async (turn: SubmittedTurn): Promise<CoachFeedbackReply> => ({
    key: {
      interviewId: turn.interviewId,
      turnId: turn.turnId,
      answerVersion: turn.committedAnswer.version,
      questionId: turn.question.id,
    },
    ...REVISIONS,
    ...(feedback && (!feedbackOnce || coachFeedback.mock.calls.length === 1)
      ? { status: 'ready' as const, feedback: { strength: null, improvement: feedback } }
      : { status: 'unavailable' as const, feedback: null }),
  }));
  let activityListener: ((step: ActivityStep) => void) | null = null;
  FakeAudio.textForSize = (size) => synthesized[size - 1] ?? '';
  const prepare = vi.fn(async (request: PrepareRequest): Promise<PrepareReply> => {
    await beforePrepareReply?.();
    return {
      interviewId: request.interviewId,
      ...REVISIONS,
      questions: request.restore?.questions ?? [PRACTICE_QUESTION],
      sourceCount: 0,
      sourceStatus: 'general_only',
      warnings: [],
      backend: 'fixture',
      roleBrief: ROLE_BRIEF,
      activities: [],
    };
  });

  window.interviewCoach = {
    agent: {
      onActivity: (listener: (step: ActivityStep) => void) => {
        activityListener = listener;
        return () => { activityListener = null; };
      },
    },
    researchBrowser,
    connections: { defaults: () => Promise.reject(new Error('Not used.')) },
    foundryLocal: { status: () => Promise.reject(new Error('Not used.')) },
    interview: {
      prepare,
      prefetch,
      cancelPrefetch,
      skipQuestion,
      askCoach: (request: CoachAskRequest): Promise<CoachAskReply> => {
        const reply = deferred<string>();
        coachRequests.push({ request, reply });
        return reply.promise.then((text) => ({
          key: { interviewId: request.interviewId, requestId: request.requestId, questionId: request.question.id },
          ...REVISIONS,
          text,
          activities: [],
        }));
      },
      submitTurn: async (turn: SubmittedTurn): Promise<ProbeReply> => {
        await turnGate?.promise;
        submittedTurns.push(turn);
        if (submittedTurns.length <= rejectTurns) {
          throw new Error(`Error invoking remote method 'interview.submitTurn': Error: ${SUBMIT_TURN_REJECTED_MESSAGE}`);
        }
        const failed = failFirstProbe && submittedTurns.length === 1;
        return {
          key: {
            interviewId: turn.interviewId,
            turnId: turn.turnId,
            answerVersion: turn.committedAnswer.version,
            operation: 'proposeProbe',
          },
          bundleRevision: turn.bundleRevision,
          status: failed ? 'failed' : 'completed',
          followUp: failed || noFollowUp ? null : { anchorId: 'unanswered', text: FOLLOW_UP },
          activities: [],
        };
      },
      coverage: () => new Promise(() => {}),
      coachFeedback,
      review: async () => null,
      close: async () => ({ closed: true }),
    },
    speech: {
      captureStatus: async () => ({ backend: 'foundry-local', ready: Boolean(openCapture), locale: 'en-US' }),
      openCapture,
      status: async () => ({ backend: 'azure', ready: true, voice: 'fixture', locale: 'en-US' }),
      synthesize: async (request: SpeechSynthesizeRequest): Promise<SpeechSynthesizeReply> => {
        const size = synthesized.push(request.text);
        await heldSpeech.get(request.text)?.promise;
        return { audio: new Uint8Array(size), mimeType: 'audio/mpeg' };
      },
    },
  } as unknown as InterviewCoachAPI;

  const { default: App } = await import('./App');
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  if (savedAttempt) vi.spyOn(attempts, 'listAttempts').mockResolvedValue([savedAttempt]);
  await act(async () => root!.render(createElement(App)));
  if (savedAttempt) {
    await act(async () => container.querySelector<HTMLButtonElement>('.setup-settings-button')!.click());
    const resume = () => container.querySelector<HTMLButtonElement>('.saved-attempt-actions .secondary-button');
    await waitFor(() => Boolean(resume()), 'Resume saved interview');
    await act(async () => resume()!.click());
  } else {
    const browser = {
      emit: async (status) => { await act(async () => browserListener?.(status)); },
      container,
    } satisfies SetupBrowserTestControls;
    await beforeStart?.(browser);
    await act(async () => container.querySelector<HTMLButtonElement>('.sample-button')!.click());
    await duringPrepare?.(browser);
  }

  const questionTitle = () => container.querySelector('#question-title')?.textContent?.trim();
  const approachButton = () => container.querySelector<HTMLButtonElement>('.coach-approach button')!;
  const coachTurns = () => [...container.querySelectorAll('.coach-thread-turn')]
    .map((turn) => turn.textContent ?? '');
  const coachActivity = () => container.querySelector('.coach-thread')?.textContent ?? '';
  await waitFor(() => questionTitle() === QUESTION, 'the first question');
  if (!savedAttempt) await waitFor(() => FakeAudio.played.includes(QUESTION), 'first-question playback');

  return {
    container,
    prepare,
    skipQuestion,
    cancelPrefetch,
    coachFeedback,
    synthesized,
    submittedTurns,
    played: FakeAudio.played,
    coachRequests,
    researchBrowser,
    emitBrowserStatus: (status: ResearchBrowserStatus) => act(() => browserListener?.(status)),
    questionTitle,
    coachTurns,
    coachActivity,
    approachText: () => container.querySelector('#coach-approach-text')?.textContent ?? '',
    holdSpeech(text: string) {
      const gate = deferred<void>();
      heldSpeech.set(text, gate);
      return gate;
    },
    releaseTurn: () => turnGate?.resolve(),
    async askApproach() {
      await waitFor(() => !approachButton().disabled, 'Hear approach');
      const before = coachRequests.length;
      await act(async () => approachButton().click());
      await waitFor(() => coachRequests.length === before + 1, 'the approach request');
      return coachRequests[before];
    },
    async askMessage(message: string) {
      const recipient = container.querySelector<HTMLButtonElement>('.recipient-toggle')!;
      await act(async () => recipient.click());
      await typeDraft(container, message);
      const before = coachRequests.length;
      const submit = container.querySelector<HTMLButtonElement>('.answer-composer .primary-button')!;
      await waitFor(() => submit.textContent?.trim() === 'Ask coach' && !submit.disabled, 'Ask coach');
      await act(async () => submit.click());
      await waitFor(() => coachRequests.length === before + 1, 'the Coach message request');
      return coachRequests[before];
    },
    async showCoachActivity(request: CoachAskRequest) {
      await act(async () => activityListener?.({
        id: `activity-${request.requestId}`,
        seq: 1,
        scopeId: request.requestId,
        target: { kind: 'askCoach', interviewId: request.interviewId, requestId: request.requestId },
        category: 'skill',
        name: 'coach/ask-coach',
        status: 'running',
        startedAt: Date.now(),
        durationMs: null,
        meta: null,
      }));
    },
    async submitAnswer(text: string) {
      await typeDraft(container, text);
      const submit = container.querySelector<HTMLButtonElement>('.answer-composer .primary-button')!;
      await waitFor(() => submit.textContent?.trim() === 'Submit answer' && !submit.disabled, 'Submit answer');
      await act(async () => submit.click());
    },
    async reachFollowUp() {
      await waitFor(
        () => questionTitle() === FOLLOW_UP && FakeAudio.played.includes(FOLLOW_UP),
        'the follow-up question',
      );
    },
  };
}

it('keeps the saved answer and asks again each time Retry follows a rejected follow-up', async () => {
  const call = await startCall({ rejectTurns: 2 });
  const error = () => call.container.querySelector('.assessment-error')?.textContent ?? '';
  const retry = () => [...call.container.querySelectorAll<HTMLButtonElement>('.assessment-error button')]
    .find((button) => button.textContent?.trim() === 'Retry interviewer');

  await call.submitAnswer('I changed the decision rule for residents.');
  for (const attempt of [1, 2]) {
    await waitFor(() => call.submittedTurns.length === attempt && Boolean(retry()) && !retry()!.disabled, 'Retry interviewer');
    expect(error()).toContain('The interviewer follow-up did not pass checks, so it is not shown.');
    expect(call.questionTitle()).toBe(QUESTION);
    await act(async () => retry()!.click());
  }
  await call.reachFollowUp();

  expect(call.submittedTurns).toHaveLength(3);
  expect(new Set(call.submittedTurns.map((turn) => JSON.stringify(turn))).size).toBe(1);
  expect(error()).toBe('');
});

it('lets Coach finish while a failed probe waits for Retry on the same saved answer', async () => {
  const call = await startCall({ feedback: FEEDBACK, failFirstProbe: true, feedbackOnce: true });
  await call.submitAnswer('I changed the decision rule for residents.');

  const retry = () => call.container.querySelector<HTMLButtonElement>('.assessment-error button');
  await waitFor(() => Boolean(retry()) && !retry()!.disabled, 'Retry after a failed probe');
  expect(call.questionTitle()).toBe(QUESTION);
  expect(call.container.querySelector<HTMLTextAreaElement>('#answer-draft')?.disabled).toBe(true);
  await waitFor(() => Boolean(call.container.querySelector('.coach-feedback')?.textContent?.includes(FEEDBACK)),
    'Coach feedback for the saved answer');
  await act(async () => retry()!.click());
  await call.reachFollowUp();
  expect(call.submittedTurns).toHaveLength(2);
  expect(call.submittedTurns[1]).toEqual(call.submittedTurns[0]);
  expect(call.container.querySelector('.coach-feedback')?.textContent ?? '').toContain(FEEDBACK);
  expect(call.coachFeedback).toHaveBeenCalledTimes(1);
});

it('preserves the Coach conversation and unsent draft while pausing and resuming the same question', async () => {
  const call = await startCall();
  const message = await call.askMessage('What does this question ask for?');
  await act(async () => message.reply.resolve('Explain what you decided.'));
  const approach = await call.askApproach();
  await act(async () => approach.reply.resolve(APPROACH));
  await waitFor(() => call.approachText().includes(APPROACH), 'Suggested approach');
  const thread = () => [...call.container.querySelectorAll('.coach-thread-message .markdown-body')]
    .map((message) => message.textContent);
  const messages = thread();
  const draft = 'Can I lead with the result?';
  await typeDraft(call.container, draft);

  await act(async () => buttonNamed(call.container, 'Pause').click());
  await resumePausedLoop(call.container);

  expect(call.questionTitle()).toBe(QUESTION);
  expect(messages).toEqual(['What does this question ask for?', 'Explain what you decided.']);
  expect(thread()).toEqual(messages);
  await act(async () => buttonNamed(call.container, 'Read approach').click());
  expect(call.approachText()).toContain(APPROACH);
  expect(call.container.querySelector('#coach-approach-text')?.closest('.coach-thread')).not.toBeNull();
  expect(call.container.querySelector('#coach-approach-text')?.closest('.guide-pane')).toBeNull();
  expect(call.coachRequests).toHaveLength(2);
  expect(call.container.querySelector<HTMLTextAreaElement>('#answer-draft')?.value).toBe(draft);
});

it('restores each paused loop’s Coach thread, draft, and recipient after switching loops', async () => {
  const call = await startCall();
  const recipient = () => call.container.querySelector<HTMLButtonElement>('.recipient-toggle')!;
  const draft = () => call.container.querySelector<HTMLTextAreaElement>('#answer-draft')!.value;
  const reply = async (text: string) => {
    const approach = await call.askApproach();
    await act(async () => approach.reply.resolve(text));
    return approach.request;
  };
  await act(async () => recipient().click());
  await typeDraft(call.container, 'Draft for loop A');
  const first = await call.askApproach();
  await act(async () => buttonNamed(call.container, 'Pause').click());
  await act(async () => first.reply.resolve(APPROACH));
  await act(async () => call.container.querySelector<HTMLButtonElement>('.sample-button')!.click());

  expect(call.coachTurns()).toEqual([]);
  expect(recipient().textContent).toContain('Interviewer');
  const second = await reply(FOLLOW_UP_APPROACH);
  expect(second.interviewId).not.toBe(first.request.interviewId);
  expect(second.question.id).toBe(first.request.question.id);
  await act(async () => recipient().click());
  await typeDraft(call.container, 'Draft for loop B');
  await act(async () => recipient().click());
  await act(async () => buttonNamed(call.container, 'Pause').click());
  await resumePausedLoop(call.container, 1);

  expect(call.approachText()).toContain(APPROACH);
  expect(call.approachText()).not.toContain(FOLLOW_UP_APPROACH);
  expect(call.coachTurns()).toEqual([]);
  expect(recipient().textContent).toContain('Coach');
  expect(draft()).toBe('Draft for loop A');

  await act(async () => buttonNamed(call.container, 'Pause').click());
  await resumePausedLoop(call.container, 1);
  expect(call.approachText()).toContain(FOLLOW_UP_APPROACH);
  expect(call.coachTurns()).toEqual([]);
  expect(recipient().textContent).toContain('Interviewer');
  await act(async () => recipient().click());
  expect(draft()).toBe('Draft for loop B');
});

it('saves a pending Coach reply for the paused loop after switching to another loop', async () => {
  const call = await startCall();
  const first = await call.askApproach();
  await act(async () => buttonNamed(call.container, 'Pause').click());
  await act(async () => call.container.querySelector<HTMLButtonElement>('.sample-button')!.click());
  const second = await call.askApproach();
  expect(second.request.interviewId).not.toBe(first.request.interviewId);
  expect(second.request.question.id).toBe(first.request.question.id);

  await act(async () => first.reply.resolve(APPROACH));
  expect(call.approachText()).not.toContain(APPROACH);
  expect(call.approachText()).toContain('Preparing approach…');
  await act(async () => second.reply.resolve(FOLLOW_UP_APPROACH));
  expect(call.approachText()).toContain(FOLLOW_UP_APPROACH);

  await act(async () => buttonNamed(call.container, 'Pause').click());
  await resumePausedLoop(call.container, 1);
  expect(call.approachText()).toContain(APPROACH);
  expect(call.approachText()).not.toContain(FOLLOW_UP_APPROACH);
  expect(call.coachTurns()).toEqual([]);
  expect(call.container.querySelector('.coach-request-status')).toBeNull();
  await settle();
  expect(call.synthesized).not.toContain(APPROACH);
  expect(call.played).not.toContain(APPROACH);
});

it('resumes an accepted answer with Retry even when a base question is already buffered', async () => {
  const questions = [
    { ...PRACTICE_QUESTION, id: 'skipped', text: 'Which rule did you start with?' },
    PRACTICE_QUESTION,
    { ...PRACTICE_QUESTION, id: 'buffered', text: 'How would you test the new rule?' },
  ].map(practiceQuestionToApp);
  const session = attempts.createSession('', 'Product manager', 'Behavioral', [], {
    ...attempts.DEFAULT_SETTINGS,
    interviewerVoiceURI: 'mai-voice-2',
    coachVoiceURI: 'mai-voice-2',
  }, questions);
  const answer = 'I changed the decision rule for residents.';
  const savedAttempt = attempts.toSavedAttempt({
    ...session,
    ...REVISIONS,
    roleBrief: ROLE_BRIEF,
    sourceCount: 0,
    sourceStatus: 'general_only',
    agentWarnings: [],
    dynamicQuestions: true,
    currentIndex: 1,
    answers: {
      [PRACTICE_QUESTION.id]: {
        answer, turnId: 'saved-turn', answerRevision: 'saved-version',
        covered: [], coachFeedbackStatus: 'unavailable',
      },
    },
  }, answer);
  const call = await startCall({ feedback: FEEDBACK, savedAttempt });
  const restore = call.prepare.mock.calls[0][0].restore;
  expect(restore?.nextQuestionIndex).toBe(2);
  expect(restore?.answeredTurns.map(({ question }) => question.id)).toEqual([PRACTICE_QUESTION.id]);
  expect(call.submittedTurns).toHaveLength(0);
  await waitFor(() => Boolean(call.container.querySelector('.coach-feedback')?.textContent?.includes(FEEDBACK)),
    'restored Coach feedback');
  const retry = call.container.querySelector<HTMLButtonElement>('.assessment-error button')!;
  expect(retry.textContent?.trim()).toBe('Retry interviewer');
  await act(async () => retry.click());
  await call.reachFollowUp();
  expect(call.submittedTurns).toEqual(restore?.answeredTurns);
});

it('retries the buffer without advancing until the candidate explicitly skips', async () => {
  const session = attempts.createSession('', 'Product manager', 'Behavioral', [], attempts.DEFAULT_SETTINGS,
    [practiceQuestionToApp(PRACTICE_QUESTION, 0)]);
  const savedAttempt = attempts.toSavedAttempt({
    ...session, ...REVISIONS, roleBrief: ROLE_BRIEF, sourceCount: 0,
    sourceStatus: 'general_only', agentWarnings: [], dynamicQuestions: true,
  }, '');
  const question = { ...PRACTICE_QUESTION, id: 'buffered', text: 'How would you test the new rule?' };
  let fetches = 0;
  const call = await startCall({
    savedAttempt,
    prefetch: async (request) => ++fetches === 1
      ? { ...request, status: 'failed', question: null }
      : { ...request, status: 'completed', question },
  });
  const retry = () => call.container.querySelector<HTMLButtonElement>('.question-generation-actions button');
  await waitFor(() => Boolean(retry()), 'Retry next question preparation');
  await act(async () => retry()!.click());
  expect(fetches).toBe(2);
  expect(call.questionTitle()).toBe(QUESTION);
  expect(call.skipQuestion).not.toHaveBeenCalled();
  const skip = [...call.container.querySelectorAll<HTMLButtonElement>('.answer-composer button')]
    .find((button) => button.textContent?.trim() === 'Skip question')!;
  await act(async () => skip.click());
  await waitFor(() => call.questionTitle() === question.text, 'the buffered question');
  expect(call.skipQuestion).toHaveBeenCalledExactlyOnceWith({
    ...REVISIONS, interviewId: session.id, questionId: PRACTICE_QUESTION.id,
  });
  expect(call.submittedTurns).toHaveLength(0);
  await act(async () => buttonNamed(call.container, 'Pause').click());
  await resumePausedLoop(call.container);
  expect(call.questionTitle()).toBe(question.text);
});

it('blocks Skip and Submit while Pause waits to save a dictated draft', async () => {
  const question = { ...PRACTICE_QUESTION, id: 'buffered', text: 'How would you test the new rule?' };
  const session = attempts.createSession('', 'Product manager', 'Behavioral', [],
    attempts.DEFAULT_SETTINGS, [PRACTICE_QUESTION, question].map(practiceQuestionToApp));
  const savedAttempt = attempts.toSavedAttempt({
    ...session, ...REVISIONS, roleBrief: ROLE_BRIEF, sourceCount: 0,
    sourceStatus: 'general_only', agentWarnings: [], dynamicQuestions: true,
  }, '');
  const finished = deferred<SpeechCaptureFinished>();
  const finish = vi.fn(() => finished.promise);
  const input = { frames: 1, bytes: 640, nonSilentFrames: 1 };
  const openCapture: InterviewCoachAPI['speech']['openCapture'] = async () => ({
    onEvent: () => () => {},
    pushFrame: () => {},
    finish,
    cancel: async () => ({ status: 'cancelled', text: '', segments: [], input }),
  });
  vi.stubGlobal('__interviewCoachAudioCaptureFixture', async () => async () => {});
  const call = await startCall({
    savedAttempt, openCapture, prefetch: async (request) => ({ ...request, status: 'stale', question: null }),
  });
  const draft = () => call.container.querySelector<HTMLTextAreaElement>('#answer-draft')!;
  await typeDraft(call.container, 'I changed the rule.');
  await act(async () => buttonNamed(call.container, 'Use microphone').click());
  await waitFor(() => Boolean(buttonNamed(call.container, 'Stop microphone')), 'active mic');

  await act(async () => buttonNamed(call.container, 'Pause').click());
  expect(finish).toHaveBeenCalledTimes(1);
  const skip = buttonNamed(call.container, 'Skip question');
  await act(async () => skip.click());
  expect(call.skipQuestion).not.toHaveBeenCalled();
  expect(skip.disabled).toBe(true);
  const submit = call.container.querySelector<HTMLButtonElement>('.answer-composer .primary-button')!;
  await act(async () => submit.click());
  expect(submit.disabled).toBe(true);
  expect(call.submittedTurns).toHaveLength(0);

  await act(async () => finished.resolve({
    status: 'completed', text: 'Residents saved time.', segments: [], input,
  }));
  await resumePausedLoop(call.container);
  expect(call.questionTitle()).toBe(QUESTION);
  expect(draft().value).toBe('I changed the rule. Residents saved time.');
});

it.each([['Pause', 'setup'], ['End practice', 'review']])(
  'allows %s while Skip waits for a buffered question',
  async (navigation, screen) => {
    const session = attempts.createSession('', 'Product manager', 'Behavioral', [],
      attempts.DEFAULT_SETTINGS, [practiceQuestionToApp(PRACTICE_QUESTION, 0)]);
    const savedAttempt = attempts.toSavedAttempt({
      ...session, ...REVISIONS, roleBrief: ROLE_BRIEF, sourceCount: 0,
      sourceStatus: 'general_only', agentWarnings: [], dynamicQuestions: true,
    }, '');
    const gate = deferred<void>();
    const prefetch = vi.fn<InterviewCoachAPI['interview']['prefetch']>(async (request) => {
      await gate.promise;
      return {
        ...request, status: 'completed',
        question: { ...PRACTICE_QUESTION, id: 'next', text: 'What would you measure?' },
      };
    });
    const call = await startCall({ savedAttempt, prefetch });
    await waitFor(() => prefetch.mock.calls.length === 1, 'prefetch in flight');
    await act(async () => buttonNamed(call.container, 'Skip question').click());
    expect(call.questionTitle()).toBe(QUESTION);
    expect(call.skipQuestion).not.toHaveBeenCalled();
    expect(buttonNamed(call.container, 'Pause').disabled).toBe(false);
    expect(buttonNamed(call.container, 'End practice').disabled).toBe(false);
    await act(async () => buttonNamed(call.container, navigation).click());
    await waitFor(() => Boolean(call.container.querySelector(`.app--${screen}`)), navigation);
    await act(async () => gate.resolve());
    expect(call.cancelPrefetch).toHaveBeenCalledTimes(1);
    expect(call.skipQuestion).not.toHaveBeenCalled();
    expect(call.container.querySelector(`.app--${screen}`)).not.toBeNull();
  },
);

async function startDelayedRetry(openCapture?: InterviewCoachAPI['speech']['openCapture']) {
  const session = attempts.createSession('', 'Product manager', 'Behavioral', [],
    attempts.DEFAULT_SETTINGS, [practiceQuestionToApp(PRACTICE_QUESTION, 0)]);
  const answer = 'I changed the decision rule for residents.';
  const savedAttempt = attempts.toSavedAttempt({
    ...session, ...REVISIONS, roleBrief: ROLE_BRIEF, sourceCount: 0,
    sourceStatus: 'general_only', agentWarnings: [], dynamicQuestions: true,
    answers: {
      [PRACTICE_QUESTION.id]: { answer, turnId: 'saved-turn', answerRevision: 'saved-version', covered: [] },
    },
  }, answer);
  const nextQuestion = { ...PRACTICE_QUESTION, id: 'next', text: 'What would you measure?' };
  const gate = deferred<void>();
  const prefetch = vi.fn<InterviewCoachAPI['interview']['prefetch']>(async (request) => {
    await gate.promise;
    return { ...request, status: 'completed', question: nextQuestion };
  });
  const call = await startCall({ savedAttempt, prefetch, holdTurn: true, noFollowUp: true, openCapture });
  return { ...call, prefetch, nextQuestion, releaseQuestion: () => gate.resolve() };
}

it.each([['Pause', 'setup'], ['End practice', 'review']])(
  'allows %s after a successful interviewer retry while the next base is still generating',
  async (navigation, screen) => {
    const call = await startDelayedRetry();
    await act(async () => buttonNamed(call.container, 'Retry interviewer').click());
    expect(buttonNamed(call.container, 'Pause').disabled).toBe(true);
    expect(buttonNamed(call.container, 'End practice').disabled).toBe(true);
    await act(async () => call.releaseTurn());
    await waitFor(() => Boolean(call.container.querySelector('.question-generation--pending')), 'next question generation');
    expect(call.prefetch).toHaveBeenCalledTimes(1);
    expect(call.submittedTurns).toEqual(call.prepare.mock.calls[0][0].restore?.answeredTurns);
    expect(buttonNamed(call.container, 'Pause').disabled).toBe(false);
    expect(buttonNamed(call.container, 'End practice').disabled).toBe(false);

    await act(async () => buttonNamed(call.container, navigation).click());
    await waitFor(() => Boolean(call.container.querySelector(`.app--${screen}`)), navigation);
    await act(async () => call.releaseQuestion());
    expect(call.cancelPrefetch).toHaveBeenCalledTimes(1);
    expect(call.container.querySelector(`.app--${screen}`)).not.toBeNull();
  },
);

it.each(['attempted', 'active'])(
  'keeps %s Coach dictation out of the next question after a successful interviewer retry',
  async (dictation) => {
    const startAudio = vi.fn(async () => async () => {});
    vi.stubGlobal('__interviewCoachAudioCaptureFixture', startAudio);
    let emit!: (event: SpeechCaptureEvent) => void;
    const finished = deferred<SpeechCaptureFinished>();
    const input = { frames: 1, bytes: 640, nonSilentFrames: 1 };
    const finish = vi.fn(() => finished.promise);
    const cancel = vi.fn(async (): Promise<SpeechCaptureFinished> => ({
      status: 'cancelled', text: '', segments: [], input,
    }));
    const openCapture = vi.fn<InterviewCoachAPI['speech']['openCapture']>(async () => ({
      onEvent: (listener) => { emit = listener; return () => {}; },
      pushFrame: () => {},
      finish,
      cancel,
    }));
    const call = await startDelayedRetry(openCapture);
    const mic = () => call.container.querySelector<HTMLButtonElement>('.mic-link')!;
    const selectCoach = async () => {
      const recipient = call.container.querySelector<HTMLButtonElement>('.recipient-toggle')!;
      await act(async () => recipient.click());
      expect(recipient.textContent).toContain('To: Coach');
    };

    if (dictation === 'active') {
      await selectCoach();
      await act(async () => mic().click());
      await waitFor(() => Boolean(mic().textContent?.includes('Stop microphone')), 'active mic');
      await act(async () => emit({ type: 'partial', text: 'Words from the old question' }));
      expect(call.container.querySelector('.capture-interim')?.textContent).toContain('Words from the old question');
    }

    await act(async () => buttonNamed(call.container, 'Retry interviewer').click());
    if (dictation === 'active') {
      await waitFor(() => finish.mock.calls.length === 1, 'old capture finishing');
    }
    await act(async () => call.releaseTurn());
    await waitFor(() => Boolean(call.container.querySelector('.question-generation--pending')), 'next question generation');
    expect(buttonNamed(call.container, 'Pause').disabled).toBe(false);
    expect(buttonNamed(call.container, 'End practice').disabled).toBe(false);

    if (dictation === 'attempted') {
      await selectCoach();
      await act(async () => mic().click());
      expect(startAudio).not.toHaveBeenCalled();
      expect(mic().disabled).toBe(true);
    }

    await act(async () => call.releaseQuestion());
    await waitFor(() => call.questionTitle() === call.nextQuestion.text, 'the next question');
    if (dictation === 'active') {
      expect(cancel).toHaveBeenCalledTimes(1);
      await act(async () => {
        const segment = { sequence: 0, text: 'Late words from the old question' };
        emit({ type: 'final', ...segment });
        finished.resolve({ status: 'completed', text: segment.text, segments: [segment], input });
      });
    }
    await selectCoach();
    expect(call.container.querySelector<HTMLTextAreaElement>('#answer-draft')?.value).toBe('');
    expect(call.container.querySelector('.capture-interim')).toBeNull();
    expect(mic().disabled).toBe(false);
  },
);

it('drops an approach reply that arrives while the answer is submitting', async () => {
  const call = await startCall({ holdTurn: true });
  const approach = await call.askApproach();
  await call.showCoachActivity(approach.request);
  expect(call.approachText()).toContain('Preparing approach…');
  expect(call.coachActivity()).not.toContain('Answer Coach question');

  await call.submitAnswer('I changed the decision rule for residents.');
  await act(async () => approach.reply.resolve(APPROACH));
  await waitFor(() => call.approachText().includes(APPROACH), 'the approach reply');
  await settle();
  expect(call.synthesized).not.toContain(APPROACH);

  call.releaseTurn();
  await call.reachFollowUp();
  await settle();

  expect(call.synthesized).not.toContain(APPROACH);
  expect(call.played).not.toContain(APPROACH);
  expect(call.coachTurns()).toEqual([]);
  expect(call.coachActivity()).not.toContain('Answer Coach question');
  expect(call.container.querySelector('.coach-request-status')).toBeNull();
  expect(call.coachRequests).toHaveLength(1);
});

it('drops an approach reply that arrives after the follow-up starts', async () => {
  const call = await startCall();
  const approach = await call.askApproach();
  await call.showCoachActivity(approach.request);

  await call.submitAnswer('I changed the decision rule for residents.');
  await call.reachFollowUp();
  await act(async () => approach.reply.resolve(APPROACH));
  await settle();

  expect(call.synthesized).not.toContain(APPROACH);
  expect(call.played).not.toContain(APPROACH);
  expect(call.coachTurns()).toEqual([]);
  expect(call.coachActivity()).not.toContain('Answer Coach question');
  expect(call.coachRequests).toHaveLength(1);
});

it('cancels approach audio that is still being prepared when the follow-up starts', async () => {
  const call = await startCall();
  const speech = call.holdSpeech(APPROACH);
  const approach = await call.askApproach();
  await act(async () => approach.reply.resolve(APPROACH));
  await waitFor(() => call.synthesized.includes(APPROACH), 'approach speech synthesis');

  await call.submitAnswer('I changed the decision rule for residents.');
  await call.reachFollowUp();
  await act(async () => speech.resolve());
  await settle();

  expect(call.played).not.toContain(APPROACH);
  expect(call.coachTurns()).toEqual([]);
  expect(call.coachRequests).toHaveLength(1);
});

it('blocks feedback and reply autoplay while explicit Hear controls play them', async () => {
  const call = await startCall({ feedback: FEEDBACK });

  await call.submitAnswer('I changed the decision rule for residents.');
  await call.reachFollowUp();
  await waitFor(
    () => Boolean(call.container.querySelector<HTMLButtonElement>('.coach-feedback-play')),
    'feedback controls',
  );
  await settle();
  expect(call.synthesized).not.toContain(FEEDBACK);
  expect(call.played).not.toContain(FEEDBACK);
  expect(call.container.querySelector('.coach-evaluation-heading h3')?.textContent)
    .toBe('Coach feedback');
  expect(call.container.querySelector('.coach-evaluation-heading > div > span')?.textContent)
    .toBe('From your previous answer');
  expect(call.container.querySelector('.feedback-cue-copy strong')?.textContent)
    .toBe('Want a suggested approach?');
  expect(call.container.querySelector('.feedback-cue-copy > span')?.textContent)
    .toBe('For this question');

  const message = await call.askMessage('What result should I lead with?');
  expect(message.request.question.text).toBe(FOLLOW_UP);
  await act(async () => message.reply.resolve(FOLLOW_UP_APPROACH));
  await waitFor(
    () => call.coachTurns().some((turn) => turn.includes(FOLLOW_UP_APPROACH)),
    'Coach reply text',
  );
  await settle();
  expect(call.synthesized).not.toContain(FOLLOW_UP_APPROACH);
  expect(call.played).not.toContain(FOLLOW_UP_APPROACH);

  const hearReply = [...call.container.querySelectorAll<HTMLButtonElement>('.coach-reply button')]
    .find((button) => button.textContent?.includes('Hear reply'))!;
  await act(async () => hearReply.click());
  await waitFor(
    () => call.played.filter((text) => text === FOLLOW_UP_APPROACH).length === 1,
    'explicit Hear reply',
  );
  await settle();
  const hearFeedback = call.container.querySelector<HTMLButtonElement>('.coach-feedback-play')!;
  expect(hearFeedback.textContent).toContain('Hear feedback');
  await act(async () => hearFeedback.click());
  await waitFor(
    () => call.played.filter((text) => text === FEEDBACK).length === 1,
    'explicit Hear feedback',
  );
});

it('lays out the question, answer guide, and response with Coach as three ordered columns', async () => {
  const call = await startCall();
  const screen = call.container.querySelector('.call-screen')!;
  expect([...screen.children].map((child) => child.className)).toEqual([
    'interview-stage',
    'guide-pane',
    'answer-pane',
  ]);
  const guide = screen.querySelector('.guide-pane')!;
  expect(guide.getAttribute('aria-label')).toBe('Answer guide and approach');
  expect(guide.querySelector('.answer-points')).not.toBeNull();
  expect([...guide.querySelectorAll('.coach-approach button')].map((button) => button.textContent?.trim()))
    .toEqual(['Hear approach', 'Read approach']);
  const answer = screen.querySelector('.answer-pane')!;
  expect(answer.getAttribute('aria-label')).toBe('Your response and Coach');
  expect(answer.querySelector('.answer-composer #answer-draft')).not.toBeNull();
  expect(answer.querySelector('.answer-content .coach-thread')).not.toBeNull();
  expect(answer.querySelector('.answer-content .answer-composer')).toBeNull();
  expect(call.container.querySelector('.research-browser')).toBeNull();
});

it('reads the approach in Coach without adding a turn or requesting audio', async () => {
  const call = await startCall();
  const read = () => buttonNamed(call.container, 'Read approach');
  const text = () => call.container.querySelector<HTMLElement>('#coach-approach-text')!;
  const scrollIntoView = vi.fn();
  text().scrollIntoView = scrollIntoView;
  await waitFor(() => !read().disabled, 'Read approach');
  expect(read().type).toBe('button');
  expect(read().getAttribute('aria-controls')).toBe(text().id);
  expect(read().getAttribute('aria-expanded')).toBe('false');
  expect(text().hidden).toBe(true);
  const playedBefore = call.played.length;

  await act(async () => read().click());
  expect(read().getAttribute('aria-expanded')).toBe('true');
  expect(text().hidden).toBe(false);
  expect(text().closest('.coach-thread')).not.toBeNull();
  expect(text().closest('.guide-pane')).toBeNull();
  expect(text().getAttribute('aria-live')).toBeNull();
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
  expect(document.activeElement).toBe(text());
  expect(call.container.querySelector('.coach-thread-empty')).toBeNull();
  await waitFor(() => call.coachRequests.length === 1, 'the approach text request');
  expect(text().textContent).toContain('Preparing approach…');
  expect(text().querySelector('[role="status"]')?.textContent).toContain('Preparing approach…');
  await act(async () => call.coachRequests[0].reply.resolve(APPROACH));
  await waitFor(() => text().textContent?.includes(APPROACH) ?? false, 'the inline approach');
  expect(text().querySelector('[role="status"]')?.textContent).toContain('Suggested approach is ready.');
  expect(call.coachTurns()).toEqual([]);
  expect(call.coachActivity()).not.toContain(call.coachRequests[0].request.message);
  await settle();
  expect(call.synthesized).not.toContain(APPROACH);
  expect(call.played.slice(playedBefore)).toEqual([]);

  await act(async () => read().click());
  expect(read().getAttribute('aria-expanded')).toBe('false');
  expect(text().hidden).toBe(true);
  await act(async () => read().click());
  expect(text().textContent).toContain(APPROACH);
  expect(call.coachRequests).toHaveLength(1);
});

it('renders a failed Read approach request in the Coach region', async () => {
  const call = await startCall();
  const read = () => buttonNamed(call.container, 'Read approach');
  const region = () => call.container.querySelector<HTMLElement>('#coach-approach-text')!;

  await act(async () => read().click());
  await waitFor(() => call.coachRequests.length === 1, 'the approach text request');
  await act(async () => call.coachRequests[0].reply.reject(new Error('fixture failure')));
  await waitFor(
    () => region().textContent?.includes('Coach could not suggest an approach. Try again.') ?? false,
    'the approach error',
  );

  expect(region().closest('.coach-thread')).not.toBeNull();
  expect(region().closest('.guide-pane')).toBeNull();
  expect(region().querySelector('[role="status"]')?.textContent)
    .toContain('Coach could not suggest an approach. Try again.');
  expect(call.coachTurns()).toEqual([]);
  expect(call.played).not.toContain(APPROACH);
});

it('does not scroll or focus the approach region for Hear approach', async () => {
  const call = await startCall();
  const hear = buttonNamed(call.container, 'Hear approach');
  const region = call.container.querySelector<HTMLElement>('#coach-approach-text')!;
  const scrollIntoView = vi.fn();
  region.scrollIntoView = scrollIntoView;
  hear.focus();

  await act(async () => hear.click());
  await waitFor(() => call.coachRequests.length === 1, 'the spoken approach request');

  expect(region.hidden).toBe(false);
  expect(scrollIntoView).not.toHaveBeenCalled();
  expect(document.activeElement).not.toBe(region);
});

it('keeps Coach from bottom-pinning away from an open approach', async () => {
  const call = await startCall();
  const read = buttonNamed(call.container, 'Read approach');
  const region = call.container.querySelector<HTMLElement>('#coach-approach-text')!;
  const content = call.container.querySelector<HTMLElement>('.answer-content')!;
  region.scrollIntoView = vi.fn();
  Object.defineProperty(content, 'scrollHeight', { configurable: true, value: 600 });
  content.scrollTop = 0;

  await act(async () => read.click());
  await waitFor(() => call.coachRequests.length === 1, 'the approach text request');
  content.scrollTop = 0;
  await act(async () => call.coachRequests[0].reply.resolve(APPROACH));
  await waitFor(() => region.textContent?.includes(APPROACH) ?? false, 'the ready approach');

  expect(document.activeElement).toBe(region);
  expect(content.scrollTop).toBe(0);
});

it('reads an approach the candidate already heard without asking Coach again', async () => {
  const call = await startCall();
  const approach = await call.askApproach();
  await act(async () => approach.reply.resolve(APPROACH));
  await waitFor(() => call.played.includes(APPROACH), 'approach playback');

  expect(call.approachText()).toContain(APPROACH);
  expect(call.coachTurns()).toEqual([]);
  await act(async () => buttonNamed(call.container, 'Read approach').click());
  await act(async () => buttonNamed(call.container, 'Read approach').click());
  expect(call.approachText()).toContain(APPROACH);
  expect(call.coachRequests).toHaveLength(1);
});

it('keeps the research browser open during preparation and removes it on call entry', async () => {
  const page: ResearchBrowserStatus = {
    readId: 'read-1',
    state: 'complete',
    url: 'https://amazon.jobs/en/jobs/1/role',
    title: 'Software Development Engineer',
    progress: null,
  };
  const prepareStarted = deferred<void>();
  const finishPrepare = deferred<void>();
  const call = await startCall({
    beforePrepareReply: () => {
      prepareStarted.resolve();
      return finishPrepare.promise;
    },
    beforeStart: async ({ emit }) => {
      await emit({ ...page, state: 'loading', progress: 'indeterminate' });
      await emit(page);
    },
    duringPrepare: async ({ emit, container }) => {
      await prepareStarted.promise;
      const panelText = () => container.querySelector('.setup-screen .research-browser')?.textContent;
      expect(panelText()).toContain('Software Development Engineer');
      await emit({ ...page, readId: 'prepared-source', state: 'loading', title: 'Amazon interview guide' });
      expect(panelText()).toContain('Amazon interview guide');
      await act(async () => finishPrepare.resolve());
    },
  });
  expect(call.container.querySelector('.research-browser')).toBeNull();
  expect(call.researchBrowser.setSetupActive.mock.calls).toEqual([[true], [false]]);
  expect(call.researchBrowser.setBounds).toHaveBeenLastCalledWith(expect.objectContaining({
    readId: 'prepared-source',
    visible: false,
  }));

  const boundsCalls = call.researchBrowser.setBounds.mock.calls.length;
  await call.emitBrowserStatus({ ...page, readId: 'read-2', state: 'loading', progress: 'indeterminate' });
  await settle();
  expect(call.container.querySelector('.research-browser')).toBeNull();
  expect(call.researchBrowser.setBounds).toHaveBeenCalledTimes(boundsCalls);
});