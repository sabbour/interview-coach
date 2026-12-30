export type AgentOperation =
  | "research"
  | "prepare"
  | "proposeProbe"
  | "observe"
  | "review";

export type RoleId = "interviewer" | "coach";
export type SkillId = "research" | "prepare" | "probe" | "observe" | "review";
export type PracticeMode = "interview" | "case" | "writing";

export const DEFAULT_MAX_FOLLOW_UPS_PER_QUESTION = 3;
export const MAX_FOLLOW_UPS_PER_QUESTION = 5;

export const ACTIVITY_FAILURE_REASONS = [
  "Fetch failed",
  "Timed out",
  "Transport error",
  "Limit reached",
  "Search failed",
  "Search cancelled",
  "Search rate limited",
  "Query had private details",
  "Invalid search query",
  "DNS lookup failed",
  "Unsafe destination blocked",
  "Unsafe URL",
  "Response too large",
  "Link not from you or search",
  // Older saved activity traces use this label.
  "Unsupported page type",
  "Unsupported file type",
  "Unsupported compression",
  "Invalid compressed file",
  "No readable page text",
  "Page read cancelled",
  "Research browser unavailable",
  "Unreadable PDF",
  "Too many redirects",
  "Invalid redirect",
  "Invalid fetch request",
] as const;

export function isActivityFailureReason(value: unknown): value is string {
  return typeof value === "string"
    && (/^HTTP \d{3}$/.test(value)
      || (ACTIVITY_FAILURE_REASONS as readonly string[]).includes(value));
}

export type AgentErrorCode =
  | "invalid_input"
  | "invalid_output"
  | "invalid_bundle"
  | "source_unavailable"
  | "credential_required"
  | "rate_limited"
  | "provider_unavailable"
  | "deadline";

export interface AgentIssue {
  code: AgentErrorCode;
  message: string;
  retryable: boolean;
}

export interface OperationCorrelation {
  operation: AgentOperation;
  interviewId: string;
  requestId: string;
  bundleRevision: string;
  evidenceRevision: string;
  turnId?: string;
  answerVersion?: string;
  rubricVersion?: string;
}

export interface AgentMetadata {
  operation: AgentOperation;
  roleId: RoleId;
  roleVersion: string;
  skillId: SkillId;
  skillVersion: string;
  promptVersion: string;
  schemaVersion: string;
  bundleVersion: string;
  bundleRevision: string;
  evidenceVersion: string;
  providerVersions: readonly string[];
  correlation: OperationCorrelation;
}

export type AgentOutcome<T> =
  | {
      ok: true;
      value: T;
      metadata: AgentMetadata;
      warnings: readonly AgentIssue[];
    }
  | { ok: false; error: AgentIssue };

export type JsonScalar = string | number | boolean | null;
export type JsonValue =
  | JsonScalar
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
export type JsonSchema = Readonly<Record<string, unknown>>;

export interface OperationAssetRef {
  roleId: RoleId;
  skillId: SkillId;
  inputSchema: string;
  outputSchema: string;
}

export interface AgentManifest {
  formatVersion: 1;
  bundleVersion: string;
  roles: Readonly<Record<RoleId, string>>;
  skills: Readonly<Record<SkillId, string>>;
  schemas: Readonly<Record<string, string>>;
  operations: Readonly<Record<AgentOperation, OperationAssetRef>>;
}

export interface AgentRole {
  id: RoleId;
  name: string;
  description: string;
  instructions: string;
  roleVersion: string;
}

export interface AgentSkill {
  id: SkillId;
  name: string;
  description: string;
  instructions: string;
  skillVersion: string;
}

export interface AgentBundle {
  bundleVersion: string;
  revision: string;
  manifest: AgentManifest;
  roles: Readonly<Record<RoleId, AgentRole>>;
  skills: Readonly<Record<SkillId, AgentSkill>>;
  schemas: Readonly<Record<string, JsonSchema>>;
  schemaVersions: Readonly<Record<AgentOperation, string>>;
  promptVersions: Readonly<Record<AgentOperation, string>>;
  files: Readonly<Record<string, string>>;
}

