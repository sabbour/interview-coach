import { describe, expect, it } from 'vitest';
import { finishAnswer, freshFeedback, requestFeedback } from './feedback';

describe('feedback timing', () => {
  it('does not autoplay feedback requested before the answer finishes', () => {
    const queued = requestFeedback(freshFeedback());
    expect(queued.pending).toBe(true);
    expect(finishAnswer(queued).playNow).toBe(false);
    expect(finishAnswer(queued).state.played).toBe(false);
  });

  it('keeps one pending request per answer', () => {
    const queued = requestFeedback(freshFeedback());
    expect(requestFeedback(queued)).toBe(queued);
  });

  it('does not carry feedback into the next question', () => {
    const completed = finishAnswer(requestFeedback(freshFeedback())).state;
    const nextQuestion = freshFeedback();
    expect(completed.played).toBe(false);
    expect(nextQuestion).toEqual({
      answerActive: true,
      pending: false,
      played: false,
    });
  });
});
