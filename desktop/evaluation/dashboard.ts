import { createServer, type IncomingMessage, type Server } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  assertScenarioSet,
  type EvaluationScenario,
  type EvaluationScenarioSet,
} from './contracts';
import type { DecisionTrace, DecisionTraceStatus } from '../decision-coverage';
import { readJsonFile } from './protocol';

const runIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const staleCheckpointAfterSeconds = 60;
const allowedStatuses = new Set([
  'pending',
  'running',
  'awaiting_copilot',
  'completed',
  'failed',
]);
const knownFailureCauses: Record<string, string> = {
  invalid_input: 'The engine rejected evaluation input.',
  invalid_output: 'The generated output failed contract validation.',
  invalid_bundle: 'The agent asset bundle failed validation.',
  source_unavailable: 'Live search did not return usable public sources.',
  credential_required: 'The saved provider credential was rejected.',
  rate_limited: 'The provider rate limit blocked the operation.',
  provider_unavailable: 'The provider did not complete the request.',
  deadline: 'The operation exceeded its time limit.',
  prefetch_failed: 'The engine could not generate the next base question.',
  protocol_invalid: 'The Copilot response did not match the protocol contract.',
  model_judgment_failed: 'The model judgment response failed validation.',
  interrupted: 'The operation stopped before its result was saved.',
  unknown: 'The runner could not classify the failure.',
  search_not_observed: 'The research step did not record a live web-search call.',
};
const operationLabels: Record<string, string> = {
  candidate: 'Candidate response',
  coach_guidance: 'Coach guidance scoring',
  coach_feedback: 'Coach feedback scoring',
  final_judge: 'Transcript scoring',
  question_judge: 'Question scoring',
  prepare: 'Interview setup',
  research: 'Research',
  proposeProbe: 'Follow-up probe',
  observe: 'Coaching observation',
  prefetch: 'Next question',
  review: 'Interview review',
  resume: 'Resume',
  scenario: 'Scenario',
};
const waitingReasonLabels: Record<string, string> = {
  candidate: 'Waiting for candidate input',
  coach_guidance: 'Waiting for Coach guidance score',
  coach_feedback: 'Waiting for Coach feedback score',
  question_judge: 'Waiting for question score',
  final_judge: 'Waiting for transcript score',
};
const activePhaseLabels: Record<string, string> = {
  candidate: 'Candidate response',
  question_judge: 'Question scoring',
  coach_guidance: 'Coach guidance scoring',
  coach_feedback: 'Coach feedback scoring',
  final_judge: 'Transcript scoring',
};

export type DashboardPreflight = {
  ready: boolean;
  blockers: string[];
};

export type DashboardScenarioStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'state_error';

export type DashboardFocusCheck = {
  position: number;
  answerStatus: 'answered' | 'waiting' | 'not_started';
  status: 'scored' | 'pending' | 'unavailable' | 'not_scored';
  score: number | null;
  classification: 'appropriate' | 'poor_choice' | 'missing_evidence' | 'mixed' | null;
};

export type DashboardRecommendation = {
  rank: number;
  target: 'system_prompt' | 'task_prompt' | 'tool' | 'skill';
  proposedChange: string;
  evidenceRefs: string[];
  evidenceRefsWithheld: number;
  support: 'supported' | 'uncertain';
};

export type DashboardRecommendationStatus =
  | 'pending'
  | 'not_scored'
  | 'none'
  | 'available'
  | 'unavailable';

export type DashboardQuestionOutput = {
  position: number;
  type: 'base' | 'followup';
  questionSnippet: string | null;
  answerSnippet: string | null;
  answerStatus: 'answered' | 'waiting' | 'not_started';
  focusStatus: 'scored' | 'pending' | 'unavailable' | 'not_scored';
  focusScore: number | null;
  focusClassification: 'appropriate' | 'poor_choice' | 'missing_evidence' | 'mixed' | null;
  roleRelevanceStatus: 'scored' | 'pending' | 'unavailable' | 'not_scored';
  roleRelevanceScore: number | null;
  roleRelevanceClassification: 'relevant' | 'mixed' | 'not_relevant' | 'insufficient_evidence' | null;
  companyRelevanceStatus: 'scored' | 'unknown' | 'pending' | 'unavailable' | 'not_scored';
  companyRelevanceScore: number | null;
  companyRelevanceClassification:
    | 'relevant' | 'mixed' | 'not_relevant' | 'insufficient_evidence' | 'unknown' | null;
  companyEvidenceStatus: 'available' | 'unavailable' | 'not_recorded';
  selectedFocusRelevanceStatus: 'scored' | 'pending' | 'unavailable' | 'not_scored';
  selectedFocusRelevanceScore: number | null;
  selectedFocusRelevanceClassification:
    | 'relevant' | 'mixed' | 'not_relevant' | 'insufficient_evidence' | null;
  questionStatus: 'scored' | 'pending' | 'unavailable' | 'not_scored';
  questionScore: number | null;
  coachFeedbackStatus: 'scored' | 'pending' | 'unavailable' | 'not_scored' | 'not_started';
  coachFeedbackScore: number | null;
  coachFeedbackStrengthSnippet: string | null;
  coachFeedbackImprovementSnippet: string | null;
  coachGuidanceStatus: 'scored' | 'pending' | 'unavailable' | 'not_scored' | 'not_started';
  coachGuidanceScore: number | null;
  coachGuidanceSnippet: string | null;
  coachCoveredAnchorCount: number | null;
  decisionAnchorCount: number | null;
  decisionTrace: DecisionTrace;
  recommendationsStatus: DashboardRecommendationStatus;
  recommendations: DashboardRecommendation[];
};

export type DashboardProgress = {
  completed: number;
  total: number | null;
};

export type DashboardTranscriptJudgment = {
  status: 'scored' | 'pending' | 'unavailable' | 'not_scored' | 'not_started';
  score: number | null;
};

export type DashboardFailureCause = {
  operation: string;
  cause: string;
  count: number;
};

export type DashboardScoreSummary = {
  average: number | null;
  count: number;
};

export type DashboardScenario = {
  id: string;
  company: string | null;
  role: string;
  stage: string;
  status: DashboardScenarioStatus;
  activePhase: string | null;
  currentActivity: string;
  progress: DashboardProgress | null;
  completedTurns: number;
  failedTurns: number;
  focusChecks: DashboardFocusCheck[];
  questionOutputs: DashboardQuestionOutput[];
  decisionTraceCounts: Record<DecisionTraceStatus, number>;
  transcriptJudgment: DashboardTranscriptJudgment;
  transcriptRecommendationsStatus: DashboardRecommendationStatus;
  transcriptRecommendations: DashboardRecommendation[];
  failureCauses: DashboardFailureCause[];
  updatedAt: string | null;
  activePhaseStartedAt: string | null;
  elapsedSeconds: number | null;
  lastCheckpointAgeSeconds: number | null;
  waitingReason: string | null;
  stalled: boolean;
};

export type DashboardRunStatus =
  | 'running'
  | 'awaiting_copilot'
  | 'completed'
  | 'completed_with_failures'
  | 'interrupted';

