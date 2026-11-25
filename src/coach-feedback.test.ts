import { describe, expect, it } from 'vitest';
import type { AnswerResult } from './attempts';
import {
  canStartCoachPlayback,
  coachAutoplayBelongsTo,
  coachAutoplayDecision,
  coachEvaluationForAnswer,
  coachEvaluationMessage,
  coachFeedbackBadgeLabel,
  coachFeedbackView,
  feedbackSpeechText,
  interviewerStatusText,
  isActiveCoachAnswer,
  type CoachAutoplayState,
  type CoachFeedbackView,
} from './coach-feedback';

const answer: AnswerResult = {
  answer: 'I cut the release risk by testing with five customers.',
  covered: [],
  turnId: 'turn-1',
  answerRevision: 'answer-1',
};
const guide = { feedback: 'Use the answer guide to name the result.' };
const desktop = { bundleRevision: 'a'.repeat(64) };

describe('Coach feedback view', () => {
  it('shows only the Coach text for the submitted answer', () => {
    const ready = coachFeedbackView({
      ...answer,
      coachFeedbackStatus: 'ready',
      coachFeedback: { strength: ' You named a clear risk. ', improvement: 'Add the result.' },
    });
    expect(ready).toEqual({
      status: 'ready',
      lines: [
        { label: 'Strength', text: 'You named a clear risk.' },
        { label: 'Next step', text: 'Add the result.' },
      ],
      speech: 'You named a clear risk. Add the result.',
    });
    expect(coachFeedbackView({ ...answer, coachFeedbackStatus: 'pending' })).toEqual({ status: 'pending' });
    expect(coachFeedbackView({ ...answer, coachFeedbackStatus: 'ready', coachFeedback: { strength: ' ', improvement: null } }))
      .toEqual({ status: 'unavailable' });
    expect(coachFeedbackView(answer)).toEqual({ status: 'unavailable' });
    expect(coachFeedbackView(undefined)).toBeNull();
  });

  it('never speaks the answer guide prompt in a desktop interview', () => {
    expect(feedbackSpeechText(desktop, guide, { ...answer, coachFeedbackStatus: 'pending' })).toBe('');
    expect(feedbackSpeechText(desktop, guide, { ...answer, coachFeedbackStatus: 'unavailable' })).toBe('');
    expect(feedbackSpeechText(desktop, guide, {
      ...answer,
      coachFeedbackStatus: 'ready',
      coachFeedback: { strength: null, improvement: 'Add the result.' },
    })).toBe('Add the result.');
    expect(feedbackSpeechText({}, guide, undefined)).toBe(guide.feedback);
  });

  it('rebuilds saved feedback identity and rejects a late response from another session', () => {
    const readyAnswer = {
      ...answer,
      coachFeedbackStatus: 'ready' as const,
      coachFeedback: { strength: 'Clear action.', improvement: 'Add the result.' },
    };
    expect(coachEvaluationForAnswer('interview-1', 'question-1', readyAnswer)).toEqual({
      interviewId: 'interview-1',
      questionId: 'question-1',
      turnId: 'turn-1',
      answerVersion: 'answer-1',
      status: 'completed',
    });
    const session = {
      id: 'interview-1',
      answers: { 'question-1': readyAnswer },
    } as never;
    expect(isActiveCoachAnswer(session, 'interview-1', 'question-1', 'turn-1', 'answer-1')).toBe(true);
    expect(isActiveCoachAnswer(session, 'interview-2', 'question-1', 'turn-1', 'answer-1')).toBe(false);
    expect(isActiveCoachAnswer(session, 'interview-1', 'question-1', 'old-turn', 'answer-1')).toBe(false);
  });

  it('gives one status for the evaluation and the interviewer', () => {
    const ready: CoachFeedbackView = { status: 'ready', lines: [], speech: '' };
    expect(coachEvaluationMessage('unavailable', ready)).toBe('Coach evaluated your last answer.');
    expect(coachEvaluationMessage('completed', { status: 'pending' })).toBe('Coach is checking your last answer…');
    expect(coachEvaluationMessage('pending', null)).toBe('Coach is checking your last answer…');
    expect(coachEvaluationMessage('completed', { status: 'unavailable' }))
      .toBe('Coach checked your last answer. Written feedback is unavailable.');
    expect(coachEvaluationMessage('unavailable', { status: 'unavailable' }))
      .toBe('Coach could not evaluate your last answer.');

    expect(interviewerStatusText({ speaking: true, failed: true, preparing: true })).toBe('Interviewer speaking');
    expect(interviewerStatusText({ speaking: false, failed: true, preparing: true }))
      .toBe('Interviewer could not continue');
    expect(interviewerStatusText({ speaking: false, failed: false, preparing: true }))
      .toBe('Interviewer is preparing…');
    expect(interviewerStatusText({ speaking: false, failed: false, preparing: false })).toBe('Interviewer ready');
  });

  it('keeps the feedback badge checking until written feedback resolves', () => {
    expect(coachFeedbackBadgeLabel('completed', { status: 'pending' })).toBe('Checking');
    expect(coachFeedbackBadgeLabel('pending', { status: 'unavailable' })).toBe('Checking');
    expect(coachFeedbackBadgeLabel('completed', { status: 'unavailable' })).toBe('Unavailable');
    expect(coachFeedbackBadgeLabel('unavailable', {
      status: 'ready',
      lines: [],
      speech: '',
    })).toBe('Ready');
  });
});

