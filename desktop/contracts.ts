import type { SetupRequest, SetupResearchUpdate, SetupResult } from './setup-chat';
import type { ActivityMeta, ActivityStep } from './activity';
import type {
  ResearchBrowserBounds,
  ResearchBrowserStatus,
} from './browser-page-reader';
import {
  isSafeActivityPageLabel,
  isSafeActivityQueryLabel,
} from './activity-labels';
import {
  isActivityFailureReason,
  MAX_FOLLOW_UPS_PER_QUESTION,
  packetFieldMatches,
  type AnswerRewrite,
  type AnswerStructureStep,
  type SourcedClaim,
} from '../src/agent/types';

type AgentOperation = 'research' | 'prepare' | 'proposeProbe' | 'observe' | 'review';
type RoleId = 'interviewer' | 'coach';
type SourceStatus = 'grounded' | 'general_only' | 'missing_sources';
export const MAX_SPEECH_TEXT_LENGTH = 4_000;
export const MAX_SPEECH_AUDIO_BYTES = 8 * 1024 * 1024;
export const MAX_SPEECH_FRAME_BYTES = 32_000;
export const MAX_SPEECH_CAPTURE_BYTES = 16 * 1024 * 1024;
export const MAX_SPEECH_CAPTURE_SEGMENTS = 1_000;
export const SPEECH_CAPTURE_DRAIN_MS = 8_000;
export const MAX_PACKET_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_PACKET_PAGES = 30;
export const MAX_PACKET_CHARS = 250_000;
export const SUBMIT_TURN_FAILED_MESSAGE = 'The answer was saved, but the interviewer could not prepare a follow-up.';
export const SUBMIT_TURN_REJECTED_MESSAGE = 'The answer was saved, but the interviewer follow-up did not pass checks.';
export type PacketExtractRequest = {
  name: string;
  bytes: Uint8Array;
};
export type PacketExtractReply = {
  text: string;
  truncated: boolean;
  pageCount?: number;
};
type AgentIssue = {
  code: 'invalid_input' | 'invalid_output' | 'invalid_bundle' | 'source_unavailable'
    | 'credential_required' | 'rate_limited' | 'provider_unavailable' | 'deadline';
  message: string;
  retryable: boolean;
};
export type RubricAnchor = { id: string; label: string; coveredWhen: string; partialWhen: string };
export type PracticeQuestion = {
  id: string;
  text: string;
  competency: string;
  difficulty: 'introductory' | 'intermediate' | 'advanced';
  claimIds: readonly string[];
  generic: boolean;
  followUpIntent: string | null;
  anchors: readonly RubricAnchor[];
};
export type RoleBrief = {
  roleScope: string;
  seniority: string;
  stage?: string;
  competencies: readonly { id: string; name: string; claimIds: readonly string[] }[];
  employerClaims: readonly { id: string; text: string; sourceId: string; quote: string }[];
  frameworkClaims?: readonly { id: string; text: string; sourceId: string; quote: string }[];
  suppliedClaims: readonly SourcedClaim[];
  generalSuggestions: readonly { id: string; text: string; label: 'general' }[];
  gaps: readonly string[];
  sourceStatus: SourceStatus;
};
export type SubmittedTurn = {
  interviewId: string;
  turnId: string;
  question: { id: string; text: string };
  rubric: readonly RubricAnchor[];
  committedAnswer: { version: string; text: string };
  evidenceRevision: string;
  bundleRevision: string;
  rubricVersion: string;
  mode?: 'interview' | 'case' | 'writing';
  replacesTurn?: { turnId: string; answerVersion: string };
};
type Observation = {
  id: string;
  answerId: string;
  questionId: string;
  anchorId: string;
  rating: 'covered' | 'partial' | 'missing' | 'not_assessed';
  quote: string | null;
  quoteRange: { start: number; end: number } | null;
  reason: string;
  provenance: {
    operation: 'observe';
    interviewId: string;
    requestId: string;
    turnId: string;
    answerVersion: string;
    evidenceRevision: string;
    bundleRevision: string;
    rubricVersion: string;
    roleId: 'coach';
    roleVersion: string;
    skillId: 'observe';
    skillVersion: string;
    promptVersion: string;
    schemaVersion: string;
  };
};
type CoachingReview = {
  keep: readonly { observationIds: readonly string[]; text: string }[];
  change: readonly { observationIds: readonly string[]; text: string }[];
  exercise: readonly { observationIds: readonly string[]; text: string }[];
  rewrites?: readonly {
    questionId: string;
    answerId: string;
    observationIds: readonly string[];
    text: string;
    evidenceSpans: readonly { start: number; end: number; quote: string }[];
  }[];
};
type AgentProfileStatus = {
  ready: boolean;
  revision: string | null;
  message: string;
  operations: Record<AgentOperation, { agent: RoleId; deadlineMs: number }> | null;
};
export type PrepareRequest = {
  interviewId: string;
  publicContext: { company: string; role: string };
  interviewType: string;
  brief: string;
  questionCount: number;
  publicLinks: { url: string }[];
  privateExcerpts: {
    id: string;
    label: string;
    locator: string;
    text: string;
    contentHash?: string;
    extractionStatus?: 'complete' | 'partial' | 'failed' | 'empty';
    extractionReason?: string;
  }[];
  providerSettings: ProviderSettings;
  maxFollowUpsPerQuestion?: number;
  setupConversationId?: string;
  sample?: boolean;
  mode?: 'interview' | 'case' | 'writing';
  drill?: { question: PracticeQuestion };
  restore?: {
    bundleRevision: string;
    evidenceRevision: string;
    rubricVersion: string;
    questions: readonly PracticeQuestion[];
    answeredTurns: readonly SubmittedTurn[];
    nextQuestionIndex: number;
    roleBrief: RoleBrief;
    sourceLabels?: Record<string, string>;
    sourceCount: number;
    sourceStatus: SourceStatus;
    warnings: readonly AgentIssue[];
    evaluationObservationsByTurnId?: Record<string, {
      status: 'completed' | 'timeout' | 'unavailable';
      observations: readonly Observation[];
      feedback: CoachFeedbackText | null;
    }>;
  };
};
export type PrepareReply = {
  interviewId: string;
  bundleRevision: string;
  evidenceRevision: string;
  rubricVersion: string;
  questions: readonly PracticeQuestion[];
  sourceCount: number;
  sourceStatus: SourceStatus;
  warnings: readonly AgentIssue[];
  backend: 'fixture' | 'foundry';
  roleBrief: RoleBrief;
  // Short labels for claim sources (a page address or title), never excerpts.
  sourceLabels?: Record<string, string>;
  activities?: readonly ActivityStep[];
};
export type ProbeReply = {
  key: { interviewId: string; turnId: string; answerVersion: string; operation: 'proposeProbe' };
  bundleRevision: string;
  status: 'completed' | 'deadline' | 'failed' | 'stale';
  followUp: { anchorId: string; text: string } | null;
  activities?: readonly ActivityStep[];
};
export type CoverageReply = {
  key: {
    interviewId: string;
    turnId: string;
    answerVersion: string;
    questionId: string;
  };
  bundleRevision: string;
  evidenceRevision: string;
  rubricVersion: string;
  source: 'decision' | 'coach' | 'unavailable';
  coveredAnchorIds: readonly string[];
  activities?: readonly ActivityStep[];
};
export type CoachFeedbackText = {
  strength: string | null;
  improvement: string | null;
  missedOpportunities?: readonly {
    anchorId: string;
    text: string;
    claimId?: string;
    source?: string;
  }[];
  answerStructure?: readonly AnswerStructureStep[];
  rewrite?: AnswerRewrite | null;
};
export type CoachFeedbackReply = {
  key: {
    interviewId: string;
    turnId: string;
    answerVersion: string;
    questionId: string;
  };
  bundleRevision: string;
  evidenceRevision: string;
  rubricVersion: string;
} & (
  | { status: 'ready'; feedback: CoachFeedbackText }
  | { status: 'unavailable'; feedback: null }
)& { observations?: readonly Observation[] };
export const COACH_APPROACH_MESSAGE = 'How should I approach my answer to this question?';

export type CoachAskRequest = {
  interviewId: string;
  requestId: string;
  bundleRevision: string;
  evidenceRevision: string;
  rubricVersion: string;
  question: { id: string; text: string };
  rubric: readonly RubricAnchor[];
  message: string;
  history?: readonly { role: 'user' | 'coach'; text: string }[];
};
export type CoachAskReply = {
  key: {
    interviewId: string;
    requestId: string;
    questionId: string;
  };
  bundleRevision: string;
  evidenceRevision: string;
  rubricVersion: string;
  text: string;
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

export type SkipQuestionRequest = ReviewRequest & { questionId: string };

export type AgentStatusReply = AgentProfileStatus & { backend: 'fixture' | 'foundry' };
export type SpeechStatusReply = {
  backend: 'fixture' | 'azure' | 'unavailable';
  ready: boolean;
  voice: string;
  locale: string;
};
export type SpeechRole = 'interviewer' | 'coach';
export const COACH_SPEECH_RATE = 1;
export function speechRateForRole(role: SpeechRole) {
  return role === 'coach' ? COACH_SPEECH_RATE : 1;
}
export type SpeechSettings = Pick<ProviderSettings, 'speechEndpoint' | 'speechRegion' | 'speechLocale' | 'speechVoice'>;
export type SpeechStatusRequest = { settings?: SpeechSettings; interviewId?: string };
export type SpeechSynthesizeRequest = {
  text: string;
  settings?: SpeechSettings;
  interviewId?: string;
  role?: SpeechRole;
};
export type SpeechSynthesizeReply = { audio: Uint8Array; mimeType: 'audio/wav' | 'audio/mpeg' };
export type SpeechCaptureStatusReply = {
  backend: 'foundry-local' | 'local' | 'fixture';
  ready: boolean;
  locale: string;
};
export type ProviderSettings = {
  responsesEndpoint: string;
  responsesDeployment: string;
  modelProvider?: 'azure' | 'local' | 'custom';
  customEndpoint?: string;
  customDeployment?: string;
  customDisplayName?: string;
  customWireApi?: WireApi;
  localEndpoint?: string;
  localDeployment?: string;
  localManaged?: true;
  localWebSearch?: true;
  foundrySearch?: 'duckduckgo';
  decisionProvider?: 'azure' | 'local' | 'custom';
  customDecisionEndpoint?: string;
  customDecisionDeployment?: string;
  customDecisionDisplayName?: string;
  customDecisionWireApi?: WireApi;
  localDecisionModel?: string;
  decisionEndpoint: string;
  decisionDeployment: string;
  decisionCoverageEnabled: boolean;
  decisionEnabledDefaultV2?: true;
  speechEndpoint: string;
  speechRegion: string;
  speechLocale: string;
  speechVoice: string;
  speechCoachVoice: string;
};

export function isLoopbackFoundryEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    return (url.protocol === 'http:' || url.protocol === 'https:')
      && (host === 'localhost' || host === '127.0.0.1' || host === '[::1]');
  } catch {
    return false;
  }
}

export function normalizeCustomEndpoint(endpoint: string): URL {
  if (!/^https:\/\/[^/\\?#]+(?:\/|$)/i.test(endpoint) || /[\s\\?#\u0000-\u001f\u007f]/.test(endpoint)) {
    throw new TypeError('Use an HTTPS provider base URL without credentials, a query, or a fragment.');
  }
  const url = new URL(endpoint);
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.username || url.password || endpoint.split('/')[2].includes('@')
    || host === 'localhost' || host.endsWith('.localhost') || /^127\.[\d.]+$/.test(host)
    || host === '[::1]' || host.startsWith('[::ffff:7f')) {
    throw new TypeError('Use an HTTPS provider base URL without credentials, a query, or a fragment.');
  }

  url.pathname = url.pathname.replace(/\/+$/, '') + '/';
  return url;
}

export function interviewInference(settings: ProviderSettings) {
  return settings.modelProvider === 'custom'
    ? { endpoint: settings.customEndpoint?.trim() ?? '', deployment: settings.customDeployment?.trim() ?? '' }
    : { endpoint: settings.responsesEndpoint.trim(), deployment: settings.responsesDeployment.trim() };
}