export type DashboardSnapshot = {
  schemaVersion: 'interview-coach-dashboard/v1';
  generatedAt: string;
  mode: 'catalog' | 'run';
  phase: 'blocked' | 'ready' | DashboardRunStatus;
  message: string;
  preflight: DashboardPreflight;
  run: {
    id: string;
    variant: 'baseline' | 'candidate';
    scenarioSet: EvaluationScenarioSet;
    startedAt: string;
    elapsedSeconds: number | null;
    concurrency: number;
    maxTurns: number;
    status: DashboardRunStatus;
    decisionEnabled: boolean;
  } | null;
  metrics: {
    totalScenarios: number;
    runningScenarios: number;
    waitingScenarios: number;
    completedScenarios: number;
    failedScenarios: number;
    completedTurns: number;
    failedTurns: number;
    decisionTraceCounts: Record<DecisionTraceStatus, number>;
    focusJudgments: number;
    focusAverage: number | null;
    scores: {
      interviewerFocusSelection: DashboardScoreSummary;
      questionQuality: DashboardScoreSummary;
      roleRelevance: DashboardScoreSummary;
      companyRelevance: DashboardScoreSummary;
      selectedFocusRelevance: DashboardScoreSummary;
      coachGuidance: DashboardScoreSummary;
      coachFeedback: DashboardScoreSummary;
      transcript: DashboardScoreSummary;
    };
    activeConcurrency: number;
    concurrencyLimit: number;
  };
  progress: DashboardProgress | null;
  lanes: DashboardLane[];
  scenarios: DashboardScenario[];
};

export type DashboardLane = {
  number: number;
  occupied: boolean;
  scenario: Pick<
    DashboardScenario,
    | 'id'
    | 'company'
    | 'role'
    | 'stage'
    | 'activePhase'
    | 'currentActivity'
    | 'activePhaseStartedAt'
    | 'elapsedSeconds'
    | 'lastCheckpointAgeSeconds'
    | 'waitingReason'
    | 'stalled'
  > | null;
};

type DashboardRun = {
  id: string;
  variant: 'baseline' | 'candidate';
  scenarioSet: EvaluationScenarioSet;
  startedAt: string;
  concurrency: number;
  maxTurns: number;
  scenarioIds: string[] | null;
  directory: string;
  reportStatus: DashboardRunStatus | null;
  processActive: boolean;
  decisionEnabled: boolean;
};

type ScenarioStateRead =
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | { kind: 'available'; value: unknown };

type DashboardOptions = {
  workspace: string;
  scenarioDirectory: string;
  scenarioDirectories?: Partial<Record<EvaluationScenarioSet, string>>;
  scenarioSet?: EvaluationScenarioSet;
  staticDirectory: string;
  preflight: DashboardPreflight;
  port?: number;
  runId?: string;
  liveRun?: boolean;
};

