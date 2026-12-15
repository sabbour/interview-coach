import { describe, expect, it } from 'vitest';
import type { PracticeQuestion, ReviewReply } from '../desktop/contracts';
import { createSession, DEFAULT_SETTINGS } from './attempts';
import {
  applyCoachCoverage,
  applyCoachFeedbackReply,
  applyCoverageReply,
  markCoachFeedbackUnavailable,
  practiceQuestionToApp,
  probeQuestion,
  submittedTurn,
} from './interview-agent';

const preparedQuestion: PracticeQuestion = {
  id: 'prepared-1',
  text: 'Describe a decision you made.',
  competency: 'Judgment',
  difficulty: 'intermediate',
  claimIds: [],
  generic: true,
  followUpIntent: null,
  anchors: [{
    id: 'decision',
    label: 'Explain the decision',
    coveredWhen: 'trade-off | risk',
    partialWhen: 'Name the option you rejected.',
  }],
};

function activeSession() {
  const session = createSession('', 'Product manager', 'Behavioral interview', [], DEFAULT_SETTINGS);
  return {
    ...session,
    questions: [practiceQuestionToApp(preparedQuestion, 0)],
    bundleRevision: 'a'.repeat(64),
    evidenceRevision: `sha256:${'b'.repeat(64)}`,
    rubricVersion: 'rubric-v1',
  };
}