export function isCustomEndpoint(endpoint: string): boolean {
  try { normalizeCustomEndpoint(endpoint); return true; } catch { return false; }
}

export function migrateDecisionEnabledDefault(settings: ProviderSettings, hasSavedKey: boolean): ProviderSettings {
  if (settings.decisionProvider === 'custom' || !hasSavedKey || !settings.decisionEndpoint.trim()
    || settings.decisionCoverageEnabled || settings.decisionEnabledDefaultV2) return settings;
  return { ...settings, decisionCoverageEnabled: true, decisionEnabledDefaultV2: true };
}

export type WireApi = 'completions' | 'responses';
export type ConnectionService = 'foundry' | 'decision' | 'speech' | 'custom-inference' | 'custom-decision' | 'custom-inference-headers' | 'custom-decision-headers';

const RESERVED_CUSTOM_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'host', 'content-length', 'content-type', 'transfer-encoding', 'connection', 'upgrade', 'expect', 'te', 'trailer', 'x-forwarded-for', 'x-forwarded-host', 'forwarded']);
export function parseCustomHeaders(raw: string): Record<string, string> {
  if (!raw.trim()) return {};
  if (new TextEncoder().encode(raw).byteLength > 4096) throw new TypeError('Custom headers are too large.');
  const value: unknown = JSON.parse(raw);
  if (!isRecord(value) || Array.isArray(value) || Object.keys(value).length > 32) throw new TypeError('Enter a JSON object for custom headers.');
  const headers: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    const name = key.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name) || name.length > 128 || RESERVED_CUSTOM_HEADERS.has(name)
      || name.startsWith('sec-') || name.startsWith('proxy-') || name.startsWith('x-forwarded-')
      || typeof item !== 'string' || !item.trim() || item.length > 1024 || /[\u0000-\u001f\u007f]/.test(item)) {
      throw new TypeError('Custom headers contain an invalid name or value.');
    }
    headers[key] = item.trim();
  }
  return headers;
}
export type ConnectionErrorCode =
  | 'endpoint_invalid'
  | 'key_required'
  | 'store_unavailable'
  | 'access_denied'
  | 'rate_limited'
  | 'timeout'
  | 'redirect_rejected'
  | 'provider_unavailable';
export type ConnectionKeyDraft = string;
export type ConnectionKeyRequest = { service: ConnectionService; endpoint: string };
export type ConnectionKeySaveRequest = ConnectionKeyRequest & { draftKey: ConnectionKeyDraft };
export type ConnectionKeyStatusReply = { configured: boolean; error?: ConnectionErrorCode };
export type ConnectionKeyResult = { ok: boolean; error?: ConnectionErrorCode };
export type ConnectionTestRequest = { endpoint: string; deployment: string; draftKey?: ConnectionKeyDraft; provider?: 'custom'; wireApi?: WireApi };
export type SpeechConnectionTestRequest = {
  endpoint: string;
  region: string;
  locale: string;
  voice: string;
  draftKey?: ConnectionKeyDraft;
};
export type ConnectionTestReply = {
  ok: boolean;
  backend: 'foundry' | 'decision' | 'speech';
  message: string;
  error?: ConnectionErrorCode;
};
export type FoundryLocalModelStatusReply = {
  backend: 'foundry-local' | 'fixture' | 'unavailable';
  state: 'initializing' | 'not-downloaded' | 'downloading' | 'loading' | 'ready' | 'error';
  model: string;
  downloadMb?: number;
  progress: number | null;
  cached: boolean;
  ready: boolean;
  message: string;
};
export type FoundryLocalTestReply = {
  ok: true;
  transcript: string;
  finalSegments: number;
};
export type FoundryLocalChatModel = {
  alias: string;
  id: string;
  displayName: string;
  device: 'CPU' | 'GPU' | 'NPU' | null;
  defaultVariant: boolean;
  runtimeSetupRequired: boolean;
  runtimeUnavailable?: boolean;
  executionProvider?: string;
  downloadMb?: number;
  cachedBytes?: number;
  contextLength?: number;
  cached: boolean;
  supportsToolCalling: boolean | null;
};
export type FoundryLocalModelKind = 'chat' | 'decision';
export type FoundryLocalChatDownloadStatus = {
  modelId: string;
  state: 'downloading' | 'completed' | 'cancelled' | 'error';
  progress: number | null;
  message: string;
};
export type FoundryLocalChatStatusReply = {
  hardware?: {
    cpu: string;
    gpu?: string;
    npu?: string;
    freeDisk?: number;
    freeRam: number;
    totalRam: number;
  };
  endpoint: string;
  models: readonly FoundryLocalChatModel[];
  selectedModel: string | null;
  serviceRunning: boolean;
  download: FoundryLocalChatDownloadStatus | null;
};
export type SpeechCaptureSegment = { sequence: number; text: string };
export type SpeechCaptureFinished = {
  status: 'completed' | 'deadline' | 'cancelled';
  text: string;
  segments: readonly SpeechCaptureSegment[];
  input: {
    frames: number;
    bytes: number;
    nonSilentFrames: number;
  };
};
export type SpeechCaptureEvent =
  | { type: 'ready'; backend: 'foundry-local' | 'fixture' }
  | { type: 'partial'; text: string }
  | ({ type: 'final' } & SpeechCaptureSegment)
  | ({ type: 'finished' } & SpeechCaptureFinished)
  | { type: 'error'; code: 'busy' | 'unavailable' | 'invalid_frame' | 'out_of_order' | 'too_large' | 'stopped' };
export type SpeechCaptureClientMessage =
  | { type: 'frame'; sequence: number; pcm: ArrayBuffer }
  | { type: 'finish'; lastSequence: number }
  | { type: 'cancel' };
export type SpeechCaptureSession = {
  onEvent: (listener: (event: SpeechCaptureEvent) => void) => () => void;
  pushFrame: (sequence: number, pcm: Uint8Array) => void;
  finish: () => Promise<SpeechCaptureFinished>;
  cancel: () => Promise<SpeechCaptureFinished>;
};
export type CloseRequest = { interviewId: string };
export type CloseReply = { closed: true };
export type ClearSetupRequest = { conversationId: string };
export type ClearSetupReply = { cleared: true };
export type WindowStateReply = { maximized: boolean; minimized: boolean };
export type DiagnosticLogStatusReply = {
  directory: string;
  filename: string;
  writeError: 'directory_unavailable' | 'entry_too_large' | 'rotation_failed' | 'write_failed' | null;
};
export type DiagnosticLogOpenReply = {
  ok: boolean;
  message: string;
};
export type ResearchBrowserBoundsRequest = ResearchBrowserBounds & { readId: string };
export type ResearchBrowserCloseRequest = { readId: string };
export const MAX_CLIPBOARD_TEXT_LENGTH = 1_000_000;

export function assertClipboardText(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value.length || value.length > MAX_CLIPBOARD_TEXT_LENGTH) {
    throw new TypeError('Invalid clipboard text.');
  }
}

export type InterviewCoachAPI = {
  clipboard: {
    writeText: (text: string) => Promise<void>;
  };
  diagnostics: {
    status: () => Promise<DiagnosticLogStatusReply>;
    openLogsFolder: () => Promise<DiagnosticLogOpenReply>;
  };
  desktopWindow?: {
    minimize: () => Promise<WindowStateReply>;
    toggleMaximize: () => Promise<WindowStateReply>;
    close: () => Promise<WindowStateReply>;
    state: () => Promise<WindowStateReply>;
    onStateChange: (listener: (state: WindowStateReply) => void) => () => void;
  };
  agent: {
    status: () => Promise<AgentStatusReply>;
    restoreDefaults: () => Promise<AgentStatusReply>;
    onActivity: (listener: (step: ActivityStep) => void) => () => void;
  };
  researchBrowser: {
    setSetupActive: (active: boolean) => Promise<void>;
    setBounds: (request: ResearchBrowserBoundsRequest) => Promise<{ active: true }>;
    close: (request: ResearchBrowserCloseRequest) => Promise<{ closed: true }>;
    onStatus: (listener: (status: ResearchBrowserStatus) => void) => () => void;
  };
  interview: {
    setup: (request: SetupRequest) => Promise<SetupResult>;
    onSetupResearch: (listener: (update: SetupResearchUpdate) => void) => () => void;
    clearSetup: (request: ClearSetupRequest) => Promise<ClearSetupReply>;
    extractPacket: (request: PacketExtractRequest) => Promise<PacketExtractReply>;
    prepare: (request: PrepareRequest) => Promise<PrepareReply>;
    prefetch: (request: PrefetchRequest) => Promise<PrefetchReply>;
    cancelPrefetch: (request: CancelPrefetchRequest) => Promise<CancelPrefetchReply>;
    skipQuestion: (request: SkipQuestionRequest) => Promise<void>;
    submitTurn: (request: SubmittedTurn) => Promise<ProbeReply>;
    coverage: (request: SubmittedTurn) => Promise<CoverageReply>;
    coachFeedback: (request: SubmittedTurn) => Promise<CoachFeedbackReply>;
    askCoach: (request: CoachAskRequest) => Promise<CoachAskReply>;
    review: (request: ReviewRequest) => Promise<ReviewReply | null>;
    close: (request: CloseRequest) => Promise<CloseReply>;
  };
  speech: {
    status: (request?: SpeechStatusRequest) => Promise<SpeechStatusReply>;
    synthesize: (request: SpeechSynthesizeRequest) => Promise<SpeechSynthesizeReply>;
    captureStatus: () => Promise<SpeechCaptureStatusReply>;
    openCapture: () => Promise<SpeechCaptureSession>;
  };
  foundryLocal: {
    status: () => Promise<FoundryLocalModelStatusReply>;
    download: () => Promise<FoundryLocalModelStatusReply>;
    cancelDownload: () => Promise<FoundryLocalModelStatusReply>;
    retry: () => Promise<FoundryLocalModelStatusReply>;
    testTranscription: () => Promise<FoundryLocalTestReply>;
    chatModels: (kind?: FoundryLocalModelKind) => Promise<FoundryLocalChatStatusReply>;
    startChatModel: (modelId: string, kind?: FoundryLocalModelKind) => Promise<FoundryLocalChatStatusReply>;
    downloadChatModel: (modelId: string, kind?: FoundryLocalModelKind) => Promise<FoundryLocalChatStatusReply>;
    cancelChatModelDownload: () => Promise<FoundryLocalChatStatusReply>;
    retryChatModelDownload: (modelId: string, kind?: FoundryLocalModelKind) => Promise<FoundryLocalChatStatusReply>;
    testDecisionModel: (modelId: string) => Promise<ConnectionTestReply>;
  };
  connections: {
    defaults: () => Promise<ProviderSettings>;
    keyStatus: (request: ConnectionKeyRequest) => Promise<ConnectionKeyStatusReply>;
    saveKey: (request: ConnectionKeySaveRequest) => Promise<ConnectionKeyResult>;
    removeKey: (request: ConnectionKeyRequest) => Promise<ConnectionKeyResult>;
    testResponses: (request: ConnectionTestRequest) => Promise<ConnectionTestReply>;
    testDecision: (request: ConnectionTestRequest) => Promise<ConnectionTestReply>;
    testSpeech: (request: SpeechConnectionTestRequest) => Promise<ConnectionTestReply>;
  };
};