const snippetLimit = 320;
const sensitiveValuePatterns = [
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /\b(?:api[\s_-]?key|account[\s_-]?key|access[\s_-]?token|refresh[\s_-]?token|client[\s_-]?secret|shared[\s_-]?access[\s_-]?signature|subscription[\s_-]?key|password|passwd|secret|credential)\s*(?:[:=]|\bis\b)\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{30,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b[A-Fa-f0-9]{32,}\b/g,
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeSnippet(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  let snippet = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ');
  for (const pattern of sensitiveValuePatterns) snippet = snippet.replace(pattern, '[redacted]');
  snippet = snippet.replace(/\s+/g, ' ').trim();
  if (!snippet) return null;
  return snippet.length > snippetLimit
    ? `${snippet.slice(0, snippetLimit - 1).trimEnd()}…`
    : snippet;
}

const evidenceRefPattern = /^(?:source|claim|research|question|rubric):[A-Za-z0-9._-]{1,128}$|^roleBrief:(?:roleScope|competency:[A-Za-z0-9._-]{1,128})$|^context:(?:role|stage|level)$/;

function projectRecommendations(value: unknown): {
  status: DashboardRecommendationStatus;
  recommendations: DashboardRecommendation[];
} {
  if (!Array.isArray(value)) return { status: 'unavailable', recommendations: [] };
  if (value.length === 0) return { status: 'none', recommendations: [] };

  const recommendations: DashboardRecommendation[] = [];
  for (const item of value) {
    if (!isRecord(item)
      || !Number.isInteger(item.rank) || Number(item.rank) < 1
      || !['system_prompt', 'task_prompt', 'tool', 'skill'].includes(String(item.target))
      || !['supported', 'uncertain'].includes(String(item.support))) {
      continue;
    }
    const proposedChange = safeSnippet(item.proposedChange);
    if (!proposedChange) continue;

    const evidenceRefs: string[] = [];
    let evidenceRefsWithheld = 0;
    if (Array.isArray(item.evidenceRefs)) {
      for (const ref of item.evidenceRefs) {
        const safeRef = safeSnippet(ref);
        if (typeof ref === 'string' && safeRef === ref && evidenceRefPattern.test(ref)) {
          evidenceRefs.push(ref);
        } else {
          evidenceRefsWithheld += 1;
        }
      }
    }
    recommendations.push({
      rank: Number(item.rank),
      target: item.target as DashboardRecommendation['target'],
      proposedChange,
      evidenceRefs,
      evidenceRefsWithheld,
      support: item.support as DashboardRecommendation['support'],
    });
  }

  return recommendations.length
    ? { status: 'available', recommendations }
    : { status: 'unavailable', recommendations: [] };
}

function recommendationsForQuestion(
  judgment: { recommendations?: unknown } | undefined,
  questionId: string,
  pendingKind: unknown,
  pendingQuestionId: string | null,
) {
  if (judgment) return projectRecommendations(judgment.recommendations);
  return {
    status: questionJudgmentIsPending(questionId, pendingKind, pendingQuestionId)
      ? 'pending' as const
      : 'not_scored' as const,
    recommendations: [],
  };
}

function validQuestionBudget(value: unknown): number | null {
  return Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 4
    ? Number(value)
    : null;
}

function safeScore(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 10
    ? value
    : null;
}

const decisionTraceStatuses: readonly DecisionTraceStatus[] = [
  'called', 'cached', 'not_called', 'failed', 'unavailable',
];
const safeDecisionErrorCodes = new Set([
  'key_required',
  'rate_limited',
  'timeout',
  'redirect_rejected',
  'provider_unavailable',
  'invalid_request',
  'invalid_response',
  'scope_closed',
]);

function emptyDecisionTrace(status: DecisionTraceStatus): DecisionTrace {
  return {
    status,
    startedAt: null,
    endedAt: null,
    durationMs: null,
    source: null,
    operation: null,
    errorCode: null,
  };
}

function projectDecisionTrace(value: unknown, fallback: DecisionTraceStatus = 'unavailable'): DecisionTrace {
  if (!isRecord(value) || !decisionTraceStatuses.includes(value.status as DecisionTraceStatus)) {
    return emptyDecisionTrace(fallback);
  }
  return {
    status: value.status as DecisionTraceStatus,
    startedAt: isValidTimestamp(value.startedAt) ? value.startedAt : null,
    endedAt: isValidTimestamp(value.endedAt) ? value.endedAt : null,
    durationMs: typeof value.durationMs === 'number'
        && Number.isFinite(value.durationMs)
        && value.durationMs >= 0
      ? value.durationMs
      : null,
    source: value.source === 'decision-api' || value.source === 'cache' ? value.source : null,
    operation: value.operation === 'classify' ? 'classify' : null,
    errorCode: typeof value.errorCode === 'string' && safeDecisionErrorCodes.has(value.errorCode)
      ? value.errorCode
      : null,
  };
}

function emptyDecisionTraceCounts(): Record<DecisionTraceStatus, number> {
  return { called: 0, cached: 0, not_called: 0, failed: 0, unavailable: 0 };
}

function decisionTraceCounts(turns: readonly Record<string, unknown>[]) {
  const counts = emptyDecisionTraceCounts();
  for (const turn of turns) {
    const status = projectDecisionTrace(turn.decisionTrace).status;
    counts[status] += 1;
  }
  return counts;
}

function isStatus(value: unknown): value is DashboardRunStatus {
  return value === 'running'
    || value === 'awaiting_copilot'
    || value === 'completed'
    || value === 'completed_with_failures'
    || value === 'interrupted';
}

function isValidTimestamp(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= 40
    && Number.isFinite(Date.parse(value));
}

function elapsedSecondsSince(timestamp: string | null, now: number): number | null {
  if (!timestamp || !isValidTimestamp(timestamp)) return null;
  const parsed = Date.parse(timestamp);
  return parsed > now ? null : Math.floor((now - parsed) / 1000);
}

function storedTimestamp(value: unknown, now: number): string | null {
  if (isValidTimestamp(value)) return Date.parse(value) <= now ? value : null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > now) return null;
  const timestamp = new Date(value);
  return Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : null;
}

function activePhaseStartedAt(result: Record<string, unknown>, status: DashboardScenarioStatus, now: number) {
  if (status === 'waiting') {
    return isValidTimestamp(result.updatedAt) ? result.updatedAt : null;
  }
  if (status !== 'running') return null;

  const activeProtocol = isRecord(result.activeProtocol) ? result.activeProtocol : null;
  if (activeProtocol?.status === 'running') {
    const protocolStartedAt = storedTimestamp(activeProtocol.startedAt, now);
    if (protocolStartedAt) return protocolStartedAt;
  }
  if (!Array.isArray(result.activities)) return null;

  const active = result.activities
    .filter((activity): activity is Record<string, unknown> =>
      isRecord(activity)
      && activity.status === 'running'
      && typeof activity.startedAt === 'number'
      && Number.isFinite(activity.startedAt)
      && activity.startedAt >= 0
      && activity.startedAt <= now)
    .sort((left, right) => Number(right.startedAt) - Number(left.startedAt))[0];
  if (!active) return null;

  const timestamp = new Date(Number(active.startedAt));
  return Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : null;
}

function scenarioStateStatus(value: unknown): DashboardScenarioStatus | null {
  if (!isRecord(value) || !isRecord(value.result) || !allowedStatuses.has(String(value.result.status))) {
    return null;
  }
  const status = String(value.result.status);
  if (status === 'awaiting_copilot') return 'waiting';
  return status as DashboardScenarioStatus;
}

function activityFor(status: DashboardScenarioStatus, pendingKind: unknown) {
  if (status === 'pending') return 'Not started';
  if (status === 'completed') return 'Finished';
  if (status === 'failed') return 'Stopped after an error';
  if (status === 'state_error') return 'Saved state is unavailable';
  if (pendingKind === 'candidate') return 'Waiting for candidate input';
  if (pendingKind === 'coach_guidance') return 'Scoring Coach guidance';
  if (pendingKind === 'coach_feedback') return 'Scoring Coach feedback';
  if (pendingKind === 'question_judge') return 'Scoring interviewer focus and question quality';
  if (pendingKind === 'final_judge') return 'Scoring transcript';
  if (status === 'waiting') return 'Waiting for Copilot input';
  return 'Processing interview';
}

function operationLabel(value: Record<string, unknown>) {
  const operation = typeof value.operation === 'string'
    && Object.hasOwn(operationLabels, value.operation)
    ? operationLabels[value.operation]
    : undefined;
  return operation ?? 'Evaluation';
}

function projectFailureCauses(value: unknown): DashboardFailureCause[] {
  if (!Array.isArray(value)) return [];
  const causes = new Map<string, DashboardFailureCause>();
  for (const failure of value) {
    if (!isRecord(failure)) continue;
    const operation = operationLabel(failure);
    const code = typeof failure.code === 'string' ? failure.code : '';
    const standardCause = Object.hasOwn(knownFailureCauses, code)
      ? knownFailureCauses[code]
      : 'The failure code is not recognized; raw error details are withheld.';
    const detail = code === 'protocol_invalid' ? safeSnippet(failure.message) : null;
    const cause = detail && detail !== standardCause ? detail : standardCause;
    const key = `${operation}\u0000${cause}`;
    const existing = causes.get(key);
    if (existing) existing.count += 1;
    else causes.set(key, { operation, cause, count: 1 });
  }
  return [...causes.values()];
}

function questionJudgmentIsPending(
  questionId: string,
  pendingKind: unknown,
  pendingQuestionId: string | null,
) {
  return pendingKind === 'question_judge' && pendingQuestionId === questionId;
}

function projectFocusChecks(
  result: Record<string, unknown>,
  pendingKind: unknown,
  pendingQuestionId: string | null,
): DashboardFocusCheck[] {
  const ledger = Array.isArray(result.questionLedger)
    ? result.questionLedger.filter(isRecord)
    : [];
  const judgments = Array.isArray(result.questionJudgments)
    ? result.questionJudgments.filter(isRecord)
    : [];
  const judgmentById = new Map<string, Record<string, unknown>>();
  for (const judgment of judgments) {
    if (typeof judgment.questionId === 'string') judgmentById.set(judgment.questionId, judgment);
  }

  const orderedIds = ledger
    .map((entry) => typeof entry.questionId === 'string' ? entry.questionId : null)
    .filter((id): id is string => id !== null);
  for (const judgment of judgments) {
    if (typeof judgment.questionId === 'string' && !orderedIds.includes(judgment.questionId)) {
      orderedIds.push(judgment.questionId);
    }
  }
  const waitingIndex = pendingKind === 'candidate'
    ? ledger.findIndex((entry) => typeof entry.completedAnswer !== 'string' || !entry.completedAnswer.trim())
    : -1;

  return orderedIds.map((questionId, index) => {
    const judgment = judgmentById.get(questionId);
    const judgmentBody = judgment && isRecord(judgment.judgment) ? judgment.judgment : null;
    const dimensions = judgmentBody && isRecord(judgmentBody.dimensions) ? judgmentBody.dimensions : null;
    const focus = dimensions && isRecord(dimensions.focusSelection) ? dimensions.focusSelection : null;
    const score = typeof focus?.score === 'number' && Number.isFinite(focus.score)
      && focus.score >= 0 && focus.score <= 10
      ? focus.score
      : null;
    const classification = focus?.classification;
    const allowedClassification = classification === 'appropriate'
      || classification === 'poor_choice'
      || classification === 'missing_evidence'
      || classification === 'mixed'
      ? classification
      : null;
    const ledgerIndex = ledger.findIndex((entry) => entry.questionId === questionId);
    const ledgerEntry = ledgerIndex >= 0 ? ledger[ledgerIndex] : null;
    const answered = typeof ledgerEntry?.completedAnswer === 'string' && !!ledgerEntry.completedAnswer.trim();

    return {
      position: index + 1,
      answerStatus: answered ? 'answered' : ledgerIndex === waitingIndex ? 'waiting' : 'not_started',
      status: score !== null
        ? 'scored'
        : questionJudgmentIsPending(questionId, pendingKind, pendingQuestionId)
          ? 'pending'
          : 'not_scored',
      score,
      classification: allowedClassification,
    };
  });
}

function projectQuestionOutputs(
  result: Record<string, unknown>,
  pendingKind: unknown,
  pendingQuestionId: string | null,
): DashboardQuestionOutput[] {
  const ledger = Array.isArray(result.questionLedger)
    ? result.questionLedger.filter(isRecord)
    : [];
  const questions = Array.isArray(result.questions)
    ? result.questions.filter(isRecord)
    : [];
  const judgments = Array.isArray(result.questionJudgments)
    ? result.questionJudgments.filter(isRecord)
    : [];
  const questionById = new Map<string, string | null>();
  const questionAnchorCountById = new Map<string, number>();
  const judgmentById = new Map<string, {
    focusScore: number | null;
    focusClassification: DashboardQuestionOutput['focusClassification'];
    roleRelevanceScore: number | null;
    roleRelevanceClassification: DashboardQuestionOutput['roleRelevanceClassification'];
    companyRelevanceScore: number | null;
    companyRelevanceClassification: DashboardQuestionOutput['companyRelevanceClassification'];
    companyEvidenceStatus: DashboardQuestionOutput['companyEvidenceStatus'];
    selectedFocusRelevanceScore: number | null;
    selectedFocusRelevanceClassification: DashboardQuestionOutput['selectedFocusRelevanceClassification'];
    questionScore: number | null;
    recommendationsStatus: DashboardRecommendationStatus;
    recommendations: DashboardRecommendation[];
  }>();
  const turns = Array.isArray(result.turns) ? result.turns.filter(isRecord) : [];
  const coachGuidance = Array.isArray(result.coachGuidance)
    ? result.coachGuidance.filter(isRecord)
    : [];
  const coachGuidanceByQuestionId = new Map<string, Record<string, unknown>>();
  for (const guidance of coachGuidance) {
    if (typeof guidance.questionId === 'string') {
      coachGuidanceByQuestionId.set(guidance.questionId, guidance);
    }
  }
  const turnByQuestionId = new Map<string, Record<string, unknown>>();
  for (const turn of turns) {
    const submittedTurn = isRecord(turn.submittedTurn) ? turn.submittedTurn : null;
    const question = submittedTurn && isRecord(submittedTurn.question) ? submittedTurn.question : null;
    if (typeof question?.id === 'string') turnByQuestionId.set(question.id, turn);
  }
  for (const question of questions) {
    if (typeof question.id === 'string') {
      questionById.set(question.id, safeSnippet(question.text));
      questionAnchorCountById.set(
        question.id,
        Array.isArray(question.anchors) ? question.anchors.filter(isRecord).length : 0,
      );
    }
  }
  for (const judgment of judgments) {
    if (typeof judgment.questionId !== 'string') continue;
    const judgmentBody = isRecord(judgment.judgment) ? judgment.judgment : null;
    const dimensions = judgmentBody && isRecord(judgmentBody.dimensions) ? judgmentBody.dimensions : null;
    const focus = dimensions && isRecord(dimensions.focusSelection) ? dimensions.focusSelection : null;
    const roleRelevance = dimensions && isRecord(dimensions.roleRelevance) ? dimensions.roleRelevance : null;
    const companyRelevance = dimensions && isRecord(dimensions.companyRelevance)
      ? dimensions.companyRelevance
      : null;
    const selectedFocusRelevance = dimensions && isRecord(dimensions.selectedFocusRelevance)
      ? dimensions.selectedFocusRelevance
      : null;
    const isLegacyQuestionJudgment = focus !== null
      && roleRelevance === null
      && companyRelevance === null
      && selectedFocusRelevance === null;
    const generatedQuestion = dimensions && isRecord(dimensions.questionGeneration)
      ? dimensions.questionGeneration
      : null;
    const classification = focus?.classification;
    const focusClassification = classification === 'appropriate'
      || classification === 'poor_choice'
      || classification === 'missing_evidence'
      || classification === 'mixed'
      ? classification
      : null;
    const relevanceClassification = (value: unknown) =>
      value === 'relevant' || value === 'mixed' || value === 'not_relevant'
        || value === 'insufficient_evidence'
        ? value
        : null;
    const companyEvidence = judgmentBody && isRecord(judgmentBody.companyEvidence)
      ? judgmentBody.companyEvidence
      : null;
    const companyEvidenceStatus = companyEvidence?.status === 'available'
      || companyEvidence?.status === 'unavailable'
      ? companyEvidence.status
      : isLegacyQuestionJudgment
        ? 'unavailable'
        : 'not_recorded';
    const legacyRelevanceClassification = (value: unknown) =>
      value === 'appropriate' || value === 'relevant'
        ? 'relevant'
        : value === 'mixed'
          ? 'mixed'
          : value === 'poor_choice' || value === 'not_relevant'
            ? 'not_relevant'
            : value === 'missing_evidence' || value === 'insufficient_evidence'
              ? 'insufficient_evidence'
              : null;
    const recommendations = recommendationsForQuestion(
      judgmentBody ? { recommendations: judgmentBody.recommendations } : undefined,
      judgment.questionId,
      pendingKind,
      pendingQuestionId,
    );
    judgmentById.set(judgment.questionId, {
      focusScore: safeScore(focus?.score),
      focusClassification,
      roleRelevanceScore: safeScore(roleRelevance?.score ?? (isLegacyQuestionJudgment ? focus?.score : null)),
      roleRelevanceClassification: relevanceClassification(roleRelevance?.classification)
        ?? (isLegacyQuestionJudgment ? legacyRelevanceClassification(focus?.classification) : null),
      companyRelevanceScore: safeScore(companyRelevance?.score),
      companyRelevanceClassification: isLegacyQuestionJudgment
        || companyRelevance?.classification === 'unknown'
        ? 'unknown'
        : relevanceClassification(companyRelevance?.classification),
      companyEvidenceStatus,
      selectedFocusRelevanceScore: safeScore(
        selectedFocusRelevance?.score ?? (isLegacyQuestionJudgment ? focus?.score : null),
      ),
      selectedFocusRelevanceClassification: relevanceClassification(selectedFocusRelevance?.classification)
        ?? (isLegacyQuestionJudgment ? legacyRelevanceClassification(focus?.classification) : null),
      questionScore: safeScore(generatedQuestion?.score),
      recommendationsStatus: recommendations.status,
      recommendations: recommendations.recommendations,
    });
  }
  const waitingIndex = pendingKind === 'candidate'
    ? ledger.findIndex((entry) => typeof entry.completedAnswer !== 'string' || !entry.completedAnswer.trim())
    : -1;

  return ledger.map((entry, index) => {
    const questionId = typeof entry.questionId === 'string' ? entry.questionId : '';
    const questionSnippet = questionById.get(questionId) ?? null;
    const judgment = judgmentById.get(questionId);
    const focusScore = judgment?.focusScore ?? null;
    const roleRelevanceScore = judgment?.roleRelevanceScore ?? null;
    const companyRelevanceScore = judgment?.companyRelevanceScore ?? null;
    const selectedFocusRelevanceScore = judgment?.selectedFocusRelevanceScore ?? null;
    const questionScore = judgment?.questionScore ?? null;
    const answer = typeof entry.completedAnswer === 'string' ? entry.completedAnswer : null;
    const answered = !!answer?.trim();
    const type = entry.type === 'followup' ? 'followup' : 'base';
    const turn = turnByQuestionId.get(questionId);
    const coachFeedback = turn && isRecord(turn.coachFeedback) ? turn.coachFeedback : null;
    const coachJudgment = turn && isRecord(turn.coachFeedbackJudgment)
      ? turn.coachFeedbackJudgment
      : null;
    const coachFeedbackScore = safeScore(coachJudgment?.overallScore);
    const coachFeedbackStatus: DashboardQuestionOutput['coachFeedbackStatus'] = !turn
      ? 'not_started'
      : turn.coachFeedbackStatus !== 'completed' || turn.coachFeedbackJudgmentStatus === 'unavailable'
        ? 'unavailable'
        : turn.coachFeedbackJudgmentStatus === 'pending'
          ? 'pending'
          : coachFeedbackScore !== null && turn.coachFeedbackJudgmentStatus === 'scored'
            ? 'scored'
            : 'not_scored';
    const guidance = coachGuidanceByQuestionId.get(questionId);
    const guidanceJudgment = guidance && isRecord(guidance.judgment) ? guidance.judgment : null;
    const coachGuidanceScore = safeScore(guidanceJudgment?.overallScore);
    const coachGuidanceStatus: DashboardQuestionOutput['coachGuidanceStatus'] = !guidance
      ? 'not_started'
      : guidance.operationStatus === 'unavailable' || guidance.judgmentStatus === 'unavailable'
        ? 'unavailable'
        : guidance.operationStatus === 'pending' || guidance.judgmentStatus === 'pending'
          ? 'pending'
        : coachGuidanceScore !== null && guidance.judgmentStatus === 'scored'
          ? 'scored'
          : 'not_scored';

    const focusStatus: DashboardQuestionOutput['focusStatus'] = focusScore !== null
      ? 'scored'
      : questionJudgmentIsPending(questionId, pendingKind, pendingQuestionId)
          ? 'pending'
          : 'not_scored';
    const questionStatus: DashboardQuestionOutput['questionStatus'] = questionScore !== null
      ? 'scored'
      : questionJudgmentIsPending(questionId, pendingKind, pendingQuestionId)
          ? 'pending'
          : 'not_scored';
    const relevanceStatus = (score: number | null): DashboardQuestionOutput['roleRelevanceStatus'] =>
      score !== null
        ? 'scored'
        : questionJudgmentIsPending(questionId, pendingKind, pendingQuestionId)
            ? 'pending'
            : 'not_scored';
    const companyRelevanceStatus: DashboardQuestionOutput['companyRelevanceStatus'] =
      judgment?.companyRelevanceClassification === 'unknown'
        && judgment.companyEvidenceStatus === 'unavailable'
        ? 'unknown'
        : companyRelevanceScore !== null
          ? 'scored'
          : questionJudgmentIsPending(questionId, pendingKind, pendingQuestionId)
              ? 'pending'
              : 'not_scored';

    return {
      position: index + 1,
      type,
      questionSnippet,
      answerSnippet: safeSnippet(answer),
      answerStatus: answered ? 'answered' : index === waitingIndex ? 'waiting' : 'not_started',
      focusStatus,
      focusScore,
      focusClassification: judgment?.focusClassification ?? null,
      roleRelevanceStatus: relevanceStatus(roleRelevanceScore),
      roleRelevanceScore,
      roleRelevanceClassification: judgment?.roleRelevanceClassification ?? null,
      companyRelevanceStatus,
      companyRelevanceScore,
      companyRelevanceClassification: judgment?.companyRelevanceClassification ?? null,
      companyEvidenceStatus: judgment?.companyEvidenceStatus ?? 'not_recorded',
      selectedFocusRelevanceStatus: relevanceStatus(selectedFocusRelevanceScore),
      selectedFocusRelevanceScore,
      selectedFocusRelevanceClassification: judgment?.selectedFocusRelevanceClassification ?? null,
      questionStatus,
      questionScore,
      coachFeedbackStatus,
      coachFeedbackScore: coachFeedbackStatus === 'scored' ? coachFeedbackScore : null,
      coachFeedbackStrengthSnippet: turn?.coachFeedbackStatus === 'completed'
        ? safeSnippet(coachFeedback?.strength)
        : null,
      coachFeedbackImprovementSnippet: turn?.coachFeedbackStatus === 'completed'
        ? safeSnippet(coachFeedback?.improvement)
        : null,
      coachGuidanceStatus,
      coachGuidanceScore: coachGuidanceStatus === 'scored' ? coachGuidanceScore : null,
      coachGuidanceSnippet: guidance?.operationStatus === 'completed'
        ? safeSnippet(guidance.guidanceText)
        : null,
      coachCoveredAnchorCount: Array.isArray(turn?.coveredAnchorIds)
        ? turn.coveredAnchorIds.filter((id) => typeof id === 'string').length
        : null,
      decisionAnchorCount: questionAnchorCountById.get(questionId) ?? null,
      decisionTrace: projectDecisionTrace(
        turn?.decisionTrace,
        turn ? 'unavailable' : 'not_called',
      ),
      recommendationsStatus: judgment?.recommendationsStatus
        ?? recommendationsForQuestion(undefined, questionId, pendingKind, pendingQuestionId).status,
      recommendations: judgment?.recommendations ?? [],
    };
  });
}

function projectProgress(
  ledger: readonly Record<string, unknown>[],
  total: number | null,
): DashboardProgress {
  const completed = ledger.filter((entry) =>
    entry.type === 'base'
    && typeof entry.completedAnswer === 'string'
    && !!entry.completedAnswer.trim()).length;
  return {
    completed: total === null ? completed : Math.min(completed, total),
    total,
  };
}

function projectTranscriptJudgment(
  result: Record<string, unknown>,
  pendingKind: unknown,
): DashboardTranscriptJudgment {
  const judgment = result.judgment;
  if (judgment === null || judgment === undefined) {
    let status: DashboardTranscriptJudgment['status'] = 'not_started';
    if (pendingKind === 'final_judge') status = 'pending';
    else if (result.status === 'completed') status = 'not_scored';
    return {
      status,
      score: null,
    };
  }
  if (!isRecord(judgment) || judgment.phase !== 'transcript') {
    return { status: 'unavailable', score: null };
  }
  const score = safeScore(judgment.overallScore);
  return {
    status: score === null ? 'not_scored' : 'scored',
    score,
  };
}

function projectTranscriptRecommendations(
  result: Record<string, unknown>,
  pendingKind: unknown,
): { status: DashboardRecommendationStatus; recommendations: DashboardRecommendation[] } {
  const judgment = result.judgment;
  if (judgment === null || judgment === undefined) {
    return {
      status: pendingKind === 'final_judge' ? 'pending' : 'not_scored',
      recommendations: [],
    };
  }
  if (!isRecord(judgment) || judgment.phase !== 'transcript') {
    return { status: 'unavailable', recommendations: [] };
  }
  return projectRecommendations(judgment.recommendations);
}

export function projectScenarioState(
  scenario: EvaluationScenario,
  state: unknown,
  unavailable = false,
  fallbackQuestionBudget: number | null = null,
  timing: { now?: number; processActive?: boolean } = {},
): DashboardScenario {
  const now = timing.now ?? Date.now();
  if (unavailable || !isRecord(state)
    || state.schemaVersion !== 'interview-coach-scenario-state/v1'
    || !isRecord(state.result)
    || state.result.schemaVersion !== 'interview-coach-engine-result/v1'
    || state.result.scenarioId !== scenario.id
    || !Array.isArray(state.result.turns)
    || !Array.isArray(state.result.failures)
    || !Array.isArray(state.result.questionLedger)
    || !Array.isArray(state.result.questionJudgments)) {
    return {
      id: scenario.id,
      company: scenario.company,
      role: scenario.role,
      stage: scenario.stage,
      status: unavailable ? 'state_error' : 'pending',
      activePhase: null,
      currentActivity: unavailable ? 'Saved state could not be read' : 'Not started',
      progress: unavailable
        ? null
        : state === undefined && validQuestionBudget(fallbackQuestionBudget) !== null
          ? projectProgress([], validQuestionBudget(fallbackQuestionBudget))
          : null,
      completedTurns: 0,
      failedTurns: 0,
      focusChecks: [],
      questionOutputs: [],
      decisionTraceCounts: emptyDecisionTraceCounts(),
      transcriptJudgment: { status: unavailable ? 'unavailable' : 'not_started', score: null },
      transcriptRecommendationsStatus: unavailable ? 'unavailable' : 'not_scored',
      transcriptRecommendations: [],
      failureCauses: unavailable
        ? [{ operation: 'Scenario state', cause: 'The saved checkpoint could not be read.', count: 1 }]
        : [],
      updatedAt: null,
      activePhaseStartedAt: null,
      elapsedSeconds: null,
      lastCheckpointAgeSeconds: null,
      waitingReason: null,
      stalled: false,
    };
  }

  const result = state.result;
  const status = scenarioStateStatus(state) ?? 'state_error';
  const pending = isRecord(state.pending) ? state.pending : null;
  const pendingKind = pending?.kind ?? null;
  const activeProtocol = isRecord(result.activeProtocol) ? result.activeProtocol : null;
  const automaticProtocolActive = result.protocolMode === 'automatic'
    && activeProtocol?.status === 'running';
  const activePhase = activeProtocol?.status === 'running'
    && typeof result.activePhase === 'string'
    && Object.hasOwn(activePhaseLabels, result.activePhase)
    ? activePhaseLabels[result.activePhase]
    : null;
  const pendingRequest = isRecord(pending?.request) ? pending.request : null;
  const pendingQuestion = pendingRequest && isRecord(pendingRequest.question)
    ? pendingRequest.question
    : null;
  const pendingQuestionId = typeof pending?.questionId === 'string'
    ? pending.questionId
    : typeof pendingQuestion?.id === 'string'
      ? pendingQuestion.id
      : null;
  const turns = (result.turns as unknown[]).filter(isRecord);
  const failedTurns = turns.filter((turn) => {
    const probe = isRecord(turn.probe) ? turn.probe : null;
    return probe?.status !== 'completed' || turn.coachObservationStatus !== 'completed';
  }).length;
  const ledger = (result.questionLedger as unknown[]).filter(isRecord);
  const total = validQuestionBudget(result.questionBudget)
    ?? validQuestionBudget(fallbackQuestionBudget);
  const transcriptRecommendations = projectTranscriptRecommendations(result, pendingKind);
  const updatedAt = isValidTimestamp(result.updatedAt) ? result.updatedAt : null;
  const phaseStartedAt = activePhaseStartedAt(result, status, now);
  const elapsedSeconds = elapsedSecondsSince(phaseStartedAt, now);
  const lastCheckpointAgeSeconds = elapsedSecondsSince(updatedAt, now);

  return {
    id: scenario.id,
    company: scenario.company,
    role: scenario.role,
    stage: scenario.stage,
    status,
    activePhase,
    currentActivity: activePhase ?? activityFor(status, pendingKind),
    progress: {
      ...projectProgress(ledger, total),
    },
    completedTurns: Math.max(0, turns.length - failedTurns),
    failedTurns,
    focusChecks: projectFocusChecks(result, pendingKind, pendingQuestionId),
    questionOutputs: projectQuestionOutputs(result, pendingKind, pendingQuestionId),
    decisionTraceCounts: decisionTraceCounts(turns),
    transcriptJudgment: projectTranscriptJudgment(result, pendingKind),
    transcriptRecommendationsStatus: transcriptRecommendations.status,
    transcriptRecommendations: transcriptRecommendations.recommendations,
    failureCauses: projectFailureCauses(result.failures),
    updatedAt,
    activePhaseStartedAt: phaseStartedAt,
    elapsedSeconds,
    lastCheckpointAgeSeconds,
    waitingReason: status === 'waiting' && !automaticProtocolActive
      ? waitingReasonLabels[String(pendingKind)] ?? 'Waiting for Copilot input'
      : null,
    stalled: timing.processActive === true
      && !automaticProtocolActive
      && lastCheckpointAgeSeconds !== null
      && lastCheckpointAgeSeconds >= staleCheckpointAfterSeconds,
  };
}

export function buildConcurrencyLanes(
  concurrency: number,
  scenarios: readonly DashboardScenario[],
): DashboardLane[] {
  const limit = Number.isInteger(concurrency) && concurrency > 0
    ? Math.min(concurrency, 18)
    : 0;
  const active = scenarios.filter((scenario) => scenario.status === 'running');
  return Array.from({ length: limit }, (_, index) => {
    const scenario = active[index];
    return {
      number: index + 1,
      occupied: !!scenario,
      scenario: scenario
        ? {
          id: scenario.id,
          company: scenario.company,
          role: scenario.role,
          stage: scenario.stage,
          activePhase: scenario.activePhase,
          currentActivity: scenario.currentActivity,
          activePhaseStartedAt: scenario.activePhaseStartedAt,
          elapsedSeconds: scenario.elapsedSeconds,
          lastCheckpointAgeSeconds: scenario.lastCheckpointAgeSeconds,
          waitingReason: scenario.waitingReason,
          stalled: scenario.stalled,
        }
        : null,
    };
  });
}

function deriveRunStatus(
  scenarios: readonly DashboardScenario[],
  reportStatus: DashboardRunStatus | null,
  processActive: boolean,
): DashboardRunStatus {
  if (reportStatus === 'completed' || reportStatus === 'completed_with_failures') return reportStatus;
  if (scenarios.every(({ status }) => status === 'completed' || status === 'failed' || status === 'state_error')) {
    return scenarios.some(({ status, failureCauses }) =>
      status === 'failed' || status === 'state_error' || failureCauses.length > 0)
      ? 'completed_with_failures'
      : 'completed';
  }
  if (!processActive) return 'interrupted';
  if (scenarios.some(({ status }) => status === 'running')) return 'running';
  if (scenarios.some(({ status }) => status === 'waiting')) return 'awaiting_copilot';
  return reportStatus ?? 'running';
}

export function createDashboardPreflight(input: {
  endpointConfigured: boolean;
  deploymentConfigured: boolean;
  credentialAvailable: boolean | null;
  decisionEnabled?: boolean;
  decisionEndpointConfigured?: boolean;
  decisionDeploymentConfigured?: boolean;
  decisionCredentialAvailable?: boolean | null;
}): DashboardPreflight {
  const blockers: string[] = [];
  if (!input.endpointConfigured) {
    blockers.push('Foundry endpoint is missing. Set foundry.endpoint or INTERVIEW_COACH_FOUNDRY_ENDPOINT.');
  }
  if (!input.deploymentConfigured) {
    blockers.push('Foundry deployment is missing. Set foundry.deployment or INTERVIEW_COACH_FOUNDRY_DEPLOYMENT.');
  }
  if (input.endpointConfigured && input.deploymentConfigured && input.credentialAvailable === false) {
    blockers.push('No saved Foundry credential is available for this endpoint. Save one in Interview Coach Connections.');
  } else if (input.endpointConfigured && input.deploymentConfigured && input.credentialAvailable === null) {
    blockers.push('Saved Foundry credential status is unavailable.');
  }
  if (input.decisionEnabled) {
    if (!input.decisionEndpointConfigured) {
      blockers.push('Decision endpoint is missing while Decision is enabled.');
    }
    if (!input.decisionDeploymentConfigured) {
      blockers.push('Decision deployment is missing while Decision is enabled.');
    }
    if (input.decisionEndpointConfigured && input.decisionDeploymentConfigured
      && input.decisionCredentialAvailable === false) {
      blockers.push('No saved Decision credential is available for this endpoint.');
    } else if (input.decisionEndpointConfigured && input.decisionDeploymentConfigured
      && input.decisionCredentialAvailable == null) {
      blockers.push('Saved Decision credential status is unavailable.');
    }
  }
  return { ready: blockers.length === 0, blockers };
}

export function createDashboardSnapshot(input: {
  scenarios: readonly EvaluationScenario[];
  states?: ReadonlyMap<string, unknown>;
  stateErrors?: ReadonlySet<string>;
  preflight: DashboardPreflight;
  run?: Omit<NonNullable<DashboardSnapshot['run']>,
    'status' | 'scenarioSet' | 'elapsedSeconds' | 'decisionEnabled'> & {
    scenarioSet?: EvaluationScenarioSet;
    reportStatus?: DashboardRunStatus | null;
    processActive?: boolean;
    runnerProcessActive?: boolean;
    decisionEnabled?: boolean;
  };
  generatedAt?: string;
}): DashboardSnapshot {
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  const now = Date.parse(generatedAt);
  const timingNow = Number.isFinite(now) ? now : Date.now();
  const scenarios = input.scenarios.map((scenario) => projectScenarioState(
    scenario,
    input.states?.get(scenario.id),
    input.stateErrors?.has(scenario.id) ?? false,
    input.run ? Math.min(scenario.questionCount, input.run.maxTurns) : null,
    {
      now: timingNow,
      processActive: input.run?.runnerProcessActive ?? input.run?.processActive !== false,
    },
  ));
  const runStatus = input.run
    ? deriveRunStatus(
      scenarios,
      input.run.reportStatus ?? null,
      input.run.processActive !== false,
    )
    : null;
  const concurrencyLimit = input.run?.concurrency ?? 3;
  const summarizeScores = (values: readonly (number | null)[]): DashboardScoreSummary => {
    const scores = values.filter((score): score is number => safeScore(score) !== null);
    return {
      average: scores.length
        ? Number((scores.reduce((sum, score) => sum + score, 0) / scores.length).toFixed(2))
        : null,
      count: scores.length,
    };
  };
  const scoreSummaries = {
    interviewerFocusSelection: summarizeScores(scenarios.flatMap(({ questionOutputs }) =>
      questionOutputs.map(({ focusScore }) => focusScore))),
    questionQuality: summarizeScores(scenarios.flatMap(({ questionOutputs }) =>
      questionOutputs.map(({ questionScore }) => questionScore))),
    roleRelevance: summarizeScores(scenarios.flatMap(({ questionOutputs }) =>
      questionOutputs.map(({ roleRelevanceScore }) => roleRelevanceScore))),
    companyRelevance: summarizeScores(scenarios.flatMap(({ questionOutputs }) =>
      questionOutputs.map(({ companyRelevanceScore }) => companyRelevanceScore))),
    selectedFocusRelevance: summarizeScores(scenarios.flatMap(({ questionOutputs }) =>
      questionOutputs.map(({ selectedFocusRelevanceScore }) => selectedFocusRelevanceScore))),
    coachGuidance: summarizeScores(scenarios.flatMap(({ questionOutputs }) =>
      questionOutputs.map(({ coachGuidanceScore }) => coachGuidanceScore))),
    coachFeedback: summarizeScores(scenarios.flatMap(({ questionOutputs }) =>
      questionOutputs.map(({ coachFeedbackScore }) => coachFeedbackScore))),
    transcript: summarizeScores(scenarios.map(({ transcriptJudgment }) => transcriptJudgment.score)),
  };
  const activeConcurrency = scenarios.filter(({ status }) => status === 'running').length;
  const runDecisionTraceCounts = emptyDecisionTraceCounts();
  for (const scenario of scenarios) {
    for (const status of decisionTraceStatuses) {
      runDecisionTraceCounts[status] += scenario.decisionTraceCounts[status];
    }
  }
  const progress = input.run
    ? {
      completed: scenarios.reduce((sum, scenario) => sum + (scenario.progress?.completed ?? 0), 0),
      total: scenarios.every((scenario) => scenario.progress?.total !== null && scenario.progress !== null)
        ? scenarios.reduce((sum, scenario) => sum + (scenario.progress?.total ?? 0), 0)
        : null,
    }
    : null;
  const phase = runStatus ?? (input.preflight.ready ? 'ready' : 'blocked');
  const message = input.run
    ? runStatus === 'awaiting_copilot'
      ? 'The run is waiting for candidate or judge responses in the local Copilot protocol.'
      : runStatus === 'running'
        ? 'Live scenario state is refreshed from sanitized checkpoints.'
        : runStatus === 'interrupted'
          ? 'A run checkpoint exists, but no final report was written.'
          : 'Showing the most recent completed run.'
    : input.preflight.ready
      ? 'No run is saved yet. The scenario rows below show the real synthetic test matrix; no progress is simulated.'
      : 'Awaiting live configuration. The scenario rows below show the real synthetic test matrix; no progress is simulated.';
  return {
    schemaVersion: 'interview-coach-dashboard/v1',
    generatedAt,
    mode: input.run ? 'run' : 'catalog',
    phase,
    message,
    preflight: input.preflight,
    run: input.run && runStatus
      ? {
        id: input.run.id,
        variant: input.run.variant,
        scenarioSet: input.run.scenarioSet ?? 'v1',
        startedAt: input.run.startedAt,
        elapsedSeconds: elapsedSecondsSince(input.run.startedAt, timingNow),
        concurrency: input.run.concurrency,
        maxTurns: input.run.maxTurns,
        status: runStatus,
        decisionEnabled: input.run.decisionEnabled ?? false,
      }
      : null,
    metrics: {
      totalScenarios: scenarios.length,
      runningScenarios: scenarios.filter(({ status }) => status === 'running').length,
      waitingScenarios: scenarios.filter(({ status }) => status === 'waiting').length,
      completedScenarios: scenarios.filter(({ status }) => status === 'completed').length,
      failedScenarios: scenarios.filter(({ status }) => status === 'failed' || status === 'state_error').length,
      completedTurns: scenarios.reduce((sum, { completedTurns }) => sum + completedTurns, 0),
      failedTurns: scenarios.reduce((sum, { failedTurns }) => sum + failedTurns, 0),
      decisionTraceCounts: runDecisionTraceCounts,
      focusJudgments: scoreSummaries.interviewerFocusSelection.count,
      focusAverage: scoreSummaries.interviewerFocusSelection.average,
      scores: scoreSummaries,
      activeConcurrency,
      concurrencyLimit,
    },
    progress,
    lanes: buildConcurrencyLanes(concurrencyLimit, scenarios),
    scenarios,
  };
}

function isMissingFile(error: unknown) {
  return isRecord(error) && error.code === 'ENOENT';
}

async function loadScenarioCatalog(directory: string, scenarioSet: EvaluationScenarioSet = 'v1') {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && /^case-\d{2}\.json$/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  const scenarios = await Promise.all(files.map((file) => readJsonFile(path.join(directory, file))));
  assertScenarioSet(scenarios, scenarioSet);
  return scenarios;
}

async function readRun(workspace: string, runId: string): Promise<DashboardRun | null> {
  if (!runIdPattern.test(runId)) return null;
  const directory = path.join(workspace, 'results', runId);
  const manifest = await readJsonFile(path.join(directory, 'run.json'));
  if (!isRecord(manifest)
    || manifest.schemaVersion !== 'interview-coach-run/v1'
    || manifest.runId !== runId
    || (manifest.variant !== 'baseline' && manifest.variant !== 'candidate')
    || !isValidTimestamp(manifest.startedAt)
    || !Number.isInteger(manifest.concurrency)
    || Number(manifest.concurrency) < 1
    || Number(manifest.concurrency) > 18
    || !Number.isInteger(manifest.maxTurns)
    || Number(manifest.maxTurns) < 1
    || Number(manifest.maxTurns) > 4) {
    throw new TypeError('Evaluation run manifest is invalid.');
  }
  const scenarioSet = manifest.scenarioSet ?? 'v1';
  if (scenarioSet !== 'v1' && scenarioSet !== 'focused-v1') {
    throw new TypeError('Evaluation run scenario set is invalid.');
  }
  const scenarioIds = manifest.scenarioIds === undefined
    ? null
    : Array.isArray(manifest.scenarioIds)
      && manifest.scenarioIds.length > 0
      && manifest.scenarioIds.every((id) => typeof id === 'string' && /^case-\d{2}$/.test(id))
      && new Set(manifest.scenarioIds).size === manifest.scenarioIds.length
      ? manifest.scenarioIds as string[]
      : (() => { throw new TypeError('Evaluation run scenario filter is invalid.'); })();
  let reportStatus: DashboardRunStatus | null = null;
  try {
    const report = await readJsonFile(path.join(directory, 'report.json'));
    if (isRecord(report) && report.runId === runId && isStatus(report.status)) {
      reportStatus = report.status;
    } else if (isRecord(report) && report.runId === runId
      && report.status === 'completed_with_failures') {
      reportStatus = 'completed_with_failures';
    }
  } catch (error) {
    if (!isMissingFile(error)) reportStatus = null;
  }
  return {
    id: runId,
    variant: manifest.variant,
    scenarioSet,
    startedAt: manifest.startedAt,
    concurrency: Number(manifest.concurrency),
    maxTurns: Number(manifest.maxTurns),
    scenarioIds,
    directory,
    reportStatus,
    processActive: Number.isInteger(manifest.processId)
      ? processIsActive(Number(manifest.processId))
      : false,
    decisionEnabled: manifest.decisionEnabled === true,
  };
}

function processIsActive(processId: number) {
  if (!Number.isInteger(processId) || processId <= 0) return false;
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return isRecord(error) && error.code === 'EPERM';
  }
}

