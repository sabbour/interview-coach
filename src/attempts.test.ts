import { describe, expect, it } from 'vitest';
import { QUESTIONS } from './data';
import {
  beginAnswerRetry,
  canReplaceAnswer,
  commitAnswerRetry,
  completedCoachSnapshots,
  createSession,
  migrateSavedAttempt,
  toSavedAttempt,
  type InterviewSettings,
  type Packet,
} from './attempts';

const settings: InterviewSettings = {
  interviewerVoiceURI: 'local-en',
  coachVoiceURI: 'local-en-2',
  character: 'neutral',
  cueSoundsEnabled: false,
  maxFollowUpsPerQuestion: 2,
};

describe('saved interview state', () => {
  it('creates a UUID attempt and keeps an independent question snapshot', () => {
    const packet: Packet[] = [];
    const attempt = createSession('Original brief', 'Product designer', 'Behavioral interview', packet, settings);

    expect(attempt.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(attempt.questions.map(({ id, text }) => ({ id, text })))
      .toEqual(QUESTIONS.map(({ id, text }) => ({ id, text })));
    expect(attempt.questions[0].rubricAnchors?.map(({ label }) => label))
      .toEqual(QUESTIONS[0].points.map(({ label }) => label));
    expect(attempt.questions).not.toBe(QUESTIONS);
    expect(attempt.questions[0].points).not.toBe(QUESTIONS[0].points);
    expect(attempt.settings).toEqual(settings);
    expect(attempt.brief).toBe('Original brief');
  });

  it('keeps the same attempt ID and includes the current draft when saved again', () => {
    const attempt = createSession('Original brief', 'Product designer', 'Behavioral interview', [], settings);
    const firstSave = toSavedAttempt(attempt, 'first draft');
    const secondSave = toSavedAttempt(attempt, 'updated draft');

    expect(secondSave.id).toBe(firstSave.id);
    expect(secondSave.schemaVersion).toBe(4);
    expect(secondSave.draft).toBe('updated draft');
    expect(secondSave.currentIndex).toBe(attempt.currentIndex);
  });

  it('migrates an old saved voice to the interviewer role', () => {
    const attempt = toSavedAttempt(
      createSession('Original brief', 'Product designer', 'Behavioral interview', [], settings),
      '',
    );
    const legacy = {
      ...attempt,
      schemaVersion: 1,
      settings: {
        voiceURI: 'legacy-local',
        character: 'neutral',
        cueSoundsEnabled: false,
      },
    };

    expect(migrateSavedAttempt(legacy)).toMatchObject({
      schemaVersion: 4,
      mode: 'interview',
      settings: {
        interviewerVoiceURI: 'legacy-local',
        coachVoiceURI: '',
        character: 'neutral',
        cueSoundsEnabled: false,
        maxFollowUpsPerQuestion: 1,
      },
    });
  });

  it('preserves the saved probe limit when a saved attempt already has one', () => {
    const attempt = toSavedAttempt(
      createSession('Original brief', 'Product designer', 'Behavioral interview', [], settings),
      '',
    );

    expect(migrateSavedAttempt(attempt).settings.maxFollowUpsPerQuestion).toBe(2);
  });

  it('persists modes, completed state, timer, scorecard, and current observations', () => {
    const caseAttempt = createSession(
      'Brief', 'Product manager', 'Case', [], settings, QUESTIONS.slice(0, 2), 'case',
    );
    const saved = toSavedAttempt({
      ...caseAttempt,
      completed: true,
      caseRemainingSeconds: 42,
      scorecard: [],
    }, '');
    const migrated = migrateSavedAttempt(saved);
    expect(migrated).toMatchObject({
      mode: 'case',
      completed: true,
      caseRemainingSeconds: 42,
      scorecard: [],
    });

    expect(migrateSavedAttempt({ ...saved, mode: undefined, caseRemainingSeconds: undefined }))
      .toMatchObject({ mode: 'interview', caseRemainingSeconds: undefined });
  });

  it('strips the synthetic anchor list only from schema 3 base and drill questions', () => {
    const attempt = createSession('Brief', 'Product manager', 'Behavioral interview', [], settings);
    const [base] = attempt.questions;
    const anchors = base.rubricAnchors!;
    const labels = anchors.map(({ label }) => label);
    const otherAnchors = [{ ...anchors[0], id: 'impact', label: 'Customer impact' }];
    const decorated = `${base.text} Focus on ${labels.join('; ')}.`;
    const followUp = { ...base, id: 'followup-turn-1', text: `Why? Focus on ${labels[0]}.`, rubricAnchors: [anchors[0]] };
    const answers = {
      [base.id]: { answer: 'First answer.', covered: [], turnId: 'turn-1', answerRevision: 'answer-1' },
      prefetched: { answer: 'Second answer.', covered: [], turnId: 'turn-2', answerRevision: 'answer-2' },
    };
    const legacy = {
      ...toSavedAttempt({
        ...attempt,
        answers,
        questions: [
          {
            ...base,
            text: decorated,
            agentQuestion: {
              id: base.id, text: decorated, competency: 'Judgment', difficulty: 'intermediate',
              claimIds: [], generic: true, followUpIntent: null, anchors,
            },
          },
          followUp,
          { ...base, id: 'prefetched', text: `${base.text} Focus on Customer impact.`, rubricAnchors: otherAnchors },
          {
            ...base,
            id: 'drill-1',
            text: `${base.text} For this drill, focus specifically on ${labels[0]}. Focus on ${labels[0]}.`,
            rubricAnchors: [anchors[0]],
          },
        ],
      }, ''),
      schemaVersion: 3,
    };

    const migrated = migrateSavedAttempt(legacy);
    expect(migrated.schemaVersion).toBe(4);
    expect(migrated.questions.map(({ id, text, rubricAnchors }) => ({ id, text, rubricAnchors }))).toEqual([
      { id: base.id, text: base.text, rubricAnchors: anchors },
      { id: followUp.id, text: followUp.text, rubricAnchors: [anchors[0]] },
      { id: 'prefetched', text: base.text, rubricAnchors: otherAnchors },
      { id: 'drill-1', text: base.text, rubricAnchors: [anchors[0]] },
    ]);
    expect(migrated.questions[0].agentQuestion).toMatchObject({ text: base.text, anchors });
    expect(migrated.answers).toEqual(answers);

    const current = toSavedAttempt({ ...attempt, questions: [{ ...base, text: decorated }] }, '');
    expect(migrateSavedAttempt(current).questions[0].text).toBe(decorated);
  });

  it('restores only completed Coach observations so pending work is requeued', () => {
    const observation = {
        id: 'observation',
        answerId: 'completed-turn',
        questionId: 'question',
        anchorId: 'anchor',
        rating: 'covered' as const,
        quote: 'I decided.',
        quoteRange: { start: 0, end: 10 },
        reason: 'Specific evidence.',
        provenance: {
          operation: 'observe' as const,
          interviewId: 'interview',
          requestId: 'request',
          turnId: 'completed-turn',
          answerVersion: 'completed-answer',
          evidenceRevision: 'evidence',
          bundleRevision: 'bundle',
          rubricVersion: 'rubric',
          roleId: 'coach' as const,
          roleVersion: 'coach',
          skillId: 'observe' as const,
          skillVersion: 'skill',
          promptVersion: 'prompt',
          schemaVersion: 'schema',
        },
      };
    const snapshots = completedCoachSnapshots({
        completed: {
          answer: 'I decided.',
          covered: ['anchor'],
          turnId: 'completed-turn',
          answerRevision: 'completed-answer',
          coachFeedbackStatus: 'ready',
          coachFeedback: { strength: 'Specific.', improvement: null },
          observations: [observation],
        },
        pending: {
          answer: 'Still pending.',
          covered: [],
          turnId: 'pending-turn',
          answerRevision: 'pending-answer',
          coachFeedbackStatus: 'pending',
          observations: [],
        },
      });
    expect(Object.keys(snapshots)).toEqual(['completed-turn']);
  });

  it('prefills a retry and archives the committed answer only on replacement', () => {
    const original = createSession('Brief', 'Product designer', 'Behavioral interview', [], settings);
    const questionId = original.questions[0].id;
    const committed = {
      answer: 'My original answer.',
      covered: ['context'],
      turnId: 'old-turn',
      answerRevision: 'old-answer',
      coachFeedbackStatus: 'ready' as const,
      coachFeedback: {
        strength: 'Clear context.',
        improvement: 'Add the result.',
        missedOpportunities: [{ anchorId: 'result', text: 'Name the outcome.' }],
      },
    };
    const session = { ...original, answers: { [questionId]: committed } };
    const retry = beginAnswerRetry(session, questionId);
    expect(retry).toMatchObject({
      currentIndex: 0,
      draft: 'My original answer.',
      retryQuestionId: questionId,
      answers: { [questionId]: committed },
    });
    const replacement = {
      answer: 'My refined answer with an outcome.',
      covered: [],
      turnId: 'new-turn',
      answerRevision: 'new-answer',
      coachFeedbackStatus: 'pending' as const,
    };
    const accepted = commitAnswerRetry(retry!, questionId, replacement);
    expect(accepted.answers[questionId]).toMatchObject(replacement);
    expect(accepted.answers[questionId].previousAttempts).toEqual([committed]);
    expect(commitAnswerRetry(session, questionId, replacement)).toBe(session);
  });

  it('rejects retry after a later question was answered or skipped', () => {
    const session = createSession('Brief', 'Product designer', 'Behavioral interview', [], settings, [
      QUESTIONS[0],
      QUESTIONS[1],
      QUESTIONS[2],
    ]);
    const first = session.questions[0].id;
    const second = session.questions[1].id;
    const answered = {
      ...session,
      answers: {
        [first]: {
          answer: 'First answer.',
          covered: [],
          turnId: 'turn-1',
          answerRevision: 'answer-1',
        },
      },
    };
    expect(canReplaceAnswer(answered, first)).toBe(true);
    expect(canReplaceAnswer({
      ...answered,
      answers: {
        ...answered.answers,
        [second]: { answer: 'Second answer.', covered: [] },
      },
    }, first)).toBe(false);
    expect(beginAnswerRetry({
      ...answered,
      skippedQuestionIds: [second],
    }, first)).toBeNull();
  });
});