const operations: AgentOperation[] = ['research', 'prepare', 'proposeProbe', 'observe', 'review'];
const failureCodes = [
  'invalid_input',
  'invalid_output',
  'invalid_bundle',
  'source_unavailable',
  'credential_required',
  'rate_limited',
  'provider_unavailable',
  'deadline',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exact(value: Record<string, unknown>, keys: readonly string[]) {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function exactOptional(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
) {
  const keys = [...required, ...optional];
  return required.every((key) => Object.hasOwn(value, key))
    && Object.keys(value).every((key) => keys.includes(key));
}

function isActivityTarget(value: unknown): boolean {
  if (!isRecord(value) || typeof value.kind !== 'string') return false;
  switch (value.kind) {
    case 'setup':
      return exact(value, ['kind', 'requestId', 'turnIndex'])
        && string(value.requestId, 1, 128)
        && Number.isSafeInteger(value.turnIndex) && Number(value.turnIndex) >= 0 && Number(value.turnIndex) < 40;
    case 'prepare':
    case 'review':
      return exact(value, ['kind', 'interviewId']) && string(value.interviewId, 1, 128);
    case 'prefetch':
      return exact(value, ['kind', 'interviewId', 'sequence'])
        && string(value.interviewId, 1, 128)
        && Number.isSafeInteger(value.sequence) && Number(value.sequence) >= 0;
    case 'turn':
      return exact(value, ['kind', 'interviewId', 'turnId'])
        && string(value.interviewId, 1, 128) && string(value.turnId, 1, 128);
    case 'askCoach':
      return exact(value, ['kind', 'interviewId', 'requestId'])
        && string(value.interviewId, 1, 128) && string(value.requestId, 1, 128);
    default:
      return false;
  }
}

function isActivityMeta(value: unknown): value is ActivityMeta | null {
  if (value === null) return true;
  if (!isRecord(value)
    || !Object.keys(value).every((key) => [
      'sourceCount', 'coveredCount', 'totalCount', 'followUp', 'errorCode', 'failureReason', 'failureCause', 'heading', 'body',
      'toolName', 'skillName', 'pageLabel', 'queryLabel', 'fileName',
      'decisionStatus', 'decisionSource', 'decisionOperation', 'decisionStartedAt', 'decisionEndedAt',
      'decisionDurationMs', 'decisionErrorCode',
    ].includes(key))) return false;
  return (value.sourceCount === undefined || (Number.isSafeInteger(value.sourceCount) && Number(value.sourceCount) >= 0 && Number(value.sourceCount) <= 10_000))
    && (value.coveredCount === undefined || (Number.isSafeInteger(value.coveredCount) && Number(value.coveredCount) >= 0 && Number(value.coveredCount) <= 10_000))
    && (value.totalCount === undefined || (Number.isSafeInteger(value.totalCount) && Number(value.totalCount) >= 0 && Number(value.totalCount) <= 10_000))
    && (value.followUp === undefined || typeof value.followUp === 'boolean')
    && (value.errorCode === undefined || (string(value.errorCode, 1, 64) && /^[a-z0-9_-]+$/i.test(value.errorCode)))
    && (value.failureReason === undefined || (
      string(value.failureReason, 1, 80)
      && isActivityFailureReason(value.failureReason)
    ))
    && (value.failureCause === undefined || (
      isRecord(value.failureCause)
      && exact(value.failureCause, [
        'kind', 'code', ...(value.failureCause.httpStatus !== undefined ? ['httpStatus'] : []),
        ...(value.failureCause.providerCode !== undefined ? ['providerCode'] : []), 'retryable',
      ])
      && ['http', 'timeout', 'transport', 'cancelled', 'limit', 'configuration', 'provider', 'query'].includes(String(value.failureCause.kind))
      && string(value.failureCause.code, 1, 64) && /^[a-z0-9_-]+$/i.test(value.failureCause.code)
      && (value.failureCause.httpStatus === undefined || (Number.isInteger(value.failureCause.httpStatus)
        && Number(value.failureCause.httpStatus) >= 400 && Number(value.failureCause.httpStatus) <= 599))
      && (value.failureCause.providerCode === undefined || (string(value.failureCause.providerCode, 1, 64)
        && /^[a-z0-9_.:-]+$/i.test(value.failureCause.providerCode)))
      && typeof value.failureCause.retryable === 'boolean'
    ))
    && (value.heading === undefined || string(value.heading, 1, 120))
    && (value.body === undefined || string(value.body, 0, 12_000))
    && (value.toolName === undefined || string(value.toolName, 1, 100))
    && (value.skillName === undefined || string(value.skillName, 1, 160))
    && (value.pageLabel === undefined || isSafeActivityPageLabel(value.pageLabel))
    && (value.queryLabel === undefined || isSafeActivityQueryLabel(value.queryLabel))
    && (value.fileName === undefined || string(value.fileName, 1, 1_000))
    && (value.decisionStatus === undefined
      || ['called', 'cached', 'not_called', 'failed', 'unavailable'].includes(String(value.decisionStatus)))
    && (value.decisionSource === undefined
      || value.decisionSource === 'decision-api' || value.decisionSource === 'cache')
    && (value.decisionOperation === undefined || value.decisionOperation === 'classify')
    && (value.decisionStartedAt === undefined || value.decisionStartedAt === null
      || string(value.decisionStartedAt, 1, 64))
    && (value.decisionEndedAt === undefined || value.decisionEndedAt === null
      || string(value.decisionEndedAt, 1, 64))
    && (value.decisionDurationMs === undefined || value.decisionDurationMs === null
      || (Number.isFinite(value.decisionDurationMs) && Number(value.decisionDurationMs) >= 0))
    && (value.decisionErrorCode === undefined || value.decisionErrorCode === null
      || (string(value.decisionErrorCode, 1, 64) && /^[a-z0-9_-]+$/i.test(value.decisionErrorCode)));
}

function isActivityStep(value: unknown): value is ActivityStep {
  if (!isRecord(value)
    || !exact(value, [
      'id', 'seq', 'scopeId', 'target', 'category', 'name',
      'status', 'startedAt', 'durationMs', 'meta',
    ])
    || !Number.isSafeInteger(value.seq) || Number(value.seq) < 0
    || !string(value.scopeId, 36, 36) || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.scopeId)
    || value.id !== `${value.scopeId}:${value.seq}`
    || !isActivityTarget(value.target)
    || !['skill', 'tool', 'local', 'reasoning'].includes(String(value.category))
    || typeof value.name !== 'string'
    || ![
      'setup-planner', 'interviewer/research', 'interviewer/prepare', 'interviewer/probe',
      'coach/observe', 'coach/review', 'coach/ask-coach',
      'web-search', 'web-fetch', 'browser-interaction', 'run-program', 'read-file',
      'search-files', 'find-files', 'decider', 'decision-api',
      'skill-invocation',
      'thinking',
      'sample-question', 'local-answer-score', 'local-review',
    ].includes(String(value.name))
    || !['running', 'completed', 'failed'].includes(String(value.status))
    || !Number.isFinite(value.startedAt) || Number(value.startedAt) < 0
    || !(value.durationMs === null || (Number.isFinite(value.durationMs) && Number(value.durationMs) >= 0))
    || !isActivityMeta(value.meta)) return false;
  const tool = value.name === 'web-search'
    || value.name === 'web-fetch'
    || value.name === 'browser-interaction'
    || value.name === 'run-program'
    || value.name === 'read-file'
    || value.name === 'search-files'
    || value.name === 'find-files'
    || value.name === 'decider'
    || value.name === 'decision-api'
    || value.name === 'skill-invocation';
  const local = value.name === 'sample-question'
    || value.name === 'local-answer-score'
    || value.name === 'local-review';
  const reasoning = value.name === 'thinking';
  const target = value.target as ActivityStep['target'];
  const meta = value.meta as ActivityMeta | null;
  const preparationReasoningIsSafe = !(target.kind === 'prepare' || target.kind === 'prefetch')
    || !reasoning
    || meta === null
    || (meta.heading === 'Reasoning' && meta.body === undefined);
  return value.category === (reasoning ? 'reasoning' : tool ? 'tool' : local ? 'local' : 'skill')
    && preparationReasoningIsSafe
    && (value.status === 'running'
      ? value.durationMs === null && (value.meta === null || value.meta.errorCode === undefined)
      : value.durationMs !== null && (value.status === 'failed'
        ? value.meta !== null && value.meta.errorCode !== undefined
        : value.meta === null || value.meta.errorCode === undefined));
}

export function isActivitySteps(value: unknown): value is readonly ActivityStep[] {
  if (!Array.isArray(value) || value.length > 100 || !value.every(isActivityStep)) return false;
  return value.every((step, index) => index === 0
    || (step.scopeId === value[0].scopeId && step.seq > value[index - 1].seq));
}

function hasActivities(value: Record<string, unknown>): boolean {
  return value.activities === undefined || isActivitySteps(value.activities);
}

export function assertActivitySteps(value: unknown): asserts value is readonly ActivityStep[] {
  if (!isActivitySteps(value)) throw new TypeError('Invalid activity list.');
}

export function assertActivityStep(value: unknown): asserts value is ActivityStep {
  if (!isActivityStep(value)) throw new TypeError('Invalid activity event.');
}

function isWindowStateReply(value: unknown): value is WindowStateReply {
  return isRecord(value)
    && exact(value, ['maximized', 'minimized'])
    && typeof value.maximized === 'boolean'
    && typeof value.minimized === 'boolean';
}

function string(value: unknown, min = 0, max = 12_000): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max;
}

function strings(value: unknown, maxCount: number, maxLength: number) {
  return Array.isArray(value) && value.length <= maxCount
    && value.every((item) => string(item, 1, maxLength));
}

function isAgentStatusReply(value: unknown): value is AgentStatusReply {
  if (!isRecord(value)
    || !exact(value, ['ready', 'revision', 'message', 'operations', 'backend'])
    || typeof value.ready !== 'boolean'
    || !(value.revision === null || (typeof value.revision === 'string' && /^[a-f0-9]{64}$/.test(value.revision)))
    || !string(value.message, 1, 200)
    || (value.backend !== 'fixture' && value.backend !== 'foundry')) return false;
  if (!value.ready) return value.revision === null && value.operations === null;
  if (typeof value.revision !== 'string' || !/^[a-f0-9]{64}$/.test(value.revision) || !isRecord(value.operations)) {
    return false;
  }
  const operationValues = value.operations;
  return exact(operationValues, operations) && operations.every((name) => {
    const operation = operationValues[name];
    const role: RoleId = name === 'research' || name === 'prepare' || name === 'proposeProbe'
      ? 'interviewer'
      : 'coach';
    return isRecord(operation)
      && exact(operation, ['agent', 'deadlineMs'])
      && operation.agent === role
      && Number.isInteger(operation.deadlineMs)
      && Number(operation.deadlineMs) > 0
      && Number(operation.deadlineMs) <= (name === 'research' ? 600_000 : 180_000);
  });
}

function isSpeechStatusReply(value: unknown): value is SpeechStatusReply {
  return isRecord(value)
    && exact(value, ['backend', 'ready', 'voice', 'locale'])
    && ['fixture', 'azure', 'unavailable'].includes(String(value.backend))
    && value.ready === (value.backend !== 'unavailable')
    && string(value.voice, 1, 120)
    && /^[A-Za-z0-9:._-]+$/.test(value.voice)
    && string(value.locale, 5, 5)
    && /^[a-z]{2}-[A-Z]{2}$/.test(value.locale);
}

function isSpeechSettings(value: unknown): value is SpeechSettings {
  return isRecord(value)
    && exact(value, ['speechEndpoint', 'speechRegion', 'speechLocale', 'speechVoice'])
    && validEndpointField(value.speechEndpoint)
    && string(value.speechRegion, 0, 63)
    && string(value.speechLocale, 5, 5)
    && /^[a-z]{2}-[A-Z]{2}$/.test(value.speechLocale)
    && string(value.speechVoice, 1, 120)
    && /^[A-Za-z0-9:._-]+$/.test(value.speechVoice);
}

function isSpeechStatusRequest(value: unknown) {
  if (value === undefined) return true;
  if (!isRecord(value)
    || !Object.keys(value).every((key) => key === 'settings' || key === 'interviewId')
    || Object.keys(value).length === 0) return false;
  return (value.settings === undefined || isSpeechSettings(value.settings))
    && (value.interviewId === undefined || string(value.interviewId, 1, 128));
}

function validEndpointField(value: unknown) {
  return string(value, 0, 500) && !/[\u0000-\u001f\u007f]/.test(value);
}

