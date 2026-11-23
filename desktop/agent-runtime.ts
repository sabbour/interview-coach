import { createHash, randomUUID } from 'node:crypto';
import {
  AgentAdapterError,
  createAgent,
  type AgentAdapters,
  type AgentBundle,
  type AgentErrorCode,
  type AgentIssue,
  type AgentOutcome,
  type CoachingReview,
  type InterviewAgent,
  type Observation,
  type PracticeQuestion,
  type QuestionPlan,
  type ResearchResult,
  type ResponsesRequest,
  type RoleBrief,
  type SubmittedTurn,
} from '@agent-core';
import { QUESTIONS } from '../src/data';
import { AgentAssetStore, OPERATION_DEADLINES, type AgentProfileStatus } from './agent-assets';
import type { ActivityName, ActivityRecorder, ActivityRunOptions, ActivityStep } from './activity';
import type {
  CoachAskReply,
  CoachAskRequest,
  ProviderSettings,
} from './contracts';

export type PrepareRequest = {
  interviewId: string;
  publicContext: { company: string; role: string };
  approvedDomains: string[];
  interviewType: string;
  brief: string;
  questionCount: number;
  publicLinks: { url: string }[];
  privateExcerpts: { id: string; label: string; locator: string; text: string }[];
  providerSettings: ProviderSettings;
  sample?: boolean;
  restore?: {
    bundleRevision: string;
    evidenceRevision: string;
    rubricVersion: string;
    questions: readonly PracticeQuestion[];
    answeredTurns: readonly SubmittedTurn[];
    nextQuestionIndex: number;
    roleBrief: RoleBrief;
    sourceCount: number;
    sourceStatus: ResearchResult['sourceStatus'];
    warnings: readonly AgentIssue[];
  };
};

export type PrepareReply = {
  interviewId: string;
  bundleRevision: string;
  evidenceRevision: string;
  rubricVersion: string;
  questions: readonly PracticeQuestion[];
  sourceCount: number;
  sourceStatus: ResearchResult['sourceStatus'];
  warnings: readonly AgentIssue[];
  backend: 'fixture' | 'foundry';
  roleBrief: RoleBrief;
  activities?: readonly ActivityStep[];
};

export type TurnResultKey = {
  interviewId: string;
  turnId: string;
  answerVersion: string;
  operation: 'proposeProbe';
};

export type ProbeReply = {
  key: TurnResultKey;
  bundleRevision: string;
  status: 'completed' | 'deadline' | 'failed' | 'stale';
  followUp: { anchorId: string; text: string } | null;
  activities?: readonly ActivityStep[];
};

export type ReviewRequest = {
  interviewId: string;
  bundleRevision: string;
  evidenceRevision: string;
  rubricVersion: string;
};

export type ReviewReply = {
  interviewId: string;
  bundleRevision: string;
  evidenceRevision: string;
  rubricVersion: string;
  review: CoachingReview;
  observations: readonly Observation[];
  activities?: readonly ActivityStep[];
};

export type PrefetchRequest = {
  interviewId: string;
  bundleRevision: string;
  evidenceRevision: string;
  rubricVersion: string;
  afterQuestionId: string;
  sequence: number;
};

export type PrefetchReply = PrefetchRequest & {
  status: 'completed' | 'failed' | 'stale';
  question: PracticeQuestion | null;
  activities?: readonly ActivityStep[];
};

export type CancelPrefetchRequest = Pick<PrefetchRequest,
  'interviewId' | 'bundleRevision' | 'evidenceRevision' | 'rubricVersion'> & {
    sequence: number;
  };

export type CancelPrefetchReply = {
  interviewId: string;
  sequence: number;
  cancelled: true;
};

export type AgentStatusReply = AgentProfileStatus & { backend: 'fixture' | 'foundry' };

export type CoachOperationDiagnostic = {
  turnId: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  queuedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  queueWaitMs: number | null;
  durationMs: number | null;
  observationCount: number;
  errorCode: AgentErrorCode | null;
  reason: string | null;
};
export type AgentAdapterResolution = { adapters: AgentAdapters; backend: 'fixture' | 'foundry' };
export type AgentAdapterSource = AgentAdapters | ((request: PrepareRequest, activities?: ActivityRecorder) => AgentAdapterResolution);

export const PRESENTATION_PROBE_DEADLINE_MS = 2_400;

type ActiveInterview = {
  agent: InterviewAgent;
  adapters: AgentAdapters;
  bundle: AgentBundle;
  plan: QuestionPlan;
  request: PrepareRequest;
  roleBrief: RoleBrief;
  rubricVersion: string;
  questions: PracticeQuestion[];
  baseQuestions: PracticeQuestion[];
  evidenceRevision: string;
  sourceCount: number;
  sourceStatus: ResearchResult['sourceStatus'];
  warnings: AgentIssue[];
  nextQuestionIndex: number;
  followUpsByQuestion: Map<string, number>;
  followUpParent: Map<string, string>;
  turnIds: Set<string>;
  answerVersions: Set<string>;
  observations: Map<string, readonly Observation[]>;
  pendingCoach: Map<string, Promise<void>>;
  coachDiagnostics: Map<string, CoachOperationDiagnostic>;
  latestProbeKey: string | null;
  probeReplies: Map<string, Promise<ProbeReply>>;
  probeFingerprints: Map<string, string>;
  acceptedTurns: Map<string, SubmittedTurn>;
  prefetchInFlight: {
    token: number;
    afterQuestionId: string;
    sequence: number;
    result: Promise<{ status: 'completed' | 'failed' | 'stale'; question: PracticeQuestion | null }>;
  } | null;
  bufferedBase: PracticeQuestion | null;
  prefetchToken: number;
  prefetchSequence: number;
  lastPrefetchResult: PrefetchReply | null;
  prefetchResults: Map<string, PrefetchReply>;
  backend: 'fixture' | 'foundry';
  closed: boolean;
};

