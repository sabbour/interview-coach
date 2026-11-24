import { describe, expect, it } from 'vitest';
import {
  activityTraceRevision,
  callPaneAttributes,
  isNearBottom,
  paneModeAfterKey,
  selectCallActivitySteps,
} from './call-activity';
import type { ActivityStep } from '../desktop/activity';

function step(id: string, target: ActivityStep['target']): ActivityStep {
  return {
    id,
    seq: 1,
    scopeId: 'scope',
    target,
    category: 'tool',
    name: 'read-file',
    status: 'completed',
    startedAt: 1,
    durationMs: 1,
    meta: null,
  };
}

describe('call activity selection', () => {
  it('uses the saved answer turn and excludes preparation and unrelated turns', () => {
    const steps = [
      step('prepare', { kind: 'prepare', interviewId: 'interview-1' }),
      step('saved', { kind: 'turn', interviewId: 'interview-1', turnId: 'saved-turn' }),
      step('active', { kind: 'turn', interviewId: 'interview-1', turnId: 'active-turn' }),
      step('other-question', { kind: 'turn', interviewId: 'interview-1', turnId: 'old-turn' }),
    ];

    expect(selectCallActivitySteps(steps, {
      interviewId: 'interview-1',
      questionId: 'question-2',
      savedAnswerTurnId: 'saved-turn',
      activeTurn: {
        interviewId: 'interview-1',
        questionId: 'question-2',
        turnId: 'active-turn',
      },
      baseQuestionId: 'question-2',
      hasSavedBaseAnswer: true,
      activePrefetch: null,
    }).map(({ id }) => id)).toEqual(['saved']);
  });

  it('keeps only the active prefetch sequence for a follow-up based on its answered base', () => {
    const steps = [
      step('current-turn', { kind: 'turn', interviewId: 'interview-1', turnId: 'follow-up-turn' }),
      step('active-prefetch', { kind: 'prefetch', interviewId: 'interview-1', sequence: 8 }),
      step('old-prefetch', { kind: 'prefetch', interviewId: 'interview-1', sequence: 7 }),
    ];

    expect(selectCallActivitySteps(steps, {
      interviewId: 'interview-1',
      questionId: 'follow-up',
      activeTurn: {
        interviewId: 'interview-1',
        questionId: 'follow-up',
        turnId: 'follow-up-turn',
      },
      baseQuestionId: 'base-question',
      hasSavedBaseAnswer: true,
      activePrefetch: {
        interviewId: 'interview-1',
        afterQuestionId: 'base-question',
        sequence: 8,
      },
    }).map(({ id }) => id)).toEqual(['current-turn', 'active-prefetch']);
  });
});

describe('call pane keyboard and scroll helpers', () => {
  it('updates the setup trace revision when delayed trace content arrives', () => {
    const pending = {
      ...step('setup-reasoning', { kind: 'setup', requestId: 'setup-1', turnIndex: 1 }),
      category: 'reasoning' as const,
      name: 'thinking' as const,
      status: 'running' as const,
      durationMs: null,
      meta: { heading: 'Planning' },
    };
    const completed = {
      ...pending,
      status: 'completed' as const,
      durationMs: 120,
      meta: { heading: 'Planning', body: 'Reviewing the packet.' },
    };

    expect(activityTraceRevision([completed])).not.toBe(activityTraceRevision([pending]));
  });

  it('does not expose Coach tabs or orphan tabpanel references in the browser sample', () => {
    expect(callPaneAttributes(false)).toEqual({
      tabListLabel: null,
      interviewPanel: { 'aria-label': 'Answer guide and response' },
      coachPanel: null,
    });
    expect(callPaneAttributes(true)).toEqual({
      tabListLabel: 'Practice view',
      interviewPanel: {
        id: 'pane-panel-interview',
        role: 'tabpanel',
        'aria-labelledby': 'pane-tab-interview',
        'data-mode': 'interviewer',
        tabIndex: 0,
      },
      coachPanel: {
        id: 'pane-panel-coach',
        role: 'tabpanel',
        'aria-labelledby': 'pane-tab-coach',
        'data-mode': 'coach',
        tabIndex: 0,
      },
    });
  });

  it('moves focus between tabs and keeps a disabled Coach tab out of the sequence', () => {
    expect(paneModeAfterKey('interviewer', 'ArrowRight')).toBe('coach');
    expect(paneModeAfterKey('coach', 'ArrowLeft')).toBe('interviewer');
    expect(paneModeAfterKey('coach', 'End', true)).toBe('interviewer');
    expect(paneModeAfterKey('interviewer', 'Home')).toBe('interviewer');
    expect(paneModeAfterKey('interviewer', 'End')).toBe('coach');
  });

  it('treats a distance of 80 pixels as near the bottom', () => {
    expect(isNearBottom(520, 400, 1000)).toBe(true);
    expect(isNearBottom(519, 400, 1000)).toBe(false);
  });
});
