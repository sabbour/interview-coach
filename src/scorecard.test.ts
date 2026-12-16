import { describe, expect, it } from 'vitest';
import { createSession, DEFAULT_SETTINGS } from './attempts';
import type { Observation } from './agent/types';
import { buildHiringCommitteeScorecard, createDrillQuestion, selectDrillTarget } from './scorecard';

const question = {
  id: 'base-question',
  text: 'Walk me through a decision? Focus on Ownership; Trade-off.',
  points: [
    { id: 'ownership', label: 'Ownership', keywords: ['I'], tip: 'Name your role.' },
    { id: 'tradeoff', label: 'Trade-off', keywords: ['instead'], tip: 'Name the trade-off.' },
  ],
  feedback: '',
  rubricAnchors: [
    { id: 'ownership', label: 'Ownership', coveredWhen: 'Personal ownership', partialWhen: 'Team role' },
    { id: 'tradeoff', label: 'Trade-off', coveredWhen: 'Options compared', partialWhen: 'One option' },
  ],
};

function observation(anchorId: string, rating: Observation['rating'], answerVersion = 'current'): Observation {
  return {
    id: `${anchorId}-${rating}-${answerVersion}`,
    answerId: 'turn-current',
    questionId: question.id,
    anchorId,
    rating,
    quote: rating === 'missing' || rating === 'not_assessed' ? null : 'I decided.',
    quoteRange: rating === 'missing' || rating === 'not_assessed' ? null : { start: 0, end: 10 },
    reason: rating,
    provenance: {
      operation: 'observe',
      interviewId: 'interview',
      requestId: 'request',
      turnId: 'turn-current',
      answerVersion,
      evidenceRevision: 'evidence',
      bundleRevision: 'bundle',
      rubricVersion: 'rubric',
      roleId: 'coach',
      roleVersion: 'coach-v1',
      skillId: 'observe',
      skillVersion: 'observe-v1',
      promptVersion: 'prompt-v1',
      schemaVersion: 'observe-v1',
    },
  };
}

describe('Hiring Committee Scorecard', () => {
  it('uses anchor order and the strongest current committed observation only', () => {
    const session = createSession('Brief', 'Role', 'Interview', [], DEFAULT_SETTINGS, [question]);
    session.id = 'interview';
    session.answers[question.id] = {
      answer: 'I decided.',
      covered: [],
      turnId: 'turn-current',
      answerRevision: 'current',
      observations: [
        observation('ownership', 'partial'),
        observation('ownership', 'covered'),
        observation('tradeoff', 'missing'),
        observation('tradeoff', 'covered', 'archived'),
      ],
      previousAttempts: [{
        answer: 'Old answer.',
        covered: ['tradeoff'],
        observations: [observation('tradeoff', 'covered', 'old')],
      }],
    };
    const scorecard = buildHiringCommitteeScorecard(session);
    expect(scorecard.map(({ anchorLabel, score }) => [anchorLabel, score])).toEqual([
      ['Ownership', 2],
      ['Trade-off', 0],
    ]);
  });

  it('leaves unassessed and unavailable anchors unscored and selects the lowest anchor', () => {
    const session = createSession('Brief', 'Role', 'Interview', [], DEFAULT_SETTINGS, [question]);
    session.id = 'interview';
    session.answers[question.id] = {
      answer: 'I decided.',
      covered: [],
      turnId: 'turn-current',
      answerRevision: 'current',
      coverageStatus: 'pending',
      coachFeedbackStatus: 'pending',
      observations: [observation('ownership', 'not_assessed')],
    };
    const scorecard = buildHiringCommitteeScorecard(session);
    expect(scorecard.map(({ score }) => score)).toEqual([null, null]);
    const partial = scorecard.map((entry) => entry.anchorId === 'tradeoff'
      ? { ...entry, score: 1 as const, rating: 'partial' as const }
      : entry);
    const target = selectDrillTarget(partial);
    expect(target?.anchorId).toBe('tradeoff');
    expect(createDrillQuestion(session, target!)).toMatchObject({
      text: expect.stringContaining('focus specifically on Trade-off'),
      rubricAnchors: [{ id: 'tradeoff' }],
      points: [{ id: 'tradeoff' }],
    });
  });

  it('gives a repeated drill a fresh fixed-length ID and keeps its parent separately', () => {
    const session = createSession('Brief', 'Role', 'Interview', [], DEFAULT_SETTINGS, [question]);
    session.id = 'i'.repeat(100);
    const target = buildHiringCommitteeScorecard(session).find(({ anchorId }) => anchorId === 'tradeoff')!;
    const first = createDrillQuestion(session, target)!;
    let parent = first;
    let drill = first;
    for (let round = 0; round < 3; round += 1) {
      const drillSession = createSession('Brief', 'Role', 'Interview', [], DEFAULT_SETTINGS, [parent]);
      drillSession.id = `drill-session-${round}`;
      drill = createDrillQuestion(drillSession, { ...target, questionId: parent.id })!;
      expect(drill.id).toMatch(/^drill-[0-9a-f-]{36}$/);
      expect(drill.id).not.toBe(parent.id);
      expect(drill.drillOf).toEqual({
        interviewId: drillSession.id, questionId: parent.id, anchorId: 'tradeoff',
      });
      parent = drill;
    }
    expect(first.drillOf).toEqual({ interviewId: session.id, questionId: question.id, anchorId: 'tradeoff' });
    expect(drill.text).toBe(first.text);
  });
});
