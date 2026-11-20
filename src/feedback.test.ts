import { describe, expect, it } from 'vitest';
import { finishAnswer, freshFeedback, requestFeedback } from './feedback';

describe('feedback timing', () => {
  it('waits until the active answer finishes', () => {
    const queued = requestFeedback(freshFeedback());
    expect(queued.pending).toBe(true);
    expect(finishAnswer(queued).playNow).toBe(true);
  });

  it('keeps one pending request per answer', () => {
    const queued = requestFeedback(freshFeedback());
    expect(requestFeedback(queued)).toBe(queued);
  });

  it('does not carry feedback into the next question', () => {
    const completed = finishAnswer(requestFeedback(freshFeedback())).state;
    const nextQuestion = freshFeedback();
    expect(completed.played).toBe(true);
    expect(nextQuestion).toEqual({
      answerActive: true,
      pending: false,
      played: false,
    });
  });
});
