import type { PracticeQuestion } from './types.ts';

export function alignedQuestionText(question: Pick<PracticeQuestion, 'text' | 'anchors'>) {
  const labels = question.anchors.map(({ label }) => label.trim()).filter(Boolean);
  if (!labels.length) return question.text.trim();
  const scope = `Focus on ${labels.join('; ')}.`;
  const text = question.text.trim();
  return text.endsWith(scope) ? text : `${text} ${scope}`;
}
