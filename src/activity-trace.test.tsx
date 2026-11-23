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

function activity(
  status: ActivityStep['status'] = 'running',
  overrides: Partial<ActivityStep> = {},
): ActivityStep {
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
    ...overrides,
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

  it('auto-expands while running or failed and shows Copilot-style labels, bundled skills, and error codes', () => {
    const runningMarkup = renderToStaticMarkup(
      <ActivityTrace
        steps={[activity('running', { id: 'scope-1:0', category: 'tool', name: 'public-discovery', bundledSkills: [] })]}
        label="Interview activity"
      />,
    );
    expect(runningMarkup).toContain('aria-expanded="true"');
    expect(runningMarkup).toContain('Running: Find public sources');
    expect(runningMarkup).toContain('>Tool<');

    const failedMarkup = renderToStaticMarkup(
      <ActivityTrace
        steps={[
          activity('completed', { id: 'scope-1:0', durationMs: 120 }),
          activity('failed', { id: 'scope-1:1', seq: 1 }),
        ]}
        label="Coach activity"
      />,
    );
    expect(failedMarkup).toContain('aria-expanded="true"');
    expect(failedMarkup).toContain('Failed · 2 steps');
    expect(failedMarkup).toContain('Needs attention');
    expect(failedMarkup).toContain('>Skill<');
    expect(failedMarkup).toContain('+ dehedge');
    expect(failedMarkup).toContain('+ simple-english');
    expect(failedMarkup).toContain('Code: unavailable');
  });

  it('collapses settled traces by default and summarizes non-zero skill, tool, and local counts', () => {
    const singleSkill = renderToStaticMarkup(
      <ActivityTrace steps={[activity('completed', { durationMs: 1_200 })]} />,
    );
    expect(singleSkill).toContain('aria-expanded="false"');
    expect(singleSkill).toContain('Used 1 skill · 1.2 s');
    expect(singleSkill).not.toContain('activity-trace__steps');

    const mixedSkillsAndTool = renderToStaticMarkup(
      <ActivityTrace
        steps={[
          activity('completed', { id: 'scope-1:0', category: 'skill', name: 'interviewer/research', durationMs: 1_400 }),
          activity('completed', { id: 'scope-1:1', seq: 1, category: 'tool', name: 'read-packet', bundledSkills: [], durationMs: 400 }),
          activity('completed', { id: 'scope-1:2', seq: 2, category: 'tool', name: 'web-search', bundledSkills: [], durationMs: 500 }),
          activity('completed', { id: 'scope-1:3', seq: 3, category: 'skill', name: 'interviewer/prepare', durationMs: 1_100 }),
        ]}
      />,
    );
    expect(mixedSkillsAndTool).toContain('aria-expanded="false"');
    expect(mixedSkillsAndTool).toContain('Used 2 skills, 2 tools · 3.4 s');

    const localOnly = renderToStaticMarkup(
      <ActivityTrace
        steps={[
          activity('completed', {
            id: 'scope-2:0',
            scopeId: 'scope-2',
            category: 'local',
            name: 'local-answer-score',
            bundledSkills: [],
            durationMs: 2,
          }),
        ]}
      />,
    );
    expect(localOnly).toContain('Used 1 local step · 2 ms');
  });
});
