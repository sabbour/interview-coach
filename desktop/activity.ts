import { randomUUID } from 'node:crypto';

export type ActivityTarget =
  | { kind: 'setup'; requestId: string; turnIndex: number }
  | { kind: 'prepare'; interviewId: string }
  | { kind: 'prefetch'; interviewId: string; sequence: number }
  | { kind: 'turn'; interviewId: string; turnId: string }
  | { kind: 'askCoach'; interviewId: string; requestId: string }
  | { kind: 'review'; interviewId: string };

export type ActivityCategory = 'skill' | 'tool' | 'local';
export type ActivityName =
  | 'setup-planner'
  | 'interviewer/research'
  | 'interviewer/prepare'
  | 'interviewer/probe'
  | 'coach/observe'
  | 'coach/review'
  | 'coach/ask-coach'
  | 'public-discovery'
  | 'public-reader'
  | 'read-packet'
  | 'web-search'
  | 'decision-1'
  | 'sample-question'
  | 'local-answer-score'
  | 'local-review';
export type ActivityMeta = {
  domainCount?: number;
  pageCount?: number;
  coveredCount?: number;
  totalCount?: number;
  followUp?: boolean;
  errorCode?: string;
};
export type ActivityStep = {
  id: string;
  seq: number;
  scopeId: string;
  target: ActivityTarget;
  category: ActivityCategory;
  name: ActivityName;
  bundledSkills: readonly ('dehedge' | 'simple-english')[];
  status: 'running' | 'completed' | 'failed';
  startedAt: number;
  durationMs: number | null;
  meta: ActivityMeta | null;
};
export type ActivityRunOptions<T> = {
  meta?: ActivityMeta | null;
  resultMeta?: (result: T) => ActivityMeta | null;
  errorCode?: (error: unknown) => string;
};

const bundledSkillNames = new Set<ActivityName>([
  'interviewer/research',
  'interviewer/prepare',
  'interviewer/probe',
  'coach/observe',
  'coach/review',
  'coach/ask-coach',
]);
const toolNames = new Set<ActivityName>([
  'public-discovery',
  'public-reader',
  'read-packet',
  'web-search',
  'decision-1',
]);
const localNames = new Set<ActivityName>([
  'sample-question',
  'local-answer-score',
  'local-review',
]);

export type ActivityRecorder = {
  scopeId: string;
  start: (category: ActivityCategory, name: ActivityName, meta?: ActivityMeta | null) => {
    complete: (meta?: ActivityMeta | null) => ActivityStep;
    fail: (errorCode: string, meta?: ActivityMeta | null) => ActivityStep;
  };
  run: <T>(
    category: ActivityCategory,
    name: ActivityName,
    operation: () => T | Promise<T>,
    options?: ActivityRunOptions<T>,
  ) => Promise<T>;
  snapshot: () => readonly ActivityStep[];
};

export function createActivityRecorder(
  target: ActivityTarget,
  emit?: (step: ActivityStep) => void,
): ActivityRecorder {
  const scopeId = randomUUID();
  const steps: ActivityStep[] = [];
  let seq = 0;

  const start = (category: ActivityCategory, name: ActivityName, meta: ActivityMeta | null = null) => {
    const expectedCategory = toolNames.has(name) ? 'tool' : localNames.has(name) ? 'local' : 'skill';
    if (category !== expectedCategory) {
      throw new TypeError('Invalid activity category.');
    }
    const step: ActivityStep = {
      id: `${scopeId}:${seq}`,
      seq: seq++,
      scopeId,
      target: { ...target },
      category,
      name,
      bundledSkills: bundledSkillNames.has(name) ? ['dehedge', 'simple-english'] : [],
      status: 'running',
      startedAt: Date.now(),
      durationMs: null,
      meta: meta ? { ...meta } : null,
    };
    const index = steps.push(step) - 1;
    emit?.(step);
    let active = true;
    const finish = (status: 'completed' | 'failed', finalMeta: ActivityMeta | null) => {
      if (!active) throw new Error('Activity step is already complete.');
      active = false;
      const completed: ActivityStep = {
        ...step,
        status,
        durationMs: Math.max(0, Date.now() - step.startedAt),
        meta: finalMeta ? { ...finalMeta } : null,
      };
      steps[index] = completed;
      emit?.(completed);
      return completed;
    };
    return {
      complete: (finalMeta?: ActivityMeta | null) => finish('completed', finalMeta ?? meta),
      fail: (errorCode: string, finalMeta?: ActivityMeta | null) =>
        finish('failed', { ...(finalMeta ?? meta ?? {}), errorCode }),
    };
  };

  const run: ActivityRecorder['run'] = async (category, name, operation, options = {}) => {
    const activity = start(category, name, options.meta);
    let status: 'completed' | 'failed' = 'completed';
    let finalMeta = options.meta ?? null;
    let errorCode = 'unavailable';
    try {
      const result = await operation();
      finalMeta = options.resultMeta?.(result) ?? finalMeta;
      return result;
    } catch (error) {
      status = 'failed';
      errorCode = options.errorCode?.(error) ?? 'unavailable';
      throw error;
    } finally {
      if (status === 'failed') activity.fail(errorCode, finalMeta);
      else activity.complete(finalMeta);
    }
  };

  return {
    scopeId,
    start,
    run,
    snapshot: () => steps.map((step) => ({ ...step, target: { ...step.target }, bundledSkills: [...step.bundledSkills], meta: step.meta && { ...step.meta } })),
  };
}