function isProviderSettings(value: unknown): value is ProviderSettings {
  return isRecord(value)
    && exactOptional(value, [
      'responsesEndpoint', 'responsesDeployment', 'decisionEndpoint', 'decisionDeployment',
      'decisionCoverageEnabled',
      'speechEndpoint', 'speechRegion', 'speechLocale', 'speechVoice', 'speechCoachVoice',
    ], ['decisionEnabledDefaultV2', 'modelProvider', 'localEndpoint', 'localDeployment', 'localManaged', 'localWebSearch', 'decisionProvider', 'localDecisionModel',
      'customEndpoint', 'customDeployment', 'customDecisionEndpoint', 'customDecisionDeployment', 'foundrySearch',
      'customDisplayName', 'customDecisionDisplayName', 'customWireApi', 'customDecisionWireApi'])
    && validEndpointField(value.responsesEndpoint)
    && string(value.responsesDeployment, 0, 128)
    && (value.modelProvider === undefined || value.modelProvider === 'azure' || value.modelProvider === 'local' || value.modelProvider === 'custom')
    && (value.customEndpoint === undefined || validEndpointField(value.customEndpoint))
    && (value.customDeployment === undefined || string(value.customDeployment, 0, 128))
    && (value.customDisplayName === undefined || string(value.customDisplayName, 0, 100))
    && (value.customWireApi === undefined || value.customWireApi === 'completions' || value.customWireApi === 'responses')
    && (value.localEndpoint === undefined || validEndpointField(value.localEndpoint))
    && (value.localDeployment === undefined || string(value.localDeployment, 0, 128))
    && (value.localManaged === undefined || value.localManaged === true)
    && (value.localWebSearch === undefined || value.localWebSearch === true)
    && (value.foundrySearch === undefined || value.foundrySearch === 'duckduckgo')
    && (value.decisionProvider === undefined || value.decisionProvider === 'azure' || value.decisionProvider === 'local' || value.decisionProvider === 'custom')
    && (value.customDecisionEndpoint === undefined || validEndpointField(value.customDecisionEndpoint))
    && (value.customDecisionDeployment === undefined || string(value.customDecisionDeployment, 0, 128))
    && (value.customDecisionDisplayName === undefined || string(value.customDecisionDisplayName, 0, 100))
    && (value.customDecisionWireApi === undefined || value.customDecisionWireApi === 'completions' || value.customDecisionWireApi === 'responses')
    && (value.localDecisionModel === undefined || string(value.localDecisionModel, 0, 128))
    && validEndpointField(value.decisionEndpoint)
    && string(value.decisionDeployment, 0, 128)
    && typeof value.decisionCoverageEnabled === 'boolean'
    && (value.decisionEnabledDefaultV2 === undefined || value.decisionEnabledDefaultV2 === true)
    && validEndpointField(value.speechEndpoint)
    && string(value.speechRegion, 0, 63)
    && string(value.speechLocale, 5, 5)
    && /^[a-z]{2}-[A-Z]{2}$/.test(value.speechLocale)
    && string(value.speechVoice, 1, 120)
    && /^[A-Za-z0-9:._-]+$/.test(value.speechVoice)
    && string(value.speechCoachVoice, 1, 120)
    && /^[A-Za-z0-9:._-]+$/.test(value.speechCoachVoice);
}

function isConnectionService(value: unknown): value is ConnectionService {
  return value === 'foundry' || value === 'decision' || value === 'speech' || value === 'custom-inference' || value === 'custom-decision'
    || value === 'custom-inference-headers' || value === 'custom-decision-headers';
}

function isConnectionErrorCode(value: unknown): value is ConnectionErrorCode {
  return [
    'endpoint_invalid',
    'key_required',
    'store_unavailable',
    'access_denied',
    'rate_limited',
    'timeout',
    'redirect_rejected',
    'provider_unavailable',
  ].includes(String(value));
}

function isConnectionKeyDraft(value: unknown): value is ConnectionKeyDraft {
  return string(value, 1, 4_096)
    && value.trim().length > 0
    && new TextEncoder().encode(value).byteLength <= 4_096
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function isConnectionKeyRequest(value: unknown): value is ConnectionKeyRequest {
  return isRecord(value)
    && exact(value, ['service', 'endpoint'])
    && isConnectionService(value.service)
    && string(value.endpoint, 1, 500)
    && !/[\u0000-\u001f\u007f]/.test(value.endpoint);
}

function isConnectionKeySaveRequest(value: unknown): value is ConnectionKeySaveRequest {
  return isRecord(value)
    && exact(value, ['service', 'endpoint', 'draftKey'])
    && isConnectionService(value.service)
    && string(value.endpoint, 1, 500)
    && !/[\u0000-\u001f\u007f]/.test(value.endpoint)
    && isConnectionKeyDraft(value.draftKey);
}

function isConnectionKeyStatusReply(value: unknown): value is ConnectionKeyStatusReply {
  if (!isRecord(value)
    || !(exact(value, ['configured']) || exact(value, ['configured', 'error']))
    || typeof value.configured !== 'boolean') return false;
  if (value.error === undefined) return true;
  return !value.configured && isConnectionErrorCode(value.error);
}

function isConnectionKeyResult(value: unknown): value is ConnectionKeyResult {
  if (!isRecord(value)
    || !(exact(value, ['ok']) || exact(value, ['ok', 'error']))
    || typeof value.ok !== 'boolean') return false;
  return value.ok ? value.error === undefined : isConnectionErrorCode(value.error);
}

function validTestDraft(value: Record<string, unknown>) {
  return value.draftKey === undefined || isConnectionKeyDraft(value.draftKey);
}

function isConnectionTestRequest(value: unknown): value is ConnectionTestRequest {
  return isRecord(value)
    && exactOptional(value, ['endpoint', 'deployment'], ['draftKey', 'provider', 'wireApi'])
    && (value.provider === undefined || value.provider === 'custom')
    && (value.wireApi === undefined || value.wireApi === 'completions' || value.wireApi === 'responses')
    && string(value.endpoint, 1, 500)
    && !/[\u0000-\u001f\u007f]/.test(value.endpoint)
    && string(value.deployment, 1, 128)
    && !/[\u0000-\u001f\u007f]/.test(value.deployment)
    && validTestDraft(value);
}

function isSpeechConnectionTestRequest(value: unknown): value is SpeechConnectionTestRequest {
  return isRecord(value)
    && (exact(value, ['endpoint', 'region', 'locale', 'voice'])
      || exact(value, ['endpoint', 'region', 'locale', 'voice', 'draftKey']))
    && string(value.endpoint, 1, 500)
    && !/[\u0000-\u001f\u007f]/.test(value.endpoint)
    && string(value.region, 0, 63)
    && string(value.locale, 5, 5)
    && /^[a-z]{2}-[A-Z]{2}$/.test(value.locale)
    && string(value.voice, 1, 120)
    && /^[A-Za-z0-9:._-]+$/.test(value.voice)
    && validTestDraft(value);
}

function isConnectionTestReply(value: unknown): value is ConnectionTestReply {
  if (!isRecord(value)
    || !(exact(value, ['ok', 'backend', 'message']) || exact(value, ['ok', 'backend', 'message', 'error']))
    || typeof value.ok !== 'boolean'
    || !['foundry', 'decision', 'speech'].includes(String(value.backend))
    || !string(value.message, 1, 200)) return false;
  return value.ok ? value.error === undefined : isConnectionErrorCode(value.error);
}

function isFoundryLocalModelStatusReply(value: unknown): value is FoundryLocalModelStatusReply {
  return isRecord(value)
    && exactOptional(value, ['backend', 'state', 'model', 'progress', 'cached', 'ready', 'message'], ['downloadMb'])
    && (value.downloadMb === undefined || (typeof value.downloadMb === 'number' && Number.isFinite(value.downloadMb) && value.downloadMb > 0))
    && ['foundry-local', 'fixture', 'unavailable'].includes(String(value.backend))
    && ['initializing', 'not-downloaded', 'downloading', 'loading', 'ready', 'error'].includes(String(value.state))
    && value.model === 'nemotron-speech-streaming-en-0.6b'
    && (value.progress === null || (typeof value.progress === 'number' && value.progress >= 0 && value.progress <= 100))
    && typeof value.cached === 'boolean'
    && typeof value.ready === 'boolean'
    && value.ready === (value.state === 'ready')
    && string(value.message, 1, 200);
}

function isFoundryLocalTestReply(value: unknown): value is FoundryLocalTestReply {
  return isRecord(value)
    && exact(value, ['ok', 'transcript', 'finalSegments'])
    && value.ok === true
    && string(value.transcript, 0, MAX_SPEECH_TEXT_LENGTH)
    && Number.isInteger(value.finalSegments)
    && Number(value.finalSegments) >= 0
    && Number(value.finalSegments) <= MAX_SPEECH_CAPTURE_SEGMENTS;
}

function isSpeechSynthesizeRequest(value: unknown): value is SpeechSynthesizeRequest {
  if (!isRecord(value)
    || !Object.keys(value).every((key) => ['text', 'settings', 'interviewId', 'role'].includes(key))
    || !Object.hasOwn(value, 'text')) return false;
  return string(value.text, 1, MAX_SPEECH_TEXT_LENGTH)
    && value.text.trim().length > 0
    && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value.text)
    && (value.settings === undefined || isSpeechSettings(value.settings))
    && (value.interviewId === undefined || string(value.interviewId, 1, 128))
    && (value.role === undefined || value.role === 'interviewer' || value.role === 'coach');
}

function isSpeechSynthesizeReply(value: unknown): value is SpeechSynthesizeReply {
  return isRecord(value)
    && exact(value, ['audio', 'mimeType'])
    && value.audio instanceof Uint8Array
    && value.audio.byteLength > 0
    && value.audio.byteLength <= MAX_SPEECH_AUDIO_BYTES
    && (value.mimeType === 'audio/wav' || value.mimeType === 'audio/mpeg');
}

function isSpeechCaptureStatusReply(value: unknown): value is SpeechCaptureStatusReply {
  return isRecord(value)
    && exact(value, ['backend', 'ready', 'locale'])
    && ['foundry-local', 'local', 'fixture'].includes(String(value.backend))
    && typeof value.ready === 'boolean'
    && value.ready === (value.backend !== 'local')
    && string(value.locale, 5, 5)
    && /^[a-z]{2}-[A-Z]{2}$/.test(value.locale);
}

function isSpeechCaptureSegment(value: unknown): value is SpeechCaptureSegment {
  return isRecord(value)
    && exact(value, ['sequence', 'text'])
    && Number.isInteger(value.sequence)
    && Number(value.sequence) >= 0
    && string(value.text, 1, MAX_SPEECH_TEXT_LENGTH);
}

function isSpeechCaptureFinished(value: unknown): value is SpeechCaptureFinished {
  if (!isRecord(value)
    || !exact(value, ['status', 'text', 'segments', 'input'])
    || !['completed', 'deadline', 'cancelled'].includes(String(value.status))
    || !string(value.text, 0, MAX_SPEECH_TEXT_LENGTH)
    || !isRecord(value.input)
    || !exact(value.input, ['frames', 'bytes', 'nonSilentFrames'])
    || !Number.isInteger(value.input.frames)
    || Number(value.input.frames) < 0
    || Number(value.input.frames) > MAX_SPEECH_CAPTURE_BYTES / 2
    || !Number.isInteger(value.input.bytes)
    || Number(value.input.bytes) < 0
    || Number(value.input.bytes) > MAX_SPEECH_CAPTURE_BYTES
    || !Number.isInteger(value.input.nonSilentFrames)
    || Number(value.input.nonSilentFrames) < 0
    || Number(value.input.nonSilentFrames) > Number(value.input.frames)
    || !Array.isArray(value.segments)
    || value.segments.length > MAX_SPEECH_CAPTURE_SEGMENTS
    || !value.segments.every(isSpeechCaptureSegment)) return false;
  const segments = value.segments as SpeechCaptureSegment[];
  return segments.every((segment, index) => segment.sequence === index)
    && value.text === segments.map(({ text }) => text).join(' ');
}

