export type AgentOperation =
  | "research"
  | "prepare"
  | "proposeProbe"
  | "observe"
  | "review";

export type RoleId = "interviewer" | "coach";
export type SkillId = "research" | "prepare" | "probe" | "observe" | "review";
export type ToolId = "public-discovery" | "public-reader";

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
  tools: readonly ToolId[];
}

export interface AgentManifest {
  formatVersion: 1;
  bundleVersion: string;
  roles: Readonly<Record<RoleId, string>>;
  skills: Readonly<Record<SkillId, string>>;
  schemas: Readonly<Record<string, string>>;
  tools: Readonly<Record<ToolId, string>>;
  operations: Readonly<Record<AgentOperation, OperationAssetRef>>;
}

export interface AgentRole {
  id: RoleId;
  name: string;
  description: string;
  tools: readonly ToolId[];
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

export interface ToolFunctionDeclaration {
  type: "function";
  name: string;
  description: string;
  parameters: JsonSchema;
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
  tools: Readonly<Record<ToolId, ToolFunctionDeclaration>>;
  files: Readonly<Record<string, string>>;
}

export interface PrivateExcerpt {
  id: string;
  label: string;
  locator: string;
  text: string;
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
  approvedDomains: readonly string[];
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

export interface PublicDiscoveryInput {
  publicContext: PublicInterviewContext;
  approvedDomains: readonly string[];
  maxResults: number;
}

export interface PublicDiscoveryAdapter {
  discover(input: PublicDiscoveryInput): Promise<readonly string[]>;
}

export interface PublicReadInput {
  links: readonly { url: string }[];
  maxPages: number;
  maxTotalCharacters: number;
  signal?: AbortSignal;
}

export interface PublicPage {
  requestedUrl: string;
  url: string;
  title: string;
  locator: string;
  text: string;
}

export interface PublicReaderAdapter {
  read(input: PublicReadInput): Promise<readonly PublicPage[]>;
}

export interface ToolPublicPage extends PublicPage {
  id: string;
}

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
  approvedDomains: readonly string[];
  publicLinks: readonly string[];
  privateExcerpts: readonly PrivateExcerpt[];
  evidenceRevision: string;
  outputSchema: JsonSchema;
}

export interface ToolResearchReply {
  outputText: string;
  providerVersion: string;
  publicPages: readonly ToolPublicPage[];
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
  url?: string;
  locator: string;
  text: string;
  contentHash: string;
}

export interface SourcedClaim {
  id: string;
  text: string;
  sourceId: string;
  quote: string;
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
  competencies: readonly Competency[];
  employerClaims: readonly SourcedClaim[];
  frameworkClaims?: readonly SourcedClaim[];
  suppliedClaims: readonly SourcedClaim[];
  generalSuggestions: readonly GeneralSuggestion[];
  gaps: readonly string[];
  sourceStatus: SourceStatus;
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
  interviewType: string | null;
  level: string | null;
  questionCount: number;
  brief: RoleBrief;
  previousQuestions?: readonly Readonly<{ id: string; text: string }>[];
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
  allowedAnchorIds: readonly string[];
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
  };
}

export interface ReviewPoint {
  observationIds: readonly string[];
  text: string;
}

export interface CoachingReview {
  keep: readonly ReviewPoint[];
  change: readonly ReviewPoint[];
  exercise: readonly ReviewPoint[];
}

export interface CoachReviewInput {
  interviewId: string;
  requestId: string;
  bundleRevision: string;
  evidenceRevision: string;
  rubricVersion: string;
  observations: readonly Observation[];
}

export interface AssessInput {
  evidenceRevision: string;
  question: PracticeQuestion;
  answer: CommittedAnswer;
  followUp: FollowUpPolicy;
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
  reader: PublicReaderAdapter;
  discovery?: PublicDiscoveryAdapter;
  researchWithTools?: ToolResearchAdapter;
}

export interface Interviewer {
  research(input: ResearchInput): Promise<AgentOutcome<ResearchResult>>;
  prepare(input: QuestionPreparationInput): Promise<AgentOutcome<QuestionPlan>>;
  proposeProbe(
    turn: SubmittedTurn,
    allowedAnchorIds: readonly string[],
  ): Promise<AgentOutcome<ProbeResult>>;
}

export interface Coach {
  observe(turn: SubmittedTurn): Promise<AgentOutcome<ObserveResult>>;
  review(input: CoachReviewInput): Promise<AgentOutcome<CoachingReview>>;
}

export interface InterviewAgent {
  interviewer: Interviewer;
  coach: Coach;
  prepare(input: PrepareInput): Promise<AgentOutcome<PreparedInterview>>;
  assess(input: AssessInput): Promise<AgentOutcome<Assessment>>;
  review(input: ReviewInput): Promise<AgentOutcome<CoachingReview>>;
}
