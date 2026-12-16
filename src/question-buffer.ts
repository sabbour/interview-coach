import type { Question } from './data';
import { isFollowUpQuestion } from './interview-agent';

export function hasReadyBaseAfter(questions: readonly Question[], currentQuestion: Question) {
  const index = questions.findIndex(({ id }) => id === currentQuestion.id);
  return index >= 0
    && questions.slice(index + 1).some((question) => !isFollowUpQuestion(question));
}

export function shouldPrefetchBase(
  questions: readonly Question[],
  currentQuestion: Question,
  dynamic: boolean,
) {
  return dynamic && !isFollowUpQuestion(currentQuestion)
    && !hasReadyBaseAfter(questions, currentQuestion);
}

export function nextReadyQuestion(
  questions: readonly Question[],
  currentQuestion: Question,
) {
  const index = questions.findIndex(({ id }) => id === currentQuestion.id);
  return index >= 0 ? questions[index + 1] : undefined;
}

export function restoreProgressIndex(
  questions: readonly Question[],
  answers: Readonly<Record<string, unknown>>,
  currentIndex: number,
  skippedQuestionIds: readonly string[] = [],
) {
  for (let index = questions.length - 1; index >= currentIndex; index -= 1) {
    if (answers[questions[index].id] || skippedQuestionIds.includes(questions[index].id)) {
      return index + 1;
    }
  }
  return currentIndex;
}

export function shouldOpenReviewAfterAdvance(
  isDesktop: boolean,
  isFinalQuestion: boolean,
  skipped: boolean,
) {
  return isFinalQuestion && (skipped || !isDesktop);
}