async function selectRun(workspace: string, requestedRunId?: string) {
  if (requestedRunId) return readRun(workspace, requestedRunId);
  const resultsDirectory = path.join(workspace, 'results');
  let entries;
  try {
    entries = await readdir(resultsDirectory, { withFileTypes: true });
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
  const runs = await Promise.all(entries
    .filter((entry) => entry.isDirectory() && runIdPattern.test(entry.name))
    .map(async (entry) => {
      try {
        return await readRun(workspace, entry.name);
      } catch {
        return null;
      }
    }));
  return runs
    .filter((run): run is DashboardRun => !!run)
    .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))[0] ?? null;
}

async function readScenarioState(run: DashboardRun, scenarioId: string): Promise<ScenarioStateRead> {
  try {
    return {
      kind: 'available',
      value: await readJsonFile(path.join(run.directory, 'scenarios', scenarioId, 'state.json')),
    };
  } catch (error) {
    return isMissingFile(error) ? { kind: 'missing' } : { kind: 'invalid' };
  }
}

function localRequest(request: IncomingMessage) {
  try {
    const host = request.headers.host;
    if (!host) return false;
    const hostname = new URL(`http://${host}`).hostname;
    if (hostname !== '127.0.0.1' && hostname !== 'localhost') return false;
    const origin = request.headers.origin;
    if (!origin) return true;
    const originUrl = new URL(origin);
    return originUrl.protocol === 'http:' && originUrl.host === host;
  } catch {
    return false;
  }
}

