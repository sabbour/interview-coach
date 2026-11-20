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
  type RoleBrief,
  type SubmittedTurn,
} from '@agent-core';
import { QUESTIONS } from '../src/data';
import { AgentAssetStore, OPERATION_DEADLINES, type AgentProfileStatus } from './agent-assets';
import type { ProviderSettings } from './contracts';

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
export type AgentAdapterSource = AgentAdapters | ((request: PrepareRequest) => AgentAdapterResolution);

export const PRESENTATION_PROBE_DEADLINE_MS = 2_400;

type ActiveInterview = {
  agent: InterviewAgent;
  bundle: AgentBundle;
  plan: QuestionPlan;
  questions: PracticeQuestion[];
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
  closed: boolean;
};

type CoachTask = {
  session: ActiveInterview;
  turn: SubmittedTurn;
  resolve: () => void;
};

const MAX_FOLLOW_UPS_PER_QUESTION = 1;
const MAX_COACH_QUEUE = 4;
const REVIEW_COACH_WAIT_MS = OPERATION_DEADLINES.observe;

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

  async prepare(request: PrepareRequest): Promise<PrepareReply> {
    if (this.active.has(request.interviewId)) throw new Error('Interview is already active.');
    const bundle = await this.assets.pin(await this.assets.loadCurrent());
    const resolved = typeof this.adapterSource === 'function'
      ? this.adapterSource(request)
      : { adapters: this.adapterSource, backend: this.backend };
    const agent = createAgent(resolved.adapters, bundle);
    const initialRevision = initialEvidenceRevision(request);
    let research: ResearchResult;
    let warnings: AgentIssue[] = [];
    if (request.approvedDomains.length > 0) {
      const outcome = await timeout(agent.interviewer.research({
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
      if (!outcome.ok) throw issueError(outcome.error);
      research = outcome.value;
      warnings = [...outcome.warnings];
    } else {
      research = localRoleBrief(request);
    }
    const prepared = unwrap(await timeout(agent.interviewer.prepare({
      interviewId: request.interviewId,
      requestId: `${request.interviewId}:prepare:${randomUUID()}`,
      evidenceRevision: research.evidence.revision,
      role: request.publicContext.role,
      interviewType: request.interviewType || null,
      level: null,
      questionCount: request.questionCount,
      brief: research.brief,
    }), OPERATION_DEADLINES.prepare, 'Preparation'));

    const session: ActiveInterview = {
      agent,
      bundle,
      plan: prepared,
      questions: [...prepared.questions],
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
    };
  }

  async submitTurn(input: SubmittedTurn): Promise<ProbeReply> {
    const session = this.active.get(input.interviewId);
    if (!session || session.closed
      || input.bundleRevision !== session.bundle.revision
      || input.evidenceRevision !== session.evidenceRevision
      || input.rubricVersion !== session.plan.rubricVersion) {
      throw new Error('Submitted answer is stale.');
    }
    const question = session.questions[session.nextQuestionIndex];
    if (!question || !isSameTurnQuestion(question, input.question, input.rubric)
      || !input.committedAnswer.text.trim()
      || input.committedAnswer.text.length > 12_000
      || session.turnIds.has(input.turnId)
      || session.answerVersions.has(input.committedAnswer.version)) {
      throw new Error('Submitted answer is invalid or duplicated.');
    }

    const turn = immutable(input);
    session.turnIds.add(turn.turnId);
    session.answerVersions.add(turn.committedAnswer.version);
    session.nextQuestionIndex += 1;
    const parentQuestionId = session.followUpParent.get(question.id) ?? question.id;
    const isFollowUp = session.followUpParent.has(question.id);
    const followUpCount = session.followUpsByQuestion.get(parentQuestionId) ?? 0;
    const allowedAnchorIds = !isFollowUp && followUpCount < MAX_FOLLOW_UPS_PER_QUESTION
      ? question.anchors.map(({ id }) => id)
      : [];
    const keyText = turnKey(turn, 'proposeProbe');
    session.latestProbeKey = keyText;
    this.enqueueCoach(session, turn);

    let outcome: AgentOutcome<{ followUp: { anchorId: string; text: string } | null }>;
    try {
      outcome = await timeout(
        session.agent.interviewer.proposeProbe(turn, allowedAnchorIds),
        PRESENTATION_PROBE_DEADLINE_MS,
        'Interviewer follow-up',
      );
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
    if (!outcome.ok) {
      return {
        key: {
          interviewId: turn.interviewId,
          turnId: turn.turnId,
          answerVersion: turn.committedAnswer.version,
          operation: 'proposeProbe',
        },
        bundleRevision: session.bundle.revision,
        status: outcome.error.code === 'deadline' ? 'deadline' : 'failed',
        followUp: null,
      };
    }

    const followUp = outcome.value.followUp;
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

  async review(request: ReviewRequest): Promise<ReviewReply | null> {
    const session = this.active.get(request.interviewId);
    if (!session || session.closed
      || request.bundleRevision !== session.bundle.revision
      || request.evidenceRevision !== session.evidenceRevision
      || request.rubricVersion !== session.plan.rubricVersion) {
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
    const review = unwrap(await timeout(session.agent.coach.review({
      interviewId: request.interviewId,
      requestId: `${request.interviewId}:review:${randomUUID()}`,
      bundleRevision: session.bundle.revision,
      evidenceRevision: session.evidenceRevision,
      rubricVersion: session.plan.rubricVersion,
      observations,
    }), OPERATION_DEADLINES.review, 'Coach review'));
    return {
      interviewId: request.interviewId,
      bundleRevision: session.bundle.revision,
      evidenceRevision: session.evidenceRevision,
      rubricVersion: session.plan.rubricVersion,
      review,
      observations,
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

  private enqueueCoach(session: ActiveInterview, turn: SubmittedTurn) {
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
    this.coachQueue.push({ session, turn, resolve });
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
      const observations = unwrap(await timeout(
        task.session.agent.coach.observe(task.turn),
        OPERATION_DEADLINES.observe,
        'Coach observation',
      ));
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
