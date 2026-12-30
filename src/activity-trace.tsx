import { useState } from 'react';
import type {
  ActivityMeta,
  ActivityName,
  ActivityStep,
  ActivityTarget,
} from '../desktop/activity';
import {
  activityQueryLabel,
  isSafeActivityPageLabel,
  isSafeActivityQueryLabel,
} from '../desktop/activity-labels';
import { isActivityFailureReason } from './agent/types';
import { Icon } from './ui';

const activityLabels: Record<ActivityName, string> = {
  'setup-planner': 'Plan setup',
  'interviewer/research': 'Research role',
  'interviewer/prepare': 'Prepare interview',
  'interviewer/probe': 'Create follow-up',
  'coach/observe': 'Assess answer',
  'coach/review': 'Review answers',
  'coach/ask-coach': 'Answer Coach question',
  'web-search': 'Search the web',
  'web-fetch': 'Read web page',
  'browser-interaction': 'Use browser',
  'run-program': 'Run tool program',
  'read-file': 'Read packet',
  'search-files': 'Search packet',
  'find-files': 'Find packet',
  decider: 'Assess rubric coverage with decider',
  'decision-api': 'Decision API classification',
  'skill-invocation': 'Read skill',
  thinking: 'Thinking',
  'sample-question': 'Select sample question',
  'local-answer-score': 'Score answer locally',
  'local-review': 'Build review summary',
};

const activityIcons: Record<ActivityName, 'document' | 'keyboard' | 'search' | 'globe' | 'sparkles' | 'file' | 'wrench'> = {
  'setup-planner': 'sparkles',
  'interviewer/research': 'search',
  'interviewer/prepare': 'sparkles',
  'interviewer/probe': 'sparkles',
  'coach/observe': 'sparkles',
  'coach/review': 'document',
  'coach/ask-coach': 'sparkles',
  'web-search': 'globe',
  'web-fetch': 'globe',
  'browser-interaction': 'globe',
  'run-program': 'wrench',
  'read-file': 'file',
  'search-files': 'search',
  'find-files': 'search',
  decider: 'wrench',
  'decision-api': 'wrench',
  'skill-invocation': 'wrench',
  thinking: 'sparkles',
  'sample-question': 'document',
  'local-answer-score': 'sparkles',
  'local-review': 'document',
};

const maxActivitySteps = 300;

export function mergeActivitySteps(
  current: readonly ActivityStep[],
  incoming: readonly ActivityStep[],
): ActivityStep[] {
  const steps = new Map(current.map((step) => [step.id, step]));
  for (const step of incoming) steps.set(step.id, step);
  return [...steps.values()].slice(-maxActivitySteps);
}

export function matchesActivityTarget(
  actual: ActivityTarget,
  expected: ActivityTarget,
): boolean {
  switch (expected.kind) {
    case 'setup':
      return actual.kind === 'setup'
        && actual.requestId === expected.requestId
        && actual.turnIndex === expected.turnIndex;
    case 'prepare':
      return actual.kind === 'prepare' && actual.interviewId === expected.interviewId;
    case 'review':
      return actual.kind === 'review' && actual.interviewId === expected.interviewId;
    case 'prefetch':
      return actual.kind === 'prefetch'
        && actual.interviewId === expected.interviewId
        && actual.sequence === expected.sequence;
    case 'turn':
      return actual.kind === 'turn'
        && actual.interviewId === expected.interviewId
        && actual.turnId === expected.turnId;
    case 'askCoach':
      return actual.kind === 'askCoach'
        && actual.interviewId === expected.interviewId
        && actual.requestId === expected.requestId;
  }
}

export function pendingSetupActivitySteps(
  steps: readonly ActivityStep[],
  target: Extract<ActivityTarget, { kind: 'setup' }> | null,
  messages: readonly { role: string; requestId?: string; turnIndex?: number }[],
): ActivityStep[] {
  if (!target || messages.some((message) =>
    message.role === 'assistant'
      && message.requestId === target.requestId
      && message.turnIndex === target.turnIndex)) {
    return [];
  }
  return steps.filter((step) => matchesActivityTarget(step.target, target));
}

