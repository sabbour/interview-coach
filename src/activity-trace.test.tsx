import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ActivityStep } from '../desktop/activity';
import {
  ActivityTrace,
  matchesActivityTarget,
  mergeActivitySteps,
  recordLocalActivity,
} from './activity-trace';

const coachTarget = { kind: 'askCoach' as const, interviewId: 'interview-1', requestId: 'request-1' };

function activity(status: ActivityStep['status'] = 'running'): ActivityStep {
  return {
    id: 'scope-1:0',
    seq: 0,
    scopeId: 'scope-1',
    target: coachTarget,
    category: 'skill',
    name: 'coach/ask-coach',
    bundledSkills: ['dehedge', 'simple-english'],
    status,
    startedAt: 10,
    durationMs: status === 'running' ? null : 42,
    meta: status === 'failed' ? { errorCode: 'unavailable' } : null,
  };
}

describe('activity trace', () => {
  it('replaces running steps with terminal snapshots by id', () => {
    const running = activity();
    const completed = activity('completed');
    expect(mergeActivitySteps([running], [completed])).toEqual([completed]);
  });

  it('matches every operation target field', () => {
    expect(matchesActivityTarget(coachTarget, coachTarget)).toBe(true);
    expect(matchesActivityTarget(coachTarget, { ...coachTarget, requestId: 'request-2' })).toBe(false);
    expect(matchesActivityTarget(coachTarget, {
      kind: 'turn',
      interviewId: 'interview-1',
      turnId: 'turn-1',
    })).toBe(false);
    const setupTarget = { kind: 'setup' as const, requestId: 'setup-1', turnIndex: 0 };
    expect(matchesActivityTarget(setupTarget, setupTarget)).toBe(true);
    expect(matchesActivityTarget(setupTarget, { ...setupTarget, requestId: 'setup-2' })).toBe(false);
    expect(matchesActivityTarget(setupTarget, { ...setupTarget, turnIndex: 1 })).toBe(false);
  });

  it('records browser sample work with local status and count metadata', () => {
    const emitted: ActivityStep[] = [];
    const result = recordLocalActivity(
      { kind: 'turn', interviewId: 'interview-1', turnId: 'turn-1' },
      'local-answer-score',
      () => ['impact'],
      (step) => emitted.push(step),
      (covered) => ({ coveredCount: covered.length, totalCount: 1 }),
    );

    expect(result).toEqual(['impact']);
    expect(emitted.map(({ status }) => status)).toEqual(['running', 'completed']);
    expect(emitted[1]).toMatchObject({
      category: 'local',
      bundledSkills: [],
      meta: { coveredCount: 1, totalCount: 1 },
    });
  });

  it('shows active status, bundled skills, and safe failure codes', () => {
    const markup = renderToStaticMarkup(
      <ActivityTrace steps={[activity(), activity('failed')]} label="Coach activity" />,
    );
    expect(markup).toContain('Needs attention');
    expect(markup).toContain('dehedge');
    expect(markup).toContain('simple-english');
    expect(markup).toContain('Running');
    expect(markup).toContain('Code: unavailable');
  });
});
