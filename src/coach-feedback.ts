import type { AnswerResult, InterviewSession } from './attempts';
import type { Question } from './data';

export type CoachFeedbackLine = { label: 'Strength' | 'Next step'; text: string };

export type CoachFeedbackView =
  | { status: 'ready'; lines: CoachFeedbackLine[]; speech: string }
  | { status: 'pending' }
  | { status: 'unavailable' };

export type CoachEvaluationStatus = 'pending' | 'completed' | 'unavailable';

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

export function coachFeedbackSpeech(lines: readonly CoachFeedbackLine[]) {
  return lines.map(({ text }) => text).join(' ');
}

export function coachFeedbackView(answer: AnswerResult | undefined): CoachFeedbackView | null {
  if (!answer) return null;
  if (answer.coachFeedbackStatus === 'pending') return { status: 'pending' };
  const lines = coachFeedbackLines(answer.coachFeedback);
  if (answer.coachFeedbackStatus !== 'ready' || lines.length === 0) return { status: 'unavailable' };
  return { status: 'ready', lines, speech: coachFeedbackSpeech(lines) };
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

export type CoachAutoplayItem =
  | { key: string; text: string; source: 'reply'; questionKey: string }
  | { key: string; text: string; source: 'feedback' };

// A Coach reply belongs to the question where it was asked.
// Feedback on the last answer stays with its interview, so it can show on the next question.
export function coachAutoplayBelongsTo(item: CoachAutoplayItem, interviewId: string, questionKey: string) {
  return item.source === 'feedback'
    ? item.key.startsWith(`feedback:${interviewId}:`)
    : item.questionKey === questionKey;
}

export type CoachAutoplayState = {
  alreadyPlayed: boolean;
  forCurrentQuestion: boolean;
  onCallScreen: boolean;
  visible: boolean;
  settingsOpen: boolean;
  questionAutoplayStarted: boolean;
  userSpeaking: boolean;
  answerSubmitting: boolean;
  audioBusy: boolean;
};

// A queued Coach response plays once, after the question, and never over other audio.
export function coachAutoplayDecision(state: CoachAutoplayState): 'play' | 'wait' | 'drop' {
  if (state.alreadyPlayed || !state.forCurrentQuestion || !state.onCallScreen || state.userSpeaking) return 'drop';
  if (!state.visible || state.settingsOpen || !state.questionAutoplayStarted
    || state.answerSubmitting || state.audioBusy) {
    return 'wait';
  }
  return 'play';
}

export const COACH_APPROACH_MESSAGE = 'How should I approach my answer to this question?';