function send(
  request: IncomingMessage,
  response: import('node:http').ServerResponse,
  status: number,
  body: string,
  contentType: string,
) {
  response.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(request.method === 'HEAD' ? undefined : body);
}

async function snapshotFor(options: DashboardOptions): Promise<DashboardSnapshot> {
  const run = await selectRun(options.workspace, options.runId);
  if (options.runId && !run) throw new TypeError('The selected evaluation run was not found.');
  const scenarioSet = run?.scenarioSet ?? options.scenarioSet ?? 'v1';
  const scenarioDirectory = options.scenarioDirectories?.[scenarioSet] ?? options.scenarioDirectory;
  const catalog = await loadScenarioCatalog(scenarioDirectory, scenarioSet);
  const scenarios = run?.scenarioIds
    ? catalog.filter(({ id }) => run.scenarioIds!.includes(id))
    : catalog;
  if (run?.scenarioIds && scenarios.length !== run.scenarioIds.length) {
    throw new TypeError('Evaluation run scenario filter does not match the scenario catalog.');
  }
  const reads = run
    ? await Promise.all(scenarios.map((scenario) => readScenarioState(run, scenario.id)))
    : [];
  const states = new Map<string, unknown>();
  const stateErrors = new Set<string>();
  reads.forEach((read, index) => {
    if (read.kind === 'available') states.set(scenarios[index].id, read.value);
    else if (read.kind === 'invalid') stateErrors.add(scenarios[index].id);
  });
  const snapshot = createDashboardSnapshot({
    scenarios,
    states,
    stateErrors,
    preflight: options.preflight,
    run: run
      ? {
        id: run.id,
        variant: run.variant,
        scenarioSet: run.scenarioSet,
        startedAt: run.startedAt,
        concurrency: run.concurrency,
        maxTurns: run.maxTurns,
        reportStatus: run.reportStatus,
        processActive: options.liveRun || run.processActive,
        runnerProcessActive: run.processActive,
        decisionEnabled: run.decisionEnabled,
      }
      : undefined,
  });
  if (snapshot.run && (options.liveRun || snapshot.run.status === 'completed'
    || snapshot.run.status === 'completed_with_failures')) {
    snapshot.preflight = { ready: true, blockers: [] };
  }
  return snapshot;
}

