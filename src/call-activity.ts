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

export type CallPaneAttributes = {
  tabListLabel: string | null;
  interviewPanel: {
    id?: string;
    role?: 'tabpanel';
    'aria-labelledby'?: string;
    'aria-label'?: string;
    'data-mode'?: 'interviewer';
    tabIndex?: 0;
  };
  coachPanel: {
    id: string;
    role: 'tabpanel';
    'aria-labelledby': string;
    'data-mode': 'coach';
    tabIndex: 0;
  } | null;
};

export function callPaneAttributes(isDesktopApp: boolean): CallPaneAttributes {
  return {
    tabListLabel: isDesktopApp ? 'Practice view' : null,
    interviewPanel: isDesktopApp
      ? {
          id: 'pane-panel-interview',
          role: 'tabpanel',
          'aria-labelledby': 'pane-tab-interview',
          'data-mode': 'interviewer',
          tabIndex: 0,
        }
      : { 'aria-label': 'Answer guide and response' },
    coachPanel: isDesktopApp
      ? {
          id: 'pane-panel-coach',
          role: 'tabpanel',
          'aria-labelledby': 'pane-tab-coach',
          'data-mode': 'coach',
          tabIndex: 0,
        }
      : null,
  };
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

export type PaneMode = 'interviewer' | 'coach';

export function paneModeAfterKey(
  current: PaneMode,
  key: string,
  coachDisabled = false,
): PaneMode | null {
  if (key === 'Home') return 'interviewer';
  if (key === 'End') return coachDisabled ? 'interviewer' : 'coach';
  if (coachDisabled || (key !== 'ArrowLeft' && key !== 'ArrowRight')) return null;
  return current === 'interviewer' ? 'coach' : 'interviewer';
}

export function isNearBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  threshold = 80,
): boolean {
  return scrollHeight - clientHeight - scrollTop <= threshold;
}
