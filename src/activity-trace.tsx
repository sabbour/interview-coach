import { useState } from 'react';
import type {
  ActivityCategory,
  ActivityMeta,
  ActivityName,
  ActivityStep,
  ActivityTarget,
} from '../desktop/activity';
import { Icon } from './ui';

const activityLabels: Record<ActivityName, string> = {
  'setup-planner': 'Plan setup',
  'interviewer/research': 'Find sources',
  'interviewer/prepare': 'Prepare interview',
  'interviewer/probe': 'Create follow-up',
  'coach/observe': 'Assess answer',
  'coach/review': 'Review answers',
  'coach/ask-coach': 'Answer Coach question',
  'public-discovery': 'Find public sources',
  'public-reader': 'Read public sources',
  'read-packet': 'Read interview packet',
  'web-search': 'Search public guides',
  'decision-1': 'Assess answer coverage',
  'sample-question': 'Select sample question',
  'local-answer-score': 'Score answer locally',
  'local-review': 'Build local review summary',
};

const categoryLabels: Record<ActivityCategory, string> = {
  skill: 'Skill',
  tool: 'Tool',
  local: 'Local',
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
    bundledSkills: [],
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

function formatDuration(durationMs: number) {
  return durationMs < 1_000
    ? `${Math.round(durationMs)} ms`
    : `${(durationMs / 1_000).toFixed(1)} s`;
}

function describeMeta(step: ActivityStep) {
  const meta = step.meta;
  if (!meta) return null;
  const details: string[] = [];
  if (meta.domainCount !== undefined) details.push(`${meta.domainCount} domains`);
  if (meta.pageCount !== undefined) details.push(`${meta.pageCount} pages`);
  if (meta.coveredCount !== undefined && meta.totalCount !== undefined) {
    details.push(`${meta.coveredCount} of ${meta.totalCount} points`);
  }
  if (meta.followUp !== undefined) details.push(meta.followUp ? 'Follow-up added' : 'No follow-up');
  if (meta.errorCode) details.push(`Code: ${meta.errorCode}`);
  return details.length ? details.join(' · ') : null;
}

function summarizeCompletedSteps(steps: readonly ActivityStep[]) {
  let skills = 0;
  let tools = 0;
  let locals = 0;
  let totalDurationMs = 0;
  for (const step of steps) {
    if (step.category === 'skill') skills += 1;
    else if (step.category === 'tool') tools += 1;
    else locals += 1;
    totalDurationMs += step.durationMs ?? 0;
  }
  const counts: string[] = [];
  if (skills > 0) counts.push(`${skills} ${skills === 1 ? 'skill' : 'skills'}`);
  if (tools > 0) counts.push(`${tools} ${tools === 1 ? 'tool' : 'tools'}`);
  if (locals > 0) counts.push(`${locals} ${locals === 1 ? 'local step' : 'local steps'}`);
  return `Used ${counts.join(', ')} · ${formatDuration(totalDurationMs)}`;
}

export function ActivityTrace({
  steps,
  label = 'Activity trace',
}: {
  steps: readonly ActivityStep[];
  label?: string;
}) {
  const [override, setOverride] = useState<{ key: string; open: boolean } | null>(null);
  if (steps.length === 0) return null;

  const runningStep = [...steps].reverse().find((step) => step.status === 'running');
  const hasRunning = runningStep !== undefined;
  const hasFailed = steps.some((step) => step.status === 'failed');
  const autoOpen = hasRunning || hasFailed;
  const stateKey = `${steps.at(-1)?.scopeId ?? ''}:${hasRunning}:${hasFailed}`;
  const isOpen = override?.key === stateKey ? override.open : autoOpen;
  const summaryStatus = runningStep ? 'running' : hasFailed ? 'failed' : 'completed';
  const summaryText = runningStep
    ? `Running: ${activityLabels[runningStep.name]}`
    : hasFailed
      ? `Failed · ${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`
      : summarizeCompletedSteps(steps);

  return (
    <section
      className={isOpen ? 'activity-trace activity-trace--open' : 'activity-trace'}
      aria-label={label}
    >
      <button
        type="button"
        className="activity-trace__summary"
        aria-expanded={isOpen}
        onClick={() => setOverride({ key: stateKey, open: !isOpen })}
      >
        <span className={`activity-trace__dot activity-trace__dot--${summaryStatus}`} aria-hidden="true" />
        <span className="activity-trace__summary-text">{summaryText}</span>
        {hasFailed && (
          <span className="activity-trace__summary-status activity-trace__summary-status--failed">
            Needs attention
          </span>
        )}
        <Icon name="chevron" size={16} />
      </button>
      {isOpen && (
        <ol className="activity-trace__steps">
          {steps.map((step) => (
            <li className={`activity-trace__step activity-trace__step--${step.status}`} key={step.id}>
              <span className={`activity-trace__dot activity-trace__dot--${step.status}`} aria-hidden="true" />
              <div className="activity-trace__step-copy">
                <strong>{activityLabels[step.name]}</strong>
                <span className="activity-trace__step-kind">{categoryLabels[step.category]}</span>
                {step.bundledSkills.map((skill) => (
                  <span className="activity-trace__tag" key={skill}>{`+ ${skill}`}</span>
                ))}
                {describeMeta(step) && (
                  <span className="activity-trace__meta">{describeMeta(step)}</span>
                )}
              </div>
              <span className="activity-trace__step-status">
                {step.status === 'running'
                  ? 'Running'
                  : step.status === 'failed'
                    ? 'Failed'
                    : formatDuration(step.durationMs ?? 0)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
