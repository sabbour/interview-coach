import type { CoachFeedbackText } from '../desktop/contracts';
import type { AnswerResult, InterviewSession } from './attempts';
import type { Question } from './data';
import type { ScorecardEntry } from './scorecard';

export type CoachFeedbackLine = { label: 'Strength' | 'Next step'; text: string };

export type CoachFeedbackView =
  | {
      status: 'ready';
      lines: CoachFeedbackLine[];
      missedOpportunities: NonNullable<CoachFeedbackText['missedOpportunities']>;
      answerStructure: NonNullable<CoachFeedbackText['answerStructure']>;
      rewrite: NonNullable<CoachFeedbackText['rewrite']> | null;
      speech: string;
    }
  | { status: 'pending' }
  | { status: 'unavailable' };

export type CoachEvaluationStatus = 'pending' | 'completed' | 'unavailable';

// The runtime observe deadline is 30 seconds, and at most one other Coach turn runs ahead of an awaited one.
export const COACH_FEEDBACK_WAIT_MS = 75_000;

const RUBRIC_RATING_LABELS: Record<ScorecardEntry['rating'], string> = {
  covered: 'Covered',
  partial: 'Partial',
  missing: 'Missing',
  not_assessed: 'Not assessed',
  pending: 'Checking',
  unavailable: 'Unavailable',
};

export function rubricGradeLabel(entry: Pick<ScorecardEntry, 'rating' | 'score'>) {
  const label = RUBRIC_RATING_LABELS[entry.rating];
  return entry.score === null ? label : `${label} · ${entry.score}/2`;
}

export type CoachEvaluationView = {
  interviewId: string;
  questionId: string;
  turnId: string;
  answerVersion: string;
  status: CoachEvaluationStatus;
};

export function coachEvaluationForAnswer(
  interviewId: string,
  questionId: string,
  answer: AnswerResult | undefined,
): CoachEvaluationView | null {
  if (!answer?.turnId || !answer.answerRevision) return null;
  return {
    interviewId,
    questionId,
    turnId: answer.turnId,
    answerVersion: answer.answerRevision,
    status: answer.coachFeedbackStatus === 'ready'
      ? 'completed'
      : answer.coachFeedbackStatus === 'pending'
        ? 'pending'
        : 'unavailable',
  };
}

export function isActiveCoachAnswer(
  session: InterviewSession | null | undefined,
  interviewId: string,
  questionId: string,
  turnId: string,
  answerVersion: string,
) {
  const answer = session?.id === interviewId ? session.answers[questionId] : undefined;
  return answer?.turnId === turnId && answer.answerRevision === answerVersion;
}

export function canStartCoachPlayback(
  visibility: DocumentVisibilityState | 'prerender',
  playbackGeneration: number,
  activeGeneration: number,
) {
  return visibility === 'visible' && playbackGeneration === activeGeneration;
}

// Desktop sessions have runtime revisions. Their question text holds no Coach feedback.
export function usesRuntimeFeedback(session: Pick<InterviewSession, 'bundleRevision'>) {
  return Boolean(session.bundleRevision);
}

export function coachFeedbackLines(
  feedback: { strength?: string | null; improvement?: string | null } | undefined,
): CoachFeedbackLine[] {
  const lines: CoachFeedbackLine[] = [];
  const strength = feedback?.strength?.trim();
  const improvement = feedback?.improvement?.trim();
  if (strength) lines.push({ label: 'Strength', text: strength });
  if (improvement) lines.push({ label: 'Next step', text: improvement });
  return lines;
}

export function coachFeedbackSpeech(
  lines: readonly CoachFeedbackLine[],
  missedOpportunities: readonly { text: string }[] = [],
) {
  return [...lines.map(({ text }) => text), ...missedOpportunities.map(({ text }) => text)]
    .join(' ');
}

export function coachFeedbackView(answer: AnswerResult | undefined): CoachFeedbackView | null {
  if (!answer) return null;
  if (answer.coachFeedbackStatus === 'pending') return { status: 'pending' };
  const lines = coachFeedbackLines(answer.coachFeedback);
  const missedOpportunities = answer.coachFeedback?.missedOpportunities ?? [];
  const answerStructure = answer.coachFeedback?.answerStructure ?? [];
  const rewrite = answer.coachFeedback?.rewrite ?? null;
  if (answer.coachFeedbackStatus !== 'ready'
    || (lines.length === 0 && missedOpportunities.length === 0 && answerStructure.length === 0 && !rewrite)) {
    return { status: 'unavailable' };
  }
  return {
    status: 'ready',
    lines,
    missedOpportunities,
    answerStructure,
    rewrite,
    speech: coachFeedbackSpeech(lines, missedOpportunities),
  };
}

export function feedbackSpeechText(
  session: Pick<InterviewSession, 'bundleRevision'>,
  question: Pick<Question, 'feedback'>,
  answer: AnswerResult | undefined,
) {
  if (!usesRuntimeFeedback(session)) return question.feedback.trim();
  const view = coachFeedbackView(answer);
  return view?.status === 'ready' ? view.speech : '';
}

export function coachEvaluationMessage(
  evaluation: CoachEvaluationStatus,
  feedback: CoachFeedbackView | null,
) {
  if (feedback?.status === 'ready') return 'Coach evaluated your last answer.';
  if (evaluation === 'pending' || feedback?.status === 'pending') {
    return 'Coach is checking your last answer…';
  }
  if (evaluation === 'completed') {
    return 'Coach checked your last answer. Written feedback is unavailable.';
  }
  return 'Coach could not evaluate your last answer.';
}

export function coachFeedbackBadgeLabel(
  evaluation: CoachEvaluationStatus,
  feedback: CoachFeedbackView | null,
) {
  if (feedback?.status === 'ready') return 'Ready';
  if (evaluation === 'pending' || feedback?.status === 'pending') return 'Checking';
  return 'Unavailable';
}

export function interviewerStatusText(state: {
  speaking: boolean;
  failed: boolean;
  preparing: boolean;
}) {
  if (state.speaking) return 'Interviewer speaking';
  if (state.failed) return 'Interviewer could not continue';
  if (state.preparing) return 'Interviewer is preparing…';
  return 'Interviewer ready';
}
