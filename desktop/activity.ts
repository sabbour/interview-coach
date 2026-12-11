import { randomUUID } from 'node:crypto';
import {
  activityPageLabel,
  activityQueryLabel,
  isSafeActivityPageLabel,
} from './activity-labels';

export type ActivityTarget =
  | { kind: 'setup'; requestId: string; turnIndex: number }
  | { kind: 'prepare'; interviewId: string }
  | { kind: 'prefetch'; interviewId: string; sequence: number }
  | { kind: 'turn'; interviewId: string; turnId: string }
  | { kind: 'askCoach'; interviewId: string; requestId: string }
  | { kind: 'review'; interviewId: string };

export type ActivityCategory = 'skill' | 'tool' | 'local' | 'reasoning';
export type ActivityName =
  | 'setup-planner'
  | 'interviewer/research'
  | 'interviewer/prepare'
  | 'interviewer/probe'
  | 'coach/observe'
  | 'coach/review'
  | 'coach/ask-coach'
  | 'web-search'
  | 'web-fetch'
  | 'browser-interaction'
  | 'run-program'
  | 'read-file'
  | 'search-files'
  | 'find-files'
  | 'decider'
  | 'decision-api'
  | 'skill-invocation'
  | 'thinking'
  | 'sample-question'
  | 'local-answer-score'
  | 'local-review';
export type ActivityMeta = {
  sourceCount?: number;
  coveredCount?: number;
  totalCount?: number;
  followUp?: boolean;
  errorCode?: string;
  failureReason?: string;
  failureCause?: {
    kind: 'http' | 'timeout' | 'transport' | 'cancelled' | 'limit' | 'configuration' | 'provider' | 'query';
    code: string;
    httpStatus?: number;
    providerCode?: string;
    retryable: boolean;
  };
  decisionStatus?: 'called' | 'cached' | 'not_called' | 'failed' | 'unavailable';
  decisionSource?: 'decision-api' | 'cache';
  decisionOperation?: 'classify';
  decisionStartedAt?: string | null;
  decisionEndedAt?: string | null;
  decisionDurationMs?: number | null;
  decisionErrorCode?: string | null;
  heading?: string;
  body?: string;
  toolName?: string;
  skillName?: string;
  pageLabel?: string;
  queryLabel?: string;
  fileName?: string;
};
export type ActivityStep = {
  id: string;
  seq: number;
  scopeId: string;
  target: ActivityTarget;
  category: ActivityCategory;
  name: ActivityName;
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

const toolNames = new Set<ActivityName>([
  'web-search',
  'web-fetch',
  'browser-interaction',
  'run-program',
  'read-file',
  'search-files',
  'find-files',
  'decider',
  'decision-api',
  'skill-invocation',
]);
const localNames = new Set<ActivityName>([
  'sample-question',
  'local-answer-score',
  'local-review',
]);

function safeActivityMeta(
  target: ActivityTarget,
  name: ActivityName,
  meta: ActivityMeta | null,
): ActivityMeta | null {
  if (!meta) return null;
  const safe = { ...meta } as ActivityMeta & {
    url?: unknown;
    query?: unknown;
    pattern?: unknown;
  };
  delete safe.url;
  delete safe.query;
  delete safe.pattern;
  if (name === 'web-search') {
    safe.queryLabel = activityQueryLabel(target.kind);
  } else {
    delete safe.queryLabel;
  }
  if (name === 'web-fetch') {
    safe.pageLabel = isSafeActivityPageLabel(safe.pageLabel)
      ? safe.pageLabel
      : activityPageLabel(safe.pageLabel);
  } else {
    delete safe.pageLabel;
  }
  if ((target.kind === 'prepare' || target.kind === 'prefetch') && name === 'thinking') {
    safe.heading = 'Reasoning';
    delete safe.body;
  }
  return safe;
}

export type ActivityRecorder = {
  scopeId: string;
  start: (category: ActivityCategory, name: ActivityName, meta?: ActivityMeta | null) => {
    update: (meta: ActivityMeta | null) => ActivityStep;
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
  subscribe?: (listener: (step: ActivityStep) => void) => () => void;
};

export function createActivityRecorder(
  target: ActivityTarget,
  emit?: (step: ActivityStep) => void,
): ActivityRecorder {
  const scopeId = randomUUID();
  const steps: ActivityStep[] = [];
  const listeners = new Set<(step: ActivityStep) => void>();
  const send = (step: ActivityStep) => {
    emit?.(step);
    for (const listener of listeners) listener(step);
  };
  let seq = 0;

  const start = (category: ActivityCategory, name: ActivityName, meta: ActivityMeta | null = null) => {
    const expectedCategory = name === 'thinking' ? 'reasoning'
      : toolNames.has(name) ? 'tool' : localNames.has(name) ? 'local' : 'skill';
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
      status: 'running',
      startedAt: Date.now(),
      durationMs: null,
      meta: safeActivityMeta(target, name, meta),
    };
    const index = steps.push(step) - 1;
    send(step);
    let active = true;
    const update = (nextMeta: ActivityMeta | null) => {
      if (!active) throw new Error('Activity step is already complete.');
      const updated = { ...step, meta: safeActivityMeta(target, name, nextMeta) };
      steps[index] = updated;
      send(updated);
      return updated;
    };
    const finish = (status: 'completed' | 'failed', finalMeta: ActivityMeta | null) => {
      if (!active) throw new Error('Activity step is already complete.');
      active = false;
      const completed: ActivityStep = {
        ...step,
        status,
        durationMs: Math.max(0, Date.now() - step.startedAt),
        meta: safeActivityMeta(target, name, finalMeta),
      };
      steps[index] = completed;
      send(completed);
      return completed;
    };
    return {
      update,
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
    snapshot: () => steps.slice(-MAX_SNAPSHOT_STEPS)
      .map((step) => ({ ...step, target: { ...step.target }, meta: step.meta && { ...step.meta } })),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// Matches the IPC contract limit so that a long turn cannot make its reply invalid.
const MAX_SNAPSHOT_STEPS = 100;

export function runDeciderActivity<T>(
  activities: ActivityRecorder,
  operation: () => T | Promise<T>,
): Promise<T> {
  if (activities.snapshot().some((step) => step.name === 'decider')) {
    return Promise.resolve().then(operation);
  }
  return activities.run('tool', 'decider', operation);
}