export async function startEvaluationDashboard(options: DashboardOptions) {
  const port = options.port ?? 4178;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new TypeError('Dashboard port must be between 0 and 65535.');
  }
  const server: Server = createServer((request, response) => {
    void (async () => {
      if (!localRequest(request)) {
        send(request, response, 403, 'Local access only.', 'text/plain; charset=utf-8');
        return;
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        send(request, response, 405, 'Method not allowed.', 'text/plain; charset=utf-8');
        return;
      }
      const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (requestUrl.pathname === '/api/snapshot') {
        try {
          const snapshot = await snapshotFor(options);
          send(request, response, 200, JSON.stringify(snapshot), 'application/json; charset=utf-8');
        } catch {
          send(request, response, 503, JSON.stringify({
            error: 'Snapshot unavailable. Check the evaluation workspace and scenario files.',
          }), 'application/json; charset=utf-8');
        }
        return;
      }
      const staticFiles: Record<string, { file: string; type: string }> = {
        '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
        '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
        '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
      };
      const asset = staticFiles[requestUrl.pathname];
      if (!asset || requestUrl.search) {
        send(request, response, 404, 'Not found.', 'text/plain; charset=utf-8');
        return;
      }
      try {
        const body = await readFile(path.join(options.staticDirectory, asset.file), 'utf8');
        send(request, response, 200, body, asset.type);
      } catch {
        send(request, response, 503, 'Dashboard assets are unavailable.', 'text/plain; charset=utf-8');
      }
    })().catch(() => {
      if (!response.headersSent) send(request, response, 500, 'Dashboard request failed.', 'text/plain; charset=utf-8');
      else response.destroy();
    });
  });
  server.keepAliveTimeout = 5_000;
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', onError);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () => new Promise<void>((resolve, reject) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}
