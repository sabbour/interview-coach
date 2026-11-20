type AgentOperation = 'research' | 'prepare' | 'proposeProbe' | 'observe' | 'review';
type RoleId = 'interviewer' | 'coach';
type SourceStatus = 'grounded' | 'general_only' | 'missing_sources';
export const MAX_SPEECH_TEXT_LENGTH = 4_000;
export const MAX_SPEECH_AUDIO_BYTES = 8 * 1024 * 1024;
export const MAX_SPEECH_FRAME_BYTES = 32_000;
export const MAX_SPEECH_CAPTURE_BYTES = 16 * 1024 * 1024;
export const MAX_SPEECH_CAPTURE_SEGMENTS = 1_000;
export const SPEECH_CAPTURE_DRAIN_MS = 8_000;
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
export type SubmittedTurn = {
  interviewId: string;
  turnId: string;
  question: { id: string; text: string };
  rubric: readonly RubricAnchor[];
  committedAnswer: { version: string; text: string };
  evidenceRevision: string;
  bundleRevision: string;
  rubricVersion: string;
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
  sourceStatus: SourceStatus;
  warnings: readonly AgentIssue[];
  backend: 'fixture' | 'foundry';
};
export type ProbeReply = {
  key: { interviewId: string; turnId: string; answerVersion: string; operation: 'proposeProbe' };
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
export type SpeechStatusReply = {
  backend: 'fixture' | 'azure' | 'unavailable';
  ready: boolean;
  voice: string;
  locale: string;
};
export type SpeechSettings = Pick<ProviderSettings, 'speechEndpoint' | 'speechRegion' | 'speechLocale' | 'speechVoice'>;
export type SpeechStatusRequest = { settings?: SpeechSettings; interviewId?: string };
export type SpeechSynthesizeRequest = { text: string; settings?: SpeechSettings; interviewId?: string };
export type SpeechSynthesizeReply = { audio: Uint8Array; mimeType: 'audio/wav' | 'audio/mpeg' };
export type SpeechCaptureStatusReply = {
  backend: 'foundry-local' | 'local' | 'fixture';
  ready: boolean;
  locale: string;
};
export type ProviderSettings = {
  responsesEndpoint: string;
  responsesDeployment: string;
  decisionEndpoint: string;
  decisionDeployment: string;
  speechEndpoint: string;
  speechRegion: string;
  speechLocale: string;
  speechVoice: string;
};
export type ConnectionService = 'foundry' | 'decision' | 'speech';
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
export type ConnectionTestRequest = { endpoint: string; deployment: string; draftKey?: ConnectionKeyDraft };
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
export type SpeechCaptureSegment = { sequence: number; text: string };
export type SpeechCaptureFinished = {
  status: 'completed' | 'deadline' | 'cancelled';
  text: string;
  segments: readonly SpeechCaptureSegment[];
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

export type InterviewCoachAPI = {
  agent: {
    status: () => Promise<AgentStatusReply>;
    restoreDefaults: () => Promise<AgentStatusReply>;
  };
  interview: {
    prepare: (request: PrepareRequest) => Promise<PrepareReply>;
    submitTurn: (request: SubmittedTurn) => Promise<ProbeReply>;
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
      && Number(operation.deadlineMs) <= 120_000;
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
    && exact(value, [
      'responsesEndpoint', 'responsesDeployment', 'decisionEndpoint', 'decisionDeployment',
      'speechEndpoint', 'speechRegion', 'speechLocale', 'speechVoice',
    ])
    && validEndpointField(value.responsesEndpoint)
    && string(value.responsesDeployment, 0, 128)
    && validEndpointField(value.decisionEndpoint)
    && string(value.decisionDeployment, 0, 128)
    && validEndpointField(value.speechEndpoint)
    && string(value.speechRegion, 0, 63)
    && string(value.speechLocale, 5, 5)
    && /^[a-z]{2}-[A-Z]{2}$/.test(value.speechLocale)
    && string(value.speechVoice, 1, 120)
    && /^[A-Za-z0-9:._-]+$/.test(value.speechVoice);
}

function isConnectionService(value: unknown): value is ConnectionService {
  return value === 'foundry' || value === 'decision' || value === 'speech';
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
    && (exact(value, ['endpoint', 'deployment']) || exact(value, ['endpoint', 'deployment', 'draftKey']))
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
    && exact(value, ['backend', 'state', 'model', 'progress', 'cached', 'ready', 'message'])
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
    || !Object.keys(value).every((key) => ['text', 'settings', 'interviewId'].includes(key))
    || !Object.hasOwn(value, 'text')) return false;
  return string(value.text, 1, MAX_SPEECH_TEXT_LENGTH)
    && value.text.trim().length > 0
    && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value.text)
    && (value.settings === undefined || isSpeechSettings(value.settings))
    && (value.interviewId === undefined || string(value.interviewId, 1, 128));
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
    || !exact(value, ['status', 'text', 'segments'])
    || !['completed', 'deadline', 'cancelled'].includes(String(value.status))
    || !string(value.text, 0, MAX_SPEECH_TEXT_LENGTH)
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
    return exact(value, ['type', 'status', 'text', 'segments'])
      && isSpeechCaptureFinished({ status: value.status, text: value.text, segments: value.segments });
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
    || !exact(value, [
      'interviewId', 'publicContext', 'approvedDomains', 'interviewType',
      'brief', 'questionCount', 'publicLinks', 'privateExcerpts', 'providerSettings',
    ])
    || !string(value.interviewId, 1, 128)
    || !isRecord(value.publicContext)
    || !exact(value.publicContext, ['company', 'role'])
    || !string(value.publicContext.company, 1, 200)
    || !string(value.publicContext.role, 1, 200)
    || !Array.isArray(value.approvedDomains)
    || value.approvedDomains.length > 20
    || !value.approvedDomains.every((domain: unknown) => string(domain, 1, 253))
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
  if (!isProviderSettings(value.providerSettings)) return false;
  const ids = new Set<string>();
  return value.privateExcerpts.every((excerpt: unknown) => {
    if (!isRecord(excerpt)
      || !exact(excerpt, ['id', 'label', 'locator', 'text'])
      || !string(excerpt.id, 1, 128)
      || ids.has(excerpt.id)
      || !string(excerpt.label, 1, 300)
      || !string(excerpt.locator, 1, 300)
      || !string(excerpt.text, 1, 12_000)) return false;
    ids.add(excerpt.id);
    return true;
  });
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

function isAgentIssue(value: unknown): value is AgentIssue {
  return isRecord(value)
    && exact(value, ['code', 'message', 'retryable'])
    && failureCodes.includes(String(value.code))
    && string(value.message, 1, 500)
    && typeof value.retryable === 'boolean';
}

function isPrepareReply(value: unknown, request: PrepareRequest): value is PrepareReply {
  if (!isRecord(value)
    || !exact(value, [
      'interviewId', 'bundleRevision', 'evidenceRevision', 'rubricVersion',
      'questions', 'sourceCount', 'sourceStatus', 'warnings', 'backend',
    ])
    || value.interviewId !== request.interviewId
    || typeof value.bundleRevision !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.bundleRevision)
    || !string(value.evidenceRevision, 1, 128)
    || !string(value.rubricVersion, 1, 128)
    || !Array.isArray(value.questions)
    || value.questions.length !== request.questionCount
    || !Number.isInteger(value.sourceCount)
    || Number(value.sourceCount) < 0
    || Number(value.sourceCount) > 30
    || !['grounded', 'general_only', 'missing_sources'].includes(String(value.sourceStatus))
    || !Array.isArray(value.warnings)
    || value.warnings.length > 20
    || !value.warnings.every(isAgentIssue)
    || (value.backend !== 'fixture' && value.backend !== 'foundry')) return false;
  const ids = new Set<string>();
  return value.questions.every((question: unknown) => {
    if (!isPracticeQuestion(question) || ids.has(question.id)) return false;
    ids.add(question.id);
    return true;
  });
}

function isSubmittedTurn(value: unknown): value is SubmittedTurn {
  if (!isRecord(value)
    || !exact(value, [
      'interviewId', 'turnId', 'question', 'rubric', 'committedAnswer',
      'evidenceRevision', 'bundleRevision', 'rubricVersion',
    ])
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

function isProbeReply(value: unknown, request: SubmittedTurn): value is ProbeReply {
  if (!isRecord(value)
    || !exact(value, ['key', 'bundleRevision', 'status', 'followUp'])
    || !isRecord(value.key)
    || !exact(value.key, ['interviewId', 'turnId', 'answerVersion', 'operation'])
    || value.key.interviewId !== request.interviewId
    || value.key.turnId !== request.turnId
    || value.key.answerVersion !== request.committedAnswer.version
    || value.key.operation !== 'proposeProbe'
    || value.bundleRevision !== request.bundleRevision
    || !['completed', 'deadline', 'failed', 'stale'].includes(String(value.status))) return false;
  const followUp = value.followUp;
  if (followUp === null) return true;
  return value.status === 'completed'
    && isRecord(followUp)
    && exact(followUp, ['anchorId', 'text'])
    && string(followUp.anchorId, 1, 128)
    && request.rubric.some(({ id }) => id === followUp.anchorId)
    && string(followUp.text, 1, 500);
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
  if (!isRecord(value) || !exact(value, ['keep', 'change', 'exercise'])) return false;
  return (['keep', 'change', 'exercise'] as const).every((category) => {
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
}

function isReviewReply(value: unknown, request: ReviewRequest): value is ReviewReply | null {
  if (value === null) return true;
  if (!isRecord(value)
    || !exact(value, [
      'interviewId', 'bundleRevision', 'evidenceRevision', 'rubricVersion',
      'review', 'observations',
    ])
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

export function assertAgentStatusRequest(value: unknown): asserts value is undefined {
  if (value !== undefined) throw new TypeError('Invalid agent status request.');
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

export function assertSubmitTurnRequest(value: unknown): asserts value is SubmittedTurn {
  if (!isSubmittedTurn(value)) throw new TypeError('Invalid submitted turn.');
}

export function assertSubmitTurnReply(value: unknown, request: SubmittedTurn): asserts value is ProbeReply {
  if (!isProbeReply(value, request)) throw new TypeError('Invalid interviewer response.');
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