export interface PrivateExcerpt {
  id: string;
  label: string;
  locator: string;
  text: string;
  contentHash?: string;
  extractionStatus?: "complete" | "partial" | "failed" | "empty";
  extractionReason?: string;
}

export interface PublicLink {
  url: string;
}

export interface PublicInterviewContext {
  company: string;
  role: string;
}

export interface PrepareInput {
  publicContext: PublicInterviewContext;
  evidenceRevision: string;
  level?: string;
  interviewType?: string;
  questionCount?: number;
  publicLinks?: readonly PublicLink[];
  privateExcerpts?: readonly PrivateExcerpt[];
  interviewId?: string;
  requestId?: string;
}

export type ResearchInput = PrepareInput;

export interface ToolResearchRequest {
  operation: "research";
  roleId: RoleId;
  roleVersion: string;
  skillId: SkillId;
  skillVersion: string;
  promptVersion: string;
  schemaVersion: string;
  bundleVersion: string;
  bundleRevision: string;
  correlation: OperationCorrelation;
  instructions: string;
  publicContext: PublicInterviewContext;
  interviewType: string | null;
  publicLinks: readonly string[];
  privateExcerpts: readonly PrivateExcerpt[];
  evidenceRevision: string;
  outputSchema: JsonSchema;
}

export interface ToolResearchReply {
  outputText: string;
  providerVersion: string;
  sources: readonly SourceExcerpt[];
  warnings?: readonly AgentIssue[];
}

export interface ToolResearchAdapter {
  research(request: ToolResearchRequest): Promise<ToolResearchReply>;
}

export type EvidenceKind = "employer_public" | "candidate_material";

export interface SourceExcerpt {
  id: string;
  kind: EvidenceKind;
  title: string;
  locator: string;
  url?: string;
  text: string;
  contentHash: string;
  searchAttempt?: number;
  partial?: boolean;
  partialReason?: "deadline";
}

export const PACKET_FIELDS = {
  stage_prep: [
    'company', 'stage', 'interviewer_role', 'focus_area', 'expected_question', 'case',
    'answer_method', 'evaluation_signal', 'trap',
  ],
  target_role: ['company', 'title', 'level', 'team_charter', 'responsibility'],
  candidate_experience: ['project', 'decision', 'technology_choice', 'trade_off', 'root_cause', 'metric', 'outcome'],
  company_context: ['company', 'product_fact', 'team_fact'],
} as const;

export type PacketKind = keyof typeof PACKET_FIELDS;
export type PacketField = (typeof PACKET_FIELDS)[PacketKind][number];

export function packetFieldMatches(kind: unknown, field: unknown): boolean {
  return typeof kind === 'string' && Object.hasOwn(PACKET_FIELDS, kind)
    && (PACKET_FIELDS[kind as PacketKind] as readonly unknown[]).includes(field);
}

export interface SourcedClaim {
  id: string;
  text: string;
  sourceId: string;
  quote: string;
  packetKind?: PacketKind;
  packetField?: PacketField;
}

export interface GeneralSuggestion {
  id: string;
  text: string;
  label: "general";
}

export interface Competency {
  id: string;
  name: string;
  claimIds: readonly string[];
}

export type SourceStatus = "grounded" | "general_only" | "missing_sources";

export interface RoleBrief {
  roleScope: string;
  seniority: string;
  stage?: string;
  competencies: readonly Competency[];
  employerClaims: readonly SourcedClaim[];
  frameworkClaims?: readonly SourcedClaim[];
  suppliedClaims: readonly SourcedClaim[];
  generalSuggestions: readonly GeneralSuggestion[];
  gaps: readonly string[];
  sourceStatus: SourceStatus;
}