function isSpeechCaptureEvent(value: unknown): value is SpeechCaptureEvent {
  if (!isRecord(value) || typeof value.type !== 'string') return false;
  if (value.type === 'ready') {
    return exact(value, ['type', 'backend'])
      && (value.backend === 'foundry-local' || value.backend === 'fixture');
  }
  if (value.type === 'partial') {
    return exact(value, ['type', 'text']) && string(value.text, 1, MAX_SPEECH_TEXT_LENGTH);
  }
  if (value.type === 'final') {
    return exact(value, ['type', 'sequence', 'text'])
      && isSpeechCaptureSegment({ sequence: value.sequence, text: value.text });
  }
  if (value.type === 'finished') {
    return exact(value, ['type', 'status', 'text', 'segments', 'input'])
      && isSpeechCaptureFinished({
        status: value.status,
        text: value.text,
        segments: value.segments,
        input: value.input,
      });
  }
  if (value.type === 'error') {
    return exact(value, ['type', 'code'])
      && ['busy', 'unavailable', 'invalid_frame', 'out_of_order', 'too_large', 'stopped'].includes(String(value.code));
  }
  return false;
}

function isSpeechCaptureClientMessage(value: unknown): value is SpeechCaptureClientMessage {
  if (!isRecord(value) || typeof value.type !== 'string') return false;
  if (value.type === 'finish') {
    return exact(value, ['type', 'lastSequence'])
      && Number.isInteger(value.lastSequence)
      && Number(value.lastSequence) >= -1
      && Number(value.lastSequence) < MAX_SPEECH_CAPTURE_BYTES / 2;
  }
  if (value.type === 'cancel') return exact(value, ['type']);
  return value.type === 'frame'
    && exact(value, ['type', 'sequence', 'pcm'])
    && Number.isInteger(value.sequence)
    && Number(value.sequence) >= 0
    && value.pcm instanceof ArrayBuffer
    && value.pcm.byteLength > 0
    && value.pcm.byteLength <= MAX_SPEECH_FRAME_BYTES
    && value.pcm.byteLength % 2 === 0;
}

function isPrepareRequest(value: unknown): value is PrepareRequest {
  if (!isRecord(value)
    || !exactOptional(value, [
      'interviewId', 'publicContext', 'interviewType',
      'brief', 'questionCount', 'publicLinks', 'privateExcerpts', 'providerSettings',
    ], ['maxFollowUpsPerQuestion', 'restore', 'sample', 'setupConversationId', 'mode', 'drill'])
    || !string(value.interviewId, 1, 128)
    || !isRecord(value.publicContext)
    || !exact(value.publicContext, ['company', 'role'])
    || !string(value.publicContext.company, 1, 200)
    || !string(value.publicContext.role, 1, 200)
    || !string(value.interviewType, 0, 80)
    || !string(value.brief, 0, 10_000)
    || !Number.isInteger(value.questionCount)
    || Number(value.questionCount) < 1
    || Number(value.questionCount) > 20
    || !Array.isArray(value.publicLinks)
    || value.publicLinks.length > 10
    || !value.publicLinks.every((link: unknown) => isRecord(link)
      && exact(link, ['url'])
      && string(link.url, 1, 2048))
    || !Array.isArray(value.privateExcerpts)
    || value.privateExcerpts.length > 30) return false;
  if (value.setupConversationId !== undefined
    && (!string(value.setupConversationId, 1, 128)
      || !/^[A-Za-z0-9:_-]+$/.test(value.setupConversationId))) return false;
  if (!isProviderSettings(value.providerSettings)) return false;
  if (value.maxFollowUpsPerQuestion !== undefined
    && (!Number.isInteger(value.maxFollowUpsPerQuestion)
      || Number(value.maxFollowUpsPerQuestion) < 0
      || Number(value.maxFollowUpsPerQuestion) > MAX_FOLLOW_UPS_PER_QUESTION)) return false;
  if (value.sample !== undefined && typeof value.sample !== 'boolean') return false;
  if (value.mode !== undefined && !['interview', 'case', 'writing'].includes(String(value.mode))) return false;
  if (value.drill !== undefined
    && (!isRecord(value.drill) || !exact(value.drill, ['question'])
      || !isPracticeQuestion(value.drill.question))) return false;
  if (value.restore !== undefined && !isRestoreState(value.restore)) return false;
  const ids = new Set<string>();
  return value.privateExcerpts.every((excerpt: unknown) => {
    if (!isRecord(excerpt)
      || !exactOptional(excerpt, ['id', 'label', 'locator', 'text'],
        ['contentHash', 'extractionStatus', 'extractionReason'])
      || !string(excerpt.id, 1, 128)
      || ids.has(excerpt.id)
      || !string(excerpt.label, 1, 300)
      || !string(excerpt.locator, 1, 300)
      || typeof excerpt.text !== 'string'
      || excerpt.text.length > MAX_PACKET_CHARS
      || (excerpt.text.length === 0 && excerpt.extractionStatus !== 'failed'
        && excerpt.extractionStatus !== 'empty')
      || (excerpt.contentHash !== undefined
        && (!string(excerpt.contentHash, 64, 64) || !/^[a-f0-9]{64}$/i.test(excerpt.contentHash)))
      || (excerpt.extractionStatus !== undefined
        && !['complete', 'partial', 'failed', 'empty'].includes(String(excerpt.extractionStatus)))
      || (excerpt.extractionReason !== undefined && !string(excerpt.extractionReason, 1, 200))) return false;
    ids.add(excerpt.id);
    return true;
  });
}

function isSourcedClaim(value: unknown, supplied = false) {
  return isRecord(value)
    && exactOptional(value, ['id', 'text', 'sourceId', 'quote'], supplied ? ['packetKind', 'packetField'] : [])
    && string(value.id, 1, 128)
    && string(value.text, 1, 2000)
    && string(value.sourceId, 1, 128)
    && string(value.quote, 0, 2000)
    && ((value.packetKind === undefined && value.packetField === undefined)
      || (supplied && packetFieldMatches(value.packetKind, value.packetField)));
}

function isRoleBrief(value: unknown): value is RoleBrief {
  if (!isRecord(value)
    || !Object.keys(value).every((key) => [
      'roleScope', 'seniority', 'competencies', 'employerClaims', 'frameworkClaims',
      'suppliedClaims', 'generalSuggestions', 'gaps', 'sourceStatus', 'stage',
    ].includes(key))
    || !string(value.roleScope, 1, 500)
    || !string(value.seniority, 1, 200)
    || (value.stage !== undefined && !string(value.stage, 1, 200))
    || !Array.isArray(value.competencies)
    || value.competencies.length > 30
    || !value.competencies.every((competency: unknown) => isRecord(competency)
      && exact(competency, ['id', 'name', 'claimIds'])
      && string(competency.id, 1, 128)
      && string(competency.name, 1, 300)
      && strings(competency.claimIds, 40, 128))
    || !Array.isArray(value.employerClaims)
    || value.employerClaims.length > 60
    || !value.employerClaims.every((claim: unknown) => isSourcedClaim(claim))
    || (value.frameworkClaims !== undefined
      && (!Array.isArray(value.frameworkClaims)
        || value.frameworkClaims.length > 12
        || !value.frameworkClaims.every((claim: unknown) => isSourcedClaim(claim))))
    || !Array.isArray(value.suppliedClaims)
    || value.suppliedClaims.length > 60
    || !value.suppliedClaims.every((claim: unknown) => isSourcedClaim(claim, true))
    || !Array.isArray(value.generalSuggestions)
    || value.generalSuggestions.length > 40
    || !value.generalSuggestions.every((suggestion: unknown) => isRecord(suggestion)
      && exact(suggestion, ['id', 'text', 'label'])
      && string(suggestion.id, 1, 128)
      && string(suggestion.text, 1, 2000)
      && suggestion.label === 'general')
    || !strings(value.gaps, 40, 500)
    || !['grounded', 'general_only', 'missing_sources'].includes(String(value.sourceStatus))) return false;
  return Object.hasOwn(value, 'roleScope')
    && Object.hasOwn(value, 'seniority')
    && Object.hasOwn(value, 'competencies')
    && Object.hasOwn(value, 'employerClaims')
    && Object.hasOwn(value, 'suppliedClaims')
    && Object.hasOwn(value, 'generalSuggestions')
    && Object.hasOwn(value, 'gaps')
    && Object.hasOwn(value, 'sourceStatus');
}

// One short label per source the role brief cites; nothing else crosses with it.
function isSourceLabels(value: unknown, roleBrief: RoleBrief): value is Record<string, string> {
  if (!isRecord(value)) return false;
  const sourceIds = new Set([
    ...roleBrief.employerClaims,
    ...(roleBrief.frameworkClaims ?? []),
    ...roleBrief.suppliedClaims,
  ].map(({ sourceId }) => sourceId));
  return Object.entries(value).every(([sourceId, label]) => sourceIds.has(sourceId) && string(label, 1, 120));
}

function isPracticeQuestion(value: unknown): value is PracticeQuestion {
  if (!isRecord(value)
    || !exact(value, ['id', 'text', 'competency', 'difficulty', 'claimIds', 'generic', 'followUpIntent', 'anchors'])
    || !string(value.id, 1, 128)
    || !string(value.text, 1, 1200)
    || !string(value.competency, 1, 300)
    || !['introductory', 'intermediate', 'advanced'].includes(String(value.difficulty))
    || !strings(value.claimIds, 40, 128)
    || typeof value.generic !== 'boolean'
    || !(value.followUpIntent === null || string(value.followUpIntent, 0, 500))
    || !Array.isArray(value.anchors)
    || value.anchors.length < 1
    || value.anchors.length > 10) return false;
  const ids = new Set<string>();
  return value.anchors.every((anchor: unknown) => {
    if (!isRecord(anchor)
      || !exact(anchor, ['id', 'label', 'coveredWhen', 'partialWhen'])
      || !string(anchor.id, 1, 128)
      || ids.has(anchor.id)
      || !string(anchor.label, 1, 300)
      || !string(anchor.coveredWhen, 1, 500)
      || !string(anchor.partialWhen, 1, 500)) return false;
    ids.add(anchor.id);
    return true;
  });
}

function isRestoreState(value: unknown): value is NonNullable<PrepareRequest['restore']> {
  if (!isRecord(value)
    || !exact(value, [
      'bundleRevision', 'evidenceRevision', 'rubricVersion', 'questions', 'answeredTurns',
      'nextQuestionIndex', 'roleBrief', 'sourceCount', 'sourceStatus', 'warnings',
      ...(value.evaluationObservationsByTurnId === undefined ? [] : ['evaluationObservationsByTurnId']),
      ...(value.sourceLabels === undefined ? [] : ['sourceLabels']),
    ])
    || typeof value.bundleRevision !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.bundleRevision)
    || !string(value.evidenceRevision, 1, 128)
    || !string(value.rubricVersion, 1, 128)
    || !Array.isArray(value.questions)
    || value.questions.length < 1
    || value.questions.length > 200
    || !value.questions.every(isPracticeQuestion)
    || !Array.isArray(value.answeredTurns)
    || value.answeredTurns.length > 200
    || !value.answeredTurns.every(isSubmittedTurn)
    || !Number.isInteger(value.nextQuestionIndex)
    || Number(value.nextQuestionIndex) < value.answeredTurns.length
    || Number(value.nextQuestionIndex) > Number(value.questions.length)
    || !isRoleBrief(value.roleBrief)
    || (value.sourceLabels !== undefined && !isSourceLabels(value.sourceLabels, value.roleBrief))
    || !Number.isInteger(value.sourceCount)
    || Number(value.sourceCount) < 0
    || Number(value.sourceCount) > 30
    || !['grounded', 'general_only', 'missing_sources'].includes(String(value.sourceStatus))
    || !Array.isArray(value.warnings)
    || value.warnings.length > 20
    || !value.warnings.every(isAgentIssue)) return false;
  if (value.evaluationObservationsByTurnId !== undefined) {
    if (!isRecord(value.evaluationObservationsByTurnId)
      || Object.keys(value.evaluationObservationsByTurnId).length > 200) return false;
    const turns = new Map((value.answeredTurns as SubmittedTurn[]).map((turn) => [turn.turnId, turn]));
    if (Object.entries(value.evaluationObservationsByTurnId).some(([turnId, saved]) =>
      !turns.has(turnId)
      || !isRecord(saved)
      || !exact(saved, ['status', 'observations', 'feedback'])
      || !['completed', 'timeout', 'unavailable'].includes(String(saved.status))
      || !Array.isArray(saved.observations)
      || saved.observations.length > 200
      || !(saved.feedback === null
        || (isCoachFeedbackShape(saved.feedback, turns.get(turnId)!)
          && (saved.feedback.strength === null || string(saved.feedback.strength, 0, 1000))
          && (saved.feedback.improvement === null || string(saved.feedback.improvement, 0, 1000))))
      || (saved.status === 'completed' && saved.feedback === null)
      || !saved.observations.every((observation: unknown) =>
        isObservation(observation)
        && observation.provenance.turnId === turnId
        && observation.provenance.answerVersion === turns.get(turnId)!.committedAnswer.version
        && observation.questionId === turns.get(turnId)!.question.id
        && turns.get(turnId)!.rubric.some(({ id }) => id === observation.anchorId)))) return false;
  }
  return new Set(value.questions.map(({ id }) => id)).size === value.questions.length;
}