describe('Electron interview mapping', () => {
  it('preserves rubric anchors in a typed submitted turn', () => {
    const session = activeSession();
    const question = session.questions[0];
    expect(question.points[0]).toMatchObject({
      id: 'decision',
      keywords: ['trade-off', 'risk'],
      tip: 'Name the option you rejected.',
    });
    expect(question.audio).toBeUndefined();
    expect(question.text).toBe('Describe a decision you made.');
    expect(submittedTurn(session, question, 'turn-1', 'answer-1', 'I weighed the risk.')).toEqual({
      interviewId: session.id,
      turnId: 'turn-1',
      question: { id: 'prepared-1', text: 'Describe a decision you made.' },
      rubric: preparedQuestion.anchors,
      committedAnswer: { version: 'answer-1', text: 'I weighed the risk.' },
      evidenceRevision: session.evidenceRevision,
      bundleRevision: session.bundleRevision,
      rubricVersion: 'rubric-v1',
      mode: 'interview',
    });
  });

  it('creates only the selected-anchor probe and applies matching Coach coverage', () => {
    const session = activeSession();
    const question = session.questions[0];
    const turn = submittedTurn(session, question, 'turn-1', 'answer-1', 'I weighed the risk.');
    const followUp = probeQuestion({
      key: { interviewId: session.id, turnId: 'turn-1', answerVersion: 'answer-1', operation: 'proposeProbe' },
      bundleRevision: session.bundleRevision!,
      status: 'completed',
      followUp: { anchorId: 'decision', text: 'What risk mattered most?' },
    }, question, 'turn-1');
    expect(followUp).toMatchObject({
      id: 'followup-turn-1',
      text: 'What risk mattered most?',
      points: [{ id: 'decision' }],
      rubricAnchors: preparedQuestion.anchors,
    });

    const review: ReviewReply = {
      interviewId: session.id,
      bundleRevision: session.bundleRevision!,
      evidenceRevision: session.evidenceRevision!,
      rubricVersion: session.rubricVersion!,
      review: { keep: [], change: [], exercise: [] },
      observations: [{
        id: 'turn-1:decision',
        answerId: 'turn-1',
        questionId: 'prepared-1',
        anchorId: 'decision',
        rating: 'covered',
        quote: 'risk',
        quoteRange: { start: 13, end: 17 },
        reason: 'The answer named a risk.',
        provenance: {
          operation: 'observe',
          interviewId: session.id,
          requestId: 'observe-1',
          turnId: 'turn-1',
          answerVersion: 'answer-1',
          evidenceRevision: session.evidenceRevision!,
          bundleRevision: session.bundleRevision!,
          rubricVersion: session.rubricVersion!,
          roleId: 'coach' as const,
          roleVersion: 'coach-v1',
          skillId: 'observe' as const,
          skillVersion: 'observe-v1',
          promptVersion: 'prompt-v1',
          schemaVersion: 'schema-v1',
        },
      }],
    };
    const answered = {
      ...session,
      answers: { 'prepared-1': { answer: turn.committedAnswer.text, covered: [], turnId: turn.turnId, answerRevision: 'answer-1' } },
    };
    expect(applyCoachCoverage(answered, review).answers['prepared-1'].covered).toEqual(['decision']);
    expect(applyCoachCoverage(answered, { ...review, bundleRevision: 'wrong' })).toBe(answered);
  });

  it('preserves an already frozen follow-up text exactly for restore, speech, and submission', () => {
    const question = practiceQuestionToApp({
      ...preparedQuestion,
      id: 'followup-turn-1',
      text: 'What changed your decision?',
    }, 0);
    expect(question.text).toBe('What changed your decision?');
    expect(question.audio).toBeUndefined();
    const session = {
      ...activeSession(),
      questions: [question],
    };
    expect(submittedTurn(session, question, 'turn-1', 'answer-1', 'The risk changed.').question.text)
      .toBe('What changed your decision?');
  });

  it('creates a chained probe for an anchor on the base question', () => {
    const session = activeSession();
    const base = session.questions[0];
    const resultAnchor = {
      id: 'result',
      label: 'Explain the result',
      coveredWhen: 'outcome | result',
      partialWhen: 'Name one result.',
    };
    base.rubricAnchors = [...base.rubricAnchors!, resultAnchor];
    base.points.push({
      id: resultAnchor.id,
      label: resultAnchor.label,
      keywords: ['outcome', 'result'],
      tip: resultAnchor.partialWhen,
    });
    base.agentQuestion = {
      ...base.agentQuestion!,
      anchors: base.rubricAnchors,
    };
    const first = probeQuestion({
      key: { interviewId: session.id, turnId: 'turn-1', answerVersion: 'answer-1', operation: 'proposeProbe' },
      bundleRevision: session.bundleRevision!,
      status: 'completed',
      followUp: { anchorId: 'decision', text: 'What trade-off mattered?' },
    }, base, 'turn-1', [base])!;
    const second = probeQuestion({
      key: { interviewId: session.id, turnId: 'turn-2', answerVersion: 'answer-2', operation: 'proposeProbe' },
      bundleRevision: session.bundleRevision!,
      status: 'completed',
      followUp: { anchorId: 'result', text: 'What outcome changed?' },
    }, first, 'turn-2', [base, first]);

    expect(second).toMatchObject({
      id: 'followup-turn-2',
      points: [{ id: 'result' }],
      rubricAnchors: [{ id: 'result' }],
    });
  });

  it('applies Decision coverage only to the matching committed answer', () => {
    const session = activeSession();
    const answered = {
      ...session,
      answers: {
        'prepared-1': {
          answer: 'I reduced the rollout risk.',
          covered: ['old-anchor'],
          turnId: 'turn-1',
          answerRevision: 'answer-1',
          coverageStatus: 'pending' as const,
        },
      },
    };
    const coverage = {
      key: {
        interviewId: session.id,
        turnId: 'turn-1',
        answerVersion: 'answer-1',
        questionId: 'prepared-1',
      },
      bundleRevision: session.bundleRevision!,
      evidenceRevision: session.evidenceRevision!,
      rubricVersion: session.rubricVersion!,
      source: 'decision' as const,
      coveredAnchorIds: ['decision'],
    };

    expect(applyCoverageReply(answered, coverage).answers['prepared-1']).toMatchObject({
      covered: ['decision'],
      coverageStatus: 'decision',
    });
    expect(applyCoverageReply(answered, {
      ...coverage,
      key: { ...coverage.key, answerVersion: 'stale' },
    })).toBe(answered);
    const covered = applyCoverageReply(answered, coverage);
    expect(applyCoverageReply(covered, { ...coverage, source: 'coach' })).toBe(covered);
    const coachReview = {
      interviewId: session.id,
      bundleRevision: session.bundleRevision!,
      evidenceRevision: session.evidenceRevision!,
      rubricVersion: session.rubricVersion!,
      review: { keep: [], change: [], exercise: [] },
      observations: [{
        id: 'coach-observation',
        answerId: 'turn-1',
        questionId: 'prepared-1',
        anchorId: 'old-anchor',
        rating: 'covered' as const,
        quote: 'old',
        quoteRange: { start: 0, end: 3 },
        reason: 'Evidence',
        provenance: {
          operation: 'observe' as const,
          interviewId: session.id,
          requestId: 'request',
          turnId: 'turn-1',
          answerVersion: 'answer-1',
          evidenceRevision: session.evidenceRevision!,
          bundleRevision: session.bundleRevision!,
          rubricVersion: session.rubricVersion!,
          roleId: 'coach' as const,
          roleVersion: 'coach-v1',
          skillId: 'observe' as const,
          skillVersion: 'observe-v1',
          promptVersion: 'prompt-v1',
          schemaVersion: 'schema-v1',
        },
      }],
    };
    expect(applyCoachCoverage(covered, coachReview).answers['prepared-1'].covered).toEqual(['decision']);
  });

  it('keeps answer guide text out of desktop feedback', () => {
    const question = activeSession().questions[0];
    expect(question.feedback).toBe('');
    expect(question.feedbackAudio).toBeUndefined();
  });

  it('applies Coach feedback only to the matching answer and question', () => {
    const session = activeSession();
    const answered = {
      ...session,
      answers: {
        'prepared-1': {
          answer: 'I reduced the rollout risk.',
          covered: [],
          turnId: 'turn-1',
          answerRevision: 'answer-1',
          coachFeedbackStatus: 'pending' as const,
        },
      },
    };
    const reply = {
      key: { interviewId: session.id, turnId: 'turn-1', answerVersion: 'answer-1', questionId: 'prepared-1' },
      bundleRevision: session.bundleRevision!,
      evidenceRevision: session.evidenceRevision!,
      rubricVersion: session.rubricVersion!,
      status: 'ready' as const,
      feedback: { strength: 'You named the risk.', improvement: 'Add the result.', missedOpportunities: [] },
      observations: [],
    };

    const ready = applyCoachFeedbackReply(answered, reply);
    expect(ready.answers['prepared-1']).toMatchObject({
      coachFeedbackStatus: 'ready',
      coachFeedback: reply.feedback,
      observations: [],
    });
    expect(applyCoachFeedbackReply(answered, { ...reply, key: { ...reply.key, answerVersion: 'answer-0' } }))
      .toBe(answered);
    expect(applyCoachFeedbackReply(answered, { ...reply, key: { ...reply.key, questionId: 'other' } }))
      .toBe(answered);
    expect(applyCoachFeedbackReply(answered, { ...reply, rubricVersion: 'old' })).toBe(answered);
    expect(applyCoachFeedbackReply(answered, { ...reply, status: 'unavailable', feedback: null })
      .answers['prepared-1'].coachFeedbackStatus).toBe('unavailable');
    expect(applyCoachFeedbackReply(ready, { ...reply, status: 'unavailable', feedback: null })).toBe(ready);

    expect(markCoachFeedbackUnavailable(answered, 'prepared-1', 'turn-1', 'answer-1')
      .answers['prepared-1'].coachFeedbackStatus).toBe('unavailable');
    expect(markCoachFeedbackUnavailable(answered, 'prepared-1', 'turn-1', 'answer-0')).toBe(answered);
    expect(markCoachFeedbackUnavailable(ready, 'prepared-1', 'turn-1', 'answer-1')).toBe(ready);
  });
});