export interface CoachingContext {
  role: string;
  company?: string;
  interviewType: string | null;
  employerClaims: readonly SourcedClaim[];
  frameworkClaims: readonly SourcedClaim[];
  stagePrepClaims: readonly SourcedClaim[];
  generalSuggestions: readonly GeneralSuggestion[];
}

export interface ResearchResult {
  brief: RoleBrief;
  evidence: {
    revision: string;
    sources: readonly SourceExcerpt[];
  };
  sourceStatus: SourceStatus;
}

export interface RubricAnchor {
  readonly id: string;
  readonly label: string;
  readonly coveredWhen: string;
  readonly partialWhen: string;
}

export interface PracticeQuestion {
  id: string;
  text: string;
  competency: string;
  difficulty: "introductory" | "intermediate" | "advanced";
  claimIds: readonly string[];
  generic: boolean;
  followUpIntent: string | null;
  anchors: readonly RubricAnchor[];
}

export interface QuestionPlan {
  readonly questions: readonly PracticeQuestion[];
  readonly rubricVersion: string;
  readonly evidenceRevision: string;
  readonly bundleRevision: string;
}

export interface QuestionPreparationInput {
  interviewId: string;
  requestId: string;
  evidenceRevision: string;
  role: string;
  company?: string;
  interviewType: string | null;
  level: string | null;
  questionCount: number;
  brief: RoleBrief;
  previousQuestions?: readonly Readonly<{ id: string; text: string }>[];
  mode?: PracticeMode;
}

export interface PreparedInterview {
  brief: RoleBrief;
  plan: QuestionPlan;
  evidence: ResearchResult["evidence"];
  sourceStatus: SourceStatus;
  operationMetadata: {
    research: AgentMetadata;
    prepare: AgentMetadata;
  };
}

export interface SubmittedTurn {
  readonly interviewId: string;
  readonly turnId: string;
  readonly question: Readonly<{ id: string; text: string }>;
  readonly rubric: readonly Readonly<RubricAnchor>[];
  readonly committedAnswer: Readonly<{ version: string; text: string }>;
  readonly evidenceRevision: string;
  readonly bundleRevision: string;
  readonly rubricVersion: string;
  readonly mode?: PracticeMode;
  readonly replacesTurn?: Readonly<{
    turnId: string;
    answerVersion: string;
  }>;
}

export interface AnswerHistoryContext {
  readonly baseQuestion: Readonly<{ id: string; text: string }>;
  readonly priorTurns: readonly Readonly<{
    question: Readonly<{ id: string; text: string }>;
    answer: string;
  }>[];
}

export interface CommittedAnswer {
  id: string;
  questionId: string;
  version: string;
  text: string;
}

export interface FollowUpPolicy {
  allowed: boolean;
  baseFollowUps: number;
  totalFollowUps: number;
  maxFollowUpsPerQuestion?: number;
  allowedAnchorIds: readonly string[];
}

export interface ProbePolicy {
  followUpsUsed: number;
  maxFollowUpsPerQuestion: number;
}

export interface ProbeResult {
  followUp: {
    anchorId: string;
    text: string;
  } | null;
}

export type ObservationRating =
  | "covered"
  | "partial"
  | "missing"
  | "not_assessed";

export interface QuoteRange {
  start: number;
  end: number;
}

export interface ObservationProvenance {
  operation: "observe";
  interviewId: string;
  requestId: string;
  turnId: string;
  answerVersion: string;
  evidenceRevision: string;
  bundleRevision: string;
  rubricVersion: string;
  roleId: "coach";
  roleVersion: string;
  skillId: "observe";
  skillVersion: string;
  promptVersion: string;
  schemaVersion: string;
}

export interface Observation {
  id: string;
  answerId: string;
  questionId: string;
  anchorId: string;
  rating: ObservationRating;
  quote: string | null;
  quoteRange: QuoteRange | null;
  reason: string;
  provenance: ObservationProvenance;
}