function isAgentIssue(value: unknown): value is AgentIssue {
  return isRecord(value)
    && exact(value, ['code', 'message', 'retryable'])
    && failureCodes.includes(String(value.code))
    && string(value.message, 1, 500)
    && typeof value.retryable === 'boolean';
}

function isPrepareReply(value: unknown, request: PrepareRequest): value is PrepareReply {
  if (!isRecord(value)
    || !exactOptional(value, [
      'interviewId', 'bundleRevision', 'evidenceRevision', 'rubricVersion',
      'questions', 'sourceCount', 'sourceStatus', 'warnings', 'backend', 'roleBrief',
    ], ['activities', 'sourceLabels'])
    || !hasActivities(value)
    || value.interviewId !== request.interviewId
    || typeof value.bundleRevision !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.bundleRevision)
    || !string(value.evidenceRevision, 1, 128)
    || !string(value.rubricVersion, 1, 128)
    || !Array.isArray(value.questions)
    || value.questions.length !== (request.restore?.questions.length ?? 1)
    || !Number.isInteger(value.sourceCount)
    || Number(value.sourceCount) < 0
    || Number(value.sourceCount) > 30
    || !['grounded', 'general_only', 'missing_sources'].includes(String(value.sourceStatus))
    || !Array.isArray(value.warnings)
    || value.warnings.length > 20
    || !value.warnings.every(isAgentIssue)
    || (value.backend !== 'fixture' && value.backend !== 'foundry')
    || !isRoleBrief(value.roleBrief)
    || (value.sourceLabels !== undefined && !isSourceLabels(value.sourceLabels, value.roleBrief))) return false;
  const ids = new Set<string>();
  const text = new Set<string>();
  return value.questions.every((question: unknown) => {
    const normalized = isPracticeQuestion(question)
      ? question.text.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US')
      : null;
    if (!isPracticeQuestion(question) || ids.has(question.id) || normalized === null
      || (!request.restore && text.has(normalized))) return false;
    ids.add(question.id);
    text.add(normalized);
    return true;
  });
}

function isPrefetchRequest(value: unknown): value is PrefetchRequest {
  return isRecord(value)
    && exact(value, [
      'interviewId', 'bundleRevision', 'evidenceRevision', 'rubricVersion', 'afterQuestionId', 'sequence',
    ])
    && string(value.interviewId, 1, 128)
    && typeof value.bundleRevision === 'string'
    && /^[a-f0-9]{64}$/.test(value.bundleRevision)
    && string(value.evidenceRevision, 1, 128)
    && string(value.rubricVersion, 1, 128)
    && string(value.afterQuestionId, 1, 128)
    && Number.isSafeInteger(value.sequence)
    && Number(value.sequence) >= 0;
}

function isPrefetchReply(value: unknown, request: PrefetchRequest): value is PrefetchReply {
  if (!isRecord(value)
    || !exactOptional(value, [
      'interviewId', 'bundleRevision', 'evidenceRevision', 'rubricVersion', 'afterQuestionId',
      'sequence', 'status', 'question',
    ], ['activities'])
    || !hasActivities(value)
    || !isPrefetchRequest({
      interviewId: value.interviewId,
      bundleRevision: value.bundleRevision,
      evidenceRevision: value.evidenceRevision,
      rubricVersion: value.rubricVersion,
      afterQuestionId: value.afterQuestionId,
      sequence: value.sequence,
    })
    || (Object.keys(request) as (keyof PrefetchRequest)[]).some((key) => value[key] !== request[key])
    || !['completed', 'failed', 'stale'].includes(String(value.status))) return false;
  return value.question === null || (value.status === 'completed' && isPracticeQuestion(value.question));
}

function isCancelPrefetchRequest(value: unknown): value is CancelPrefetchRequest {
  if (!isRecord(value)
    || !exact(value, ['interviewId', 'bundleRevision', 'evidenceRevision', 'rubricVersion', 'sequence'])) return false;
  return isPrefetchRequest({ ...value, afterQuestionId: 'cancel' });
}

function isCancelPrefetchReply(value: unknown, request: CancelPrefetchRequest): value is CancelPrefetchReply {
  return isRecord(value)
    && exact(value, ['interviewId', 'sequence', 'cancelled'])
    && value.interviewId === request.interviewId
    && value.sequence === request.sequence
    && value.cancelled === true;
}

function isSubmittedTurn(value: unknown): value is SubmittedTurn {
  if (!isRecord(value)
    || !exactOptional(value, [
      'interviewId', 'turnId', 'question', 'rubric', 'committedAnswer',
      'evidenceRevision', 'bundleRevision', 'rubricVersion',
    ], ['replacesTurn', 'mode'])
    || !string(value.interviewId, 1, 128)
    || !string(value.turnId, 1, 128)
    || !isRecord(value.question)
    || !exact(value.question, ['id', 'text'])
    || !string(value.question.id, 1, 128)
    || !string(value.question.text, 1, 1200)
    || !Array.isArray(value.rubric)
    || value.rubric.length < 1
    || value.rubric.length > 10
    || !isRecord(value.committedAnswer)
    || !exact(value.committedAnswer, ['version', 'text'])
    || !string(value.committedAnswer.version, 1, 128)
    || !string(value.committedAnswer.text, 1, 12_000)
    || !string(value.evidenceRevision, 1, 128)
    || typeof value.bundleRevision !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.bundleRevision)
    || !string(value.rubricVersion, 1, 128)) return false;
  if (value.replacesTurn !== undefined
    && (!isRecord(value.replacesTurn)
      || !exact(value.replacesTurn, ['turnId', 'answerVersion'])
      || !string(value.replacesTurn.turnId, 1, 128)
      || !string(value.replacesTurn.answerVersion, 1, 128))) return false;
  if (value.mode !== undefined && !['interview', 'case', 'writing'].includes(String(value.mode))) return false;
  const ids = new Set<string>();
  return value.rubric.every((anchor: unknown) => {
    if (!isRecord(anchor)
      || !exact(anchor, ['id', 'label', 'coveredWhen', 'partialWhen'])
      || !string(anchor.id, 1, 128)
      || ids.has(anchor.id)
      || !string(anchor.label, 1, 300)
      || !string(anchor.coveredWhen, 1, 500)
      || !string(anchor.partialWhen, 1, 500)) return false;
    ids.add(anchor.id);
    return true;
  });
}

function isCoachAskRequest(value: unknown): value is CoachAskRequest {
  if (!isRecord(value)
    || !exactOptional(value, [
      'interviewId', 'requestId', 'bundleRevision', 'evidenceRevision',
      'rubricVersion', 'question', 'rubric', 'message',
    ], ['history'])
    || !string(value.interviewId, 1, 128)
    || !string(value.requestId, 1, 128)
    || typeof value.bundleRevision !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.bundleRevision)
    || !string(value.evidenceRevision, 1, 128)
    || !string(value.rubricVersion, 1, 128)
    || !isRecord(value.question)
    || !exact(value.question, ['id', 'text'])
    || !string(value.question.id, 1, 128)
    || !string(value.question.text, 1, 1200)
    || !Array.isArray(value.rubric)
    || value.rubric.length < 1
    || value.rubric.length > 10
    || !string(value.message, 1, 4_000)
    || (value.history !== undefined
      && (!Array.isArray(value.history) || value.history.length > 6
        || !value.history.every((turn: unknown) =>
          isRecord(turn)
          && exact(turn, ['role', 'text'])
          && (turn.role === 'user' || turn.role === 'coach')
          && string(turn.text, 1, 4_000))))) return false;
  const ids = new Set<string>();
  return value.rubric.every((anchor: unknown) => {
    if (!isRecord(anchor)
      || !exact(anchor, ['id', 'label', 'coveredWhen', 'partialWhen'])
      || !string(anchor.id, 1, 128)
      || ids.has(anchor.id)
      || !string(anchor.label, 1, 300)
      || !string(anchor.coveredWhen, 1, 500)
      || !string(anchor.partialWhen, 1, 500)) return false;
    ids.add(anchor.id);
    return true;
  });
}

function isCoachAskReply(value: unknown, request: CoachAskRequest): value is CoachAskReply {
  return isRecord(value)
    && exactOptional(value, ['key', 'bundleRevision', 'evidenceRevision', 'rubricVersion', 'text'], ['activities'])
    && hasActivities(value)
    && isRecord(value.key)
    && exact(value.key, ['interviewId', 'requestId', 'questionId'])
    && value.key.interviewId === request.interviewId
    && value.key.requestId === request.requestId
    && value.key.questionId === request.question.id
    && value.bundleRevision === request.bundleRevision
    && value.evidenceRevision === request.evidenceRevision
    && value.rubricVersion === request.rubricVersion
    && string(value.text, 1, 4_000);
}

/**
 * Returns the name of the first reply field that fails the contract, or null.
 * A follow-up turn can ask about any anchor of its base question, but its own
 * rubric holds only one anchor. The main process passes the base question's
 * anchor ids. The bridge does not know them, so for a follow-up turn it checks
 * only the anchor id shape.
 */
export function submitTurnReplyProblem(
  value: unknown,
  request: SubmittedTurn,
  followUpAnchorIds?: readonly string[],
): string | null {
  if (!isRecord(value)
    || !exactOptional(value, ['key', 'bundleRevision', 'status', 'followUp'], ['activities'])) return 'reply';
  if (!hasActivities(value)) return 'activities';
  if (!isRecord(value.key)
    || !exact(value.key, ['interviewId', 'turnId', 'answerVersion', 'operation'])
    || value.key.interviewId !== request.interviewId
    || value.key.turnId !== request.turnId
    || value.key.answerVersion !== request.committedAnswer.version
    || value.key.operation !== 'proposeProbe') return 'key';
  if (value.bundleRevision !== request.bundleRevision) return 'bundleRevision';
  if (!['completed', 'deadline', 'failed', 'stale'].includes(String(value.status))) return 'status';
  const followUp = value.followUp;
  if (followUp === null) return null;
  if (value.status !== 'completed') return 'status';
  if (!isRecord(followUp) || !exact(followUp, ['anchorId', 'text'])) return 'followUp';
  const anchorIds = followUpAnchorIds
    ?? (request.question.id.startsWith('followup-') ? null : request.rubric.map(({ id }) => id));
  if (!string(followUp.anchorId, 1, 128)
    || (anchorIds !== null && !anchorIds.includes(followUp.anchorId))) return 'followUp.anchorId';
  if (!string(followUp.text, 1, 500)) return 'followUp.text';
  return null;
}

function isCoverageReply(value: unknown, request: SubmittedTurn): value is CoverageReply {
  if (!isRecord(value)
    || !exactOptional(value, [
      'key', 'bundleRevision', 'evidenceRevision', 'rubricVersion',
      'source', 'coveredAnchorIds',
    ], ['activities'])
    || !hasActivities(value)
    || !isRecord(value.key)
    || !exact(value.key, ['interviewId', 'turnId', 'answerVersion', 'questionId'])
    || value.key.interviewId !== request.interviewId
    || value.key.turnId !== request.turnId
    || value.key.answerVersion !== request.committedAnswer.version
    || value.key.questionId !== request.question.id
    || value.bundleRevision !== request.bundleRevision
    || value.evidenceRevision !== request.evidenceRevision
    || value.rubricVersion !== request.rubricVersion
    || !['decision', 'coach', 'unavailable'].includes(String(value.source))
    || !Array.isArray(value.coveredAnchorIds)
    || value.coveredAnchorIds.length > request.rubric.length
    || new Set(value.coveredAnchorIds).size !== value.coveredAnchorIds.length) return false;
  return value.coveredAnchorIds.every((id: unknown) =>
    typeof id === 'string' && request.rubric.some((anchor) => anchor.id === id));
}

