// @vitest-environment happy-dom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ActivityStep } from '../desktop/activity';
import type {
  CoachAskReply,
  CoachAskRequest,
  CoachFeedbackReply,
  InterviewCoachAPI,
  PrepareReply,
  PrepareRequest,
  ProbeReply,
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

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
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

async function startCall({
  feedback = null as string | null, holdTurn = false, rejectTurns = 0, failFirstProbe = false,
  feedbackOnce = false,
  savedAttempt = null as attempts.SavedAttempt | null,
  prefetch = undefined as InterviewCoachAPI['interview']['prefetch'] | undefined,
} = {}) {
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
  const prepare = vi.fn(async (request: PrepareRequest): Promise<PrepareReply> => ({
    interviewId: request.interviewId,
    ...REVISIONS,
    questions: request.restore?.questions ?? [PRACTICE_QUESTION],
    sourceCount: 0,
    sourceStatus: 'general_only',
    warnings: [],
    backend: 'fixture',
    roleBrief: ROLE_BRIEF,
    activities: [],
  }));

  window.interviewCoach = {
    agent: {
      onActivity: (listener: (step: ActivityStep) => void) => {
        activityListener = listener;
        return () => { activityListener = null; };
      },
    },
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
          followUp: failed ? null : { anchorId: 'unanswered', text: FOLLOW_UP },
          activities: [],
        };
      },
      coverage: () => new Promise(() => {}),
      coachFeedback,
      review: async () => null,
      close: async () => ({ closed: true }),
    },
    speech: {
      captureStatus: async () => ({ backend: 'foundry-local', ready: false, locale: 'en-US' }),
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
    await act(async () => container.querySelector<HTMLButtonElement>('.sample-button')!.click());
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
    questionTitle,
    coachTurns,
    coachActivity,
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
  const approach = await call.askApproach();
  await act(async () => approach.reply.resolve(APPROACH));
  await waitFor(() => call.coachTurns().some((turn) => turn.includes(APPROACH)), 'Coach reply');
  const thread = () => [...call.container.querySelectorAll('.coach-thread-message .markdown-body')]
    .map((message) => message.textContent);
  const messages = thread();
  const draft = 'Could I lead with the result?';
  await act(async () => call.container.querySelector<HTMLButtonElement>('.recipient-toggle')!.click());
  await typeDraft(call.container, draft);

  await act(async () => buttonNamed(call.container, 'Pause').click());
  const loops = call.container.querySelector<HTMLButtonElement>('.loops-toggle')!;
  if (loops.getAttribute('aria-expanded') === 'false') await act(async () => loops.click());
  await act(async () => call.container.querySelector<HTMLButtonElement>('.loop-row')!.click());

  expect(call.questionTitle()).toBe(QUESTION);
  expect(thread()).toEqual(messages);
  expect(call.container.querySelector<HTMLTextAreaElement>('#answer-draft')?.value).toBe(draft);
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

it('drops an approach reply that arrives while the answer is submitting', async () => {
  const call = await startCall({ holdTurn: true });
  const approach = await call.askApproach();
  await call.showCoachActivity(approach.request);
  expect(call.coachActivity()).toContain('Thinking…');
  expect(call.coachActivity()).not.toContain('Answer Coach question');

  await call.submitAnswer('I changed the decision rule for residents.');
  await act(async () => approach.reply.resolve(APPROACH));
  await waitFor(() => call.coachTurns().some((turn) => turn.includes(APPROACH)), 'the approach reply');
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

it('still plays viewed feedback, a new reply once, and manual replays', async () => {
  const call = await startCall({ feedback: FEEDBACK });

  await call.submitAnswer('I changed the decision rule for residents.');
  await call.reachFollowUp();
  await waitFor(() => call.played.includes(FEEDBACK), 'feedback autoplay');
  expect(call.played.indexOf(FEEDBACK)).toBeGreaterThan(call.played.indexOf(FOLLOW_UP));
  expect(call.container.querySelector('.coach-evaluation-heading h3')?.textContent)
    .toBe('Coach feedback');
  expect(call.container.querySelector('.coach-evaluation-heading > div > span')?.textContent)
    .toBe('From your previous answer');
  expect(call.container.querySelector('.feedback-cue-copy strong')?.textContent)
    .toBe('Feedback on your last answer');
  expect(call.container.querySelector('.feedback-cue-copy > span')?.textContent)
    .toBe('From your previous answer');
  await settle();
  expect(call.container.querySelector('.feedback-cue-copy strong')?.textContent)
    .toBe('Want a suggested approach?');
  expect(call.container.querySelector('.feedback-cue-copy > span')?.textContent)
    .toBe('For this question');

  const approach = await call.askApproach();
  expect(approach.request.question.text).toBe(FOLLOW_UP);
  await act(async () => approach.reply.resolve(FOLLOW_UP_APPROACH));
  await waitFor(() => call.played.includes(FOLLOW_UP_APPROACH), 'follow-up approach autoplay');
  await settle();
  expect(call.played.filter((text) => text === FOLLOW_UP_APPROACH)).toHaveLength(1);
  expect(call.played.filter((text) => text === FEEDBACK)).toHaveLength(1);

  const hearReply = [...call.container.querySelectorAll<HTMLButtonElement>('.coach-reply button')]
    .find((button) => button.textContent?.includes('Hear reply'))!;
  await act(async () => hearReply.click());
  await waitFor(
    () => call.played.filter((text) => text === FOLLOW_UP_APPROACH).length === 2,
    'manual Hear reply',
  );
  await settle();
  const hearFeedback = call.container.querySelector<HTMLButtonElement>('.coach-feedback-play')!;
  expect(hearFeedback.textContent).toContain('Hear feedback');
  await act(async () => hearFeedback.click());
  await waitFor(() => call.played.filter((text) => text === FEEDBACK).length === 2, 'manual Hear feedback');
});
