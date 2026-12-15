import { describe, expect, it } from 'vitest';
import {
  advanceCaseTimer,
  canSubmitCaseAnswer,
  practiceProbeLimit,
  practiceQuestionCount,
  sampleQuestionsForMode,
} from './practice-modes';

describe('practice modes', () => {
  it('uses exactly two turns and no probes for Case, with a five-minute submission gate', () => {
    expect(practiceQuestionCount('case')).toBe(2);
    expect(practiceProbeLimit('case', 3)).toBe(0);
    expect(advanceCaseTimer(undefined, 1)).toBe(299);
    expect(advanceCaseTimer(1, 2)).toBe(0);
    expect(canSubmitCaseAnswer('case', 1)).toBe(true);
    expect(canSubmitCaseAnswer('case', 0)).toBe(false);
    expect(sampleQuestionsForMode('case')[0].rubricAnchors?.map(({ id }) => id))
      .toEqual(['case-clarifying', 'case-assumptions']);
    expect(sampleQuestionsForMode('case')[1].rubricAnchors?.map(({ id }) => id))
      .toEqual(['case-math', 'case-tradeoff', 'case-thresholds']);
  });

  it('keeps normal and Writing / Pitch flow focused before VP probes', () => {
    expect(practiceQuestionCount('interview')).toBe(1);
    expect(practiceQuestionCount('writing')).toBe(1);
    expect(practiceProbeLimit('interview', 3)).toBe(3);
    expect(practiceProbeLimit('writing', 4)).toBe(4);
  });
});