export interface ObserveResult {
  observations: readonly Observation[];
  feedback: {
    strength: string | null;
    improvement: string | null;
    missedOpportunities?: readonly {
      anchorId: string;
      text: string;
      claimId?: string;
    }[];
    answerStructure?: readonly AnswerStructureStep[];
    rewrite?: AnswerRewrite | null;
  };
}

export interface AnswerStructureStep {
  anchorId: string;
  text: string;
}

export interface AnswerRewrite {
  text: string;
  evidenceSpans: readonly {
    start: number;
    end: number;
    quote: string;
  }[];
}

export interface ReviewPoint {
  observationIds: readonly string[];
  text: string;
}

export interface CoachingRewrite {
  questionId: string;
  answerId: string;
  observationIds: readonly string[];
  text: string;
  evidenceSpans: readonly {
    start: number;
    end: number;
    quote: string;
  }[];
}

export interface CoachingReview {
  keep: readonly ReviewPoint[];
  change: readonly ReviewPoint[];
  exercise: readonly ReviewPoint[];
  rewrites?: readonly CoachingRewrite[];
}

export interface CoachReviewInput {
  interviewId: string;
  requestId: string;
  bundleRevision: string;
  evidenceRevision: string;
  rubricVersion: string;
  observations: readonly Observation[];
  committedAnswers?: readonly SubmittedTurn[];
  coachingContext?: CoachingContext;
}

export interface AssessInput {
  evidenceRevision: string;
  question: PracticeQuestion;
  answer: CommittedAnswer;
  followUp: FollowUpPolicy;
  coachingContext?: CoachingContext;
  interviewId?: string;
  requestId?: string;
  rubricVersion?: string;
}

export interface Assessment extends ObserveResult {
  followUp: ProbeResult["followUp"];
  operationMetadata: {
    proposeProbe: AgentMetadata;
    observe: AgentMetadata;
  };
}

export interface ReviewInput {
  evidenceRevision: string;
  coachingContext?: CoachingContext;
  observations: readonly Observation[];
}

export interface ResponsesRequest {
  operation: AgentOperation;
  roleId: RoleId;
  roleVersion: string;
  skillId: SkillId;
  skillVersion: string;
  promptVersion: string;
  schemaVersion: string;
  bundleVersion: string;
  bundleRevision: string;
  correlation: OperationCorrelation;
  instructions: string;
  input: string;
  text: {
    format: {
      type: "json_schema";
      name: string;
      strict: true;
      schema: JsonSchema;
    };
  };
  maxOutputTokens: number;
  store: false;
  outputCorrection?: {
    deadlineAt: number;
    styleUsed?: boolean;
    qualityInstructions?: string;
  };
}

export interface ResponsesReply {
  outputText: string;
  providerVersion: string;
}

export interface ResponsesAdapter {
  create(request: ResponsesRequest): Promise<ResponsesReply>;
}

export interface AgentAdapters {
  responses: ResponsesAdapter;
  researchWithTools?: ToolResearchAdapter;
}

export interface Interviewer {
  research(input: ResearchInput): Promise<AgentOutcome<ResearchResult>>;
  prepare(input: QuestionPreparationInput): Promise<AgentOutcome<QuestionPlan>>;
  proposeProbe(
    turn: SubmittedTurn,
    allowedAnchorIds: readonly string[],
    policy?: ProbePolicy,
    answerHistory?: AnswerHistoryContext,
  ): Promise<AgentOutcome<ProbeResult>>;
}

export interface Coach {
  observe(
    turn: SubmittedTurn,
    answerHistory?: AnswerHistoryContext,
    coachingContext?: CoachingContext,
  ): Promise<AgentOutcome<ObserveResult>>;
  review(input: CoachReviewInput): Promise<AgentOutcome<CoachingReview>>;
}

export interface InterviewAgent {
  interviewer: Interviewer;
  coach: Coach;
  prepare(input: PrepareInput): Promise<AgentOutcome<PreparedInterview>>;
  assess(input: AssessInput): Promise<AgentOutcome<Assessment>>;
  review(input: ReviewInput): Promise<AgentOutcome<CoachingReview>>;
}
