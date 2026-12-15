import { describe, expect, it } from 'vitest';
import type { Question } from './data';
import {
  hasReadyBaseAfter,
  nextReadyQuestion,
  restoreProgressIndex,
  shouldOpenReviewAfterAdvance,
  shouldPrefetchBase,
} from './question-buffer';

const base = (id: string): Question => ({
  id,
  text: id,
  points: [],
  feedback: '',
});

describe('question buffer navigation', () => {
  it('prefetches only after a base without a ready base', () => {
    expect(shouldPrefetchBase([base('base-1')], base('base-1'), true)).toBe(true);
    expect(shouldPrefetchBase([base('base-1')], base('base-1'), false)).toBe(false);
    expect(shouldPrefetchBase(
      [base('base-1'), base('base-2')],
      base('base-1'),
      true,
    )).toBe(false);
  });

  it('keeps a probe before the buffered base', () => {
    const questions = [base('base-1'), base('followup-turn-1'), base('base-2')];

    expect(nextReadyQuestion(questions, questions[0])?.id).toBe('followup-turn-1');
    expect(hasReadyBaseAfter(questions, questions[0])).toBe(true);
  });

  it('does not start a refill from a probe', () => {
    const probe = base('followup-turn-1');
    expect(shouldPrefetchBase([base('base-1'), probe, base('base-2')], probe, true)).toBe(false);
  });

  it('keeps the displayed answered question separate from the runtime next index', () => {
    const questions = [base('base-1'), base('base-2')];
    expect(restoreProgressIndex(questions, { 'base-1': { answer: 'saved' } }, 0)).toBe(1);
  });

  it('restores progression past skipped questions with or without a later saved answer', () => {
    const questions = [base('skipped'), base('base-2'), base('buffered')];
    expect(restoreProgressIndex(questions, {}, 1)).toBe(1);
    expect(restoreProgressIndex(questions, { 'base-2': { answer: 'saved' } }, 1)).toBe(2);
    expect(restoreProgressIndex(questions, {}, 1, ['base-2'])).toBe(2);
  });

  it('opens review for final skip and browser answer but waits for desktop feedback action', () => {
    expect(shouldOpenReviewAfterAdvance(true, true, true)).toBe(true);
    expect(shouldOpenReviewAfterAdvance(false, true, false)).toBe(true);
    expect(shouldOpenReviewAfterAdvance(true, true, false)).toBe(false);
    expect(shouldOpenReviewAfterAdvance(false, false, false)).toBe(false);
  });
});
