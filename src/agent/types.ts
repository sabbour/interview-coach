export type AgentOperation = "research" | "prepare" | "assess" | "review";

export type AgentErrorCode =
  | "invalid_input"
  | "invalid_output"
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

export interface AgentMetadata {
  agentId: string;
  agentVersion: string;
  promptVersion: string;
  schemaVersion: string;
  evidenceVersion: string;
  providerVersions: readonly string[];
}

export type AgentOutcome<T> =
  | {
      ok: true;
      value: T;
      metadata: AgentMetadata;
      warnings: readonly AgentIssue[];
    }
  | { ok: false; error: AgentIssue };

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
}

export interface PublicDiscoveryInput {
  publicContext: PublicInterviewContext;
  approvedDomains: readonly string[];
  maxResults: number;
}

export interface PublicDiscoveryAdapter {
  discover(input: PublicDiscoveryInput): Promise<readonly string[]>;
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
  suppliedClaims: readonly SourcedClaim[];
  generalSuggestions: readonly GeneralSuggestion[];
  gaps: readonly string[];
  sourceStatus: SourceStatus;
}

export interface RubricAnchor {
  id: string;
  label: string;
  coveredWhen: string;
  partialWhen: string;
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
  rubricVersion: string;
  evidenceRevision: string;
  questions: readonly PracticeQuestion[];
}

export interface PreparedInterview {
  brief: RoleBrief;
  plan: QuestionPlan;
  evidence: {
    revision: string;
    sources: readonly SourceExcerpt[];
  };
  sourceStatus: SourceStatus;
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

export interface AssessInput {
  evidenceRevision: string;
  question: PracticeQuestion;
  answer: CommittedAnswer;
  followUp: FollowUpPolicy;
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

export interface Observation {
  id: string;
  answerId: string;
  questionId: string;
  anchorId: string;
  rating: ObservationRating;
  quote: string | null;
  quoteRange: QuoteRange | null;
  reason: string;
}

export interface Assessment {
  observations: readonly Observation[];
  feedback: {
    strength: string | null;
    improvement: string | null;
  };
  followUp: {
    anchorId: string;
    text: string;
  } | null;
}

export interface ReviewInput {
  evidenceRevision: string;
  observations: readonly Observation[];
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

export interface ResponsesRequest {
  operation: AgentOperation;
  instructions: string;
  input: string;
  text: {
    format: {
      type: "json_schema";
      name: string;
      strict: true;
      schema: Readonly<Record<string, unknown>>;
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

export interface PublicReadInput {
  links: readonly { url: string }[];
  maxPages: number;
  maxTotalCharacters: number;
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

export interface AgentAdapters {
  responses: ResponsesAdapter;
  reader: PublicReaderAdapter;
  discovery?: PublicDiscoveryAdapter;
}

export interface InterviewAgent {
  prepare(input: PrepareInput): Promise<AgentOutcome<PreparedInterview>>;
  assess(input: AssessInput): Promise<AgentOutcome<Assessment>>;
  review(input: ReviewInput): Promise<AgentOutcome<CoachingReview>>;
}