export function recordLocalActivity<T>(
  target: ActivityTarget,
  name: 'sample-question' | 'local-answer-score' | 'local-review',
  operation: () => T,
  emit: (step: ActivityStep) => void,
  resultMeta?: (result: T) => ActivityMeta | null,
): T {
  const scopeId = crypto.randomUUID();
  const startedAt = Date.now();
  const running: ActivityStep = {
    id: `${scopeId}:0`,
    seq: 0,
    scopeId,
    target: { ...target },
    category: 'local',
    name,
    status: 'running',
    startedAt,
    durationMs: null,
    meta: null,
  };
  emit(running);
  try {
    const result = operation();
    emit({
      ...running,
      status: 'completed',
      durationMs: Math.max(0, Date.now() - startedAt),
      meta: resultMeta?.(result) ?? null,
    });
    return result;
  } catch (error) {
    emit({
      ...running,
      status: 'failed',
      durationMs: Math.max(0, Date.now() - startedAt),
      meta: { errorCode: 'unavailable' },
    });
    throw error;
  }
}

function toolPresentation(step: ActivityStep) {
  const toolName = step.meta?.toolName;
  const meta = step.meta;
  if (toolName === 'skill' || step.name === 'skill-invocation') {
    return { label: `Invoking skill '${meta?.skillName ?? 'skill'}'`, icon: 'wrench' as const };
  }
  if (step.name === 'decision-api') {
    const status = meta?.decisionStatus;
    const label = status === 'called' ? 'Decision API call succeeded'
      : status === 'cached' ? 'Decision result served from cache'
        : status === 'not_called' ? 'Decision API not called'
          : status === 'failed' ? 'Decision API call failed'
            : status === 'unavailable' ? 'Decision API unavailable'
              : 'Decision API classification';
    return { label, icon: 'wrench' as const };
  }
  switch (toolName) {
    case 'web_fetch': {
      const page = isSafeActivityPageLabel(meta?.pageLabel) ? meta.pageLabel : 'Public page';
      const label = step.status === 'running'
        ? `Reading ${page}`
        : step.status === 'failed' ? `Page unavailable · ${page}` : `Read ${page}`;
      return { label, icon: 'globe' as const };
    }
    case 'web_search': {
      if (step.status === 'failed') {
        const searchFailures: Record<string, string> = {
          search_blocked: 'DuckDuckGo blocked this search',
          search_rate_limited: 'DuckDuckGo rate limit reached',
          search_format_changed: 'Could not read the DuckDuckGo results page',
          search_unavailable: 'DuckDuckGo search unavailable',
        };
        const failure = searchFailures[meta?.errorCode ?? ''];
        if (typeof failure === 'string') return { label: failure, icon: 'globe' as const };
      }
      const queryLabel = isSafeActivityQueryLabel(meta?.queryLabel)
        ? meta.queryLabel
        : activityQueryLabel(step.target.kind);
      const verb = step.status === 'running'
        ? 'Searching'
        : step.status === 'failed' ? 'Search' : 'Searched';
      return { label: `${verb} ${queryLabel}`, icon: 'globe' as const };
    }
    case 'view': {
      const fileName = meta?.fileName?.split(/[\\/]/).pop() || 'file';
      return { label: `Reading ${fileName}`, icon: 'file' as const };
    }
    case 'rg':
    case 'grep':
      return { label: 'Searching packets', icon: 'search' as const };
    case 'glob':
      return { label: 'Finding packet files', icon: 'search' as const };
    case 'decider':
      return { label: 'Assessing rubric coverage with decider', icon: 'wrench' as const };
    default:
      return { label: activityLabels[step.name], icon: activityIcons[step.name] };
  }
}

function ActivityItem({ step }: { step: ActivityStep }) {
  const label = activityLabels[step.name];
  return (
    <li className={`activity-trace__step activity-trace__step--${step.status}`} title={label}>
      <span className="activity-trace__row">
        <span className="activity-trace__icon"><Icon name={activityIcons[step.name]} size={15} /></span>
        <strong className="activity-trace__step-copy">{label}</strong>
      </span>
    </li>
  );
}

