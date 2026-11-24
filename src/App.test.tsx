import { describe, expect, it } from 'vitest';
import {
  activityTraceRevision,
  canSkipQuestion,
  isNearBottom,
  recipientSwitchMicNote,
  selectCallActivitySteps,
  selectCoachEvaluationSteps,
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
  it('keeps the submitted turn’s Coach observation activity visible after advancing', () => {
    const observation = step('coach-observation', {
      kind: 'turn',
      interviewId: 'interview-1',
      turnId: 'saved-turn',
    });
    const otherTurn = step('other-coach-observation', {
      kind: 'turn',
      interviewId: 'interview-1',
      turnId: 'active-turn',
    });
    const selected = selectCoachEvaluationSteps([
      { ...observation, name: 'coach/observe' },
      { ...otherTurn, name: 'coach/observe' },
    ], { interviewId: 'interview-1', turnId: 'saved-turn' });

    expect(selected.map(({ id }) => id)).toEqual(['coach-observation']);
  });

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

  it('treats a distance of 80 pixels as near the bottom', () => {
    expect(isNearBottom(520, 400, 1000)).toBe(true);
    expect(isNearBottom(519, 400, 1000)).toBe(false);
  });

  it('does not replace the microphone note when capture was already off', () => {
    expect(recipientSwitchMicNote(false)).toBeNull();
    expect(recipientSwitchMicNote(true)).toBe(
      'Microphone stopped. Your previous draft is ready to edit.',
    );
  });

  it('allows Skip only for an unanswered question when no submission or capture is pending', () => {
    const idle = {
      hasSavedAnswer: false,
      assessmentPending: false,
      questionGenerationPending: false,
      coachRequestPending: false,
      speechCapturePending: false,
    };
    expect(canSkipQuestion(idle)).toBe(true);
    for (const key of Object.keys(idle) as (keyof typeof idle)[]) {
      expect(canSkipQuestion({ ...idle, [key]: true })).toBe(false);
    }
  });
});