describe('Coach autoplay', () => {
  const ready: CoachAutoplayState = {
    alreadyPlayed: false,
    forCurrentQuestion: true,
    onCallScreen: true,
    visible: true,
    settingsOpen: false,
    questionAutoplayStarted: true,
    userSpeaking: false,
    answerSubmitting: false,
    audioBusy: false,
  };

  it('plays a new response once when the call is quiet', () => {
    expect(coachAutoplayDecision(ready)).toBe('play');
    expect(coachAutoplayDecision({ ...ready, alreadyPlayed: true })).toBe('drop');
  });

  it('drops a response when the candidate speaks or leaves the call', () => {
    expect(coachAutoplayDecision({ ...ready, userSpeaking: true })).toBe('drop');
    expect(coachAutoplayDecision({ ...ready, onCallScreen: false })).toBe('drop');
  });

  it('drops a Coach reply from an earlier question, even while the new question waits', () => {
    expect(coachAutoplayDecision({
      ...ready,
      forCurrentQuestion: false,
      questionAutoplayStarted: false,
      audioBusy: true,
    })).toBe('drop');
  });

  it('binds a reply to its question and feedback to its interview', () => {
    const reply = { key: 'reply:r1', text: 'Start with the goal.', source: 'reply', questionKey: 'i1:q1' } as const;
    const feedback = { key: 'feedback:i1:turn-1:answer-1', text: 'Add the result.', source: 'feedback' } as const;
    expect(coachAutoplayBelongsTo(reply, 'i1', 'i1:q1')).toBe(true);
    expect(coachAutoplayBelongsTo(reply, 'i1', 'i1:q1-follow-up')).toBe(false);
    expect(coachAutoplayBelongsTo(feedback, 'i1', 'i1:q1-follow-up')).toBe(true);
    expect(coachAutoplayBelongsTo(feedback, 'i2', 'i2:q1')).toBe(false);
  });

  it('waits for other audio, the question, Settings, submission, and a visible page', () => {
    expect(coachAutoplayDecision({ ...ready, audioBusy: true })).toBe('wait');
    expect(coachAutoplayDecision({ ...ready, questionAutoplayStarted: false })).toBe('wait');
    expect(coachAutoplayDecision({ ...ready, settingsOpen: true })).toBe('wait');
    expect(coachAutoplayDecision({ ...ready, answerSubmitting: true })).toBe('wait');
    expect(coachAutoplayDecision({ ...ready, visible: false })).toBe('wait');
  });

  it('does not start delayed audio after navigation or backgrounding', () => {
    expect(canStartCoachPlayback('visible', 4, 4)).toBe(true);
    expect(canStartCoachPlayback('hidden', 4, 4)).toBe(false);
    expect(canStartCoachPlayback('visible', 4, 5)).toBe(false);
  });
});
