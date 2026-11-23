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

export function contiguousAnsweredCount(
  questions: readonly Question[],
  answers: Readonly<Record<string, unknown>>,
) {
  let count = 0;
  for (const question of questions) {
    if (!answers[question.id]) break;
    count += 1;
  }
  return count;
}
