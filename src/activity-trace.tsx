import type { ActivityMeta, ActivityName, ActivityStep, ActivityTarget } from '../desktop/activity';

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
  'decision-1': 'Assess answer coverage',
  'sample-question': 'Select sample question',
  'local-answer-score': 'Score answer locally',
  'local-review': 'Build local review summary',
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

export function ActivityTrace({
  steps,
  label = 'Activity trace',
}: {
  steps: readonly ActivityStep[];
  label?: string;
}) {
  if (steps.length === 0) return null;
  const hasRunning = steps.some((step) => step.status === 'running');
  const hasFailed = steps.some((step) => step.status === 'failed');

  return (
    <section className="activity-trace" aria-label={label}>
      <details className="activity-trace__details" open={hasRunning || hasFailed}>
        <summary>
          <span>{label}</span>
          <span className="activity-trace__summary-status">
            {hasFailed ? 'Needs attention' : hasRunning ? 'In progress' : 'Complete'}
          </span>
          <span className="activity-trace__count">
            {steps.length} {steps.length === 1 ? 'step' : 'steps'}
          </span>
        </summary>
        <ol className="activity-trace__steps">
          {steps.map((step) => (
            <li className={`activity-trace__step activity-trace__step--${step.status}`} key={step.id}>
              <span className="activity-trace__dot" aria-hidden="true" />
              <div className="activity-trace__step-copy">
                <strong>{activityLabels[step.name]}</strong>
                <span className="activity-trace__step-kind">{step.category}</span>
                {step.bundledSkills.map((skill) => (
                  <span className="activity-trace__tag" key={skill}>{skill}</span>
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
      </details>
    </section>
  );
}
