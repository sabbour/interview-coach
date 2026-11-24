import type { ActivityStep } from '../desktop/activity';

export type ActiveTurnIdentity = {
  interviewId: string;
  questionId: string;
  turnId: string;
};

export type ActivePrefetchIdentity = {
  interviewId: string;
  afterQuestionId: string;
  sequence: number;
};

export function shouldBlockNextQuestion(state: {
  turnSubmissionFailed: boolean;
  questionGenerationPending: boolean;
  coachRequestPending: boolean;
  assessmentPending: boolean;
  feedbackPlaying: boolean;
  feedbackPlaybackPending: boolean;
  speechCapturePending: boolean;
  capturing: boolean;
}): boolean {
  return state.turnSubmissionFailed
    || state.questionGenerationPending
    || state.coachRequestPending
    || state.assessmentPending
    || state.feedbackPlaying
    || state.feedbackPlaybackPending
    || state.speechCapturePending
    || state.capturing;
}

export function activityTraceRevision(steps: readonly ActivityStep[]): string {
  return steps.map(({ id, seq, status, durationMs, meta }) =>
    JSON.stringify([id, seq, status, durationMs, meta])).join('\n');
}

export function selectCallActivitySteps(
  steps: readonly ActivityStep[],
  selection: {
    interviewId: string;
    questionId: string;
    savedAnswerTurnId?: string;
    activeTurn: ActiveTurnIdentity | null;
    baseQuestionId: string;
    hasSavedBaseAnswer: boolean;
    activePrefetch: ActivePrefetchIdentity | null;
  },
): ActivityStep[] {
  const activeTurn = selection.activeTurn;
  const turnId = selection.savedAnswerTurnId
    ?? (activeTurn?.interviewId === selection.interviewId
      && activeTurn.questionId === selection.questionId
      ? activeTurn.turnId
      : undefined);
  const activePrefetch = selection.activePrefetch;
  const includePrefetch = selection.hasSavedBaseAnswer
    && activePrefetch?.interviewId === selection.interviewId
    && activePrefetch.afterQuestionId === selection.baseQuestionId;

  return steps.filter(({ target }) => {
    if (target.kind === 'turn') {
      return target.interviewId === selection.interviewId
        && turnId !== undefined
        && target.turnId === turnId;
    }
    if (target.kind === 'prefetch') {
      return includePrefetch
        && target.interviewId === selection.interviewId
        && target.sequence === activePrefetch?.sequence;
    }
    return false;
  });
}

export function isNearBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  threshold = 80,
): boolean {
  return scrollHeight - clientHeight - scrollTop <= threshold;
}

export function recipientSwitchMicNote(wasCapturing: boolean) {
  return wasCapturing
    ? 'Microphone stopped. Your previous draft is ready to edit.'
    : null;
}