type CoachTask = {
  session: ActiveInterview;
  turn: SubmittedTurn;
  activities?: ActivityRecorder;
  resolve: () => void;
};

const MAX_FOLLOW_UPS_PER_QUESTION = 1;
const MAX_COACH_QUEUE = 4;
const REVIEW_COACH_WAIT_MS = OPERATION_DEADLINES.observe;

function activityErrorCode(error: unknown) {
  return error instanceof AgentAdapterError ? error.code : 'provider_unavailable';
}

function runActivity<T>(
  activities: ActivityRecorder | undefined,
  name: ActivityName,
  operation: () => T | Promise<T>,
  options?: ActivityRunOptions<T>,
) {
  const category = name === 'public-discovery'
    || name === 'public-reader'
    || name === 'read-packet'
    || name === 'web-search'
    ? 'tool'
    : 'skill';
  return activities
    ? activities.run(category, name, operation, {
      ...options,
      errorCode: activityErrorCode,
    })
    : operation();
}

function instrumentAdapters(adapters: AgentAdapters, activities?: ActivityRecorder): AgentAdapters {
  if (!activities || adapters.researchWithTools) return adapters;
  return {
    ...adapters,
    reader: {
      read: (input) => activities.run('tool', 'public-reader', () => adapters.reader.read(input), {
        resultMeta: (pages) => Array.isArray(pages) ? { pageCount: pages.length } : null,
        errorCode: activityErrorCode,
      }),
    },
    ...(adapters.discovery ? {
      discovery: {
        discover: (input) => activities.run('tool', 'public-discovery', () =>
          adapters.discovery!.discover(input), {
          meta: { domainCount: input.approvedDomains.length },
          errorCode: activityErrorCode,
        }),
      },
    } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function immutable<T>(value: T): T {
  const copy = structuredClone(value);
  const freeze = (item: unknown) => {
    if (item && typeof item === 'object' && !Object.isFrozen(item)) {
      Object.freeze(item);
      Object.values(item).forEach(freeze);
    }
  };
  freeze(copy);
  return copy;
}

function timeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => reject(new AgentAdapterError('deadline', `${label} timed out.`, true)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer!));
}

function issueError(issue: AgentIssue): AgentAdapterError {
  return new AgentAdapterError(issue.code, issue.message, issue.retryable);
}

function unwrap<T>(outcome: AgentOutcome<T>): T {
  if (!outcome.ok) throw issueError(outcome.error);
  return outcome.value;
}

function coachErrorDiagnostic(error: unknown): Pick<CoachOperationDiagnostic, 'errorCode' | 'reason'> {
  if (!(error instanceof AgentAdapterError)) {
    return { errorCode: 'provider_unavailable', reason: 'unexpected_error' };
  }
  if (error.code === 'invalid_output') {
    const message = error.message.toLowerCase();
    const reason = message.includes('malformed json')
      ? 'malformed_json'
      : message.includes('size limit')
        ? 'output_too_large'
        : message.includes('anchor')
          ? 'anchor_validation'
          : message.includes('quote')
            ? 'quote_validation'
            : message.includes('observation')
              ? 'observation_validation'
              : 'output_rejected';
    return { errorCode: error.code, reason };
  }
  const reasons: Record<AgentErrorCode, string> = {
    invalid_input: 'input_rejected',
    invalid_output: 'output_rejected',
    invalid_bundle: 'bundle_invalid',
    source_unavailable: 'source_unavailable',
    credential_required: 'credentials_required',
    rate_limited: 'rate_limited',
    provider_unavailable: 'provider_unavailable',
    deadline: 'operation_timeout',
  };
  return { errorCode: error.code, reason: reasons[error.code] };
}

function initialEvidenceRevision(request: PrepareRequest) {
  return `sha256:${createHash('sha256').update(JSON.stringify({
    interviewId: request.interviewId,
    publicContext: request.publicContext,
    brief: request.brief,
    privateExcerpts: request.privateExcerpts,
  })).digest('hex')}`;
}

function localRoleBrief(request: PrepareRequest): ResearchResult {
  const sources = request.privateExcerpts.map((excerpt) => ({
    id: excerpt.id,
    kind: 'candidate_material' as const,
    title: excerpt.label,
    locator: excerpt.locator,
    text: excerpt.text,
    contentHash: `sha256:${createHash('sha256').update(excerpt.text).digest('hex')}`,
  }));
  const suppliedClaims = sources.map((source, index) => ({
    id: `candidate-claim-${index + 1}`,
    text: `Candidate-provided material: ${source.title}`,
    sourceId: source.id,
    quote: source.text.slice(0, Math.min(source.text.length, 800)),
  }));
  const brief: RoleBrief = {
    roleScope: request.publicContext.role,
    seniority: 'Not specified.',
    competencies: suppliedClaims.map((claim, index) => ({
      id: `candidate-competency-${index + 1}`,
      name: `${request.publicContext.role} experience`,
      claimIds: [claim.id],
    })),
    employerClaims: [],
    suppliedClaims,
    generalSuggestions: [{
      id: 'general-answer-structure',
      text: 'Use a specific example, explain your decisions, and describe the result.',
      label: 'general',
    }],
    gaps: ['No public domains were approved for research.'],
    sourceStatus: suppliedClaims.length ? 'grounded' : 'general_only',
  };
  const evidence = {
    revision: initialEvidenceRevision(request),
    sources,
  };
  return { brief, evidence, sourceStatus: brief.sourceStatus };
}

function turnKey(turn: SubmittedTurn, operation: TurnResultKey['operation']) {
  return `${turn.interviewId}\0${turn.turnId}\0${turn.committedAnswer.version}\0${operation}`;
}

function isSameTurnQuestion(first: PracticeQuestion, second: SubmittedTurn['question'], rubric: SubmittedTurn['rubric']) {
  return first.id === second.id
    && first.text === second.text
    && JSON.stringify(first.anchors) === JSON.stringify(rubric);
}

function normalizedQuestionText(text: string) {
  return text.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

function validateQuestionSequence(questions: readonly PracticeQuestion[]) {
  const ids = new Set<string>();
  const text = new Set<string>();
  for (const question of questions) {
    const normalized = normalizedQuestionText(question.text);
    if (ids.has(question.id) || text.has(normalized)) return false;
    ids.add(question.id);
    text.add(normalized);
  }
  return true;
}

export class AgentRuntime {
  private readonly active = new Map<string, ActiveInterview>();
  private readonly coachQueue: CoachTask[] = [];
  private coachInFlight = false;
  private readonly adapterSource: AgentAdapterSource;

  constructor(
    private readonly assets: AgentAssetStore,
    adapterSource: AgentAdapterSource,
    private readonly backend: 'fixture' | 'foundry',
  ) {
    this.adapterSource = adapterSource;
  }

  async status(): Promise<AgentStatusReply> {
    return { ...await this.assets.status(), backend: this.backend };
  }

  async restoreDefaults(): Promise<AgentStatusReply> {
    return { ...await this.assets.restoreDefaults(), backend: this.backend };
  }

  async prepare(request: PrepareRequest, activities?: ActivityRecorder): Promise<PrepareReply> {
    if (this.active.has(request.interviewId)) throw new Error('Interview is already active.');
    const resolved = typeof this.adapterSource === 'function'
      ? this.adapterSource(request, activities)
      : { adapters: this.adapterSource, backend: this.backend };
    if (request.restore) {
      return this.restore(request, resolved, activities);
    }
    const bundle = await this.assets.pin(await this.assets.loadCurrent());
    const agent = createAgent(resolved.adapters, bundle);
    const scopedAgent = activities
      ? createAgent(instrumentAdapters(resolved.adapters, activities), bundle)
      : agent;
    const initialRevision = initialEvidenceRevision(request);
    let research: ResearchResult;
    let warnings: AgentIssue[] = [];
    if (request.approvedDomains.length > 0 || Boolean(resolved.adapters.researchWithTools)) {
      const outcome = await runActivity(activities, 'interviewer/research', async () => {
        const result = await timeout(scopedAgent.interviewer.research({
          publicContext: request.publicContext,
          approvedDomains: request.approvedDomains,
          evidenceRevision: initialRevision,
          interviewType: request.interviewType,
          questionCount: request.questionCount,
          publicLinks: request.publicLinks,
          privateExcerpts: request.privateExcerpts,
          interviewId: request.interviewId,
          requestId: `${request.interviewId}:research:${randomUUID()}`,
        }), OPERATION_DEADLINES.research, 'Research');
        if (!result.ok) throw issueError(result.error);
        return result;
      }, { meta: { domainCount: request.approvedDomains.length } });
      research = outcome.value;
      warnings = [...outcome.warnings];
    } else {
      research = localRoleBrief(request);
    }
    const prepared = await runActivity(activities, 'interviewer/prepare', async () =>
      unwrap(await timeout(scopedAgent.interviewer.prepare({
        interviewId: request.interviewId,
        requestId: `${request.interviewId}:prepare:${randomUUID()}`,
        evidenceRevision: research.evidence.revision,
        role: request.publicContext.role,
        interviewType: request.interviewType || null,
        level: null,
        questionCount: 1,
        brief: research.brief,
        previousQuestions: [],
      }), OPERATION_DEADLINES.prepare, 'Preparation')));
    if (!validateQuestionSequence(prepared.questions) || prepared.questions.length !== 1) {
      throw new AgentAdapterError('invalid_output', 'Question preparation returned an invalid initial plan.');
    }

    const session: ActiveInterview = {
      agent,
      adapters: resolved.adapters,
      bundle,
      plan: prepared,
      request,
      roleBrief: research.brief,
      rubricVersion: prepared.rubricVersion,
      questions: [...prepared.questions],
      baseQuestions: [...prepared.questions],
      evidenceRevision: research.evidence.revision,
      sourceCount: research.evidence.sources.length,
      sourceStatus: research.sourceStatus,
      warnings,
      nextQuestionIndex: 0,
      followUpsByQuestion: new Map(),
      followUpParent: new Map(),
      turnIds: new Set(),
      answerVersions: new Set(),
      observations: new Map(),
      pendingCoach: new Map(),
      coachDiagnostics: new Map(),
      latestProbeKey: null,
      probeReplies: new Map(),
      probeFingerprints: new Map(),
      acceptedTurns: new Map(),
      prefetchInFlight: null,
      bufferedBase: null,
      prefetchToken: 0,
      prefetchSequence: -1,
      lastPrefetchResult: null,
      prefetchResults: new Map(),
      backend: resolved.backend,
      closed: false,
    };
    this.active.set(request.interviewId, session);
    return {
      interviewId: request.interviewId,
      bundleRevision: bundle.revision,
      evidenceRevision: research.evidence.revision,
      rubricVersion: prepared.rubricVersion,
      questions: prepared.questions,
      sourceCount: research.evidence.sources.length,
      sourceStatus: research.sourceStatus,
      warnings,
      backend: resolved.backend,
      roleBrief: research.brief,
      ...(activities ? { activities: activities.snapshot() } : {}),
    };
  }

  private async restore(
    request: PrepareRequest,
    resolved: AgentAdapterResolution,
    activities?: ActivityRecorder,
  ): Promise<PrepareReply> {
    const restore = request.restore!;
    const bundle = await this.assets.loadPinned(restore.bundleRevision);
    const agent = createAgent(resolved.adapters, bundle);
    const questions = restore.questions.map((question) => structuredClone(question));
    if (!questions.length
      || questions.length > 200
      || !validateQuestionSequence(questions)
      || restore.nextQuestionIndex < 0
      || restore.nextQuestionIndex > questions.length
      || restore.answeredTurns.length !== restore.nextQuestionIndex) {
      throw new Error('The restored interview is inconsistent.');
    }
    const turnIds = new Set<string>();
    const answerVersions = new Set<string>();
    for (let index = 0; index < restore.answeredTurns.length; index += 1) {
      const turn = restore.answeredTurns[index];
      const question = questions[index];
      if (turn.interviewId !== request.interviewId
        || turn.bundleRevision !== bundle.revision
        || turn.evidenceRevision !== restore.evidenceRevision
        || turn.rubricVersion !== restore.rubricVersion
        || !isSameTurnQuestion(question, turn.question, turn.rubric)
        || turnIds.has(turn.turnId)
        || answerVersions.has(turn.committedAnswer.version)
        || !turn.committedAnswer.text.trim()) {
        throw new Error('The restored interview answers do not match the question sequence.');
      }
      turnIds.add(turn.turnId);
      answerVersions.add(turn.committedAnswer.version);
    }
    const followUpsByQuestion = new Map<string, number>();
    const followUpParent = new Map<string, string>();
    const baseQuestions: PracticeQuestion[] = [];
    let lastBase: PracticeQuestion | null = null;
    for (const question of questions) {
      if (question.id.startsWith('followup-') && lastBase) {
        followUpParent.set(question.id, lastBase.id);
        followUpsByQuestion.set(lastBase.id, (followUpsByQuestion.get(lastBase.id) ?? 0) + 1);
      } else {
        baseQuestions.push(question);
        lastBase = question;
      }
    }
    const plan: QuestionPlan = {
      questions,
      rubricVersion: restore.rubricVersion,
      evidenceRevision: restore.evidenceRevision,
      bundleRevision: bundle.revision,
    };
    const session: ActiveInterview = {
      agent,
      adapters: resolved.adapters,
      bundle,
      plan,
      request,
      roleBrief: restore.roleBrief,
      rubricVersion: restore.rubricVersion,
      questions,
      baseQuestions,
      evidenceRevision: restore.evidenceRevision,
      sourceCount: restore.sourceCount,
      sourceStatus: restore.sourceStatus,
      warnings: [...restore.warnings],
      nextQuestionIndex: restore.nextQuestionIndex,
      followUpsByQuestion,
      followUpParent,
      turnIds,
      answerVersions,
      observations: new Map(),
      pendingCoach: new Map(),
      coachDiagnostics: new Map(),
      latestProbeKey: null,
      probeReplies: new Map(),
      probeFingerprints: new Map(),
      acceptedTurns: new Map(
        restore.answeredTurns.map((turn) => [turn.turnId, immutable(turn)]),
      ),
      prefetchInFlight: null,
      bufferedBase: baseQuestions.length > 1
        ? baseQuestions.find((question) =>
          questions.indexOf(question) > restore.nextQuestionIndex
          && questions.indexOf(question) === questions.length - 1)
          ?? null
        : null,
      prefetchToken: 0,
      prefetchSequence: -1,
      lastPrefetchResult: null,
      prefetchResults: new Map(),
      backend: resolved.backend,
      closed: false,
    };
    this.active.set(request.interviewId, session);
    for (const turn of restore.answeredTurns) this.enqueueCoach(session, immutable(turn));
    return {
      interviewId: request.interviewId,
      bundleRevision: bundle.revision,
      evidenceRevision: restore.evidenceRevision,
      rubricVersion: restore.rubricVersion,
      questions,
      sourceCount: restore.sourceCount,
      sourceStatus: restore.sourceStatus,
      warnings: [...restore.warnings],
      backend: resolved.backend,
      roleBrief: restore.roleBrief,
      ...(activities ? { activities: activities.snapshot() } : {}),
    };
  }

  async submitTurn(input: SubmittedTurn, activities?: ActivityRecorder): Promise<ProbeReply> {
    const session = this.active.get(input.interviewId);
    if (!session || session.closed
      || input.bundleRevision !== session.bundle.revision
      || input.evidenceRevision !== session.evidenceRevision
      || input.rubricVersion !== session.rubricVersion) {
      throw new Error('Submitted answer is stale.');
    }
    const cacheKey = turnKey(input, 'proposeProbe');
    const fingerprint = JSON.stringify(input);
    const previousFingerprint = session.probeFingerprints.get(cacheKey);
    if (previousFingerprint !== undefined) {
      if (previousFingerprint !== fingerprint) throw new Error('Submitted answer conflicts with a saved attempt.');
      return session.probeReplies.get(cacheKey)!;
    }
    const question = session.questions[session.nextQuestionIndex];
    if (!question || !isSameTurnQuestion(question, input.question, input.rubric)
      || !input.committedAnswer.text.trim()
      || input.committedAnswer.text.length > 12_000
      || session.turnIds.has(input.turnId)
      || session.answerVersions.has(input.committedAnswer.version)) {
      throw new Error('Submitted answer is invalid or duplicated.');
    }
    session.probeFingerprints.set(cacheKey, fingerprint);
    const result = this.performSubmitTurn(session, input, question, activities).then((reply) =>
      activities ? { ...reply, activities: activities.snapshot() } : reply);
    session.probeReplies.set(cacheKey, result);
    return result;
  }

  private async performSubmitTurn(
    session: ActiveInterview,
    input: SubmittedTurn,
    question: PracticeQuestion,
    activities?: ActivityRecorder,
  ): Promise<ProbeReply> {
    const turn = immutable(input);
    session.turnIds.add(turn.turnId);
    session.answerVersions.add(turn.committedAnswer.version);
    session.acceptedTurns.set(turn.turnId, turn);
    session.nextQuestionIndex += 1;
    if (session.bufferedBase?.id === question.id) session.bufferedBase = null;
    const parentQuestionId = session.followUpParent.get(question.id) ?? question.id;
    const isFollowUp = session.followUpParent.has(question.id);
    const followUpCount = session.followUpsByQuestion.get(parentQuestionId) ?? 0;
    const allowedAnchorIds = !isFollowUp && followUpCount < MAX_FOLLOW_UPS_PER_QUESTION
      ? question.anchors.map(({ id }) => id)
      : [];
    const keyText = turnKey(turn, 'proposeProbe');
    session.latestProbeKey = keyText;
    this.enqueueCoach(session, turn, activities);

    let result: { followUp: { anchorId: string; text: string } | null };
    try {
      result = await runActivity(activities, 'interviewer/probe', async () =>
        unwrap(await timeout(
          session.agent.interviewer.proposeProbe(turn, allowedAnchorIds),
          PRESENTATION_PROBE_DEADLINE_MS,
          'Interviewer follow-up',
        )));
    } catch (error) {
      const stale = this.active.get(turn.interviewId) !== session || session.latestProbeKey !== keyText;
      return {
        key: {
          interviewId: turn.interviewId,
          turnId: turn.turnId,
          answerVersion: turn.committedAnswer.version,
          operation: 'proposeProbe',
        },
        bundleRevision: session.bundle.revision,
        status: stale ? 'stale' : error instanceof AgentAdapterError && error.code === 'deadline' ? 'deadline' : 'failed',
        followUp: null,
      };
    }

    const stale = this.active.get(turn.interviewId) !== session || session.latestProbeKey !== keyText;
    if (stale) {
      return {
        key: {
          interviewId: turn.interviewId,
          turnId: turn.turnId,
          answerVersion: turn.committedAnswer.version,
          operation: 'proposeProbe',
        },
        bundleRevision: session.bundle.revision,
        status: 'stale',
        followUp: null,
      };
    }
    const followUp = result.followUp;
    if (followUp) {
      if (!allowedAnchorIds.includes(followUp.anchorId)) {
        return {
          key: {
            interviewId: turn.interviewId,
            turnId: turn.turnId,
            answerVersion: turn.committedAnswer.version,
            operation: 'proposeProbe',
          },
          bundleRevision: session.bundle.revision,
          status: 'failed',
          followUp: null,
        };
      }
      const anchor = question.anchors.find(({ id }) => id === followUp.anchorId)!;
      const followUpQuestion: PracticeQuestion = {
        ...question,
        id: `followup-${turn.turnId}`,
        text: followUp.text,
        claimIds: [],
        generic: true,
        followUpIntent: null,
        anchors: [anchor],
      };
      if (session.questions.some((existing) =>
        existing.id === followUpQuestion.id
        || normalizedQuestionText(existing.text) === normalizedQuestionText(followUpQuestion.text))) {
        return {
          key: {
            interviewId: turn.interviewId,
            turnId: turn.turnId,
            answerVersion: turn.committedAnswer.version,
            operation: 'proposeProbe',
          },
          bundleRevision: session.bundle.revision,
          status: 'failed',
          followUp: null,
        };
      }
      session.questions.splice(session.nextQuestionIndex, 0, followUpQuestion);
      session.followUpParent.set(followUpQuestion.id, parentQuestionId);
      session.followUpsByQuestion.set(parentQuestionId, followUpCount + 1);
    }
    return {
      key: {
        interviewId: turn.interviewId,
        turnId: turn.turnId,
        answerVersion: turn.committedAnswer.version,
        operation: 'proposeProbe',
      },
      bundleRevision: session.bundle.revision,
      status: 'completed',
      followUp,
    };
  }

  async prefetch(request: PrefetchRequest, activities?: ActivityRecorder): Promise<PrefetchReply> {
    const session = this.active.get(request.interviewId);
    const bind = (result: Pick<PrefetchReply, 'status' | 'question'> | PrefetchReply): PrefetchReply => ({
      ...request,
      ...result,
      ...(activities ? { activities: activities.snapshot() } : {}),
    });
    if (!session
      || session.closed
      || request.bundleRevision !== session.bundle.revision
      || request.evidenceRevision !== session.evidenceRevision
      || request.rubricVersion !== session.rubricVersion) {
      return bind({ status: 'stale', question: null });
    }
    const resultKey = `${request.afterQuestionId}\0${request.sequence}`;
    const saved = session.prefetchResults.get(resultKey);
    if (saved) return saved;
    if (session.lastPrefetchResult
      && session.lastPrefetchResult.afterQuestionId === request.afterQuestionId
      && session.lastPrefetchResult.sequence === request.sequence) {
      return bind({
        status: session.lastPrefetchResult.status,
        question: session.lastPrefetchResult.question,
      });
    }
    const latestBase = session.baseQuestions.at(-1);
    const afterIsCurrentOrLatest = latestBase?.id === request.afterQuestionId
      || session.bufferedBase?.id === request.afterQuestionId
      || (session.bufferedBase
        && session.baseQuestions.at(-2)?.id === request.afterQuestionId);
    if (!afterIsCurrentOrLatest) {
      return bind({ status: 'stale', question: null });
    }
    if (session.bufferedBase?.id === request.afterQuestionId) session.bufferedBase = null;
    if (session.bufferedBase?.id) {
      if (request.sequence <= session.prefetchSequence) return bind({ status: 'stale', question: null });
      session.prefetchSequence = request.sequence;
      const reply = bind({ status: 'completed', question: session.bufferedBase });
      session.lastPrefetchResult = reply;
      session.prefetchResults.set(resultKey, reply);
      return reply;
    }
    if (session.prefetchInFlight) {
      if (session.prefetchInFlight.afterQuestionId !== request.afterQuestionId) {
        return bind({ status: 'stale', question: null });
      }
      if (request.sequence < session.prefetchInFlight.sequence) {
        return bind({ status: 'stale', question: null });
      }
      session.prefetchSequence = Math.max(session.prefetchSequence, request.sequence);
      const reply = bind(await session.prefetchInFlight.result);
      if (reply.status !== 'stale') session.prefetchResults.set(resultKey, reply);
      return reply;
    }
    if (request.sequence <= session.prefetchSequence) return bind({ status: 'stale', question: null });
    session.prefetchSequence = request.sequence;
    const token = ++session.prefetchToken;
    const generation = this.generatePrefetchedQuestion(session, request, token, activities);
    const inFlight = {
      token,
      afterQuestionId: request.afterQuestionId,
      sequence: request.sequence,
      result: generation,
    };
    session.prefetchInFlight = inFlight;
    const result = await generation;
    if (session.prefetchInFlight === inFlight) session.prefetchInFlight = null;
    const reply = bind(result);
    if (result.status !== 'stale' && this.active.get(request.interviewId) === session) {
      session.lastPrefetchResult = reply;
      session.prefetchResults.set(resultKey, reply);
    }
    return reply;
  }

  cancelPrefetch(request: CancelPrefetchRequest): CancelPrefetchReply {
    const session = this.active.get(request.interviewId);
    if (session
      && !session.closed
      && request.bundleRevision === session.bundle.revision
      && request.evidenceRevision === session.evidenceRevision
      && request.rubricVersion === session.rubricVersion) {
      session.prefetchToken += 1;
      session.prefetchInFlight = null;
      session.prefetchSequence = Math.max(session.prefetchSequence, request.sequence);
      session.lastPrefetchResult = null;
      session.prefetchResults.clear();
    }
    return { interviewId: request.interviewId, sequence: request.sequence, cancelled: true };
  }

  validateCoverageTurn(input: SubmittedTurn) {
    const session = this.active.get(input.interviewId);
    const accepted = session?.acceptedTurns.get(input.turnId);
    if (!session || session.closed || !accepted
      || JSON.stringify(accepted) !== JSON.stringify(input)
      || input.bundleRevision !== session.bundle.revision
      || input.evidenceRevision !== session.evidenceRevision
      || input.rubricVersion !== session.rubricVersion) {
      throw new Error('Coverage request is stale or does not match a committed turn.');
    }
    return { turn: immutable(accepted), anchors: immutable(input.rubric) };
  }

  coachCoverage(input: SubmittedTurn): Promise<string[] | null> {
    const session = this.active.get(input.interviewId);
    const accepted = session?.acceptedTurns.get(input.turnId);
    if (!session || !accepted || JSON.stringify(accepted) !== JSON.stringify(input)) {
      return Promise.resolve(null);
    }
    const pending = session.pendingCoach.get(input.turnId);
    return (async () => {
      if (pending) await pending;
      const observations = session.observations.get(input.turnId);
      if (!observations) return null;
      return observations
        .filter(({ rating }) => rating === 'covered')
        .map(({ anchorId }) => anchorId);
    })();
  }

  async askCoach(input: CoachAskRequest, activities?: ActivityRecorder): Promise<CoachAskReply> {
    const session = this.active.get(input.interviewId);
    if (!session || session.closed
      || input.bundleRevision !== session.bundle.revision
      || input.evidenceRevision !== session.evidenceRevision
      || input.rubricVersion !== session.rubricVersion) {
      throw new Error('Coach message is stale.');
    }
    const question = session.questions.find(({ id, text, anchors }) =>
      id === input.question.id
      && text === input.question.text
      && JSON.stringify(anchors) === JSON.stringify(input.rubric));
    if (!question) throw new Error('Coach message does not match the current question and guide.');
    const request: ResponsesRequest = {
      operation: 'review',
      roleId: 'coach',
      roleVersion: session.bundle.roles.coach.roleVersion,
      skillId: 'review',
      skillVersion: session.bundle.skills.review.skillVersion,
      promptVersion: session.bundle.promptVersions.review,
      schemaVersion: 'coach-aside-v1',
      bundleVersion: session.bundle.bundleVersion,
      bundleRevision: session.bundle.revision,
      correlation: {
        operation: 'review',
        interviewId: input.interviewId,
        requestId: input.requestId,
        bundleRevision: session.bundle.revision,
        evidenceRevision: session.evidenceRevision,
      },
      instructions: `${session.bundle.roles.coach.instructions}\n\n${session.bundle.skills.review.instructions}\n\nThis is a private coaching question. Answer the explicit message in plain text. Use only the supplied question and frozen guide. Do not score an answer, invent evidence, or include the interview draft.`,
      input: JSON.stringify({
        message: input.message,
        question: { id: question.id, text: question.text },
        guide: question.anchors.map(({ id, label, coveredWhen }) => ({
          id,
          label,
          criterion: coveredWhen,
        })),
      }),
      text: {
        format: {
          type: 'json_schema',
          name: 'coach_aside',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              text: { type: 'string', minLength: 1, maxLength: 4000 },
            },
            required: ['text'],
            additionalProperties: false,
          },
        },
      },
      maxOutputTokens: 500,
      store: false,
    };
    const text = await runActivity(activities, 'coach/ask-coach', async () => {
      const reply = await session.adapters.responses.create(request);
      let output: unknown;
      try {
        output = JSON.parse(reply.outputText);
      } catch {
        throw new AgentAdapterError('invalid_output', 'Coach reply is not valid JSON.');
      }
      if (!isRecord(output) || Object.keys(output).length !== 1
        || typeof output.text !== 'string'
        || !output.text.trim()
        || output.text.length > 4_000) {
        throw new AgentAdapterError('invalid_output', 'Coach reply is malformed.');
      }
      return output.text;
    });
    if (this.active.get(input.interviewId) !== session || session.closed) {
      throw new Error('Coach message is stale.');
    }
    return {
      key: {
        interviewId: input.interviewId,
        requestId: input.requestId,
        questionId: input.question.id,
      },
      bundleRevision: input.bundleRevision,
      evidenceRevision: input.evidenceRevision,
      rubricVersion: input.rubricVersion,
      text,
      ...(activities ? { activities: activities.snapshot() } : {}),
    };
  }

  private async generatePrefetchedQuestion(
    session: ActiveInterview,
    request: PrefetchRequest,
    token: number,
    activities?: ActivityRecorder,
  ): Promise<{ status: 'completed' | 'failed' | 'stale'; question: PracticeQuestion | null }> {
    try {
      const prepared = await runActivity(activities, 'interviewer/prepare', async () => unwrap(await timeout(session.agent.interviewer.prepare({
        interviewId: session.request.interviewId,
        requestId: `${session.request.interviewId}:prefetch:${request.sequence}:${randomUUID()}`,
        evidenceRevision: session.evidenceRevision,
        role: session.request.publicContext.role,
        interviewType: session.request.interviewType || null,
        level: null,
        questionCount: 1,
        brief: session.roleBrief,
        previousQuestions: session.baseQuestions.map(({ id, text }) => ({ id, text })),
      }), OPERATION_DEADLINES.prepare, 'Question prefetch')));
      if (this.active.get(request.interviewId) !== session
        || session.closed
        || session.prefetchToken !== token) {
        return { status: 'stale', question: null };
      }
      const question = prepared.questions[0];
      const duplicate = !question
        || prepared.questions.length !== 1
        || session.questions.some((existing) =>
          existing.id === question.id || normalizedQuestionText(existing.text) === normalizedQuestionText(question.text));
      if (duplicate) return { status: 'failed', question: null };
      const nextBase = immutable(question);
      session.questions.push(nextBase);
      session.baseQuestions.push(nextBase);
      session.bufferedBase = nextBase;
      return { status: 'completed', question: nextBase };
    } catch {
      if (this.active.get(request.interviewId) !== session
        || session.closed
        || session.prefetchToken !== token) {
        return { status: 'stale', question: null };
      }
      return { status: 'failed', question: null };
    }
  }

  async review(request: ReviewRequest, activities?: ActivityRecorder): Promise<ReviewReply | null> {
    const session = this.active.get(request.interviewId);
    if (!session || session.closed
      || request.bundleRevision !== session.bundle.revision
      || request.evidenceRevision !== session.evidenceRevision
      || request.rubricVersion !== session.rubricVersion) {
      throw new Error('Review request is stale.');
    }
    const pending = [...session.pendingCoach.values()];
    if (pending.length) {
      await Promise.race([
        Promise.all(pending),
        new Promise((resolve) => setTimeout(resolve, REVIEW_COACH_WAIT_MS)),
      ]);
    }
    if (this.active.get(request.interviewId) !== session) throw new Error('Interview is closed.');
    const observations = [...session.observations.values()].flat();
    if (!observations.length) return null;
    const review = await runActivity(activities, 'coach/review', async () =>
      unwrap(await timeout(session.agent.coach.review({
        interviewId: request.interviewId,
        requestId: `${request.interviewId}:review:${randomUUID()}`,
        bundleRevision: session.bundle.revision,
        evidenceRevision: session.evidenceRevision,
        rubricVersion: session.rubricVersion,
        observations,
      }), OPERATION_DEADLINES.review, 'Coach review')));
    return {
      interviewId: request.interviewId,
      bundleRevision: session.bundle.revision,
      evidenceRevision: session.evidenceRevision,
      rubricVersion: session.rubricVersion,
      review,
      observations,
      ...(activities ? { activities: activities.snapshot() } : {}),
    };
  }

  coachDiagnosticsForMain(interviewId: string) {
    const session = this.active.get(interviewId);
    return session ? [...session.coachDiagnostics.values()].map((diagnostic) => ({ ...diagnostic })) : [];
  }

  closeInterview(interviewId: string) {
    const session = this.active.get(interviewId);
    if (!session) return;
    session.closed = true;
    session.prefetchToken += 1;
    session.prefetchInFlight = null;
    session.bufferedBase = null;
    this.active.delete(interviewId);
    for (let index = this.coachQueue.length - 1; index >= 0; index -= 1) {
      const task = this.coachQueue[index];
      if (task.session === session) {
        this.coachQueue.splice(index, 1);
        session.pendingCoach.delete(task.turn.turnId);
        task.resolve();
      }
    }
  }

  private enqueueCoach(session: ActiveInterview, turn: SubmittedTurn, activities?: ActivityRecorder) {
    let resolve!: () => void;
    const pending = new Promise<void>((complete) => { resolve = complete; });
    session.pendingCoach.set(turn.turnId, pending);
    const queuedAt = Date.now();
    session.coachDiagnostics.set(turn.turnId, {
      turnId: turn.turnId,
      status: 'queued',
      queuedAt,
      startedAt: null,
      finishedAt: null,
      queueWaitMs: null,
      durationMs: null,
      observationCount: 0,
      errorCode: null,
      reason: null,
    });
    if (this.coachQueue.length + Number(this.coachInFlight) >= MAX_COACH_QUEUE) {
      session.pendingCoach.delete(turn.turnId);
      session.coachDiagnostics.set(turn.turnId, {
        ...session.coachDiagnostics.get(turn.turnId)!,
        status: 'failed',
        finishedAt: Date.now(),
        errorCode: 'provider_unavailable',
        reason: 'coach_queue_full',
      });
      resolve();
      return;
    }
    this.coachQueue.push({ session, turn, activities, resolve });
    void this.drainCoachQueue();
  }

  private async drainCoachQueue() {
    if (this.coachInFlight) return;
    const task = this.coachQueue.shift();
    if (!task) return;
    this.coachInFlight = true;
    const startedAt = Date.now();
    const queuedDiagnostic = task.session.coachDiagnostics.get(task.turn.turnId);
    if (queuedDiagnostic) {
      task.session.coachDiagnostics.set(task.turn.turnId, {
        ...queuedDiagnostic,
        status: 'running',
        startedAt,
        queueWaitMs: startedAt - queuedDiagnostic.queuedAt,
      });
    }
    try {
      const observations = await runActivity(task.activities, 'coach/observe', async () =>
        unwrap(await timeout(
          task.session.agent.coach.observe(task.turn),
          OPERATION_DEADLINES.observe,
          'Coach observation',
        )));
      if (!task.session.closed
        && this.active.get(task.turn.interviewId) === task.session
        && task.session.bundle.revision === turnKeyRevision(task.turn)) {
        task.session.observations.set(task.turn.turnId, observations.observations);
      }
      const current = task.session.coachDiagnostics.get(task.turn.turnId);
      if (current) {
        const finishedAt = Date.now();
        task.session.coachDiagnostics.set(task.turn.turnId, {
          ...current,
          status: 'completed',
          finishedAt,
          durationMs: finishedAt - startedAt,
          observationCount: observations.observations.length,
        });
      }
    } catch (error) {
      const current = task.session.coachDiagnostics.get(task.turn.turnId);
      if (current) {
        const finishedAt = Date.now();
        task.session.coachDiagnostics.set(task.turn.turnId, {
          ...current,
          status: 'failed',
          finishedAt,
          durationMs: finishedAt - startedAt,
          ...coachErrorDiagnostic(error),
        });
      }
      // Coach failures stay internal and never block the interviewer or the next turn.
    } finally {
      task.session.pendingCoach.delete(task.turn.turnId);
      task.resolve();
      this.coachInFlight = false;
      void this.drainCoachQueue();
    }
  }
}

function turnKeyRevision(turn: SubmittedTurn) {
  return turn.bundleRevision;
}
