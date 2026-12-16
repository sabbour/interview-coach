import type { ObservationRating, QuoteRange, RubricAnchor } from './agent/types';
import type { InterviewSession } from './attempts';
import type { Question } from './data';

export type ScorecardEntry = {
  questionId: string;
  question: string;
  anchorId: string;
  anchorLabel: string;
  score: 0 | 1 | 2 | null;
  rating: ObservationRating | 'pending' | 'unavailable';
  quote: string | null;
  quoteRange: QuoteRange | null;
  reason: string;
  observationId: string | null;
};

const scoreFor = {
  missing: 0,
  partial: 1,
  covered: 2,
} as const;

function currentObservation(session: InterviewSession, question: Question, anchor: RubricAnchor) {
  const answer = session.answers[question.id];
  if (!answer?.turnId || !answer.answerRevision) return null;
  return answer.observations?.filter((observation) =>
    observation.questionId === question.id
    && observation.answerId === answer.turnId
    && observation.provenance.answerVersion === answer.answerRevision
    && observation.anchorId === anchor.id)
    .sort((first, second) =>
      (scoreFor[first.rating as keyof typeof scoreFor] ?? -1)
      - (scoreFor[second.rating as keyof typeof scoreFor] ?? -1))
    .at(-1) ?? null;
}

export function buildHiringCommitteeScorecard(session: InterviewSession): ScorecardEntry[] {
  return session.questions.flatMap((question) => {
    const anchors = question.rubricAnchors ?? [];
    return anchors.map((anchor) => {
      const answer = session.answers[question.id];
      const observation = currentObservation(session, question, anchor);
      const rating = observation?.rating ?? (!answer
        ? 'unavailable'
        : answer.coverageStatus === 'pending' || answer.coachFeedbackStatus === 'pending'
          ? 'pending'
          : 'unavailable');
      const score = observation && observation.rating !== 'not_assessed'
        ? scoreFor[observation.rating]
        : null;
      return {
        questionId: question.id,
        question: question.text,
        anchorId: anchor.id,
        anchorLabel: anchor.label,
        score,
        rating,
        quote: score === null ? null : observation?.quote ?? null,
        quoteRange: score === null ? null : observation?.quoteRange ?? null,
        reason: observation?.reason ?? '',
        observationId: observation?.id ?? null,
      };
    });
  });
}

export function selectDrillTarget(entries: readonly ScorecardEntry[]) {
  return entries.find(({ score }) => score === 0)
    ?? entries.find(({ score }) => score === 1);
}

export function createDrillQuestion(
  session: InterviewSession,
  target: ScorecardEntry,
): Question | null {
  const question = session.questions.find(({ id }) => id === target.questionId);
  const anchor = question?.rubricAnchors?.find(({ id }) => id === target.anchorId);
  const point = question?.points.find(({ id }) => id === target.anchorId);
  if (!question || !anchor || !point) return null;
  const sourceText = question.text.replace(/\s+(?:For this drill, focus specifically on|Focus on) .+$/, '');
  return {
    ...question,
    id: `drill-${crypto.randomUUID()}`,
    drillOf: { interviewId: session.id, questionId: question.id, anchorId: anchor.id },
    text: `${sourceText} For this drill, focus specifically on ${anchor.label}.`,
    points: [{ ...point, keywords: [...point.keywords] }],
    rubricAnchors: [anchor],
    agentQuestion: undefined,
    audio: undefined,
  };
}