function isFeedbackLine(value: unknown) {
  return value === null || (string(value, 1, 1_000) && value.trim().length > 0);
}

function isMissedOpportunities(
  value: unknown,
): value is NonNullable<CoachFeedbackText['missedOpportunities']> {
  return Array.isArray(value) && value.length <= 10 && value.every((item: unknown) =>
    isRecord(item)
    && exactOptional(item, ['anchorId', 'text'], ['claimId', 'source'])
    && string(item.anchorId, 1, 128)
    && string(item.text, 1, 1_000)
    && item.text.trim().length > 0
    && (item.claimId === undefined || string(item.claimId, 1, 128))
    && (item.source === undefined || (string(item.source, 1, 120) && item.source.trim().length > 0)));
}

function isAnswerStructure(
  value: unknown,
  rubric: readonly { id: string }[],
): value is NonNullable<CoachFeedbackText['answerStructure']> | undefined {
  if (value === undefined) return true;
  return Array.isArray(value) && value.length <= 10
    && new Set(value.map((item) => isRecord(item) ? item.anchorId : item)).size === value.length
    && value.every((item: unknown) =>
      isRecord(item)
      && exact(item, ['anchorId', 'text'])
      && rubric.some(({ id }) => id === item.anchorId)
      && string(item.text, 1, 600)
      && item.text.trim().length > 0);
}

function isAnswerRewrite(
  value: unknown,
  answer: string,
): value is CoachFeedbackText['rewrite'] {
  if (value === undefined || value === null) return true;
  return isRecord(value)
    && exact(value, ['text', 'evidenceSpans'])
    && string(value.text, 1, 1_500)
    && value.text.trim().length > 0
    && Array.isArray(value.evidenceSpans)
    && value.evidenceSpans.length > 0
    && value.evidenceSpans.length <= 10
    && value.evidenceSpans.every((span: unknown) =>
      isRecord(span)
      && exact(span, ['start', 'end', 'quote'])
      && Number.isInteger(span.start)
      && Number.isInteger(span.end)
      && Number(span.start) >= 0
      && Number(span.end) > Number(span.start)
      && typeof span.quote === 'string'
      && answer.slice(Number(span.start), Number(span.end)) === span.quote);
}

// Field shape shared by live Coach replies and the feedback saved for a restore.
function isCoachFeedbackShape(
  value: unknown,
  turn: Pick<SubmittedTurn, 'rubric' | 'committedAnswer'>,
): value is CoachFeedbackText {
  return isRecord(value)
    && exactOptional(value, ['strength', 'improvement', 'missedOpportunities'], ['answerStructure', 'rewrite'])
    && isMissedOpportunities(value.missedOpportunities)
    && isAnswerStructure(value.answerStructure, turn.rubric)
    && isAnswerRewrite(value.rewrite, turn.committedAnswer.text);
}

function isCoachFeedbackReply(value: unknown, request: SubmittedTurn): value is CoachFeedbackReply {
  if (!isRecord(value)
    || !exactOptional(value, [
      'key', 'bundleRevision', 'evidenceRevision', 'rubricVersion', 'status', 'feedback',
    ], ['observations'])
    || !isRecord(value.key)
    || !exact(value.key, ['interviewId', 'turnId', 'answerVersion', 'questionId'])
    || value.key.interviewId !== request.interviewId
    || value.key.turnId !== request.turnId
    || value.key.answerVersion !== request.committedAnswer.version
    || value.key.questionId !== request.question.id
    || value.bundleRevision !== request.bundleRevision
    || value.evidenceRevision !== request.evidenceRevision
    || value.rubricVersion !== request.rubricVersion) return false;
  const observationsValid = value.observations === undefined
    || (Array.isArray(value.observations)
      && value.observations.length <= 20
      && value.observations.every((observation: unknown) => isObservation(observation)
        && observation.answerId === request.turnId
        && observation.questionId === request.question.id
        && observation.provenance.answerVersion === request.committedAnswer.version));
  if (!observationsValid) return false;
  if (value.status === 'unavailable') return value.feedback === null;
  const feedback = value.feedback;
  if (value.status !== 'ready'
    || !isCoachFeedbackShape(feedback, request)
    || !isFeedbackLine(feedback.strength)
    || !isFeedbackLine(feedback.improvement)) return false;
  const missedOpportunities = feedback.missedOpportunities ?? [];
  return new Set(missedOpportunities.map(({ anchorId }) => anchorId)).size
      === missedOpportunities.length
    && missedOpportunities.every(({ anchorId }) =>
      request.rubric.some((anchor) => anchor.id === anchorId))
    && (feedback.strength !== null
      || feedback.improvement !== null
      || missedOpportunities.length > 0
      || Boolean(feedback.answerStructure?.length)
      || Boolean(feedback.rewrite));
}

function isReviewRequest(value: unknown): value is ReviewRequest {
  return isRecord(value)
    && exact(value, ['interviewId', 'bundleRevision', 'evidenceRevision', 'rubricVersion'])
    && string(value.interviewId, 1, 128)
    && typeof value.bundleRevision === 'string'
    && /^[a-f0-9]{64}$/.test(value.bundleRevision)
    && string(value.evidenceRevision, 1, 128)
    && string(value.rubricVersion, 1, 128);
}

function isObservation(value: unknown): value is Observation {
  if (!isRecord(value)
    || !exact(value, [
      'id', 'answerId', 'questionId', 'anchorId', 'rating', 'quote',
      'quoteRange', 'reason', 'provenance',
    ])
    || !string(value.id, 1, 512)
    || !string(value.answerId, 1, 128)
    || !string(value.questionId, 1, 128)
    || !string(value.anchorId, 1, 128)
    || !['covered', 'partial', 'missing', 'not_assessed'].includes(String(value.rating))
    || !(value.quote === null || string(value.quote, 1, 1000))
    || !string(value.reason, 1, 1000)
    || !(value.quoteRange === null || (isRecord(value.quoteRange)
      && exact(value.quoteRange, ['start', 'end'])
      && Number.isInteger(value.quoteRange.start)
      && Number(value.quoteRange.start) >= 0
      && Number.isInteger(value.quoteRange.end)
      && Number(value.quoteRange.end) >= Number(value.quoteRange.start)))) return false;
  const provenance = value.provenance;
  return isRecord(provenance)
    && exact(provenance, [
      'operation', 'interviewId', 'requestId', 'turnId', 'answerVersion',
      'evidenceRevision', 'bundleRevision', 'rubricVersion', 'roleId',
      'roleVersion', 'skillId', 'skillVersion', 'promptVersion', 'schemaVersion',
    ])
    && provenance.operation === 'observe'
    && provenance.roleId === 'coach'
    && provenance.skillId === 'observe'
    && string(provenance.interviewId, 1, 128)
    && string(provenance.requestId, 1, 128)
    && string(provenance.turnId, 1, 128)
    && string(provenance.answerVersion, 1, 128)
    && string(provenance.evidenceRevision, 1, 128)
    && string(provenance.bundleRevision, 1, 128)
    && string(provenance.rubricVersion, 1, 128)
    && string(provenance.roleVersion, 1, 128)
    && string(provenance.skillVersion, 1, 128)
    && string(provenance.promptVersion, 1, 128)
    && string(provenance.schemaVersion, 1, 128);
}

function isCoachingReview(value: unknown, observationIds: Set<string>): value is CoachingReview {
  if (!isRecord(value) || !exactOptional(value, ['keep', 'change', 'exercise'], ['rewrites'])) return false;
  const pointsValid = (['keep', 'change', 'exercise'] as const).every((category) => {
    const points = value[category];
    return Array.isArray(points) && points.length <= 30 && points.every((point: unknown) => {
      if (!isRecord(point) || !exact(point, ['observationIds', 'text'])
        || !Array.isArray(point.observationIds) || point.observationIds.length === 0
        || point.observationIds.length > 40 || !point.observationIds.every((id: unknown) =>
          string(id, 1, 512) && observationIds.has(id))
        || !string(point.text, 1, 1000)) return false;
      return true;
    });
  });
  return pointsValid && (value.rewrites === undefined
    || (Array.isArray(value.rewrites) && value.rewrites.length <= 10
      && value.rewrites.every((rewrite: unknown) => isRecord(rewrite)
        && exact(rewrite, ['questionId', 'answerId', 'observationIds', 'text', 'evidenceSpans'])
        && string(rewrite.questionId, 1, 128)
        && string(rewrite.answerId, 1, 128)
        && Array.isArray(rewrite.observationIds)
        && rewrite.observationIds.length > 0
        && rewrite.observationIds.length <= 40
        && rewrite.observationIds.every((id: unknown) =>
          string(id, 1, 512) && observationIds.has(id))
        && string(rewrite.text, 1, 1200)
        && Array.isArray(rewrite.evidenceSpans)
        && rewrite.evidenceSpans.length <= 20
        && rewrite.evidenceSpans.every((span: unknown) => isRecord(span)
          && exact(span, ['start', 'end', 'quote'])
          && Number.isInteger(span.start) && Number(span.start) >= 0
          && Number.isInteger(span.end) && Number(span.end) >= Number(span.start)
          && string(span.quote, 1, 12000)))));
}

function isReviewReply(value: unknown, request: ReviewRequest): value is ReviewReply | null {
  if (value === null) return true;
  if (!isRecord(value)
    || !exactOptional(value, [
      'interviewId', 'bundleRevision', 'evidenceRevision', 'rubricVersion',
      'review', 'observations',
    ], ['activities'])
    || !hasActivities(value)
    || value.interviewId !== request.interviewId
    || value.bundleRevision !== request.bundleRevision
    || value.evidenceRevision !== request.evidenceRevision
    || value.rubricVersion !== request.rubricVersion
    || !Array.isArray(value.observations)
    || value.observations.length < 1
    || value.observations.length > 200
    || !value.observations.every(isObservation)) return false;
  const ids = new Set((value.observations as Observation[]).map(({ id }) => id));
  return ids.size === value.observations.length
    && value.observations.every((item: Observation) =>
      item.provenance.interviewId === request.interviewId
      && item.provenance.bundleRevision === request.bundleRevision
      && item.provenance.evidenceRevision === request.evidenceRevision
      && item.provenance.rubricVersion === request.rubricVersion)
    && isCoachingReview(value.review, ids);
}

function isCloseRequest(value: unknown): value is CloseRequest {
  return isRecord(value) && exact(value, ['interviewId']) && string(value.interviewId, 1, 128);
}

function isCloseReply(value: unknown): value is CloseReply {
  return isRecord(value) && exact(value, ['closed']) && value.closed === true;
}

function isClearSetupRequest(value: unknown): value is ClearSetupRequest {
  return isRecord(value)
    && exact(value, ['conversationId'])
    && string(value.conversationId, 1, 128)
    && /^[A-Za-z0-9:_-]+$/.test(value.conversationId);
}

function isClearSetupReply(value: unknown): value is ClearSetupReply {
  return isRecord(value) && exact(value, ['cleared']) && value.cleared === true;
}

function isPacketExtractRequest(value: unknown): value is PacketExtractRequest {
  return isRecord(value)
    && exact(value, ['name', 'bytes'])
    && string(value.name, 1, 300)
    && value.name.trim().length > 0
    && !/[\u0000-\u001f\u007f]/.test(value.name)
    && /\.(?:txt|md|markdown|html|htm|pdf)$/i.test(value.name.trim())
    && value.bytes instanceof Uint8Array
    && value.bytes.byteLength > 0
    && value.bytes.byteLength <= MAX_PACKET_FILE_BYTES;
}