function ReasoningItem({ step }: { step: ActivityStep }) {
  const [manualOpen, setManualOpen] = useState<boolean>();
  const privatePreparation = step.target.kind === 'prepare' || step.target.kind === 'prefetch';
  const heading = privatePreparation ? 'Reasoning' : step.meta?.heading || 'Thinking';
  const body = privatePreparation ? undefined : step.meta?.body;
  if (!body?.trim()) {
    return (
      <li className={`activity-trace__step activity-trace__step--${step.status}`}>
        <span className="activity-trace__row" title={heading}>
          <span className="activity-trace__icon"><Icon name="sparkles" size={15} /></span>
          <strong className="activity-trace__step-copy">{heading}</strong>
        </span>
      </li>
    );
  }
  const open = manualOpen ?? (step.status === 'running');
  return (
    <li className={`activity-trace__step activity-trace__step--${step.status}`}>
      <div className="activity-trace__reasoning-item">
        <button
          type="button"
          className="activity-trace__row activity-trace__reasoning-toggle"
          aria-expanded={open}
          title={heading}
          onClick={() => setManualOpen(!open)}
        >
          <span className="activity-trace__icon"><Icon name="sparkles" size={15} /></span>
          <strong className="activity-trace__step-copy">{heading}</strong>
          <Icon name="chevron" size={14} />
        </button>
        {open && body && <p className="activity-trace__reasoning">{body}</p>}
      </div>
    </li>
  );
}

function ToolItem({ step }: { step: ActivityStep }) {
  const { label, icon } = toolPresentation(step);
  const reason = step.meta?.failureReason;
  const safeReason = isActivityFailureReason(reason) ? reason : undefined;
  const failureLabel = step.status === 'failed'
    ? `Failed${step.name === 'decision-api' && step.meta?.decisionErrorCode
      ? ` (${step.meta.decisionErrorCode})`
      : safeReason ? ` (${safeReason})` : ''}`
    : undefined;
  const decisionDetails = step.name === 'decision-api'
    ? [
      step.meta?.decisionSource,
      step.meta?.decisionOperation,
      typeof step.meta?.decisionDurationMs === 'number'
        ? `${step.meta.decisionDurationMs.toLocaleString()} ms`
        : null,
      step.meta?.decisionStartedAt
        ? `started ${new Date(step.meta.decisionStartedAt).toLocaleTimeString()}`
        : null,
      step.meta?.decisionEndedAt
        ? `ended ${new Date(step.meta.decisionEndedAt).toLocaleTimeString()}`
        : null,
    ].filter((value): value is string => Boolean(value)).join(' · ')
    : '';
  return (
    <li
      className={`activity-trace__tool activity-trace__tool--${step.status}`}
      title={failureLabel ? `${label} — ${failureLabel}` : label}
    >
      <Icon name={icon} size={15} />
      <span className="activity-trace__tool-copy">
        <span className="activity-trace__tool-label">{label}</span>
        {decisionDetails && <span className="activity-trace__tool-detail">{decisionDetails}</span>}
        {failureLabel && <span className="activity-trace__tool-failure">{failureLabel}</span>}
      </span>
    </li>
  );
}

export function ActivityTrace({
  steps,
  label = 'Activity trace',
}: {
  steps: readonly ActivityStep[];
  label?: string;
}) {
  if (steps.length === 0) return null;

  const timeline = steps.filter((step) => step.category !== 'tool');
  const tools = steps.filter((step) => step.category === 'tool');
  const activeTool = [...tools].reverse().find((step) => step.status === 'running');
  const warningKeys = new Set<string>();
  const toolRows = tools.filter((step) => {
    if (step.status !== 'failed' || !step.meta?.failureCause) return true;
    const cause = step.meta.failureCause;
    const key = [step.name, cause.kind, cause.httpStatus ?? '', cause.providerCode ?? '', cause.code].join(':');
    if (warningKeys.has(key)) return false;
    warningKeys.add(key);
    return true;
  });
  const failedCount = toolRows.filter((step) => step.status === 'failed').length;
  const activeToolLabel = activeTool ? toolPresentation(activeTool).label : '';

  return (
    <section className="activity-trace" aria-label={label}>
      {timeline.length > 0 && (
        <ol className="activity-trace__timeline">
          {timeline.map((step) => step.category === 'reasoning'
            ? <ReasoningItem key={step.id} step={step} />
            : <ActivityItem key={step.id} step={step} />)}
        </ol>
      )}
      {tools.length > 0 && (
        <details className="activity-trace__tools">
          <summary>
            {activeTool
              ? <span className="activity-trace__spinner" aria-hidden="true" />
              : <Icon name="check" size={15} />}
            <span>{activeTool ? activeToolLabel : `Used ${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}`}</span>
            {failedCount > 0 && (
              <span className="activity-trace__failure">{`${failedCount} failed`}</span>
            )}
            <Icon name="chevron" size={15} />
          </summary>
          <ol className="activity-trace__tool-list">
            {toolRows.map((step) => <ToolItem key={step.id} step={step} />)}
          </ol>
        </details>
      )}
    </section>
  );
}
