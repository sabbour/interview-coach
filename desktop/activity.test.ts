import { describe, expect, it, vi } from 'vitest';
import { createActivityRecorder, runDeciderActivity } from './activity';
import { activityPageLabel } from './activity-labels';
import { isActivitySteps } from './contracts';

const target = { kind: 'turn' as const, interviewId: 'interview-1', turnId: 'turn-1' };

describe('activity recorder', () => {
  it('emits a running step and one terminal step with ordered identifiers', async () => {
    const events: unknown[] = [];
    const recorder = createActivityRecorder(target, (step) => events.push(step));
    const first = recorder.start('skill', 'interviewer/probe');
    const second = recorder.start('skill', 'coach/observe');

    expect(first.complete({ followUp: true })).toMatchObject({
      id: `${recorder.scopeId}:0`,
      seq: 0,
      target,
      status: 'completed',
      durationMs: expect.any(Number),
      meta: { followUp: true },
    });
    expect(second.complete()).toMatchObject({ seq: 1, status: 'completed' });
    expect(events).toHaveLength(4);
    expect((events[0] as { status: string }).status).toBe('running');
    expect((events[2] as { status: string }).status).toBe('completed');
    expect(recorder.snapshot().map(({ status }) => status)).toEqual(['completed', 'completed']);
  });

  it('sends each step to subscribers until they unsubscribe', () => {
    const recorder = createActivityRecorder(target);
    const seen: string[] = [];
    const unsubscribe = recorder.subscribe!((step) => seen.push(step.status));
    const handle = recorder.start('skill', 'interviewer/research');
    unsubscribe();
    handle.complete();
    expect(seen).toEqual(['running']);
  });

  it('records safe output counts and a terminal error while preserving the rejection', async () => {
    const emitted = vi.fn();
    const recorder = createActivityRecorder({ kind: 'prepare', interviewId: 'interview-2' }, emitted);
    await expect(recorder.run(
      'tool',
      'web-search',
      async () => { throw new Error('private URL and response body'); },
      { errorCode: () => 'source_unavailable' },
    )).rejects.toThrow('private URL and response body');

    expect(recorder.snapshot()[0]).toMatchObject({
      category: 'tool',
      name: 'web-search',
      status: 'failed',
      meta: { errorCode: 'source_unavailable' },
    });
    expect(emitted).toHaveBeenCalledTimes(2);
  });

  it('records skill invocations and the decider as tools', () => {
    const recorder = createActivityRecorder(target);
    expect(recorder.start('tool', 'skill-invocation', { toolName: 'skill', skillName: 'coach/observe' })
      .complete()).toMatchObject({
      category: 'tool',
      name: 'skill-invocation',
      meta: { toolName: 'skill', skillName: 'coach/observe' },
    });
    expect(recorder.start('tool', 'decider').complete()).toMatchObject({
      category: 'tool',
      name: 'decider',
    });
  });

  it('reuses an existing decider activity in the shared recorder', async () => {
    const recorder = createActivityRecorder(target);
    const first = vi.fn(async () => 'first');
    const second = vi.fn(async () => 'second');

    await expect(runDeciderActivity(recorder, first)).resolves.toBe('first');
    await expect(runDeciderActivity(recorder, second)).resolves.toBe('second');

    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    expect(recorder.snapshot()).toHaveLength(1);
    expect(recorder.snapshot()[0]).toMatchObject({ name: 'decider', status: 'completed' });
  });

  it('rejects a tool category for a skill name and prevents a second terminal state', () => {
    const recorder = createActivityRecorder(target);
    expect(() => recorder.start('tool', 'coach/observe')).toThrow('Invalid activity category.');
    expect(() => recorder.start('skill', 'local-answer-score')).toThrow('Invalid activity category.');
    const activity = recorder.start('skill', 'setup-planner');
    activity.complete();
    expect(() => activity.fail('unavailable')).toThrow('Activity step is already complete.');
  });

  it('records browser-local steps', () => {
    const recorder = createActivityRecorder({ kind: 'prepare', interviewId: 'interview-3' });
    const step = recorder.start('local', 'sample-question').complete();
    expect(step).toMatchObject({
      category: 'local',
      name: 'sample-question',
      status: 'completed',
    });
  });

  it('keeps a long trace within the IPC limit', () => {
    const recorder = createActivityRecorder({ kind: 'turn', interviewId: 'interview-4', turnId: 'turn-1' });
    for (let index = 0; index < 120; index += 1) recorder.start('tool', 'decision-api').complete();
    const steps = recorder.snapshot();
    expect(steps).toHaveLength(100);
    expect(steps.at(-1)?.seq).toBeGreaterThan(steps[0].seq);
    expect(isActivitySteps(steps)).toBe(true);
  });

  it('keeps preparation activity metadata safe before emitting it', () => {
    const recorder = createActivityRecorder({ kind: 'prepare', interviewId: 'private-interview' });
    const search = recorder.start('tool', 'web-search', {
      toolName: 'web_search',
      queryLabel: 'Acme Platform Engineer system design',
    }).complete();
    const fetch = recorder.start('tool', 'web-fetch', {
      toolName: 'web_fetch',
      pageLabel: 'https://reader:password@jane-smith-private-diagnosis.example.com/jobs/123?token=secret#future',
    }).complete();
    const reasoning = recorder.start('reasoning', 'thinking', {
      heading: 'Future question: system design',
      body: 'Private answer and rubric details.',
    }).complete();

    expect(search.meta).toEqual({
      toolName: 'web_search',
      queryLabel: 'company interview guidance',
    });
    expect(fetch.meta).toEqual({
      toolName: 'web_fetch',
      pageLabel: 'example.com · Jobs page',
    });
    expect(reasoning.meta).toEqual({ heading: 'Reasoning' });
    expect(JSON.stringify(recorder.snapshot())).not.toMatch(
      /Acme Platform Engineer|reader|password|jane-smith-private-diagnosis|token=secret|#future|Private answer|rubric details|Future question/,
    );
  });

  it('keeps only safe parent hostnames in public page labels', () => {
    expect(activityPageLabel('https://jane-smith-private-diagnosis.example.com/path'))
      .toBe('example.com');
    expect(activityPageLabel('https://private-role.example.co.uk/careers'))
      .toBe('example.co.uk · Careers page');
    expect(activityPageLabel('https://private-role.example.co.in/interview'))
      .toBe('example.co.in · Interview page');
    expect(activityPageLabel('https://private-role.example.com.au/jobs'))
      .toBe('example.com.au · Jobs page');
    expect(activityPageLabel('https://127.0.0.1/private')).toBe('Public page');
  });
});