function isPacketExtractReply(value: unknown): value is PacketExtractReply {
  return isRecord(value)
    && exactOptional(value, ['text', 'truncated'], ['pageCount'])
    && string(value.text, 0, MAX_PACKET_CHARS)
    && typeof value.truncated === 'boolean'
    && (value.pageCount === undefined
      || (Number.isInteger(value.pageCount)
        && Number(value.pageCount) >= 0
        && Number(value.pageCount) <= 100_000));
}

export function assertPacketExtractRequest(value: unknown): asserts value is PacketExtractRequest {
  if (!isPacketExtractRequest(value)) throw new TypeError('Invalid interview packet request.');
}

export function assertPacketExtractReply(value: unknown): asserts value is PacketExtractReply {
  if (!isPacketExtractReply(value)) throw new TypeError('Invalid interview packet response.');
}

export function assertAgentStatusRequest(value: unknown): asserts value is undefined {
  if (value !== undefined) throw new TypeError('Invalid agent status request.');
}

export function assertWindowRequest(value: unknown): asserts value is undefined {
  if (value !== undefined) throw new TypeError('Invalid window request.');
}

export function assertWindowStateReply(value: unknown): asserts value is WindowStateReply {
  if (!isWindowStateReply(value)) throw new TypeError('Invalid window state response.');
}

export function assertDiagnosticLogStatusReply(
  value: unknown,
): asserts value is DiagnosticLogStatusReply {
  if (!isRecord(value)
    || !exact(value, ['directory', 'filename', 'writeError'])
    || !string(value.directory, 1, 4_096)
    || !string(value.filename, 1, 4_096)
    || !(
      value.writeError === null
      || ['directory_unavailable', 'entry_too_large', 'rotation_failed', 'write_failed']
        .includes(String(value.writeError))
    )) {
    throw new TypeError('Invalid diagnostic log status.');
  }
}

export function assertDiagnosticLogOpenReply(
  value: unknown,
): asserts value is DiagnosticLogOpenReply {
  if (!isRecord(value)
    || !exact(value, ['ok', 'message'])
    || typeof value.ok !== 'boolean'
    || !string(value.message, 1, 200)) {
    throw new TypeError('Invalid diagnostic log open response.');
  }
}

export function assertResearchBrowserBoundsRequest(
  value: unknown,
): asserts value is ResearchBrowserBoundsRequest {
  if (!isRecord(value)
    || !exact(value, ['readId', 'x', 'y', 'width', 'height', 'visible'])
    || !string(value.readId, 36, 36)
    || !/^[0-9a-f-]{36}$/i.test(value.readId)
    || ![value.x, value.y, value.width, value.height].every((number) =>
      typeof number === 'number' && Number.isFinite(number)
      && number >= -100_000 && number <= 100_000)
    || !Number.isFinite(Number(value.width)) || Number(value.width) <= 0
    || !Number.isFinite(Number(value.height)) || Number(value.height) <= 0
    || typeof value.visible !== 'boolean') {
    throw new TypeError('Invalid research browser bounds.');
  }
}

export function assertResearchBrowserCloseRequest(
  value: unknown,
): asserts value is ResearchBrowserCloseRequest {
  if (!isRecord(value) || !exact(value, ['readId'])
    || !string(value.readId, 36, 36)
    || !/^[0-9a-f-]{36}$/i.test(value.readId)) {
    throw new TypeError('Invalid research browser close request.');
  }
}

export function assertResearchBrowserReply(value: unknown) {
  if (!isRecord(value)
    || !(exact(value, ['active']) && value.active === true
      || exact(value, ['closed']) && value.closed === true)) {
    throw new TypeError('Invalid research browser response.');
  }
}

export function assertResearchBrowserStatus(value: unknown): asserts value is ResearchBrowserStatus {
  if (!isRecord(value)
    || !['readId', 'state', 'url', 'progress'].every((key) => Object.hasOwn(value, key))
    || !Object.keys(value).every((key) =>
      ['readId', 'state', 'url', 'progress', 'title', 'reason'].includes(key))
    || !string(value.readId, 36, 36)
    || !/^[0-9a-f-]{36}$/i.test(value.readId)
    || !['loading', 'reading', 'complete', 'partial', 'error'].includes(String(value.state))
    || !string(value.url, 1, 2_048)
    || !(value.progress === null || value.progress === 'indeterminate')
    || (value.title !== undefined && !string(value.title, 1, 300))
    || (value.reason !== undefined && !string(value.reason, 1, 200))) {
    throw new TypeError('Invalid research browser status.');
  }
}

export function assertAgentStatusReply(value: unknown): asserts value is AgentStatusReply {
  if (!isAgentStatusReply(value)) throw new TypeError('Invalid agent status response.');
}

export function assertSpeechStatusRequest(value: unknown): asserts value is undefined | SpeechStatusRequest {
  if (!isSpeechStatusRequest(value)) throw new TypeError('Invalid speech status request.');
}

export function assertSpeechStatusReply(value: unknown): asserts value is SpeechStatusReply {
  if (!isSpeechStatusReply(value)) throw new TypeError('Invalid speech status response.');
}

export function assertSpeechSynthesizeRequest(value: unknown): asserts value is SpeechSynthesizeRequest {
  if (!isSpeechSynthesizeRequest(value)) throw new TypeError('Invalid speech request.');
}

export function assertSpeechSynthesizeReply(value: unknown): asserts value is SpeechSynthesizeReply {
  if (!isSpeechSynthesizeReply(value)) throw new TypeError('Invalid speech response.');
}

export function assertSpeechCaptureStatusReply(value: unknown): asserts value is SpeechCaptureStatusReply {
  if (!isSpeechCaptureStatusReply(value)) throw new TypeError('Invalid speech capture status.');
}

export function assertProviderSettings(value: unknown): asserts value is ProviderSettings {
  if (!isProviderSettings(value)) throw new TypeError('Invalid provider settings.');
}

export function assertConnectionKeyRequest(value: unknown): asserts value is ConnectionKeyRequest {
  if (!isConnectionKeyRequest(value)) throw new TypeError('Invalid connection key request.');
}

export function assertConnectionKeySaveRequest(value: unknown): asserts value is ConnectionKeySaveRequest {
  if (!isConnectionKeySaveRequest(value)) throw new TypeError('Invalid connection key draft.');
}

export function assertConnectionKeyStatusReply(value: unknown): asserts value is ConnectionKeyStatusReply {
  if (!isConnectionKeyStatusReply(value)) throw new TypeError('Invalid connection key status.');
}

export function assertConnectionKeyResult(value: unknown): asserts value is ConnectionKeyResult {
  if (!isConnectionKeyResult(value)) throw new TypeError('Invalid connection key result.');
}

export function assertConnectionTestRequest(value: unknown): asserts value is ConnectionTestRequest {
  if (!isConnectionTestRequest(value)) throw new TypeError('Invalid connection test request.');
}

export function assertSpeechConnectionTestRequest(value: unknown): asserts value is SpeechConnectionTestRequest {
  if (!isSpeechConnectionTestRequest(value)) throw new TypeError('Invalid Speech connection test request.');
}

export function assertConnectionTestReply(value: unknown): asserts value is ConnectionTestReply {
  if (!isConnectionTestReply(value)) throw new TypeError('Invalid connection test response.');
}

export function assertFoundryLocalModelStatusReply(value: unknown): asserts value is FoundryLocalModelStatusReply {
  if (!isFoundryLocalModelStatusReply(value)) throw new TypeError('Invalid Foundry Local model status.');
}

export function assertFoundryLocalTestReply(value: unknown): asserts value is FoundryLocalTestReply {
  if (!isFoundryLocalTestReply(value)) throw new TypeError('Invalid Foundry Local test response.');
}

export function assertSpeechCaptureOpenRequest(value: unknown): asserts value is undefined {
  if (value !== undefined) throw new TypeError('Invalid speech capture request.');
}

export function assertSpeechCaptureClientMessage(value: unknown): asserts value is SpeechCaptureClientMessage {
  if (!isSpeechCaptureClientMessage(value)) throw new TypeError('Invalid speech capture message.');
}

export function assertSpeechCaptureEvent(value: unknown): asserts value is SpeechCaptureEvent {
  if (!isSpeechCaptureEvent(value)) throw new TypeError('Invalid speech capture response.');
}

export function assertPrepareRequest(value: unknown): asserts value is PrepareRequest {
  if (!isPrepareRequest(value)) throw new TypeError('Invalid interview preparation request.');
}

export function assertPrepareReply(value: unknown, request: PrepareRequest): asserts value is PrepareReply {
  if (!isPrepareReply(value, request)) throw new TypeError('Invalid interview preparation response.');
}

export function assertPrefetchRequest(value: unknown): asserts value is PrefetchRequest {
  if (!isPrefetchRequest(value)) throw new TypeError('Invalid question prefetch request.');
}

export function assertPrefetchReply(value: unknown, request: PrefetchRequest): asserts value is PrefetchReply {
  if (!isPrefetchReply(value, request)) throw new TypeError('Invalid question prefetch response.');
}

export function assertCancelPrefetchRequest(value: unknown): asserts value is CancelPrefetchRequest {
  if (!isCancelPrefetchRequest(value)) throw new TypeError('Invalid prefetch cancellation request.');
}

export function assertCancelPrefetchReply(value: unknown, request: CancelPrefetchRequest): asserts value is CancelPrefetchReply {
  if (!isCancelPrefetchReply(value, request)) throw new TypeError('Invalid prefetch cancellation response.');
}

export function assertSkipQuestionRequest(value: unknown): asserts value is SkipQuestionRequest {
  if (isRecord(value)) {
    const { questionId, ...identity } = value;
    if (string(questionId, 1, 128) && isReviewRequest(identity)) return;
  }
  throw new TypeError('Invalid skip question request.');
}

export function assertSubmitTurnRequest(value: unknown): asserts value is SubmittedTurn {
  if (!isSubmittedTurn(value)) throw new TypeError('Invalid submitted turn.');
}

export function assertSubmitTurnReply(
  value: unknown,
  request: SubmittedTurn,
  followUpAnchorIds?: readonly string[],
): asserts value is ProbeReply {
  if (submitTurnReplyProblem(value, request, followUpAnchorIds) !== null) {
    throw new TypeError('Invalid interviewer response.');
  }
}

export function assertCoverageReply(value: unknown, request: SubmittedTurn): asserts value is CoverageReply {
  if (!isCoverageReply(value, request)) throw new TypeError('Invalid Coach coverage response.');
}

export function assertCoachFeedbackReply(
  value: unknown,
  request: SubmittedTurn,
): asserts value is CoachFeedbackReply {
  if (!isCoachFeedbackReply(value, request)) throw new TypeError('Invalid Coach feedback response.');
}

export function assertCoachAskRequest(value: unknown): asserts value is CoachAskRequest {
  if (!isCoachAskRequest(value)) throw new TypeError('Invalid Coach message request.');
}

export function assertCoachAskReply(value: unknown, request: CoachAskRequest): asserts value is CoachAskReply {
  if (!isCoachAskReply(value, request)) throw new TypeError('Invalid Coach reply.');
}

export function assertReviewRequest(value: unknown): asserts value is ReviewRequest {
  if (!isReviewRequest(value)) throw new TypeError('Invalid review request.');
}

export function assertReviewReply(value: unknown, request: ReviewRequest): asserts value is ReviewReply | null {
  if (!isReviewReply(value, request)) throw new TypeError('Invalid review response.');
}

export function assertCloseRequest(value: unknown): asserts value is CloseRequest {
  if (!isCloseRequest(value)) throw new TypeError('Invalid interview close request.');
}

export function assertCloseReply(value: unknown): asserts value is CloseReply {
  if (!isCloseReply(value)) throw new TypeError('Invalid interview close response.');
}

export function assertClearSetupRequest(value: unknown): asserts value is ClearSetupRequest {
  if (!isClearSetupRequest(value)) throw new TypeError('Invalid setup clear request.');
}

export function assertClearSetupReply(value: unknown): asserts value is ClearSetupReply {
  if (!isClearSetupReply(value)) throw new TypeError('Invalid setup clear response.');
}
