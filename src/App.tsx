import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { flushSync } from 'react-dom';
import { QUESTIONS, parseSetup, scoreAnswer, type Question } from './data';
import type { PracticeMode } from './agent/types';
import { buildHiringCommitteeScorecard, createDrillQuestion, selectDrillTarget } from './scorecard';
import {
  advanceCaseTimer,
  canSubmitCaseAnswer,
  practiceModeLabel,
  practiceQuestionCount,
  practiceProbeLimit,
  sampleQuestionsForMode,
} from './practice-modes';
import { finishAnswer, freshFeedback, requestFeedback, type FeedbackState } from './feedback';
import {
  beginAnswerRetry,
  canReplaceAnswer,
  commitAnswerRetry,
  completedCoachSnapshots,
  createSession,
  deleteAttempt,
  listAttempts,
  saveAttempt,
  toSavedAttempt,
  type InterviewSession,
  type InterviewSettings,
  type Packet,
  type SavedAttempt,
} from './attempts';
import {
  loadEndpointConsent,
  saveEndpointConsent,
  type EndpointConsent,
  loadLoopsOpen,
  loadMicrophoneDeviceId,
  loadProviderSettings,
  loadSettings,
  normalizeProviderSettings,
  saveLoopsOpen,
  saveMicrophoneDeviceId,
  saveProviderSettings,
  saveSettings,
} from './preferences';
import { SettingsPanel } from './SettingsPanel';
import { PracticeModeLaunch, type PracticeLaunch } from './PracticeModeLaunch';
import { ReviewCoach, type DesktopReviewContent } from './ReviewCoach';
import {
  MAI_VOICE_URI,
  pinVoiceSettings,
  resolveLocalVoice,
  speechCaptureRoute,
  speechCaptureUnavailableMessage,
  speechRateForRole,
  VOICE_PREVIEW_TEXT,
  voiceURIForRole,
  type LocalVoice,
  type VoiceRole,
} from './voice-settings';
import {
  appendDictationText,
  createLocalDictationController,
  recognitionConstructor,
  stopLocalRecognition,
  takeFinalDictationText,
  type DictationController,
  type LocalRecognition,
} from './dictation';
import { BrandMark, Icon } from './ui';
import {
  ActivityTrace,
  matchesActivityTarget,
  mergeActivitySteps,
  pendingSetupActivitySteps,
  recordLocalActivity,
} from './activity-trace';
import { SetupSourceSummaryRows, finalizePacketSources, type PacketSourceStatus } from './setup-source-summary';
import { WindowControls } from './WindowControls';
import { ResearchBrowserPanel } from './research-browser';
import { InterviewExportActions } from './InterviewExportActions';
import type { ResearchBrowserStatus } from '../desktop/browser-page-reader';
import { activeModelConnection, customConnectionIssue, isFoundryReady } from './provider-readiness';
import { composerEnterAction, insertComposerNewline } from './composer-keyboard';
import { serializeAsync } from './async-control';
import {
  activityTraceRevision,
  canSkipQuestion,
  isNearBottom,
  recipientSwitchMicNote,
  selectCallActivitySteps,
  selectCoachEvaluationSteps,
  type ActivePrefetchIdentity,
  type ActiveTurnIdentity,
} from './call-activity';
import { MarkdownText, stripMarkdownForSpeech } from './markdown';
import {
  microphoneChoices,
  microphoneDisabledReason,
  selectedMicrophoneMissing,
  type MicrophoneChoice,
} from './microphones';
import {
  SETUP_COMMANDS,
  setupCommandAfterKey,
  setupCommandCompletion,
  setupCommandOptions,
  setupCommandQuery,
  isKnownSetupCommandQuery,
  type SetupCommand,
} from './setup-commands';
import {
  freshSetupPromptHistory,
  setupPromptHistory,
  setupPromptHistoryAfterKey,
  setupPromptHistoryDraft,
  type SetupPromptHistoryState,
} from './setup-prompt-history';
import {
  advanceSetupEpoch,
  isCurrentSetupEpoch,
} from './setup-epoch';
import {
  COACH_APPROACH_MESSAGE,
  MAX_PACKET_FILE_BYTES,
  isCustomEndpoint,
  SUBMIT_TURN_REJECTED_MESSAGE,
  migrateDecisionEnabledDefault,
  type CoachAskReply,
  type PrepareReply,
  type PrepareRequest,
  type ProbeReply,
  type ProviderSettings,
  type ConnectionErrorCode,
  type ConnectionKeyResult,
  type ConnectionService,
  type FoundryLocalModelStatusReply,
  type ReviewReply,
  type SpeechSettings,
  type SpeechCaptureStatusReply,
  type SpeechCaptureFinished,
  type SpeechStatusReply,
  type SubmittedTurn,
} from '../desktop/contracts';
import type { ActivityStep, ActivityTarget } from '../desktop/activity';
import {
  MAX_SETUP_PACKETS,
  type SetupExcerpt,
  type SetupMessage as ProviderSetupMessage,
  type SetupReply,
  type SetupResearchUpdate,
  type SetupSourceSummary,
} from '../desktop/setup-chat';
import {
  applyCoachCoverage,
  applyCoachFeedbackReply,
  applyCoverageReply,
  isFollowUpQuestion,
  markCoachFeedbackUnavailable,
  practiceQuestionFromApp,
  practiceQuestionToApp,
  probeQuestion,
  submittedTurn,
} from './interview-agent';
import {
  canStartCoachPlayback,
  COACH_FEEDBACK_WAIT_MS,
  coachEvaluationForAnswer,
  coachEvaluationMessage,
  coachFeedbackBadgeLabel,
  coachFeedbackLines,
  coachFeedbackView,
  feedbackSpeechText,
  interviewerStatusText,
  rubricGradeLabel,
  usesRuntimeFeedback,
} from './coach-feedback';
import {
  nextReadyQuestion,
  restoreProgressIndex,
  shouldOpenReviewAfterAdvance,
  shouldPrefetchBase,
} from './question-buffer';
import {
  createDesktopCaptureLifecycle,
  isCompletedEmptyCapture,
  reconcileCaptureSegments,
  startPcmAudioWorklet,
  type CommittedSpeechSegment,
} from './speech-capture';

type Screen = 'setup' | 'call' | 'review';
type ComposerDestination = 'interviewer' | 'coach';
type CoachTurn = { role: 'user' | 'coach'; text: string; key?: string };
type CoachRequestIdentity = {
  id: string;
  kind: 'message' | 'approach';
  playbackGeneration: number;
};
type PausedCoachConversation = {
  questionKey: string;
  thread: CoachTurn[];
  draft: string;
  recipient: ComposerDestination;
  request: CoachRequestIdentity | null;
};
type PausedInterview = { session: InterviewSession; coach: PausedCoachConversation };
type ConnectionKeyStatuses = Record<
  ConnectionService,
  { endpoint: string; configured: boolean; error?: ConnectionErrorCode }
>;
type SetupTurn = ProviderSetupMessage & {
  requestId?: string;
  turnIndex?: number;
  sources?: SetupSourceSummary;
  packetSources?: PacketSourceStatus[];
  planRole?: string;
  planInterviewType?: string;
  attachments?: string[];
  syntheticOnly?: boolean;
};

const SUPPORTED_PACKET_EXTS = new Set(['txt', 'md', 'markdown', 'html', 'htm', 'pdf']);
const GENERIC_JOB_PORTAL_DOMAINS = new Set([
  'ashbyhq.com',
  'bamboohr.com',
  'eightfold.ai',
  'glassdoor.com',
  'greenhouse.io',
  'icims.com',
  'indeed.com',
  'jobvite.com',
  'lever.co',
  'linkedin.com',
  'myworkdayjobs.com',
  'smartrecruiters.com',
  'workable.com',
  'workday.com',
]);

function stripClientHtml(html: string) {
  return html
    .replace(/<(script|style|noscript|template|iframe|object|svg)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/section|\/article|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const createPackets = async (files: File[]): Promise<Packet[]> => {
  const packets = await Promise.all(files.map(async (file): Promise<Packet | null> => {
    const extension = file.name.split('.').pop()?.toLowerCase();
    if (!extension || !SUPPORTED_PACKET_EXTS.has(extension)) {
      return null;
    }
    const rawText = extension === 'pdf' ? '' : await file.text();
    const text = extension === 'html' || extension === 'htm'
      ? stripClientHtml(rawText)
      : rawText;
    return { id: crypto.randomUUID(), name: file.name, text, file };
  }));
  return packets.filter((item): item is Packet => item !== null);
};

export const appendPackets = (packets: Packet[], additions: Packet[]) => {
  const names = new Set(packets.map(({ name }) => name.toLocaleLowerCase()));
  return [
    ...packets,
    ...additions.map((packet) => {
      const extension = packet.name.match(/\.[^.]+$/)?.[0] ?? '';
      const stem = extension ? packet.name.slice(0, -extension.length) : packet.name;
      let name = packet.name;
      let suffix = 2;
      while (names.has(name.toLocaleLowerCase())) {
        name = `${stem} (${suffix})${extension}`;
        suffix += 1;
      }
      names.add(name.toLocaleLowerCase());
      return name === packet.name ? packet : { ...packet, name };
    }),
  ];
};
export const removePacket = (packets: Packet[], index: number) => packets.filter((_, itemIndex) => itemIndex !== index);

function titleCase(value: string) {
  return value
    .split(' ')
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

function nextUnansweredIndex(item: InterviewSession) {
  const nextIndex = item.questions.findIndex(
    (question, index) => index >= item.currentIndex
      && !item.answers[question.id]
      && !item.skippedQuestionIds?.includes(question.id),
  );
  return nextIndex < 0 ? item.currentIndex : nextIndex;
}

function setupResearchLabel(update: SetupResearchUpdate) {
  if (update.status === 'running') return 'Researching role\u2026';
  if (update.status === 'failed') return 'Research failed. Start practice runs it again.';
  const count = update.readUrls.length;
  return `Research captured ${count} source${count === 1 ? '' : 's'}.`;
}

function urlsFromText(value: string) {
  const found: string[] = [];
  for (const match of value.matchAll(/https:\/\/[^\s<>"']+/gi)) {
    const candidate = match[0].replace(/[),.;\]}]+$/, '');
    try {
      const url = new URL(candidate);
      if (url.protocol !== 'https:'
        || url.username
        || url.password
        || (url.port && url.port !== '443')) continue;
      url.hash = '';
      const existing = found.indexOf(url.href);
      if (existing >= 0) found.splice(existing, 1);
      found.push(url.href);
    } catch {
      continue;
    }
  }
  return found.slice(-10);
}

function hostnameForUrl(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname.trim().toLowerCase().replace(/\.$/, '') || null;
  } catch {
    return null;
  }
}

function companyFromText(value: string, role = '', urls: readonly string[] = []) {
  const lines = value.split('\n').map((line) => line.trim()).filter(Boolean).reverse();
  for (const line of lines) {
    const withoutUrls = line.replace(/https?:\/\/\S+/gi, ' ');
    const match = withoutUrls.match(/\b(?:company\s*[:=]\s*|(?:at|with)\s+)([^,\n.!?]+)/i);
    const company = match?.[1]
      ?.trim()
      .replace(/\s+(?:for|as)\s+.*$/i, '')
      .replace(/\s+(?:behavioral|technical|system design|leadership|product sense)(?: interview)?$/i, '')
      .trim();
    if (company && !/^(?:a|an|the|my|this|our|role|position|interview|team)\b/i.test(company)) {
      return company.slice(0, 200);
    }
  }
  const rolePrefix = role.trim().match(
    /^([A-Z][A-Za-z0-9&.'-]+(?:\s+[A-Z][A-Za-z0-9&.'-]+)?)\s+(?:Junior|Mid|Senior|Staff|Principal|Lead|Distinguished|Associate|Group|Director|VP|Head|Product|Program|Software|Systems|Data|Machine|AI|Frontend|Backend|Full[- ]Stack|Cloud|Security|Site|SRE|UX|Design|Engineering|Technical)\b/,
  );
  if (rolePrefix?.[1]
    && !/^(?:Junior|Mid|Senior|Staff|Principal|Lead|Distinguished|Associate|Group|Director|VP|Head|Product|Program|Software|Systems|Data|Machine|AI|Frontend|Backend|Full|Cloud|Security|Site|SRE|UX|Design|Engineering|Technical)$/i.test(rolePrefix[1])) {
    return rolePrefix[1].slice(0, 200);
  }
  for (const rawUrl of [...urls].reverse()) {
    const hostname = hostnameForUrl(rawUrl);
    if (!hostname || [...GENERIC_JOB_PORTAL_DOMAINS].some((domain) =>
      hostname === domain || hostname.endsWith(`.${domain}`))) continue;
    const label = hostname.split('.').find((part) =>
      !['www', 'jobs', 'careers', 'apply', 'boards'].includes(part));
    if (label && label.length >= 2 && !['www', 'jobs', 'careers', 'apply', 'boards'].includes(label)) {
      return titleCase(label.replace(/-/g, ' ')).slice(0, 200);
    }
  }
  return 'Not specified';
}

async function packetContentHash(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function buildPacketExcerpts(packets: readonly Packet[], _legacyBudget?: number) {
  void _legacyBudget;
  const excerpts: SetupExcerpt[] = [];
  const packetSources: PacketSourceStatus[] = [];
  const seen = new Set<string>();
  for (const [index, packet] of packets.entries()) {
    const id = packet.id ?? `packet-${index + 1}`;
    const source: PacketSourceStatus = {
      id,
      name: packet.name,
      includedChars: 0,
      omittedChars: packet.text.length,
      extractionTruncated: packet.extractionTruncated,
    };
    packetSources.push(source);
    if (packet.extractionError) {
      source.omission = 'empty';
      source.status = 'failed';
      source.reason = packet.extractionError;
      excerpts.push({
        id,
        name: packet.name.slice(0, 200),
        text: '',
        extractionStatus: 'failed',
        extractionReason: packet.extractionError,
      });
      continue;
    }
    if (!packet.text.trim()) {
      source.omission = 'empty';
      source.status = 'empty';
      source.reason = 'The file contains no readable text.';
      excerpts.push({
        id,
        name: packet.name.slice(0, 200),
        text: '',
        extractionStatus: 'empty',
        extractionReason: source.reason,
      });
      continue;
    }
    const hash = packet.contentHash ?? await packetContentHash(await packet.file.arrayBuffer());
    packet.contentHash = hash;
    if (seen.has(hash)) {
      source.omission = 'duplicate';
      source.status = 'duplicate';
      source.reason = 'The file has the same content as an earlier packet.';
      continue;
    }
    seen.add(hash);
    if (excerpts.length >= MAX_SETUP_PACKETS) {
      source.omission = 'packet_limit';
      source.status = 'limit';
      source.reason = `Only ${MAX_SETUP_PACKETS} packet files can be analyzed at once.`;
      continue;
    }
    source.includedChars = packet.text.length;
    source.omittedChars = 0;
    source.status = packet.extractionTruncated ? 'partial' : 'retrieval';
    source.reason = packet.extractionTruncated
      ? 'File extraction reached its size limit.'
      : undefined;
    excerpts.push({
      id,
      name: source.name.slice(0, 200),
      text: packet.text,
      contentHash: hash,
      extractionStatus: packet.extractionTruncated ? 'partial' : 'complete',
      ...(packet.extractionTruncated
        ? { extractionReason: 'File extraction reached its size limit.' }
        : {}),
    });
  }
  return { excerpts, packetSources };
}

function cleanDesktopErrorMessage(error: unknown): string | null {
  if (!(error instanceof Error) || !error.message) return null;
  const cleaned = error.message
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(?:[A-Za-z]+Error|Error):\s*/i, '')
    .trim();
  return cleaned || null;
}

function App() {
  const isDesktopApp = window.location.protocol === 'app:';
  const [screen, setScreen] = useState<Screen>('setup');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const setupQuery = setupCommandQuery(draft);
  const [packet, setPacket] = useState<Packet[]>([]);
  const [setupMessage, setSetupMessage] = useState('');
  const [setupPending, setSetupPending] = useState(false);
  const [setupMessages, setSetupMessages] = useState<SetupTurn[]>([]);
  const [setupReply, setSetupReply] = useState<SetupReply | null>(null);
  const [localReview, setLocalReview] = useState<{
    turns: SetupTurn[]; role: string; company: string; interviewType: string;
  } | null>(null);
  const [setupChatPending, setSetupChatPending] = useState(false);
  const [setupChatFailed, setSetupChatFailed] = useState(false);
  const [setupPendingPacketSources, setSetupPendingPacketSources] = useState<PacketSourceStatus[]>([]);
  const [setupChoice, setSetupChoice] = useState('');
  const [sentPacketIds, setSentPacketIds] = useState<string[]>([]);
  const [packetExtractingCount, setPacketExtractingCount] = useState(0);
  const [setupAnnouncement, setSetupAnnouncement] = useState('');
  const [prepareInterviewId, setPrepareInterviewId] = useState<string | null>(null);
  const [setupActivityTarget, setSetupActivityTarget] = useState<
    Extract<ActivityTarget, { kind: 'setup' }> | null
  >(null);
  const [activitySteps, setActivitySteps] = useState<ActivityStep[]>([]);
  const [researchBrowserStatus, setResearchBrowserStatus] = useState<ResearchBrowserStatus | null>(null);
  const [setupResearch, setSetupResearch] = useState<SetupResearchUpdate | null>(null);
  const setupResearchStatusRef = useRef<SetupResearchUpdate['status'] | null>(null);
  const setupChatGeneration = useRef(0);
  const setupConversationIdRef = useRef<string>(crypto.randomUUID());
  const setupChatPendingRef = useRef(false);
  const setupActiveRequestsRef = useRef(new Set<string>());
  const setupDictationEpochRef = useRef(0);
  const startingInterviewIdRef = useRef<string | null>(null);
  const setupCompanyRef = useRef<string | null>(null);
  const setupTranscriptRef = useRef<HTMLDivElement>(null);
  const setupScrollNearBottomRef = useRef(true);
  const setupPendingWasRef = useRef(false);
  const setupDraftElementRef = useRef<HTMLTextAreaElement>(null);
  const setupPromptHistoryRef = useRef<SetupPromptHistoryState>(freshSetupPromptHistory());
  const [setupCommandIndex, setSetupCommandIndex] = useState(0);
  const [practiceMode, setPracticeMode] = useState<PracticeMode>('interview');
  const [dismissedSetupCommandQuery, setDismissedSetupCommandQuery] = useState('');
  const [setupDictationNote, setSetupDictationNote] = useState('Type anytime or start local dictation.');
  const [setupDictationListening, setSetupDictationListening] = useState(false);
  const [setupDictationPending, setSetupDictationPending] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [answerGuideVisible, setAnswerGuideVisible] = useState(true);
  const [session, setSession] = useState<InterviewSession | null>(null);
  const [pausedSessions, setPausedSessions] = useState<PausedInterview[]>([]);
  const [loopsOpen, setLoopsOpen] = useState(loadLoopsOpen);
  const [preferredSettings, setPreferredSettings] = useState(loadSettings);
  const [providerSettings, setProviderSettings] = useState(loadProviderSettings);
  const [endpointConsent, setEndpointConsent] = useState(() => loadEndpointConsent());
  const [providerSettingsHydrated, setProviderSettingsHydrated] = useState(!isDesktopApp);
  const [runningLocalModel, setRunningLocalModel] = useState<{ id: string; endpoint: string } | null>(null);
  const [localRestoreError, setLocalRestoreError] = useState('');
  const testRevisions = useRef({ responses: 0, decision: 0, speech: 0 });
  const [foundryKeyStatusHydrated, setFoundryKeyStatusHydrated] = useState(!isDesktopApp);
  const [connectionKeyStatuses, setConnectionKeyStatuses] = useState<ConnectionKeyStatuses>({
    foundry: { endpoint: '', configured: false },
    decision: { endpoint: '', configured: false },
    'custom-inference': { endpoint: '', configured: false },
    'custom-decision': { endpoint: '', configured: false },
    'custom-inference-headers': { endpoint: '', configured: false },
    'custom-decision-headers': { endpoint: '', configured: false },
    speech: { endpoint: '', configured: false },
  });
  const [localModelStatus, setLocalModelStatus] = useState<FoundryLocalModelStatusReply | null>(null);
  const [localModelTestMessage, setLocalModelTestMessage] = useState('');
  const [localModelTestRunning, setLocalModelTestRunning] = useState(false);
  const [localModelTestTranscript, setLocalModelTestTranscript] = useState('');
  const [connectionTests, setConnectionTests] = useState({
    responses: { pending: false, message: '', ok: null as boolean | null },
    decision: { pending: false, message: '', ok: null as boolean | null },
    speech: { pending: false, message: '', ok: null as boolean | null },
  });
  const [voices, setVoices] = useState<LocalVoice[]>([]);
  const [speechStatus, setSpeechStatus] = useState<SpeechStatusReply | null>(null);
  const [speechCaptureStatus, setSpeechCaptureStatus] = useState<SpeechCaptureStatusReply | null>(null);
  const [microphoneDevices, setMicrophoneDevices] = useState<MicrophoneChoice[]>([]);
  const [microphoneDevicesLoaded, setMicrophoneDevicesLoaded] = useState(false);
  const [microphoneDeviceId, setMicrophoneDeviceId] = useState(loadMicrophoneDeviceId);
  const microphoneRefreshSeqRef = useRef(0);
  const [speechCapturePending, setSpeechCapturePending] = useState(false);
  const [desktopCaptureInterim, setDesktopCaptureInterim] = useState('');
  const [speechPreviewMessage, setSpeechPreviewMessage] = useState<Partial<Record<VoiceRole, string>>>({});
  const [savedAttempts, setSavedAttempts] = useState<SavedAttempt[]>([]);
  const [attemptsLoading, setAttemptsLoading] = useState(false);
  const [attemptsError, setAttemptsError] = useState('');
  const [attemptsRefreshToken, setAttemptsRefreshToken] = useState(0);
  const [saveMessage, setSaveMessage] = useState('');
  const [savePending, setSavePending] = useState(false);
  const [micTestStatus, setMicTestStatus] = useState('No test yet');
  const [micTestRunning, setMicTestRunning] = useState(false);
  const [answerDraft, setAnswerDraft] = useState('');
  const [composerDestination, setComposerDestination] = useState<ComposerDestination>('interviewer');
  const [coachDraft, setCoachDraft] = useState('');
  const [coachThread, setCoachThread] = useState<CoachTurn[]>([]);
  const [coachRequestPending, setCoachRequestPending] = useState(false);
  const [coachRequestError, setCoachRequestError] = useState('');
  const [coachActivityRequestId, setCoachActivityRequestId] = useState<string | null>(null);
  const [composerAnnouncement, setComposerAnnouncement] = useState('');
  const draftRef = useRef('');
  const answerDraftRef = useRef('');
  const coachDraftRef = useRef('');
  const [assessmentPending, setAssessmentPending] = useState(false);
  const [pausePending, setPausePending] = useState(false);
  const [activeTurn, setActiveTurn] = useState<ActiveTurnIdentity | null>(null);
  const [activePrefetch, setActivePrefetch] = useState<ActivePrefetchIdentity | null>(null);
  const [assessmentError, setAssessmentError] = useState('');
  const [turnSubmissionFailed, setTurnSubmissionFailed] = useState(false);
  const [questionGenerationPending, setQuestionGenerationPendingState] = useState(false);
  const [questionGenerationError, setQuestionGenerationError] = useState(false);
  const [coachEvaluation, setCoachEvaluation] = useState<{
    interviewId: string;
    questionId: string;
    turnId: string;
    answerVersion: string;
    status: 'pending' | 'completed' | 'unavailable';
  } | null>(null);
  const [desktopReview, setDesktopReview] = useState<DesktopReviewContent | null>(null);
  const [desktopReviewPending, setDesktopReviewPending] = useState(false);
  const [desktopReviewError, setDesktopReviewError] = useState('');
  const [feedback, setFeedback] = useState<FeedbackState>(freshFeedback);
  const [feedbackPlaying, setFeedbackPlaying] = useState(false);
  const [feedbackPlaybackPending, setFeedbackPlaybackPending] = useState(false);
  const [questionPlaybackPending, setQuestionPlaybackPending] = useState(false);
  const questionPlaybackPendingRef = useRef(false);
  const coachPlaybackActionGenerationRef = useRef(0);
  const coachEvaluationKeyRef = useRef('');
  const coachResultRequestsRef = useRef(new Map<string, object>());
  const [coachAudioNote, setCoachAudioNote] = useState('');
  const [coachPlayingKey, setCoachPlayingKey] = useState('');
  const [coachRequestKind, setCoachRequestKind] = useState<'message' | 'approach' | 'approach-read'>('message');
  const [approachReadOpen, setApproachReadOpen] = useState(false);
  const [spokenTurn, setSpokenTurn] = useState(false);
  const [speakerState, setSpeakerState] = useState(false);
  const [audioNote, setAudioNote] = useState('');
  const [micNote, setMicNote] = useState('Checking local microphone availability. You can type while it checks.');
  const [micRetrySuggested, setMicRetrySuggested] = useState(false);
  const [listening, setListening] = useState(false);
  const [micAvailable, setMicAvailable] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const answerRef = useRef<HTMLTextAreaElement>(null);
  const answerContentRef = useRef<HTMLDivElement>(null);
  const answerScrollNearBottomRef = useRef(false);
  const settingsCloseRef = useRef<HTMLButtonElement>(null);
  const settingsOpenerRef = useRef<HTMLElement | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const questionAudioRef = useRef<HTMLAudioElement>(null);
  const feedbackAudioRef = useRef<HTMLAudioElement>(null);
  const cloudAudioRef = useRef<HTMLAudioElement | null>(null);
  const cloudAudioUrlRef = useRef<string | null>(null);
  const cloudAudioGenerationRef = useRef(0);
  const localSpeechGenerationRef = useRef(0);
  const recognitionRef = useRef<LocalRecognition | null>(null);
  const recognitionHadFinalRef = useRef(false);
  const testRecognitionRef = useRef<LocalRecognition | null>(null);
  const setupDictationRef = useRef<DictationController | null>(null);
  const desktopCaptureRef = useRef<ReturnType<typeof createDesktopCaptureLifecycle> | null>(null);
  const desktopCapturePurposeRef = useRef<'setup' | 'answer' | 'coach' | 'test' | null>(null);
  const desktopCaptureStartRef = useRef<Promise<void> | null>(null);
  const desktopCaptureFinishRef = useRef<Promise<SpeechCaptureFinished | null> | null>(null);
  const desktopCaptureFinishOwnerRef = useRef<ReturnType<typeof createDesktopCaptureLifecycle> | null>(null);
  const desktopCaptureDraftStartRef = useRef('');
  const desktopCaptureFinalSegmentsRef = useRef<CommittedSpeechSegment[]>([]);
  const recipientSwitchQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const localModelTestTranscriptRef = useRef('');
  const localModelTestGenerationRef = useRef(0);
  const localModelTestTimeoutRef = useRef<number | null>(null);
  const micTestGenerationRef = useRef(0);
  const micTestTimeoutRef = useRef<number | null>(null);
  const attemptsRequestRef = useRef(0);
  const assessmentPendingRef = useRef(false);
  const pausePendingRef = useRef(false);
  const questionGenerationPendingRef = useRef(false);
  const setupPendingRef = useRef(false);
  const setupStartSequenceRef = useRef(0);
  const setupStartOwnerRef = useRef<number | null>(null);
  const callQuestionKeyRef = useRef('');
  const coachConversationKeyRef = useRef('');
  const pausedSessionsRef = useRef<PausedInterview[]>([]);
  const autoplayedQuestionRef = useRef('');
  const prefetchSequenceRef = useRef(0);
  const prefetchRef = useRef<{
    interviewId: string;
    afterQuestionId: string;
    sequence: number;
    promise: Promise<'ready' | 'failed' | 'stale'>;
  } | null>(null);
  const desktopReviewPromisesRef = useRef(new Map<string, Promise<void>>());
  const closedDesktopInterviewsRef = useRef(new Set<string>());
  const latestDesktopReviewRef = useRef<string | null>(null);
  const sessionRef = useRef(session);
  const screenRef = useRef(screen);
  const composerDestinationRef = useRef<ComposerDestination>('interviewer');
  const composerDestinationIntentRef = useRef<ComposerDestination>('interviewer');
  const coachRequestRef = useRef<CoachRequestIdentity | null>(null);
  const coachThreadRef = useRef<CoachTurn[]>([]);
  const approachReadRegionRef = useRef<HTMLDivElement>(null);
  const focusApproachReadRef = useRef(false);
  sessionRef.current = session;
  screenRef.current = screen;
  composerDestinationRef.current = composerDestination;

  useLayoutEffect(() => {
    if (!approachReadOpen || !focusApproachReadRef.current) return;
    focusApproachReadRef.current = false;
    const region = approachReadRegionRef.current;
    region?.scrollIntoView({ block: 'start' });
    region?.focus({ preventScroll: true });
  }, [approachReadOpen]);

  const updateSessionState = (
    update: (current: InterviewSession | null) => InterviewSession | null,
  ) => {
    const current = sessionRef.current;
    const next = update(current);
    if (next === current) return;
    sessionRef.current = next;
    setSession(next);
  };

  const updatePausedSessions = (update: (items: PausedInterview[]) => PausedInterview[]) => {
    const next = update(pausedSessionsRef.current);
    pausedSessionsRef.current = next;
    setPausedSessions(next);
  };

  // Coach replies can land after Pause, so they update the paused copy as well as the active call.
  const updateInterview = (interviewId: string, update: (session: InterviewSession) => InterviewSession) => {
    updateSessionState((current) => current?.id === interviewId ? update(current) : current);
    const items = pausedSessionsRef.current;
    const next = items.map((item) => {
      if (item.session.id !== interviewId) return item;
      const session = update(item.session);
      return session === item.session ? item : { ...item, session };
    });
    if (next.some((item, index) => item !== items[index])) updatePausedSessions(() => next);
  };

  const findInterview = (interviewId: string) => {
    const active = sessionRef.current;
    return active?.id === interviewId
      ? active
      : pausedSessionsRef.current.find(({ session }) => session.id === interviewId)?.session;
  };

  const updateCoachThread = (thread: CoachTurn[]) => {
    coachThreadRef.current = thread;
    setCoachThread(thread);
  };

  const mergeActivities = (steps: readonly ActivityStep[] | undefined) => {
    if (steps?.length) {
      setActivitySteps((current) => mergeActivitySteps(current, steps));
      for (const step of steps) {
        const target = step.target;
        if (target.kind === 'turn' && step.name === 'coach/observe'
          && step.status !== 'running') {
          setCoachEvaluation((current) => {
            if (!current || current.interviewId !== target.interviewId
              || current.turnId !== target.turnId) return current;
            const active = sessionRef.current;
            const answer = active?.id === current.interviewId ? active.answers[current.questionId] : undefined;
            const ready = answer?.turnId === current.turnId && answer.answerRevision === current.answerVersion
              && answer.coachFeedbackStatus === 'ready';
            return { ...current, status: step.status === 'completed' || ready ? 'completed' : 'unavailable' };
          });
        }
      }
    }
  };

  useEffect(() => {
    const agent = window.interviewCoach?.agent;
    if (!agent) return;
    return agent.onActivity((step) => {
      if (step.target.kind === 'setup'
        && !setupActiveRequestsRef.current.has(step.target.requestId)) return;
      if (step.target.kind === 'prepare'
        && step.target.interviewId !== startingInterviewIdRef.current) return;
      setActivitySteps((current) => mergeActivitySteps(current, [step]));
    });
  }, []);

  useEffect(() => {
    const browser = window.interviewCoach?.researchBrowser;
    if (!browser) return;
    return browser.onStatus((status) => {
      if (screenRef.current !== 'setup') return;
      setResearchBrowserStatus((current) => {
        if (current?.readId === status.readId) return status;
        return status.state === 'loading' ? status : current;
      });
    });
  }, []);

  useEffect(() => {
    const interview = window.interviewCoach?.interview;
    if (!interview?.onSetupResearch) return;
    return interview.onSetupResearch((update) => {
      if (update.conversationId === setupConversationIdRef.current) setSetupResearch(update);
    });
  }, []);

  const isSetupScreen = screen === 'setup';
  useEffect(() => {
    if (!isSetupScreen) setResearchBrowserStatus(null);
    void window.interviewCoach?.researchBrowser?.setSetupActive?.(isSetupScreen).catch(() => {});
  }, [isSetupScreen]);

  useEffect(() => {
    setSetupCommandIndex(0);
    setDismissedSetupCommandQuery('');
  }, [setupQuery]);

  if (!setupDictationRef.current) {
    setupDictationRef.current = createLocalDictationController({
      getConstructor: recognitionConstructor,
      onFinalText: (text) => {
        if (!isCurrentSetupEpoch(setupChatGeneration, setupDictationEpochRef.current)) return;
        const next = appendDictationText(draftRef.current, text);
        setupPromptHistoryRef.current = freshSetupPromptHistory();
        draftRef.current = next;
        setDraft(next);
        setSetupMessage('');
      },
      onStatus: (status) => {
        if (isCurrentSetupEpoch(setupChatGeneration, setupDictationEpochRef.current)) {
          setSetupDictationNote(status);
        }
      },
      onListeningChange: (listeningNow) => {
        if (isCurrentSetupEpoch(setupChatGeneration, setupDictationEpochRef.current)) {
          setSetupDictationListening(listeningNow);
        }
      },
      onPendingChange: (pendingNow) => {
        if (isCurrentSetupEpoch(setupChatGeneration, setupDictationEpochRef.current)) {
          setSetupDictationPending(pendingNow);
        }
      },
    });
  }
  const setupDictation = setupDictationRef.current;
  const microphoneMissing = selectedMicrophoneMissing(
    microphoneDeviceId,
    microphoneDevicesLoaded,
    microphoneDevices,
  );

  const refreshMicrophoneDevices = async () => {
    const sequence = ++microphoneRefreshSeqRef.current;
    if (!navigator.mediaDevices?.enumerateDevices) {
      setMicrophoneDevices([]);
      setMicrophoneDevicesLoaded(true);
      return;
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (sequence !== microphoneRefreshSeqRef.current) return;
      setMicrophoneDevices(microphoneChoices(devices));
    } catch {
      if (sequence !== microphoneRefreshSeqRef.current) return;
      setMicrophoneDevices([]);
    } finally {
      if (sequence === microphoneRefreshSeqRef.current) {
        setMicrophoneDevicesLoaded(true);
      }
    }
  };

  const currentQuestion = session?.questions[session.currentIndex] ?? null;
  const setupCommandItems = setupQuery ? setupCommandOptions(setupQuery) : [];
  const setupPrompts = setupPromptHistory(setupMessages);
  const activeSetupCommandIndex = setupCommandIndex % Math.max(setupCommandItems.length, 1);
  const setupCommandListVisible = screen === 'setup'
    && setupQuery !== null
    && dismissedSetupCommandQuery !== setupQuery;
  const latestCoachKey = [...coachThread].reverse().find(({ role }) => role === 'coach')?.key ?? '';
  const latestApproach = currentQuestion ? session?.suggestedApproaches?.[currentQuestion.id] : undefined;
  const setupActivitySteps = pendingSetupActivitySteps(
    activitySteps,
    setupActivityTarget,
    setupMessages,
  );
  const prepareActivitySteps = prepareInterviewId === null
    ? []
    : activitySteps.filter((step) => matchesActivityTarget(
      step.target,
      { kind: 'prepare', interviewId: prepareInterviewId },
    ));
  const setupResearchSteps = setupResearch === null
    ? []
    : activitySteps.filter(({ target }) => target.kind === 'prefetch'
      && target.interviewId === setupResearch.conversationId);
  const latestSetupPlanIndex = setupMessages.reduce(
    (found, message, index) => (message.role === 'assistant' && message.planRole ? index : found),
    -1,
  );
  const unsentPackets = packet.filter((item) => !item.id || !sentPacketIds.includes(item.id));
  const submittedPackets = packet.filter((item) => Boolean(item.id && sentPacketIds.includes(item.id)));
  const packetExtracting = packetExtractingCount > 0;
  const canSendSetup = isDesktopApp
    ? (Boolean(draft.trim()) || unsentPackets.length > 0)
      && !setupChatPending
      && !setupPending
      && !packetExtracting
      && !setupDictationListening
      && !setupDictationPending
      && !speechCapturePending
    : !setupPending;
  const savedAnswer = currentQuestion ? session?.answers[currentQuestion.id] : undefined;
  const retryingAnswer = Boolean(
    savedAnswer && session?.retryQuestionId === currentQuestion?.id,
  );
  const microphoneBlockReason = questionGenerationPending && !listening
    ? 'Wait for the next question before starting the microphone.'
    : microphoneDisabledReason({
        coachRequestPending,
        assessmentPending,
        capturePending: speechCapturePending,
        answerSubmitted: composerDestination === 'interviewer'
          && Boolean(savedAnswer && !retryingAnswer),
        selectedDeviceMissing: isDesktopApp && microphoneMissing,
        microphoneAvailable: micAvailable,
        captureReady: speechCaptureStatus?.ready === true,
        listening,
        unavailableReason: micNote,
      });
  const callActivitySteps = session
    ? (() => {
        if (!currentQuestion) return [];
        const currentQuestionIndex = session.questions.findIndex(({ id }) => id === currentQuestion.id);
        const baseQuestion = isFollowUpQuestion(currentQuestion)
          ? [...session.questions.slice(0, Math.max(0, currentQuestionIndex))]
            .reverse().find((question) => !isFollowUpQuestion(question))
          : currentQuestion;
        const baseAnswer = baseQuestion ? session.answers[baseQuestion.id] : undefined;
        return selectCallActivitySteps(activitySteps, {
          interviewId: session.id,
          questionId: currentQuestion.id,
          savedAnswerTurnId: savedAnswer?.turnId,
          activeTurn,
          baseQuestionId: baseQuestion?.id ?? currentQuestion.id,
          hasSavedBaseAnswer: Boolean(baseAnswer),
          activePrefetch,
        });
      })()
    : [];
  const coachEvaluationSteps = session && coachEvaluation?.interviewId === session.id
    ? selectCoachEvaluationSteps(activitySteps, coachEvaluation)
    : [];
  const runtimeFeedback = session ? usesRuntimeFeedback(session) : false;
  const approachRequestBlocked = !isDesktopApp
    || !currentQuestion?.rubricAnchors
    || coachRequestPending
    || assessmentPending
    || pausePending
    || listening
    || speechCapturePending;
  const evaluatedAnswer = session && coachEvaluation?.interviewId === session.id
    ? session.answers[coachEvaluation.questionId]
    : undefined;
  const evaluatedFeedback = evaluatedAnswer
    && evaluatedAnswer.turnId === coachEvaluation?.turnId
    && evaluatedAnswer.answerRevision === coachEvaluation?.answerVersion
    ? coachFeedbackView(evaluatedAnswer)
    : null;
  const evaluatedFeedbackKey = coachEvaluation
    ? `feedback:${coachEvaluation.interviewId}:${coachEvaluation.turnId}:${coachEvaluation.answerVersion}`
    : '';
  const evaluatedGrades = session && coachEvaluation && evaluatedFeedback?.status === 'ready'
    ? buildHiringCommitteeScorecard(session)
      .filter(({ questionId }) => questionId === coachEvaluation.questionId)
    : [];
  const evaluatedAnchorLabels = new Map(evaluatedGrades.map(({ anchorId, anchorLabel }) => [anchorId, anchorLabel]));
  const evaluatedQuestionIsFinal = Boolean(
    session && coachEvaluation
    && session.questions.findIndex(({ id }) => id === coachEvaluation.questionId)
      === session.questions.length - 1
    && !session.dynamicQuestions,
  );
  const evaluatedFeedbackSettled = evaluatedFeedback?.status === 'ready'
    || evaluatedFeedback?.status === 'unavailable'
    || coachEvaluation?.status === 'unavailable';
  const canRetryEvaluatedAnswer = Boolean(
    isDesktopApp
      && session
      && coachEvaluation
      && canReplaceAnswer(session, coachEvaluation.questionId),
  );
  const coachAudioActive = feedbackPlaying || feedbackPlaybackPending;
  const playingCoachKey = coachAudioActive ? coachPlayingKey : '';
  const playingLastAnswerFeedback = playingCoachKey.startsWith('feedback:');
  const reviewActivitySteps = session
    ? activitySteps.filter((step) => matchesActivityTarget(
      step.target,
      { kind: 'review', interviewId: session.id },
    ))
    : [];
  const reviewAnswerCount = session ? Object.keys(session.answers).length : 0;
  const caseSubmissionAllowed = canSubmitCaseAnswer(
    session?.mode ?? 'interview',
    session?.caseRemainingSeconds,
  );
  const liveCovered = currentQuestion
    ? savedAnswer?.covered ?? (isDesktopApp ? [] : scoreAnswer(answerDraft, currentQuestion))
    : [];
  const managedEndpoint = runningLocalModel?.id === providerSettings.localDeployment
    ? runningLocalModel?.endpoint : undefined;
  const modelConnection = activeModelConnection(providerSettings, managedEndpoint);
  const inferenceIssue = customConnectionIssue(providerSettings, endpointConsent);
  const foundryConfigured = !inferenceIssue && isFoundryReady(
    providerSettings,
    connectionKeyStatuses.foundry,
    managedEndpoint,
  );
  const foundryKeyStatusUnavailable = modelConnection.provider === 'azure' && connectionKeyStatuses.foundry.endpoint
    === providerSettings.responsesEndpoint
    && connectionKeyStatuses.foundry.error !== undefined;

  useEffect(() => {
    if (screen !== 'call' || !session || session.mode !== 'case'
      || session.completed || (session.caseRemainingSeconds ?? 0) <= 0) return;
    const timer = window.setInterval(() => {
      updateSessionState((current) => current?.id === session.id && current.mode === 'case'
        && (current.caseRemainingSeconds ?? 0) > 0
        ? { ...current, caseRemainingSeconds: advanceCaseTimer(current.caseRemainingSeconds) }
        : current);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [screen, session?.id, session?.mode, session?.completed]);
  const showFoundrySetupCue = isDesktopApp
    && screen === 'setup'
    && providerSettingsHydrated
    && (modelConnection.provider !== 'azure' || foundryKeyStatusHydrated)
    && !foundryKeyStatusUnavailable
    && !foundryConfigured;

  useEffect(() => {
    if (!window.interviewCoach) return;
    let active = true;
    const bridge = window.interviewCoach;
    void bridge.connections.defaults().then((defaults) => {
      if (!active) return;
      setProviderSettings(loadProviderSettings(defaults));
      setProviderSettingsHydrated(true);
    }).catch(() => {
      if (active) setProviderSettingsHydrated(true);
    });
    const refreshLocalModel = () => {
      void bridge.foundryLocal.status().then((status) => {
        if (active) setLocalModelStatus(status);
      }).catch(() => {});
      void bridge.speech.captureStatus().then((status) => {
        if (active) setSpeechCaptureStatus(status);
      }).catch(() => {
        if (active) setSpeechCaptureStatus({ backend: 'local', ready: false, locale: 'en-US' });
      });
    };
    refreshLocalModel();
    const timer = window.setInterval(refreshLocalModel, 1_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const restoreLocalModel = providerSettingsHydrated && modelConnection.provider === 'local'
    && providerSettings.localManaged ? providerSettings.localDeployment : undefined;
  useEffect(() => {
    if (!window.interviewCoach || !restoreLocalModel || runningLocalModel?.id === restoreLocalModel) return;
    let active = true;
    setLocalRestoreError('');
    void window.interviewCoach.foundryLocal.startChatModel(restoreLocalModel).then((status) => {
      if (active) setRunningLocalModel({ id: restoreLocalModel, endpoint: status.endpoint });
    }, () => {
      if (active) setLocalRestoreError('The saved local model did not start. Select it again in Settings.');
    });
    return () => { active = false; };
  }, [restoreLocalModel, runningLocalModel?.id]);

  useEffect(() => {
    void refreshMicrophoneDevices();
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.addEventListener) return;
    const refresh = () => { void refreshMicrophoneDevices(); };
    mediaDevices.addEventListener('devicechange', refresh);
    return () => mediaDevices.removeEventListener('devicechange', refresh);
  }, []);

  useEffect(() => {
    saveMicrophoneDeviceId(microphoneDeviceId);
  }, [microphoneDeviceId]);

  useEffect(() => {
    if (!window.interviewCoach) return;
    const settings = {
      speechEndpoint: providerSettings.speechEndpoint,
      speechRegion: providerSettings.speechRegion,
      speechLocale: providerSettings.speechLocale,
      speechVoice: providerSettings.speechVoice,
    };
    let active = true;
    void window.interviewCoach.speech.status({ settings }).then((status) => {
      if (active) setSpeechStatus(status);
    }).catch(() => {
      if (active) setSpeechStatus({
        backend: 'unavailable',
        ready: false,
        voice: settings.speechVoice,
        locale: settings.speechLocale,
      });
    });
    return () => { active = false; };
  }, [
    providerSettings.speechEndpoint,
    providerSettings.speechLocale,
    providerSettings.speechRegion,
    providerSettings.speechVoice,
  ]);

  useEffect(() => {
    if (!window.interviewCoach || !providerSettingsHydrated) return;
    let active = true;
    const endpoints: Record<ConnectionService, string> = {
      foundry: providerSettings.responsesEndpoint,
      decision: providerSettings.decisionEndpoint,
      'custom-inference': providerSettings.customEndpoint ?? '',
      'custom-decision': providerSettings.customDecisionEndpoint ?? '',
      'custom-inference-headers': providerSettings.customEndpoint ?? '',
      'custom-decision-headers': providerSettings.customDecisionEndpoint ?? '',
      speech: providerSettings.speechEndpoint,
    };
    const foundryEndpoint = endpoints.foundry;
    if (!foundryEndpoint.trim()) setFoundryKeyStatusHydrated(true);
    else setFoundryKeyStatusHydrated(false);
    for (const service of Object.keys(endpoints) as ConnectionService[]) {
      const endpoint = endpoints[service];
      if (!endpoint.trim() || (service.startsWith('custom-') && !isCustomEndpoint(endpoint))) {
        setConnectionKeyStatuses((current) => ({
          ...current,
          [service]: { endpoint, configured: false },
        }));
        continue;
      }
      void window.interviewCoach.connections.keyStatus({ service, endpoint }).then((status) => {
        if (active) setConnectionKeyStatuses((current) => ({ ...current, [service]: { endpoint, ...status } }));
      }).catch(() => {
        if (active) {
          setConnectionKeyStatuses((current) => ({
            ...current,
            [service]: { endpoint, configured: false, error: 'store_unavailable' },
          }));
        }
      }).finally(() => {
        if (active && service === 'foundry') setFoundryKeyStatusHydrated(true);
      });
    }
    return () => { active = false; };
  }, [
    providerSettings.decisionEndpoint,
    providerSettings.customEndpoint,
    providerSettings.customDecisionEndpoint,
    providerSettings.responsesEndpoint,
    providerSettings.speechEndpoint,
    providerSettingsHydrated,
  ]);

  const decisionKeyStatus = connectionKeyStatuses.decision;
  useEffect(() => {
    if (!decisionKeyStatus.configured) return;
    setProviderSettings((current) => current.decisionEndpoint === decisionKeyStatus.endpoint
      ? migrateDecisionEnabledDefault(current, true)
      : current);
  }, [decisionKeyStatus]);

  const prepareDesktopInterview = async (
    interviewId: string,
    brief: string,
    role: string,
    interviewType: string,
    selectedPacket: Packet[],
    questionCount: number,
    connectionSnapshot: ProviderSettings = providerSettings,
    restore?: NonNullable<PrepareRequest['restore']>,
    sample = false,
    setupConversationId?: string,
    maxFollowUpsPerQuestion = preferredSettings.maxFollowUpsPerQuestion,
    mode: PracticeMode = 'interview',
    drillQuestion?: Question,
    company?: string,
  ): Promise<PrepareReply> => {
    if (!window.interviewCoach) throw new Error('Desktop bridge is unavailable.');
    const issue = !sample && customConnectionIssue(connectionSnapshot, endpointConsent, true);
    if (issue) throw new Error(issue);
    const urls = urlsFromText(brief);
    const { excerpts: packetExcerpts } = await buildPacketExcerpts(selectedPacket);
    let endpoint = runningLocalModel?.id === connectionSnapshot.localDeployment
      ? runningLocalModel?.endpoint : undefined;
    if (!sample && !endpoint && connectionSnapshot.localManaged && connectionSnapshot.localDeployment
      && activeModelConnection(connectionSnapshot).provider === 'local') {
      endpoint = (await window.interviewCoach.foundryLocal.startChatModel(connectionSnapshot.localDeployment)).endpoint;
    }
    const connection = activeModelConnection(connectionSnapshot, endpoint);
    return window.interviewCoach.interview.prepare({
      interviewId,
      publicContext: {
        company: company
          ?? (setupConversationId && setupCompanyRef.current
            ? setupCompanyRef.current
            : companyFromText(brief, role, urls)),
        role,
      },
      interviewType,
      brief,
      questionCount,
      publicLinks: urls.map((url) => ({ url })),
      providerSettings: {
        ...normalizeProviderSettings(connectionSnapshot),
        ...(connection.provider !== 'custom' || sample ? {
          responsesEndpoint: sample ? '' : connection.endpoint,
          responsesDeployment: sample ? '' : connection.deployment,
        } : {}),
        ...(sample && connection.provider === 'custom' ? { customEndpoint: '', customDeployment: '' } : {}),
        ...(sample && connectionSnapshot.decisionProvider === 'custom' ? { decisionCoverageEnabled: false } : {}),
      },
      maxFollowUpsPerQuestion,
      mode,
      ...(drillQuestion ? { drill: { question: practiceQuestionFromApp(drillQuestion) } } : {}),
      privateExcerpts: packetExcerpts.map((item) => ({
        id: item.id,
        label: item.name,
        locator: item.name,
        text: item.text,
        ...(item.contentHash ? { contentHash: item.contentHash } : {}),
        ...(item.extractionStatus ? { extractionStatus: item.extractionStatus } : {}),
        ...(item.extractionReason ? { extractionReason: item.extractionReason } : {}),
      })),
      ...(restore ? { restore } : {}),
      ...(sample ? { sample: true } : {}),
      ...(setupConversationId ? { setupConversationId } : {}),
    });
  };

  const startDesktopCapture = async (purpose: 'setup' | 'answer' | 'coach' | 'test') => {
    if (!window.interviewCoach || desktopCaptureRef.current) return;
    const setupGeneration = purpose === 'setup' ? setupChatGeneration.current : null;
    const isCurrentCapture = () => setupGeneration === null
      || isCurrentSetupEpoch(setupChatGeneration, setupGeneration);
    desktopCaptureDraftStartRef.current = purpose === 'setup'
      ? draftRef.current
      : purpose === 'answer'
        ? answerDraftRef.current
        : purpose === 'coach'
          ? coachDraftRef.current
          : localModelTestTranscriptRef.current;
    desktopCaptureFinalSegmentsRef.current = [];
    setDesktopCaptureInterim('');
    let capture: ReturnType<typeof createDesktopCaptureLifecycle>;
    capture = createDesktopCaptureLifecycle({
      openCapture: () => window.interviewCoach!.speech.openCapture(),
      startAudio: (sendFrame) => startPcmAudioWorklet(sendFrame, microphoneDeviceId),
      onPartialText: (text) => {
        if (desktopCaptureRef.current !== capture || !isCurrentCapture()) return;
        setDesktopCaptureInterim(text.trim());
      },
      onFinalText: (text, sequence) => {
        if (desktopCaptureRef.current !== capture || !isCurrentCapture()) return;
        const record = (before: string, after: string) => {
          const cleanText = text.trim();
          if (!cleanText || !after.startsWith(before)) return;
          const start = after.length - cleanText.length;
          desktopCaptureFinalSegmentsRef.current.push({
            sequence,
            text: cleanText,
            start,
            end: after.length,
            draft: after,
          });
        };
        if (purpose === 'test') {
          const before = localModelTestTranscriptRef.current;
          const next = appendDictationText(localModelTestTranscriptRef.current, text);
          record(before, next);
          localModelTestTranscriptRef.current = next;
          setLocalModelTestTranscript(next);
          return;
        }
        if (purpose === 'setup') {
          const before = draftRef.current;
          const next = appendDictationText(draftRef.current, text);
          record(before, next);
          setupPromptHistoryRef.current = freshSetupPromptHistory();
          draftRef.current = next;
          setDraft(next);
          setSetupMessage('');
        } else if (purpose === 'coach') {
          const before = coachDraftRef.current;
          const next = appendDictationText(coachDraftRef.current, text);
          record(before, next);
          coachDraftRef.current = next;
          setCoachDraft(next);
        } else {
          const before = answerDraftRef.current;
          const next = appendDictationText(answerDraftRef.current, text);
          record(before, next);
          answerDraftRef.current = next;
          setAnswerDraft(next);
          setMicRetrySuggested(false);
          updateSessionState((current) => current ? { ...current, draft: next } : current);
        }
      },
      onError: (message) => {
        if (desktopCaptureRef.current !== capture || !isCurrentCapture()) return;
        setDesktopCaptureInterim('');
        desktopCaptureDraftStartRef.current = '';
        desktopCaptureFinalSegmentsRef.current = [];
        desktopCaptureRef.current = null;
        desktopCapturePurposeRef.current = null;
        desktopCaptureStartRef.current = null;
        if (desktopCaptureFinishOwnerRef.current === capture) {
          desktopCaptureFinishOwnerRef.current = null;
          desktopCaptureFinishRef.current = null;
        }
        setSpeechCapturePending(false);
        if (purpose === 'test') {
          if (localModelTestTimeoutRef.current !== null) {
            window.clearTimeout(localModelTestTimeoutRef.current);
            localModelTestTimeoutRef.current = null;
          }
          setSpeechCapturePending(false);
          setLocalModelTestRunning(false);
          setLocalModelTestMessage(message);
        } else if (purpose === 'setup') {
          setSetupDictationNote(message);
          setSetupDictationListening(false);
          setSetupDictationPending(false);
        } else {
          setMicNote(message);
          setListening(false);
          if (purpose === 'answer') setMicRetrySuggested(true);
        }
      },
    });
    desktopCaptureRef.current = capture;
    desktopCapturePurposeRef.current = purpose;
    setSpeechCapturePending(true);
    if (purpose === 'setup') {
      setSetupDictationPending(true);
      setSetupDictationNote('Starting Foundry Local…');
    } else if (purpose === 'test') {
      stopAudio();
      setLocalModelTestRunning(true);
      setLocalModelTestMessage('Starting the microphone test…');
    } else if (purpose === 'coach') {
      stopAudio();
      setMicNote('Starting Foundry Local. You can keep typing to Coach.');
    } else {
      stopAudio();
      setMicRetrySuggested(false);
      setMicNote('Starting Foundry Local. You can keep typing.');
    }

    const starting = capture.start();
    desktopCaptureStartRef.current = starting;
    try {
      await starting;
      void refreshMicrophoneDevices();
      if (desktopCaptureRef.current !== capture || !capture.isActive() || !isCurrentCapture()) return;
      if (purpose === 'setup') {
        setSetupDictationListening(true);
        setSetupDictationNote('Listening on this PC. Live words appear below; final words are added to your draft.');
      } else if (purpose === 'test') {
        setLocalModelTestRunning(true);
        setLocalModelTestMessage('Listening. Say a few words, then select Stop test.');
      } else if (purpose === 'coach') {
        setListening(true);
        setMicNote('Listening on this PC. Live words appear below. Select Send to coach when you are done.');
      } else {
        setListening(true);
        setSpokenTurn(true);
        setMicNote('Listening on this PC. Live words appear below. Finish answer when you are done.');
      }
    } catch {
      // The helper reports a safe message; typed input remains available.
      if (desktopCaptureRef.current === capture && isCurrentCapture()) {
        desktopCaptureRef.current = null;
        desktopCapturePurposeRef.current = null;
        if (purpose === 'test') setLocalModelTestRunning(false);
      }
    } finally {
      if (desktopCaptureStartRef.current === starting) desktopCaptureStartRef.current = null;
      if (desktopCaptureRef.current === capture && isCurrentCapture()) {
        setSpeechCapturePending(false);
        if (purpose === 'setup') setSetupDictationPending(false);
        if (purpose === 'test' && !capture.isActive()) setLocalModelTestRunning(false);
      }
    }
  };

  const finishDesktopCaptureWork = async (
    capture: ReturnType<typeof createDesktopCaptureLifecycle>,
    purpose: 'setup' | 'answer' | 'coach' | 'test',
  ): Promise<SpeechCaptureFinished | null> => {
    const setupGeneration = purpose === 'setup' ? setupChatGeneration.current : null;
    const isCurrentCapture = () => setupGeneration === null
      || isCurrentSetupEpoch(setupChatGeneration, setupGeneration);
    const initialDraft = desktopCaptureDraftStartRef.current;
    await desktopCaptureStartRef.current?.catch(() => {});
    if (!capture.isActive()) {
      if (desktopCaptureRef.current === capture) {
        desktopCaptureRef.current = null;
        desktopCapturePurposeRef.current = null;
      }
      return null;
    }
    try {
      const result = await capture.finish();
      if (!isCurrentCapture() || desktopCaptureRef.current !== capture) return null;
      const emittedSegments = [...desktopCaptureFinalSegmentsRef.current];
      setDesktopCaptureInterim('');
      if (purpose === 'test') {
        const transcript = reconcileCaptureSegments(
          localModelTestTranscriptRef.current,
          initialDraft,
          emittedSegments,
          result,
        ).trim();
        if (result.status === 'completed' && transcript) {
          localModelTestTranscriptRef.current = transcript;
          setLocalModelTestTranscript(transcript);
          setLocalModelTestMessage('The microphone test captured these words.');
        } else if (result.status !== 'completed') {
          setLocalModelTestMessage('The microphone test stopped before it completed. Select Test microphone to retry.');
        } else if (result.input.frames === 0 || result.input.bytes === 0) {
          setLocalModelTestTranscript('');
          setLocalModelTestMessage('No microphone audio reached the local recognizer. Check the device, then select Test microphone to retry.');
        } else if (result.input.nonSilentFrames === 0) {
          setLocalModelTestTranscript('');
          setLocalModelTestMessage('The microphone signal was silent. Check the device and input level, then select Test microphone to retry.');
        } else {
          setLocalModelTestTranscript('');
          setLocalModelTestMessage('Audio reached the local recognizer, but it found no words. Select Test microphone, then speak a short sentence while the test runs.');
        }
      } else if (purpose === 'setup') {
        const nextDraft = reconcileCaptureSegments(
          draftRef.current,
          initialDraft,
          emittedSegments,
          result,
        );
        if (nextDraft !== draftRef.current) {
          setupPromptHistoryRef.current = freshSetupPromptHistory();
          draftRef.current = nextDraft;
          setDraft(nextDraft);
          setSetupMessage('');
        }
      } else if (purpose === 'answer') {
        const nextDraft = reconcileCaptureSegments(
          answerDraftRef.current,
          initialDraft,
          emittedSegments,
          result,
        );
        if (nextDraft !== answerDraftRef.current) {
          answerDraftRef.current = nextDraft;
          setAnswerDraft(nextDraft);
          updateSessionState((current) => current ? { ...current, draft: nextDraft } : current);
        }
        desktopCaptureDraftStartRef.current = '';
        if (result.status !== 'completed') {
          setMicRetrySuggested(true);
          setMicNote('Speech recognition stopped before it finished. Captured words are saved in your draft; continue typing or retry.');
        } else if (!result.text.trim() && (result.input.frames === 0 || result.input.bytes === 0)) {
          setMicRetrySuggested(true);
          setMicNote('No microphone audio reached the local recognizer. Check the device, then try again.');
        } else if (isCompletedEmptyCapture(result) && result.input.nonSilentFrames === 0) {
          setMicRetrySuggested(true);
          setMicNote('The microphone signal was silent. Check the device and input level, then try again.');
        } else if (isCompletedEmptyCapture(result)) {
          setMicRetrySuggested(true);
          setMicNote('Audio reached the local recognizer, but it found no words. Try again or continue typing.');
        } else if (result.status === 'completed') {
          setMicRetrySuggested(false);
          setMicNote('Speech capture finished. Captured words are saved in your draft.');
        }
      } else if (purpose === 'coach') {
        const nextDraft = reconcileCaptureSegments(
          coachDraftRef.current,
          initialDraft,
          emittedSegments,
          result,
        );
        if (nextDraft !== coachDraftRef.current) {
          coachDraftRef.current = nextDraft;
          setCoachDraft(nextDraft);
        }
        setMicNote('Speech capture finished. You can continue typing to Coach.');
      }
      return result;
    } catch {
      return null;
    } finally {
      if (desktopCaptureRef.current === capture && isCurrentCapture()) {
        setDesktopCaptureInterim('');
        desktopCaptureDraftStartRef.current = '';
        desktopCaptureFinalSegmentsRef.current = [];
        desktopCaptureRef.current = null;
        desktopCapturePurposeRef.current = null;
        setSpeechCapturePending(false);
        if (purpose === 'setup') {
          setSetupDictationListening(false);
          setSetupDictationPending(false);
          setSetupDictationNote('Dictation stopped. You can continue typing.');
        } else if (purpose === 'test') {
          if (localModelTestTimeoutRef.current !== null) {
            window.clearTimeout(localModelTestTimeoutRef.current);
            localModelTestTimeoutRef.current = null;
          }
          setLocalModelTestRunning(false);
        } else {
          setListening(false);
        }
      }
    }
  };

  const finishDesktopCapture = () => {
    const capture = desktopCaptureRef.current;
    const purpose = desktopCapturePurposeRef.current;
    if (!capture || !purpose) return Promise.resolve<SpeechCaptureFinished | null>(null);
    if (desktopCaptureFinishOwnerRef.current === capture && desktopCaptureFinishRef.current) {
      return desktopCaptureFinishRef.current;
    }
    const pending = finishDesktopCaptureWork(capture, purpose);
    desktopCaptureFinishOwnerRef.current = capture;
    desktopCaptureFinishRef.current = pending;
    void pending.then(
      () => {
        if (desktopCaptureFinishOwnerRef.current === capture) {
          desktopCaptureFinishOwnerRef.current = null;
          desktopCaptureFinishRef.current = null;
        }
      },
      () => {
        if (desktopCaptureFinishOwnerRef.current === capture) {
          desktopCaptureFinishOwnerRef.current = null;
          desktopCaptureFinishRef.current = null;
        }
      },
    );
    return pending;
  };

  const cancelDesktopCapture = async (note?: string) => {
    const capture = desktopCaptureRef.current;
    const purpose = desktopCapturePurposeRef.current;
    if (!capture || !purpose) return;
    const setupGeneration = purpose === 'setup' ? setupChatGeneration.current : null;
    const isCurrentCapture = () => setupGeneration === null
      || isCurrentSetupEpoch(setupChatGeneration, setupGeneration);
    desktopCaptureRef.current = null;
    desktopCapturePurposeRef.current = null;
    if (desktopCaptureFinishOwnerRef.current === capture) {
      desktopCaptureFinishOwnerRef.current = null;
      desktopCaptureFinishRef.current = null;
    }
    setDesktopCaptureInterim('');
    desktopCaptureDraftStartRef.current = '';
    desktopCaptureFinalSegmentsRef.current = [];
    try {
      await capture.cancel();
    } finally {
      if (!isCurrentCapture()) return;
      setSpeechCapturePending(false);
      if (purpose === 'setup') {
        setSetupDictationListening(false);
        setSetupDictationPending(false);
        if (note) setSetupDictationNote(note);
      } else if (purpose === 'test') {
        if (localModelTestTimeoutRef.current !== null) {
          window.clearTimeout(localModelTestTimeoutRef.current);
          localModelTestTimeoutRef.current = null;
        }
        setLocalModelTestRunning(false);
        if (note) setLocalModelTestMessage(note);
      } else {
        setListening(false);
        if (note) setMicNote(note);
      }
    }
  };

  const stopRecognition = (abort = false, note?: string) => {
    const destination = composerDestinationRef.current;
    const hadFinalResult = recognitionHadFinalRef.current;
    if (desktopCapturePurposeRef.current === 'answer' || desktopCapturePurposeRef.current === 'coach') {
      void cancelDesktopCapture(note);
    }
    const recognition = recognitionRef.current;
    if (!recognition) return;
    recognitionRef.current = null;
    try {
      if (abort) recognition.abort();
      else recognition.stop();
    } catch {
      // Recognition can already be stopped by the browser.
    }
    setListening(false);
    if (!abort && destination === 'interviewer' && !hadFinalResult) {
      setMicRetrySuggested(true);
      setMicNote('No speech was captured. Try the microphone again or continue typing.');
    } else if (note) {
      setMicNote(note);
    }
  };

  const setQuestionGenerationPending = (pending: boolean) => {
    questionGenerationPendingRef.current = pending;
    setQuestionGenerationPendingState(pending);
    if (pending) stopRecognition(true, 'Microphone stopped.');
  };

  const stopSetupDictation = (status?: string) => {
    if (desktopCapturePurposeRef.current === 'setup') {
      void finishDesktopCapture();
      if (status) setSetupDictationNote(status);
    }
    if (setupDictation.isActive()) setupDictation.stop(status);
  };

  const toggleSetupDictation = () => {
    setSetupMessage('');
    const route = speechCaptureRoute(isDesktopApp, speechCaptureStatus?.ready);
    if (desktopCapturePurposeRef.current === 'setup') {
      void finishDesktopCapture();
    } else if (setupDictation.isActive()) {
      stopSetupDictation('Dictation stopped. You can continue typing.');
    } else if (route === 'desktop-not-ready') {
      setSetupDictationNote(speechCaptureUnavailableMessage(localModelStatus));
    } else if (route === 'desktop') {
      setupDictationEpochRef.current = setupChatGeneration.current;
      void startDesktopCapture('setup');
    } else {
      setupDictationEpochRef.current = setupChatGeneration.current;
      void setupDictation.start();
    }
  };

  const stopCloudAudio = () => {
    cloudAudioGenerationRef.current += 1;
    const audio = cloudAudioRef.current;
    cloudAudioRef.current = null;
    if (audio) {
      audio.pause();
      audio.onended = null;
      audio.onerror = null;
      audio.removeAttribute('src');
      audio.load();
    }
    if (cloudAudioUrlRef.current) {
      URL.revokeObjectURL(cloudAudioUrlRef.current);
      cloudAudioUrlRef.current = null;
    }
  };

  const speechSettingsForRole = (
    settings: ProviderSettings,
    role: VoiceRole,
  ): SpeechSettings => ({
    speechEndpoint: settings.speechEndpoint,
    speechRegion: settings.speechRegion,
    speechLocale: settings.speechLocale,
    speechVoice: role === 'coach' ? settings.speechCoachVoice : settings.speechVoice,
  });

  const playCloudAudio = async (
    text: string,
    role: VoiceRole | null,
    settings: SpeechSettings,
    interviewId?: string,
    synthesisRole: VoiceRole = role ?? 'interviewer',
  ) => {
    if (!window.interviewCoach) return false;
    window.speechSynthesis?.cancel();
    stopCloudAudio();
    const generation = cloudAudioGenerationRef.current;
    let result;
    try {
      const request = { settings, ...(interviewId ? { interviewId } : {}) };
      const status = await window.interviewCoach.speech.status(request);
      if (!status.ready) return false;
      result = await window.interviewCoach.speech.synthesize({
        text,
        ...request,
        role: synthesisRole,
      });
    } catch {
      return generation !== cloudAudioGenerationRef.current;
    }
    if (!canStartCoachPlayback(
      document.visibilityState,
      generation,
      cloudAudioGenerationRef.current,
    )) {
      if (generation === cloudAudioGenerationRef.current) stopCloudAudio();
      return generation !== cloudAudioGenerationRef.current;
    }

    const audioBytes = new Uint8Array(result.audio.byteLength);
    audioBytes.set(result.audio);
    const url = URL.createObjectURL(new Blob([audioBytes.buffer as ArrayBuffer], { type: result.mimeType }));
    const audio = new Audio(url);
    cloudAudioUrlRef.current = url;
    cloudAudioRef.current = audio;
    const setSpeaking = (speaking: boolean) => {
      if (role === 'interviewer') setSpeakerState(speaking);
      else if (role === 'coach') setFeedbackPlaying(speaking);
    };
    const release = () => {
      if (generation !== cloudAudioGenerationRef.current) return;
      stopCloudAudio();
      setSpeaking(false);
    };
    audio.onplay = () => {
      setSpeaking(true);
    };
    audio.onended = release;
    audio.onerror = release;
    try {
      await audio.play();
      if (generation === cloudAudioGenerationRef.current) setSpeaking(true);
      return true;
    } catch {
      release();
      return false;
    }
  };

  const stopAudio = () => {
    localSpeechGenerationRef.current += 1;
    coachPlaybackActionGenerationRef.current += 1;
    questionAudioRef.current?.pause();
    feedbackAudioRef.current?.pause();
    stopCloudAudio();
    window.speechSynthesis?.cancel();
    if (questionAudioRef.current) questionAudioRef.current.currentTime = 0;
    if (feedbackAudioRef.current) feedbackAudioRef.current.currentTime = 0;
    setSpeakerState(false);
    setFeedbackPlaying(false);
    setFeedbackPlaybackPending(false);
    questionPlaybackPendingRef.current = false;
    setQuestionPlaybackPending(false);
  };

  const playLocalSpeech = (
    role: VoiceRole | null,
    text: string,
    voiceURI: string,
    onFailure?: () => void,
  ) => {
    const synth = window.speechSynthesis;
    if (!synth || !voices.length) return false;
    const voice = resolveLocalVoice(
      voices,
      voiceURI,
      role ?? 'interviewer',
    );
    if (!voice) return false;
    const generation = localSpeechGenerationRef.current;
    const utterance = new SpeechSynthesisUtterance(text);
    const rate = speechRateForRole(role ?? 'interviewer');
    if (rate !== 1) utterance.rate = rate;
    const localVoice = synth.getVoices().find(({ voiceURI: uri }) => uri === voice.voiceURI);
    if (!localVoice) return false;
    utterance.voice = localVoice;
    utterance.onstart = () => {
      if (generation !== localSpeechGenerationRef.current) return;
      if (role === 'interviewer') setSpeakerState(true);
      else if (role === 'coach') setFeedbackPlaying(true);
    };
    utterance.onend = () => {
      if (generation !== localSpeechGenerationRef.current) return;
      if (role === 'interviewer') setSpeakerState(false);
      else if (role === 'coach') setFeedbackPlaying(false);
    };
    utterance.onerror = () => {
      if (generation !== localSpeechGenerationRef.current) return;
      if (role === 'interviewer') setSpeakerState(false);
      else if (role === 'coach') setFeedbackPlaying(false);
      onFailure?.();
    };
    synth.cancel();
    synth.speak(utterance);
    return true;
  };

  const roleSettings = (sessionSettings: InterviewSettings, role: VoiceRole) =>
    voiceURIForRole(sessionSettings, role);

  const playRoleAudio = async (
    role: VoiceRole,
    text: string,
    audio: HTMLAudioElement | null,
    sessionSettings: InterviewSettings,
    rawProviderSettings: ProviderSettings,
    interviewId?: string,
  ) => {
    stopAudio();
    const generation = localSpeechGenerationRef.current;
    const voiceURI = roleSettings(sessionSettings, role);
    const providerForSession = normalizeProviderSettings(rawProviderSettings);
    const fallback = async () => {
      if (!canStartCoachPlayback(
        document.visibilityState,
        generation,
        localSpeechGenerationRef.current,
      )) return false;
      if (audio?.getAttribute('src')) {
        try {
          audio.currentTime = 0;
          audio.playbackRate = speechRateForRole(role);
          await audio.play();
          if (role === 'interviewer') setSpeakerState(true);
          else setFeedbackPlaying(true);
          return true;
        } catch {
          // The local role voice remains available below.
        }
        if (!canStartCoachPlayback(
          document.visibilityState,
          generation,
          localSpeechGenerationRef.current,
        )) return false;
      }
      return playLocalSpeech(
        role,
        text,
        resolveLocalVoice(voices, '', role)?.voiceURI ?? '',
      );
    };

    if (voiceURI === MAI_VOICE_URI) {
      const played = await playCloudAudio(
        text,
        role,
        speechSettingsForRole(providerForSession, role),
        interviewId,
      );
      if (generation !== localSpeechGenerationRef.current || played) return played;
    } else if (canStartCoachPlayback(
      document.visibilityState,
      generation,
      localSpeechGenerationRef.current,
    )
      && voiceURI && playLocalSpeech(role, text, voiceURI, () => { void fallback(); })) {
      return true;
    }
    if (document.visibilityState !== 'visible') return false;
    return fallback();
  };

  const closeSettings = () => {
    localModelTestGenerationRef.current += 1;
    if (localModelTestTimeoutRef.current !== null) {
      window.clearTimeout(localModelTestTimeoutRef.current);
      localModelTestTimeoutRef.current = null;
    }
    if (desktopCapturePurposeRef.current === 'test') {
      void cancelDesktopCapture();
    }
    stopMicTest();
    stopAudio();
    localModelTestTranscriptRef.current = '';
    setLocalModelTestTranscript('');
    setLocalModelTestMessage('');
    setLocalModelTestRunning(false);
    setSettingsOpen(false);
  };

  const openSettings = async (opener: HTMLElement) => {
    if (assessmentPendingRef.current) return;
    if (desktopCapturePurposeRef.current === 'answer'
      || desktopCapturePurposeRef.current === 'coach'
      || (screenRef.current === 'call' && recognitionRef.current)) {
      setMicNote('Stop the active microphone before you open Settings. Your answer will stay here.');
      answerRef.current?.focus();
      return;
    }
    settingsOpenerRef.current = opener;
    if (desktopCapturePurposeRef.current === 'setup') await finishDesktopCapture();
    stopSetupDictation('Dictation stopped for Settings. You can continue typing.');
    stopAudio();
    stopMicTest();
    setSettingsOpen(true);
  };

  const playVoicePreview = async (role: VoiceRole) => {
    setSpeechPreviewMessage({});
    stopAudio();
    const voiceURI = voiceURIForRole(preferredSettings, role);
    if (isDesktopApp && voiceURI === MAI_VOICE_URI) {
      const played = await playCloudAudio(
        VOICE_PREVIEW_TEXT[role],
        null,
        speechSettingsForRole(providerSettings, role),
        undefined,
        role,
      );
      if (!played) {
        setSpeechPreviewMessage({
          [role]: `${role === 'coach' ? 'Coach' : 'Interviewer'} preview could not play. Choose a local voice.`,
        });
      }
      return;
    }
    if (!playLocalSpeech(
      role,
      VOICE_PREVIEW_TEXT[role],
      voiceURI,
    )) {
      setSpeechPreviewMessage({
        [role]: `${role === 'coach' ? 'Coach' : 'Interviewer'} preview needs an installed local voice.`,
      });
    }
  };

  const startMicTest = async () => {
    if (micTestRunning) {
      stopMicTest('Microphone test stopped. Type your answer if needed.');
      return;
    }

    const Constructor = recognitionConstructor();
    if (!Constructor?.available) {
      setMicTestStatus('Local speech recognition is unavailable. You can type your answers.');
      return;
    }

    const request = ++micTestGenerationRef.current;
    setMicTestRunning(true);
    setMicTestStatus('Checking local microphone access…');
    try {
      const availability = await Constructor.available({ langs: ['en-US'], processLocally: true });
      if (request !== micTestGenerationRef.current) return;
      if (availability !== 'available') {
        setMicTestRunning(false);
        setMicTestStatus('Local recognition is unavailable. You can type your answers.');
        return;
      }

      const recognition = new Constructor();
      if (!('processLocally' in recognition)) {
        setMicTestRunning(false);
        setMicTestStatus('This browser cannot keep recognition local. You can type your answers.');
        return;
      }
      recognition.processLocally = true;
      if (!recognition.processLocally) {
        setMicTestRunning(false);
        setMicTestStatus('Local recognition could not start. You can type your answers.');
        return;
      }
      recognition.lang = 'en-US';
      recognition.continuous = false;
      recognition.interimResults = true;
      testRecognitionRef.current = recognition;
      recognition.onresult = (event) => {
        if (testRecognitionRef.current !== recognition || request !== micTestGenerationRef.current) return;
        if (Array.from(event.results).some((result) => result[0].transcript.trim())) {
          stopMicTest('Microphone and local speech recognition work.');
        }
      };
      recognition.onerror = (event) => {
        if (testRecognitionRef.current !== recognition || request !== micTestGenerationRef.current) return;
        stopMicTest(
          event.error === 'not-allowed'
            ? 'Microphone access was not allowed. You can type your answers.'
            : 'Local recognition could not start. You can type your answers.',
        );
      };
      recognition.onend = () => {
        if (testRecognitionRef.current !== recognition || request !== micTestGenerationRef.current) return;
        testRecognitionRef.current = null;
        if (micTestTimeoutRef.current !== null) {
          window.clearTimeout(micTestTimeoutRef.current);
          micTestTimeoutRef.current = null;
        }
        setMicTestRunning(false);
        setMicTestStatus('No speech was detected. Check microphone access or type your answers.');
      };
      recognition.start();
      setMicTestStatus('Listening on this device. Say a few words to test.');
      micTestTimeoutRef.current = window.setTimeout(() => {
        if (testRecognitionRef.current === recognition) {
          stopMicTest('No speech was detected. Check microphone access or type your answers.');
        }
      }, 8000);
    } catch (error) {
      if (request === micTestGenerationRef.current) {
        stopMicTest(
          error instanceof DOMException && error.name === 'NotAllowedError'
            ? 'Microphone access was not allowed. You can type your answers.'
            : 'The microphone test could not start. You can type your answers.',
        );
      }
    }
  };

  function stopMicTest(status?: string) {
    micTestGenerationRef.current += 1;
    if (micTestTimeoutRef.current !== null) {
      window.clearTimeout(micTestTimeoutRef.current);
      micTestTimeoutRef.current = null;
    }
    const recognition = testRecognitionRef.current;
    testRecognitionRef.current = null;
    if (recognition) {
      try {
        recognition.stop();
      } catch {
        // Recognition can already be stopped by the browser.
      }
    }
    setMicTestRunning(false);
    if (status) setMicTestStatus(status);
  }

  useEffect(() => {
    saveLoopsOpen(loopsOpen);
  }, [loopsOpen]);

  useEffect(() => {
    saveSettings(preferredSettings);
  }, [preferredSettings]);

  useEffect(() => {
    if (providerSettingsHydrated) saveProviderSettings(providerSettings);
  }, [providerSettings, providerSettingsHydrated]);

  useEffect(() => {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const updateVoices = () => {
      setVoices(synth.getVoices()
        .filter((voice) => voice.localService)
        .map(({ voiceURI, name, lang }) => ({ voiceURI, name, lang })));
    };
    updateVoices();
    synth.addEventListener('voiceschanged', updateVoices);
    return () => synth.removeEventListener('voiceschanged', updateVoices);
  }, []);

  useEffect(() => {
    if (!settingsOpen) {
      settingsOpenerRef.current?.focus();
      return;
    }
    settingsCloseRef.current?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeSettings();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [settingsOpen]);

  useEffect(() => {
    if (!settingsOpen) return;
    let active = true;
    const request = ++attemptsRequestRef.current;
    setAttemptsLoading(true);
    setAttemptsError('');
    void listAttempts().then((items) => {
      if (active && request === attemptsRequestRef.current) setSavedAttempts(items);
    }).catch((error: unknown) => {
      if (active && request === attemptsRequestRef.current) {
        setAttemptsError(`Could not read saved interviews: ${error instanceof Error ? error.message : 'Browser storage is unavailable.'}`);
      }
    }).finally(() => {
      if (active && request === attemptsRequestRef.current) setAttemptsLoading(false);
    });
    return () => {
      active = false;
      attemptsRequestRef.current += 1;
    };
  }, [settingsOpen, attemptsRefreshToken]);

  useEffect(() => {
    if (!currentQuestion) {
      setMicAvailable(false);
      return;
    }

    const route = speechCaptureRoute(isDesktopApp, speechCaptureStatus?.ready);
    if (route !== 'browser') {
      const ready = route === 'desktop' && !microphoneMissing;
      setMicAvailable(ready);
      setMicNote(route === 'desktop-not-ready'
        ? speechCaptureUnavailableMessage(localModelStatus)
        : microphoneMissing
          ? 'The selected microphone is unavailable. Choose another microphone in Settings, then retry.'
          : 'Local microphone capture is ready. Select Use microphone to start.');
      return;
    }

    let cancelled = false;
    const prepareMic = async () => {
      const Constructor = recognitionConstructor();
      if (!Constructor?.available) {
        setMicAvailable(false);
        setMicNote('Local speech recognition is unavailable. Type your answer below.');
        return;
      }

      try {
        const availability = await Constructor.available({
          langs: ['en-US'],
          processLocally: true,
        });
        if (cancelled) return;
        const available = availability === 'available';
        setMicAvailable(available);
        setMicNote(
          available
            ? 'The browser has confirmed local English recognition. Your microphone starts only when you select Mic.'
            : 'Local English recognition is unavailable. Type your answer below.',
        );
      } catch {
        if (!cancelled) {
          setMicAvailable(false);
          setMicNote('Local speech recognition could not be checked. Type your answer below.');
        }
      }
    };

    void prepareMic();
    return () => {
      cancelled = true;
    };
  }, [
    session?.id,
    currentQuestion?.id,
    isDesktopApp,
    speechCaptureStatus?.ready,
    microphoneMissing,
    localModelStatus,
  ]);

  const playQuestion = async () => {
    if (!session || !currentQuestion) return;
    setAudioNote('');
    const playback = playRoleAudio(
      'interviewer',
      currentQuestion.text,
      questionAudioRef.current,
      session.settings,
      session.providerSettings ?? providerSettings,
      session.id,
    );
    const generation = localSpeechGenerationRef.current;
    questionPlaybackPendingRef.current = true;
    setQuestionPlaybackPending(true);
    let played = false;
    try {
      played = await playback;
    } finally {
      if (generation === localSpeechGenerationRef.current) {
        questionPlaybackPendingRef.current = false;
        setQuestionPlaybackPending(false);
      }
    }
    if (!played && generation === localSpeechGenerationRef.current) {
      setAudioNote('Question audio could not start. You can read the question below.');
    }
  };

  const playCoachAudio = async (
    key: string,
    text: string,
    onFailure: () => void,
    questionKey?: string,
  ) => {
    if (!session) return;
    const current = sessionRef.current;
    if (questionKey && (!current
      || `${current.id}:${current.questions[current.currentIndex]?.id}` !== questionKey)) return;
    const speechText = stripMarkdownForSpeech(text);
    if (!speechText) return;
    setCoachAudioNote('');
    const playback = playRoleAudio(
      'coach',
      speechText,
      null,
      session.settings,
      session.providerSettings ?? providerSettings,
      session.id,
    );
    const generation = localSpeechGenerationRef.current;
    setCoachPlayingKey(key);
    setFeedbackPlaybackPending(true);
    const played = await playback.catch(() => false);
    if (generation !== localSpeechGenerationRef.current) return;
    setFeedbackPlaybackPending(false);
    if (!played) onFailure();
  };

  const coachAudioFailed = () => {
    setCoachAudioNote('Coach audio could not start. You can read the text on screen.');
  };

  const playFeedbackAudio = async () => {
    if (!session || !currentQuestion) return;
    if (usesRuntimeFeedback(session)) {
      const answer = session.answers[currentQuestion.id];
      const speechText = feedbackSpeechText(session, currentQuestion, answer);
      if (!speechText || !answer?.turnId || !answer.answerRevision) return;
      await playCoachAudio(
        `feedback:${session.id}:${answer.turnId}:${answer.answerRevision}`,
        speechText,
        coachAudioFailed,
      );
      return;
    }
    const speechText = stripMarkdownForSpeech(feedbackSpeechText(session, currentQuestion, undefined));
    if (!speechText) return;
    const playback = playRoleAudio(
      'coach',
      speechText,
      feedbackAudioRef.current,
      session.settings,
      session.providerSettings ?? providerSettings,
      session.id,
    );
    setFeedbackPlaybackPending(true);
    const played = await playback;
    setFeedbackPlaybackPending(false);
    if (!played) setAudioNote('Feedback audio could not start. The coach note is available below.');
  };

  const stopRecognitionForRecipientSwitch = async () => {
    const recognition = recognitionRef.current;
    if (!recognition) return;
    await stopLocalRecognition(recognition);
    if (recognitionRef.current === recognition) {
      recognitionRef.current = null;
      setListening(false);
    }
  };

  const selectRecipientNow = async (mode: ComposerDestination): Promise<boolean> => {
    if (mode === 'coach' && (assessmentPending || assessmentPendingRef.current)) return false;
    if (composerDestinationRef.current === mode) return true;
    const wasCapturing = Boolean(listening || desktopCaptureRef.current || recognitionRef.current);
    try {
      if (desktopCaptureRef.current
        && (desktopCapturePurposeRef.current === 'answer'
          || desktopCapturePurposeRef.current === 'coach')) {
        await finishDesktopCapture();
      } else if (recognitionRef.current) {
        await stopRecognitionForRecipientSwitch();
      }
    } catch {
      if (wasCapturing) {
        setMicNote('Microphone did not stop. Use the microphone control before switching recipients.');
      }
      return false;
    }
    if (mode === 'coach' && (assessmentPending || assessmentPendingRef.current)) return false;
    composerDestinationRef.current = mode;
    composerDestinationIntentRef.current = mode;
    setComposerDestination(mode);
    const micNote = recipientSwitchMicNote(wasCapturing);
    if (micNote) setMicNote(micNote);
    stopAudio();
    setComposerAnnouncement(`Messages go to ${mode === 'coach' ? 'Coach' : 'Interviewer'}.`);
    return true;
  };

  const selectRecipient = (mode: ComposerDestination): Promise<boolean> => {
    composerDestinationIntentRef.current = mode;
    const pending = serializeAsync(recipientSwitchQueueRef, () => selectRecipientNow(mode));
    void pending.then((selected) => {
      if (!selected && composerDestinationIntentRef.current === mode) {
        composerDestinationIntentRef.current = composerDestinationRef.current;
      }
    });
    return pending;
  };

  const handleComposerKeyDown = (
    event: ReactKeyboardEvent<HTMLTextAreaElement>,
    onSubmit: () => void,
    onChange: (value: string) => void,
    canSubmit = true,
  ) => {
    const action = composerEnterAction(event.nativeEvent);
    if (action === 'ignore') return;
    event.preventDefault();
    if (action === 'block') return;
    if (action === 'submit') {
      if (canSubmit) onSubmit();
      return;
    }

    const field = event.currentTarget;
    const next = insertComposerNewline(field.value, field.selectionStart, field.selectionEnd);
    flushSync(() => onChange(next.value));
    if (field.isConnected) field.setSelectionRange(next.caret, next.caret);
    window.requestAnimationFrame(() => {
      if (field.isConnected) field.setSelectionRange(next.caret, next.caret);
    });
  };

  const askCoachWith = async (kind: 'message' | 'approach', { speak = true } = {}) => {
    if (!session || !currentQuestion || coachRequestRef.current || pausePendingRef.current
      || speechCapturePending || !window.interviewCoach) return;
    if (kind === 'message'
      && ((listening && !desktopCaptureRef.current) || !coachDraftRef.current.trim())) return;
    if (kind === 'approach' && (listening || assessmentPendingRef.current)) return;
    const request: CoachRequestIdentity = {
      id: crypto.randomUUID(),
      kind,
      playbackGeneration: coachPlaybackActionGenerationRef.current,
    };
    coachRequestRef.current = request;
    setCoachRequestPending(true);
    setCoachRequestKind(kind === 'approach' && !speak ? 'approach-read' : kind);
    const questionKey = `${session.id}:${currentQuestion.id}`;
    const ownsRequest = () => coachRequestRef.current?.id === request.id
      && coachConversationKeyRef.current === questionKey;
    const isCurrentQuestion = () =>
      sessionRef.current?.id === session.id
      && sessionRef.current.questions[sessionRef.current.currentIndex]?.id === currentQuestion.id;
    setCoachRequestError('');
    let reply: CoachAskReply | undefined;
    let error = '';
    try {
      if (kind === 'message') {
        if (desktopCaptureRef.current) await finishDesktopCapture();
        else await stopRecognitionForRecipientSwitch();
      }
      if (!ownsRequest() || !isCurrentQuestion()) return;
      const message = kind === 'approach' ? COACH_APPROACH_MESSAGE : coachDraftRef.current.trim();
      if (!message || !currentQuestion.rubricAnchors) return;
      const history = coachThreadRef.current.slice(-6).map(({ role, text }) => ({ role, text }));
      setCoachActivityRequestId(request.id);
      if (kind === 'message') {
        updateCoachThread([...coachThreadRef.current, { role: 'user', text: message }]);
        coachDraftRef.current = '';
        setCoachDraft('');
      }
      stopAudio();
      request.playbackGeneration = coachPlaybackActionGenerationRef.current;
      const result = await window.interviewCoach.interview.askCoach({
        interviewId: session.id,
        requestId: request.id,
        bundleRevision: session.bundleRevision!,
        evidenceRevision: session.evidenceRevision!,
        rubricVersion: session.rubricVersion!,
        question: { id: currentQuestion.id, text: currentQuestion.text },
        rubric: currentQuestion.rubricAnchors,
        message,
        ...(history.length > 0 ? { history } : {}),
      });
      if (result.key.interviewId !== session.id || result.key.questionId !== currentQuestion.id
        || result.key.requestId !== request.id) throw new Error('Coach reply does not match the request.');
      reply = result;
    } catch {
      error = kind === 'approach'
        ? 'Coach could not suggest an approach. Try again.'
        : 'Coach could not reply. Your message is still here.';
    } finally {
      const bound = ownsRequest();
      const paused = pausedSessionsRef.current.find(({ session: item, coach }) =>
        item.id === session.id && coach.questionKey === questionKey && coach.request?.id === request.id);
      const key = `${kind === 'approach' ? 'approach' : 'reply'}:${request.id}`;
      const turn = reply ? { role: 'coach' as const, text: reply.text, key } : null;
      const saveApproach = (item: InterviewSession) => kind === 'approach' && turn ? {
        ...item,
        suggestedApproaches: { ...item.suggestedApproaches, [currentQuestion.id]: { key, text: turn.text } },
      } : item;
      if (reply && (bound || paused)) mergeActivities(reply.activities);
      if (bound) {
        coachRequestRef.current = null;
        setCoachRequestPending(false);
        setCoachRequestError(error);
        if (turn) {
          if (kind === 'message') updateCoachThread([...coachThreadRef.current, turn]);
          if (kind === 'approach') updateSessionState((item) =>
            item?.id === session.id ? saveApproach(item) : item);
          if (kind === 'approach'
            && speak
            && screenRef.current === 'call'
            && !pausePendingRef.current
            && !assessmentPendingRef.current
            && !speechCapturePending
            && isCurrentQuestion()
            && request.playbackGeneration === coachPlaybackActionGenerationRef.current) {
            void playCoachAudio(key, turn.text, coachAudioFailed, questionKey);
          }
        }
      }
      if (paused) {
        updatePausedSessions((items) => items.map((item) => item === paused ? {
          ...item,
          session: saveApproach(item.session),
          coach: {
            ...item.coach,
            request: null,
            thread: kind === 'message' && turn ? [...item.coach.thread, turn] : item.coach.thread,
          },
        } : item));
      }
    }
  };

  const sendCoachMessage = () => askCoachWith('message');

  // Read approach shows the latest approach text inline. It asks Coach for text only when none
  // exists yet, and it never requests audio.
  const toggleReadApproach = () => {
    if (approachReadOpen) {
      setApproachReadOpen(false);
      return;
    }
    focusApproachReadRef.current = true;
    setApproachReadOpen(true);
    if (!latestApproach) void askCoachWith('approach', { speak: false });
  };

  const hearApproach = () => {
    setApproachReadOpen(true);
    if (!latestApproach) {
      void askCoachWith('approach');
    } else if (playingCoachKey === latestApproach.key) {
      stopAudio();
    } else {
      setCoachRequestError('');
      void playCoachAudio(latestApproach.key, latestApproach.text, coachAudioFailed);
    }
  };

  const hearCoachReply = async (turn: CoachTurn) => {
    if (!turn.key || !session || !currentQuestion) return;
    if (playingCoachKey === turn.key) {
      stopAudio();
      return;
    }
    await playCoachAudio(turn.key, turn.text, () => {
      setCoachRequestError('The reply is ready. Audio could not start.');
    }, `${session.id}:${currentQuestion.id}`);
  };

  const toggleEvaluatedFeedback = () => {
    if (evaluatedFeedback?.status !== 'ready' || !evaluatedFeedbackKey) return;
    if (playingCoachKey === evaluatedFeedbackKey) {
      stopAudio();
      return;
    }
    void playCoachAudio(evaluatedFeedbackKey, evaluatedFeedback.speech, coachAudioFailed);
  };

  const prefetchNextBase = (
    target: InterviewSession,
    afterQuestion: Question,
  ) => {
    const existing = prefetchRef.current;
    if (existing?.interviewId === target.id && existing.afterQuestionId === afterQuestion.id) {
      setActivePrefetch({
        interviewId: existing.interviewId,
        afterQuestionId: existing.afterQuestionId,
        sequence: existing.sequence,
      });
      return existing.promise;
    }
    if (!window.interviewCoach
      || !target.bundleRevision
      || !target.evidenceRevision
      || !target.rubricVersion) {
      return Promise.resolve<'failed'>('failed');
    }
    const sequence = ++prefetchSequenceRef.current;
    const promise = window.interviewCoach.interview.prefetch({
      interviewId: target.id,
      bundleRevision: target.bundleRevision,
      evidenceRevision: target.evidenceRevision,
      rubricVersion: target.rubricVersion,
      afterQuestionId: afterQuestion.id,
      sequence,
    }).then((reply) => {
      mergeActivities(reply.activities);
      if (prefetchRef.current?.sequence !== sequence
        || sessionRef.current?.id !== target.id
        || screenRef.current !== 'call') return 'stale' as const;
      if (reply.status === 'stale') return 'stale' as const;
      if (reply.status !== 'completed' || !reply.question) {
        setQuestionGenerationError(true);
        return 'failed' as const;
      }
      const generatedQuestion = reply.question;
      setQuestionGenerationError(false);
      updateSessionState((current) => {
        if (!current || current.id !== target.id
          || current.questions.some(({ id }) => id === generatedQuestion.id)
          || current.questions.some(({ text }) =>
            text.trim().toLocaleLowerCase() === generatedQuestion.text.trim().toLocaleLowerCase())) {
          return current;
        }
        const question = practiceQuestionToApp(generatedQuestion, current.questions.length);
        return { ...current, questions: [...current.questions, question] };
      });
      return 'ready' as const;
    }).catch(() => {
      if (prefetchRef.current?.sequence !== sequence
        || sessionRef.current?.id !== target.id
        || screenRef.current !== 'call') return 'stale' as const;
      setQuestionGenerationError(true);
      return 'failed' as const;
    });
    prefetchRef.current = {
      interviewId: target.id,
      afterQuestionId: afterQuestion.id,
      sequence,
      promise,
    };
    setActivePrefetch({
      interviewId: target.id,
      afterQuestionId: afterQuestion.id,
      sequence,
    });
    return promise;
  };

  useLayoutEffect(() => {
    const transcript = setupTranscriptRef.current;
    const pending = setupPending || setupChatPending;
    const pendingStarted = pending && !setupPendingWasRef.current;
    const researchSettled = setupResearchStatusRef.current === 'running'
      && (setupResearch?.status === 'completed' || setupResearch?.status === 'failed');
    setupResearchStatusRef.current = setupResearch?.status ?? null;
    setupPendingWasRef.current = pending;
    if (!transcript) return;
    if (researchSettled || (setupScrollNearBottomRef.current && (pendingStarted || setupMessages.length > 0))) {
      transcript.scrollTop = transcript.scrollHeight;
      setupScrollNearBottomRef.current = true;
    }
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (setupScrollNearBottomRef.current && setupTranscriptRef.current) {
        setupTranscriptRef.current.scrollTop = setupTranscriptRef.current.scrollHeight;
      }
    });
    const observed = new Set<Element>([
      ...Array.from(transcript.children),
      ...Array.from(transcript.querySelectorAll(
        '.setup-chat-message--assistant, .activity-trace',
      )),
    ]);
    for (const child of observed) observer.observe(child);
    return () => observer.disconnect();
  }, [
    setupMessages,
    setupPending,
    setupChatPending,
    setupResearch,
    activityTraceRevision(setupActivitySteps),
    activityTraceRevision(prepareActivitySteps),
  ]);

  const snapshotCoachConversation = (): PausedCoachConversation => ({
    questionKey: coachConversationKeyRef.current,
    thread: coachThreadRef.current,
    draft: coachDraftRef.current,
    recipient: composerDestinationRef.current,
    request: coachRequestRef.current,
  });

  const changeCoachQuestion = (questionKey: string, restored?: PausedCoachConversation) => {
    const previousKey = coachConversationKeyRef.current;
    if (previousKey === questionKey) return;
    if (previousKey) {
      stopRecognition(true, 'Microphone stopped.');
      stopAudio();
    }
    if (previousKey && pausedSessionsRef.current.some(({ coach }) => coach.questionKey === previousKey)) {
      // A Coach reply can finish after Pause but before another loop opens.
      const latest = snapshotCoachConversation();
      updatePausedSessions((items) => items.map((item) => item.coach.questionKey === previousKey
        ? { ...item, coach: latest } : item));
    }
    coachConversationKeyRef.current = questionKey;
    const coach = restored?.questionKey === questionKey ? restored : undefined;
    coachRequestRef.current = coach?.request ?? null;
    setCoachActivityRequestId(coach?.request?.id ?? null);
    const recipient = coach?.recipient ?? 'interviewer';
    composerDestinationRef.current = recipient;
    composerDestinationIntentRef.current = recipient;
    setComposerDestination(recipient);
    setComposerAnnouncement(coach ? `Messages go to ${recipient === 'coach' ? 'Coach' : 'Interviewer'}.` : '');
    coachDraftRef.current = coach?.draft ?? '';
    setCoachDraft(coachDraftRef.current);
    updateCoachThread(coach?.thread ?? []);
    setCoachRequestPending(Boolean(coach?.request));
    setCoachRequestError('');
    setCoachRequestKind(coach?.request?.kind ?? 'message');
    setApproachReadOpen(false);
    setCoachAudioNote('');
  };

  useLayoutEffect(() => {
    const questionKey = session && currentQuestion ? `${session.id}:${currentQuestion.id}` : '';
    changeCoachQuestion(questionKey);
    const callQuestionKey = screen === 'call' ? questionKey : '';
    if (callQuestionKeyRef.current !== callQuestionKey) {
      callQuestionKeyRef.current = callQuestionKey;
      setActiveTurn(null);
      setActivePrefetch((current) => {
        if (!session || !currentQuestion || !current || current.interviewId !== session.id) return null;
        const index = session.questions.findIndex(({ id }) => id === currentQuestion.id);
        const baseQuestion = isFollowUpQuestion(currentQuestion)
          ? [...session.questions.slice(0, Math.max(0, index))]
            .reverse().find((question) => !isFollowUpQuestion(question))
          : currentQuestion;
        return baseQuestion?.id === current.afterQuestionId ? current : null;
      });
      if (screen !== 'call' || !session || !currentQuestion) {
        coachEvaluationKeyRef.current = '';
        return;
      }
      answerDraftRef.current = session.draft;
      setAnswerDraft(session.draft);
      setFeedback(freshFeedback());
      setFeedbackPlaying(false);
      setSpokenTurn(false);
      setMicRetrySuggested(false);
      recognitionHadFinalRef.current = false;
      setAudioNote('');
      const currentSavedAnswer = session.answers[currentQuestion.id];
      const needsProbe = isDesktopApp && session.retryQuestionId !== currentQuestion.id
        && Boolean(currentSavedAnswer?.turnId && currentSavedAnswer.answerRevision);
      setAssessmentError(needsProbe ? 'Your answer is saved. Retry the interviewer to prepare the next question.' : '');
      setTurnSubmissionFailed(needsProbe);
      setQuestionGenerationPending(false);
      setQuestionGenerationError(false);
      const savedQuestion = [...session.questions]
        .slice(0, session.currentIndex + 1)
        .reverse()
        .find((question) => session.answers[question.id]?.turnId);
      const savedFeedbackQuestion = savedQuestion ?? currentQuestion;
      const savedQuestionId = savedFeedbackQuestion.id;
      const savedAnswer = session.answers[savedQuestionId];
      const restoredEvaluation = coachEvaluationForAnswer(session.id, savedQuestionId, savedAnswer);
      if (savedAnswer?.turnId && savedAnswer.answerRevision && restoredEvaluation) {
        setCoachEvaluation(restoredEvaluation);
        coachEvaluationKeyRef.current =
          `feedback:${session.id}:${savedAnswer.turnId}:${savedAnswer.answerRevision}`;
        if (isDesktopApp) {
          requestCoachResults(
            session,
            savedFeedbackQuestion,
            submittedTurn(
              session,
              savedFeedbackQuestion,
              savedAnswer.turnId,
              savedAnswer.answerRevision,
              savedAnswer.answer,
              savedAnswer.replacementOf,
            ),
          );
        }
      } else {
        setCoachEvaluation((current) =>
          current?.interviewId === session.id ? current : null);
        if (!coachEvaluationKeyRef.current.startsWith(`feedback:${session.id}:`)) {
          coachEvaluationKeyRef.current = '';
        }
      }
    }
  }, [screen, session?.id, currentQuestion?.id]);

  useLayoutEffect(() => {
    if (assessmentPending && composerDestination === 'coach') {
      void selectRecipient('interviewer');
    }
  }, [assessmentPending, composerDestination]);

  useLayoutEffect(() => {
    const content = answerContentRef.current;
    if (content && answerScrollNearBottomRef.current
      && !approachReadRegionRef.current?.contains(document.activeElement)) {
      content.scrollTop = content.scrollHeight;
    }
  }, [
    session?.id,
    currentQuestion?.id,
    liveCovered.join('|'),
    savedAnswer?.turnId,
    activityTraceRevision(callActivitySteps),
    feedback.played,
    feedbackPlaying,
    feedbackPlaybackPending,
    coachThread,
    coachRequestPending,
    coachRequestError,
  ]);

  useEffect(() => {
    if (screen !== 'call' || !session || !currentQuestion) {
      autoplayedQuestionRef.current = '';
      return;
    }
    const questionKey = `${session.id}:${currentQuestion.id}`;
    if (autoplayedQuestionRef.current === questionKey) return;
    autoplayedQuestionRef.current = questionKey;
    void playQuestion();
  }, [screen, session?.id, currentQuestion?.id]);

  useEffect(() => {
    const updateVisibility = () => {
      const visible = document.visibilityState === 'visible';
      if (!visible) stopAudio();
    };
    document.addEventListener('visibilitychange', updateVisibility);
    return () => document.removeEventListener('visibilitychange', updateVisibility);
  }, []);

  useEffect(() => {
    if (screen !== 'call' || !session || !currentQuestion
      || !shouldPrefetchBase(session.questions, currentQuestion, Boolean(session.dynamicQuestions))) return;
    void prefetchNextBase(session, currentQuestion);
  }, [
    screen,
    session?.id,
    session?.questions.length,
    currentQuestion?.id,
    session?.dynamicQuestions,
  ]);

  useEffect(() => () => {
    const answerRecognition = recognitionRef.current;
    const testRecognition = testRecognitionRef.current;
    recognitionRef.current = null;
    testRecognitionRef.current = null;
    micTestGenerationRef.current += 1;
    if (micTestTimeoutRef.current !== null) window.clearTimeout(micTestTimeoutRef.current);
    localModelTestGenerationRef.current += 1;
    if (localModelTestTimeoutRef.current !== null) {
      window.clearTimeout(localModelTestTimeoutRef.current);
    }
    answerRecognition?.abort();
    testRecognition?.abort();
    void desktopCaptureRef.current?.cancel();
    stopCloudAudio();
  }, []);

  useEffect(() => () => setupDictation.dispose(), [setupDictation]);

  const closePacketMenu = () => {
    setMenuOpen(false);
    window.setTimeout(() => addButtonRef.current?.focus(), 0);
  };

  const choosePacket = () => {
    closePacketMenu();
    fileRef.current?.click();
  };

  const removeSetupPacket = (target: Packet, fallbackIndex?: number) => {
    setPacket((items) => {
      if (target.id) return items.filter((item) => item.id !== target.id);
      return fallbackIndex === undefined ? items : removePacket(items, fallbackIndex);
    });
    if (target.id) {
      setSentPacketIds((current) => current.filter((id) => id !== target.id));
    }
  };

  const loadPacket = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (!files.length) return;
    const generation = setupChatGeneration.current;
    if (!isDesktopApp || !window.interviewCoach) {
      const accepted = await createPackets(files);
      if (!isCurrentSetupEpoch(setupChatGeneration, generation)) return;
      if (accepted.length) setPacket((items) => appendPackets(items, accepted));
      setSetupMessage(accepted.length === files.length ? '' : 'Paste the relevant text from this file into the composer.');
      return;
    }

    setPacketExtractingCount((count) => count + 1);
    setSetupMessage('');
    try {
      const additions: Packet[] = [];
      let warningMessage = '';
      for (const file of files) {
        const extension = file.name.split('.').pop()?.toLowerCase();
        if (!extension || !SUPPORTED_PACKET_EXTS.has(extension)) {
          warningMessage = 'Select a PDF, HTML, Markdown, or text file.';
          continue;
        }
        if (file.size > MAX_PACKET_FILE_BYTES) {
          warningMessage = 'Each packet file must be 10 MB or smaller.';
          continue;
        }
        try {
          const buffer = await file.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          const extracted = await window.interviewCoach.interview.extractPacket({
            name: file.name,
            bytes,
          });
          if (generation !== setupChatGeneration.current) return;
          if (!extracted.text.trim()) {
            warningMessage = 'This file has no readable text. Paste the role details into the composer.';
            additions.push({
              id: crypto.randomUUID(),
              name: file.name,
              text: '',
              file,
              contentHash: await packetContentHash(buffer),
              extractionError: 'The file contains no readable text.',
            });
            continue;
          }
          additions.push({
            id: crypto.randomUUID(),
            name: file.name,
            text: extracted.text,
            file,
            contentHash: await packetContentHash(buffer),
            extractionTruncated: extracted.truncated,
          });
        } catch {
          if (generation !== setupChatGeneration.current) return;
          warningMessage = 'Interview Coach cannot read this file. Paste the role details into the composer.';
          additions.push({
            id: crypto.randomUUID(),
            name: file.name,
            text: '',
            file,
            extractionError: 'The file could not be read.',
          });
        }
      }
      if (generation !== setupChatGeneration.current) return;
      if (additions.length > 0) {
        setPacket((items) => appendPackets(items, additions));
      }
      setSetupMessage(warningMessage);
    } finally {
      if (isCurrentSetupEpoch(setupChatGeneration, generation)) {
        setPacketExtractingCount((count) => Math.max(0, count - 1));
      }
    }
  };

  const startInterview = async (
    brief: string,
    role: string,
    interviewType: string,
    selectedPacket: Packet[],
    practiceQuestion?: Question,
    sample = false,
    mode: PracticeMode = practiceMode,
    company?: string,
  ) => {
    if (setupPendingRef.current) return;
    const owner = ++setupStartSequenceRef.current;
    setupStartOwnerRef.current = owner;
    const releaseSetupStart = () => {
      if (setupStartOwnerRef.current !== owner) return;
      setupStartOwnerRef.current = null;
      setupPendingRef.current = false;
      setSetupPending(false);
    };
    const setupGeneration = setupChatGeneration.current;
    const setupConversationId = sample ? undefined : setupConversationIdRef.current;
    const isCurrentStart = () => isCurrentSetupEpoch(setupChatGeneration, setupGeneration);
    setupPendingRef.current = true;
    setSetupPending(true);
    setSetupMessage('');
    if (desktopCapturePurposeRef.current === 'setup') await finishDesktopCapture();
    else stopSetupDictation();
    if (!isCurrentStart()) {
      releaseSetupStart();
      return;
    }
    stopAudio();
    stopRecognition(true);
    const normalizedRole = !sample && modelConnection.provider === 'local' ? role.trim() : titleCase(role);
    try {
      let nextSession = createSession(
        brief,
        normalizedRole,
        interviewType,
        selectedPacket,
        pinVoiceSettings(preferredSettings, voices),
        !isDesktopApp && sample
          ? []
          : practiceQuestion
            ? [practiceQuestion]
            : sampleQuestionsForMode(mode),
        mode,
      );
      const companyForInterview = company
        ?? setupCompanyRef.current
        ?? companyFromText(brief, normalizedRole, urlsFromText(brief));
      nextSession = {
        ...nextSession,
        sampleMode: sample,
        company: companyForInterview,
        ...(practiceQuestion?.drillOf ? { drillOf: practiceQuestion.drillOf } : {}),
      };
      startingInterviewIdRef.current = nextSession.id;
      setPrepareInterviewId(nextSession.id);
      if (!isDesktopApp && sample) {
        recordLocalActivity(
          { kind: 'prepare', interviewId: nextSession.id },
          'sample-question',
          () => {
            nextSession = {
              ...nextSession,
              questions: structuredClone(
                practiceQuestion ? [practiceQuestion] : sampleQuestionsForMode(mode),
              ),
            };
          },
          (step) => mergeActivities([step]),
        );
      }
      if (isDesktopApp) {
        const prepared = await prepareDesktopInterview(
          nextSession.id,
          brief,
          normalizedRole,
          interviewType,
          selectedPacket,
          practiceQuestionCount(mode),
          providerSettings,
          undefined,
          sample,
          setupConversationId,
          practiceProbeLimit(mode, preferredSettings.maxFollowUpsPerQuestion),
          mode,
          practiceQuestion,
          company,
        );
        if (!isCurrentStart()) {
          await window.interviewCoach?.interview.close({ interviewId: nextSession.id }).catch(() => {});
          return;
        }
        mergeActivities(prepared.activities);
        nextSession = {
          ...nextSession,
          questions: prepared.questions.map(practiceQuestionToApp),
          bundleRevision: prepared.bundleRevision,
          evidenceRevision: prepared.evidenceRevision,
          rubricVersion: prepared.rubricVersion,
          backend: prepared.backend,
          providerSettings: normalizeProviderSettings(providerSettings),
          dynamicQuestions: !practiceQuestion && !sample
            && mode !== 'case'
            && mode !== 'writing',
          roleBrief: prepared.roleBrief,
          ...(prepared.sourceLabels ? { sourceLabels: prepared.sourceLabels } : {}),
          sourceCount: prepared.sourceCount,
          sourceStatus: prepared.sourceStatus,
          agentWarnings: [...prepared.warnings],
          sampleMode: sample,
        };
        closedDesktopInterviewsRef.current.delete(nextSession.id);
        desktopReviewPromisesRef.current.delete(nextSession.id);
      }
      if (!isCurrentStart()) {
        if (isDesktopApp && window.interviewCoach) {
          await window.interviewCoach.interview.close({ interviewId: nextSession.id }).catch(() => {});
        }
        return;
      }
      setSession(nextSession);
      setDesktopReview(null);
      setDesktopReviewError('');
      answerDraftRef.current = '';
      setAnswerDraft('');
      draftRef.current = '';
      setDraft('');
      setupPromptHistoryRef.current = freshSetupPromptHistory();
      startingInterviewIdRef.current = null;
      releaseSetupStart();
      advanceSetupEpoch(setupChatGeneration);
      setupConversationIdRef.current = crypto.randomUUID();
      setupCompanyRef.current = null;
      setSetupResearch(null);
      setSetupMessages([]);
      setLocalReview(null);
      setSetupReply(null);
      setSetupChatFailed(false);
      setSetupChoice('');
      setSentPacketIds([]);
      setPrepareInterviewId(null);
      setSetupAnnouncement('');
      setSetupMessage('');
      setScreen('call');
    } catch (error) {
      if (!isCurrentStart()) return;
      const desktopDetail = isDesktopApp ? cleanDesktopErrorMessage(error) : null;
      setSetupMessage(inferenceIssue && !sample ? inferenceIssue : isDesktopApp && !foundryConfigured && !sample
        ? modelConnection.provider === 'local'
          ? 'Choose a local model in Settings to start a tailored interview.'
          : 'Add a Foundry endpoint, deployment, and saved API key in Settings to start a tailored interview.'
        : desktopDetail || 'Interview preparation stopped. Retry Start practice, or revise the setup below.');
    } finally {
      if (setupStartOwnerRef.current === owner) {
        startingInterviewIdRef.current = null;
      }
      releaseSetupStart();
    }
  };

  const requestSetupReply = async (turns: SetupTurn[], activePackets: Packet[] = packet, reviewPlan = false) => {
    if (inferenceIssue) { setSetupMessage(inferenceIssue); return; }
    if (setupChatPendingRef.current) return;
    setupChatPendingRef.current = true;
    setSetupChatPending(true);
    setSetupChatFailed(false);
    setSetupMessage('');
    const wireMessages: ProviderSetupMessage[] = turns.map((turn) => ({
      role: turn.role,
      text: turn.planRole && turn.planInterviewType
        ? `${turn.text}\nRole: ${turn.planRole}\nInterview type: ${turn.planInterviewType}`
        : turn.text,
    }));
    const turnIndex = Math.max(0, wireMessages.filter((message) => message.role === 'user').length - 1);
    const requestId = crypto.randomUUID();
    setupActiveRequestsRef.current.add(requestId);
    setSetupActivityTarget({ kind: 'setup', requestId, turnIndex });
    const generation = setupChatGeneration.current;
    try {
      if (!window.interviewCoach) throw new Error('Desktop bridge is unavailable.');
      const userText = wireMessages.filter((message) => message.role === 'user')
        .map((message) => message.text).join('\n');
      const urls = urlsFromText(userText);
      const textCompany = companyFromText(userText, '', urls);
      const company = textCompany !== 'Not specified' ? textCompany : setupCompanyRef.current ?? textCompany;
      setupCompanyRef.current = company;
      const { excerpts, packetSources } = await buildPacketExcerpts(activePackets);
      if (generation !== setupChatGeneration.current) return;
      setSetupPendingPacketSources(packetSources);
      const reply = await window.interviewCoach.interview.setup({
        requestId,
        conversationId: setupConversationIdRef.current,
        company,
        messages: wireMessages,
        endpoint: modelConnection.endpoint,
        deployment: modelConnection.deployment,
        ...(modelConnection.provider === 'custom' ? { provider: 'custom' as const, wireApi: providerSettings.customWireApi } : {}),
        ...(modelConnection.provider === 'azure' && providerSettings.foundrySearch ? { foundrySearch: providerSettings.foundrySearch } : {}),
        ...(reviewPlan ? { reviewPlan: true as const } : {}),
        ...(modelConnection.provider === 'local' && providerSettings.localManaged && providerSettings.localWebSearch
          ? { localWebSearch: true } : {}),
        ...(excerpts.length > 0 ? { excerpts } : {}),
      });
      if (generation !== setupChatGeneration.current) return;
      mergeActivities(reply.activities);
      if (reviewPlan) {
        setSetupActivityTarget(null);
        setLocalReview({ turns, role: reply.kind === 'error' ? '' : reply.role,
          company: reply.kind === 'error' ? '' : reply.company ?? '',
          interviewType: reply.kind === 'error' ? '' : reply.interviewType });
        if (reply.kind === 'error') setSetupMessage(`${reply.message} Enter the practice details below.`);
        return;
      }
      if (reply.kind === 'error') {
        setSetupChatFailed(true);
        setSetupMessage(reply.message);
        return;
      }
      const finalPacketSources = finalizePacketSources(packetSources, reply.sources?.packetStatuses);
      if (reply.company) setupCompanyRef.current = reply.company;
      setSetupActivityTarget(null);
      setSetupReply(reply);
      setSetupMessages([...turns, {
        role: 'assistant',
        text: reply.message,
        requestId,
        turnIndex,
        ...(reply.sources ? { sources: reply.sources } : {}),
        packetSources: finalPacketSources,
        ...(reply.kind === 'plan'
          ? { planRole: reply.role, planInterviewType: reply.interviewType }
          : {}),
      }]);
      setSetupAnnouncement(
        reply.kind === 'plan'
          ? `${reply.message} Role: ${reply.role}. Interview type: ${reply.interviewType}.`
          : reply.message,
      );
    } catch {
      if (generation !== setupChatGeneration.current) return;
      if (reviewPlan) {
        setLocalReview({ turns, role: '', company: '', interviewType: '' });
        setSetupMessage('Could not read the plan. Enter the practice details below.');
        return;
      }
      setSetupChatFailed(true);
      setSetupMessage('Setup stopped before a reply arrived. Select Retry.');
    } finally {
      setupActiveRequestsRef.current.delete(requestId);
      if (generation === setupChatGeneration.current) {
        setupChatPendingRef.current = false;
        setSetupChatPending(false);
        setSetupPendingPacketSources([]);
      }
    }
  };

  const clearSetupConversation = async () => {
    const conversationId = setupConversationIdRef.current;
    const generation = advanceSetupEpoch(setupChatGeneration);
    const isCurrentClear = () => isCurrentSetupEpoch(setupChatGeneration, generation);
    setupConversationIdRef.current = crypto.randomUUID();
    setupCompanyRef.current = null;
    setSetupResearch(null);
    const startingInterviewId = startingInterviewIdRef.current;
    startingInterviewIdRef.current = null;
    setupStartOwnerRef.current = null;
    setupPendingRef.current = false;
    setupChatPendingRef.current = false;
    setupActiveRequestsRef.current.clear();
    setupDictation.stop('Dictation cancelled.');
    const captureCancellation = desktopCapturePurposeRef.current === 'setup'
      ? cancelDesktopCapture()
      : Promise.resolve();
    if (startingInterviewId && window.interviewCoach) {
      void window.interviewCoach.interview.close({ interviewId: startingInterviewId }).catch(() => {});
    }

    draftRef.current = '';
    setDraft('');
    setupPromptHistoryRef.current = freshSetupPromptHistory();
    setPacket([]);
    setSentPacketIds([]);
    setSetupMessages([]);
    setLocalReview(null);
    setSetupReply(null);
    setSetupChoice('');
    setSetupMessage('');
    setSetupChatFailed(false);
    setSetupChatPending(false);
    setSetupPendingPacketSources([]);
    setSetupPending(false);
    setPacketExtractingCount(0);
    setSetupAnnouncement('');
    setPrepareInterviewId(null);
    setSetupActivityTarget(null);
    setResearchBrowserStatus(null);
    setActivitySteps([]);
    setSetupDictationListening(false);
    setSetupDictationPending(false);
    setSetupDictationNote('Type anytime or start local dictation.');
    setSpeechCapturePending(false);
    setMenuOpen(false);
    setSetupCommandIndex(0);
    setDismissedSetupCommandQuery('');
    setupScrollNearBottomRef.current = true;

    const clear = window.interviewCoach?.interview.clearSetup({ conversationId }).catch(() => {
      if (isCurrentClear()) {
        setSetupMessage('The previous setup did not close. You can start a new setup.');
      }
    });
    await Promise.all([captureCancellation.catch(() => {}), clear]);
  };

  const clearSetupDraft = () => {
    draftRef.current = '';
    setDraft('');
    setupPromptHistoryRef.current = freshSetupPromptHistory();
    setSetupChoice('');
    setSetupMessage('');
  };

  const setupPlanBrief = () => setupMessages
    .filter((message) => message.role === 'user' && !message.syntheticOnly)
    .map((message) => message.text)
    .join('\n');

  const startFromSetup = () => {
    if (modelConnection.provider === 'local' && setupMessages.length && setupReply) {
      if (localReview?.turns !== setupMessages) {
        void requestSetupReply(setupMessages, packet, true);
      } else if (localReview.role.trim() && localReview.interviewType.trim()) {
        void startInterview(setupPlanBrief(), localReview.role.trim(), localReview.interviewType.trim(),
          packet, undefined, false, practiceMode, localReview.company.trim() || 'Not specified');
      } else {
        setSetupMessage('Enter the role and interview stage before starting practice.');
      }
      return;
    }
    if (setupReply?.kind !== 'plan') {
      setSetupMessage('Add a role and interview stage before you start practice.');
      return;
    }
    void startInterview(setupPlanBrief() || `${setupReply.role}\n${setupReply.interviewType}`,
      setupReply.role, setupReply.interviewType, packet);
  };

  const runSetupCommand = (command: SetupCommand) => {
    if (command.name === '/interview' || command.name === '/case' || command.name === '/writing') {
      clearSetupDraft();
      setPracticeMode(command.name.slice(1) as PracticeMode);
      setSetupMessage(`Practice mode: ${command.name === '/writing' ? 'Writing / Pitch' : titleCase(command.name.slice(1))}.`);
      return;
    }
    if (command.name === '/clear') {
      void clearSetupConversation();
      return;
    }
    if (command.name === '/attach') {
      clearSetupDraft();
      fileRef.current?.click();
      return;
    }
    if (command.name === '/sample') {
      clearSetupDraft();
      void startInterview(
        'Product manager. Behavioral interview.',
        'Product manager',
        'Behavioral interview',
        [],
        undefined,
        true,
      );
      return;
    }
    if (command.name === '/settings') {
      clearSetupDraft();
      void openSettings(setupDraftElementRef.current ?? addButtonRef.current ?? document.body);
      return;
    }
    clearSetupDraft();
    startFromSetup();
  };

  const handleSetupCommandText = (value: string) => {
    const query = setupCommandQuery(value);
    if (query === null) return false;
    const normalized = value.trim().toLowerCase();
    if (normalized === query && isKnownSetupCommandQuery(query)) {
      const options = setupCommandOptions(query);
      const command = options[activeSetupCommandIndex] ?? options[0];
      if (command) runSetupCommand(command);
      return true;
    }
    if (normalized !== query || !isKnownSetupCommandQuery(query)) {
      setSetupMessage(isKnownSetupCommandQuery(query)
        ? 'Enter a command name without extra text.'
        : `Unknown command. Available: ${SETUP_COMMANDS.map(({ name }) => name).join(', ')}.`);
      return true;
    }
    return true;
  };

  const handleSetupCommandKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (!setupCommandListVisible || setupQuery === null) return false;
    const action = setupCommandAfterKey(
      event.key,
      activeSetupCommandIndex,
      setupCommandItems.length,
      event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229,
      event.ctrlKey || event.metaKey,
    );
    if (!action) return false;
    if (action.action === 'ignore') {
      if (event.key === 'Enter') event.preventDefault();
      return true;
    }
    event.preventDefault();
    if (action.action === 'select') {
      setSetupCommandIndex(action.index);
    } else if (action.action === 'dismiss') {
      setDismissedSetupCommandQuery(setupQuery);
    } else if (action.action === 'complete') {
      const selected = setupCommandItems[activeSetupCommandIndex] ?? setupCommandItems[0];
      const completion = selected && setupCommandCompletion(setupQuery, selected);
      if (completion) {
        setupPromptHistoryRef.current = freshSetupPromptHistory();
        draftRef.current = completion;
        setDraft(completion);
      }
    } else if (action.action === 'execute') {
      handleSetupCommandText(draft);
    }
    return true;
  };

  const handleSetupPromptHistoryKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const nextState = setupPromptHistoryAfterKey(
      setupPromptHistoryRef.current,
      setupPrompts,
      draftRef.current,
      event.key,
      event.currentTarget.selectionStart,
      event.currentTarget.selectionEnd,
      event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229,
      event.ctrlKey || event.metaKey || event.altKey || event.shiftKey,
    );
    if (!nextState) return false;
    event.preventDefault();
    setupPromptHistoryRef.current = nextState;
    const nextDraft = setupPromptHistoryDraft(nextState, setupPrompts);
    flushSync(() => {
      draftRef.current = nextDraft;
      setDraft(nextDraft);
      if (setupChoice) setSetupChoice('');
      setSetupMessage('');
    });
    const field = setupDraftElementRef.current;
    if (field?.isConnected) field.setSelectionRange(nextDraft.length, nextDraft.length);
    return true;
  };

  const sendSetupMessage = (value: string) => {
    if (handleSetupCommandText(value)) return;
    if (inferenceIssue) { setSetupMessage(inferenceIssue); return; }
    const content = value.trim();
    const pendingUnsent = packet.filter((item) => !item.id || !sentPacketIds.includes(item.id));
    if ((!content && pendingUnsent.length === 0)
      || setupChatPendingRef.current
      || setupPendingRef.current
      || packetExtractingCount > 0
      || desktopCapturePurposeRef.current === 'setup'
      || setupDictation.isActive()) return;
    const unsentNames = pendingUnsent.map((item) => item.name);
    const wireText = content || `[Shared interview packet: ${unsentNames.join(', ')}]`;
    const nextTurn: SetupTurn = {
      role: 'user',
      text: wireText,
      ...(unsentNames.length > 0 ? { attachments: unsentNames } : {}),
      ...(!content ? { syntheticOnly: true } : {}),
    };
    const nextTurns: SetupTurn[] = [...setupMessages, nextTurn];
    const totalChars = nextTurns.reduce((total, turn) => {
      const wireLen = turn.planRole && turn.planInterviewType
        ? `${turn.text}\nRole: ${turn.planRole}\nInterview type: ${turn.planInterviewType}`.length
        : turn.text.length;
      return total + wireLen;
    }, 0);
    if (wireText.length > 4000 || nextTurns.length > 40 || totalChars > 10_000) {
      setSetupMessage('Setup is too long. Shorten your message and try again.');
      return;
    }
    if (pendingUnsent.length > 0) {
      const newIds = pendingUnsent.map((item) => item.id).filter((id): id is string => Boolean(id));
      setSentPacketIds((current) => [...new Set([...current, ...newIds])]);
    }
    setPrepareInterviewId(null);
    setSetupMessages(nextTurns);
    setLocalReview(null);
    setSetupReply(null);
    setSetupChoice('');
    draftRef.current = '';
    setDraft('');
    setupPromptHistoryRef.current = freshSetupPromptHistory();
    void requestSetupReply(nextTurns, packet);
  };

  const submitSetup = async (event: FormEvent) => {
    event.preventDefault();
    if (isDesktopApp) {
      sendSetupMessage(draftRef.current);
      return;
    }
    if (handleSetupCommandText(draftRef.current)) return;
    stopSetupDictation();
    await finishDesktopCapture();
    const setupDraft = draftRef.current;
    const setupText = isDesktopApp ? setupDraft.replace(/https?:\/\/\S+/gi, ' ') : setupDraft;
    const parsed = parseSetup(setupText);
    if (parsed.problem === 'link') {
      setSetupMessage('Paste the relevant role details into the composer. Keep your other draft text.');
      return;
    }
    if (parsed.problem === 'role') {
      setSetupMessage('What role are you preparing for? Add the role to your draft.');
      return;
    }
    if (parsed.problem === 'type') {
      setSetupMessage('What interview type is it: behavioral, technical, system design, or leadership?');
      return;
    }
    setSetupMessage('');
    void startInterview(setupDraft, parsed.role, parsed.interviewType, packet);
  };

  const startRecognition = () => {
    if (pausePendingRef.current || assessmentPendingRef.current || questionGenerationPendingRef.current) return;
    const destination = composerDestinationRef.current;
    if (destination === 'interviewer') {
      const active = sessionRef.current;
      const question = active?.questions[active.currentIndex];
      if (question && active.answers[question.id] && active.retryQuestionId !== question.id) return;
    }
    const route = speechCaptureRoute(isDesktopApp, speechCaptureStatus?.ready);
    if (route === 'desktop-not-ready') {
      setMicNote(speechCaptureUnavailableMessage(localModelStatus));
      answerRef.current?.focus();
      return;
    }
    if (route === 'desktop') {
      if (microphoneMissing) {
        setMicNote('The selected microphone is unavailable. Choose another microphone in Settings, then retry.');
        answerRef.current?.focus();
        return;
      }
      void startDesktopCapture(destination === 'coach' ? 'coach' : 'answer');
      return;
    }
    const Constructor = recognitionConstructor();
    if (!Constructor || !micAvailable) {
      answerRef.current?.focus();
      return;
    }
    const recognition = new Constructor();
    if (!('processLocally' in recognition)) {
      setMicAvailable(false);
      setMicNote('This browser cannot keep recognition local. Type your answer below.');
      answerRef.current?.focus();
      return;
    }

    recognition.processLocally = true;
    if (!recognition.processLocally) {
      setMicAvailable(false);
      setMicNote('Local processing could not be enabled. Type your answer below.');
      answerRef.current?.focus();
      return;
    }
    recognition.lang = 'en-US';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognitionHadFinalRef.current = false;
    let finalResultCount = 0;
    setMicRetrySuggested(false);
    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return;
      const nextFinal = takeFinalDictationText(event, finalResultCount);
      finalResultCount = nextFinal.finalCount;
      if (!nextFinal.text) return;
      recognitionHadFinalRef.current = true;
      setMicRetrySuggested(false);
      if (destination === 'coach') {
        const next = appendDictationText(coachDraftRef.current, nextFinal.text);
        coachDraftRef.current = next;
        setCoachDraft(next);
      } else {
        const next = appendDictationText(answerDraftRef.current, nextFinal.text);
        answerDraftRef.current = next;
        setAnswerDraft(next);
        updateSessionState((current) => current ? { ...current, draft: next } : current);
      }
    };
    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return;
      recognitionRef.current = null;
      setMicNote(
        event.error === 'not-allowed'
          ? 'Microphone access was not allowed. Type your answer below.'
          : 'Local speech recognition stopped. Type or continue from the captured text.',
      );
      setListening(false);
    };
    recognition.onend = () => {
      if (recognitionRef.current === recognition) {
        recognitionRef.current = null;
        setListening(false);
        if (destination === 'interviewer' && !recognitionHadFinalRef.current) {
          setMicRetrySuggested(true);
          setMicNote('No speech was captured. Try the microphone again or continue typing.');
        }
      }
    };
    recognitionRef.current = recognition;
    stopAudio();
    try {
      recognition.start();
      setListening(true);
      if (destination === 'coach') {
        setMicNote('Listening on this device. Select Send to coach when you are done.');
      } else {
        setSpokenTurn(true);
        setMicNote('Listening on this device. Select Finish answer when you are done.');
      }
    } catch {
      recognitionRef.current = null;
      setMicNote('The microphone could not start. Type your answer below.');
      answerRef.current?.focus();
    }
  };

  const requestCoachResults = (target: InterviewSession, question: Question, turn: SubmittedTurn) => {
    const { turnId } = turn;
    const answerVersion = turn.committedAnswer.version;
    const answerKey = `${target.id}:${turnId}:${answerVersion}`;
    const coverageKey = `coverage:${answerKey}`;
    const feedbackKey = `feedback:${answerKey}`;
    const currentAnswer = () => {
      const answer = findInterview(target.id)?.answers[question.id];
      return answer?.turnId === turnId && answer.answerRevision === answerVersion ? answer : undefined;
    };
    const saved = currentAnswer();
    if (!saved) return;
    const pending = coachResultRequestsRef.current;
    const track = (key: string) => {
      const owner = {};
      pending.set(key, owner);
      return () => { if (pending.get(key) === owner) pending.delete(key); };
    };
    const needsCoverage = saved.coverageStatus !== 'coach' && saved.coverageStatus !== 'decision'
      && !pending.has(coverageKey);
    const needsFeedback = saved.coachFeedbackStatus !== 'ready' && !pending.has(feedbackKey);
    const setEvaluationStatus = (status: 'completed' | 'unavailable') => {
      const answer = currentAnswer();
      if (!answer) return;
      const next = answer.coachFeedbackStatus === 'ready' || answer.coverageStatus === 'coach'
        ? 'completed' : status;
      setCoachEvaluation((current) => current?.interviewId === target.id
        && current.turnId === turnId && current.answerVersion === answerVersion
        ? { ...current, status: next } : current);
    };
    const markCoverageUnavailable = () => {
      updateInterview(target.id, (current) => {
        if (current.answers[question.id]?.answerRevision !== answerVersion
          || current.answers[question.id]?.coverageStatus !== 'pending') return current;
        return {
          ...current,
          answers: {
            ...current.answers,
            [question.id]: { ...current.answers[question.id], coverageStatus: 'unavailable' },
          },
        };
      });
      setEvaluationStatus('unavailable');
    };
    const markFeedbackUnavailable = () => {
      updateInterview(target.id, (current) =>
        markCoachFeedbackUnavailable(current, question.id, turnId, answerVersion));
      setEvaluationStatus('unavailable');
    };
    const bridge = window.interviewCoach;
    if (!bridge) {
      if (needsCoverage) markCoverageUnavailable();
      if (needsFeedback) markFeedbackUnavailable();
      return;
    }
    if (needsCoverage) {
      const release = track(coverageKey);
      void bridge.interview.coverage(turn).then((coverage) => {
        mergeActivities(coverage.activities);
        updateInterview(target.id, (current) => applyCoverageReply(current, coverage));
        if (coverage.source !== 'decision') {
          setEvaluationStatus(coverage.source === 'coach' ? 'completed' : 'unavailable');
        }
      }).catch(markCoverageUnavailable).finally(release);
    }
    if (needsFeedback) {
      const release = track(feedbackKey);
      // Past this wait the answer settles as unavailable; a late ready reply still replaces it.
      const deadline = window.setTimeout(markFeedbackUnavailable, COACH_FEEDBACK_WAIT_MS);
      void bridge.interview.coachFeedback(turn).then((reply) => {
        if (currentAnswer()?.coachFeedbackStatus === 'ready') return;
        updateInterview(target.id, (current) => applyCoachFeedbackReply(current, reply));
        if (currentAnswer()?.coachFeedbackStatus === 'ready') setEvaluationStatus('completed');
        else markFeedbackUnavailable();
      }).catch(markFeedbackUnavailable).finally(() => {
        window.clearTimeout(deadline);
        release();
      });
    }
  };

  const submitDesktopAnswer = async (
    target: InterviewSession,
    question: Question,
    turnId: string,
    answerVersion: string,
    answer: string,
  ) => {
    const feedbackKey = `feedback:${target.id}:${turnId}:${answerVersion}`;
    coachEvaluationKeyRef.current = feedbackKey;
    const active = sessionRef.current;
    const saved = active?.id === target.id ? active.answers[question.id] : undefined;
    const replacementAttempt = saved && target.retryQuestionId === question.id
      && saved.turnId && saved.answerRevision
      ? { turnId: saved.turnId, answerVersion: saved.answerRevision }
      : undefined;
    const replacing = replacementAttempt ?? saved?.replacementOf;
    const status = saved?.turnId === turnId && saved.answerRevision === answerVersion
      && saved.coachFeedbackStatus === 'ready' ? 'completed' : 'pending';
    setCoachEvaluation({ interviewId: target.id, questionId: question.id, turnId, answerVersion, status });
    if (!replacing) updateSessionState((current) => {
      const saved = current?.id === target.id ? current.answers[question.id] : undefined;
      if (!current || !saved || saved.turnId !== turnId || saved.answerRevision !== answerVersion
        || saved.coachFeedbackStatus === 'ready') return current;
      return {
        ...current,
        answers: {
          ...current.answers,
          [question.id]: {
            ...saved,
            coachFeedbackStatus: 'pending',
            ...(saved.coverageStatus === 'unavailable' ? { coverageStatus: 'pending' as const } : {}),
          },
        },
      };
    });
    const turn = submittedTurn(target, question, turnId, answerVersion, answer, replacing);
    try {
      if (!window.interviewCoach) throw new Error('The desktop interviewer is unavailable.');
      const reply = await window.interviewCoach.interview.submitTurn(turn);
      mergeActivities(reply.activities);
      if (reply.key.interviewId !== target.id
        || reply.key.turnId !== turnId
        || reply.key.answerVersion !== answerVersion
        || reply.bundleRevision !== target.bundleRevision) {
        throw new Error('The interviewer result was out of date.');
      }
      if (reply.status !== 'completed') throw new Error('The interviewer did not complete the follow-up.');
      setTurnSubmissionFailed(false);
      const followUp = probeQuestion(reply, question, turnId, target.questions);
      if (replacementAttempt) {
        updateSessionState((current) => {
          if (!current || current.id !== target.id
            || current.answers[question.id]?.answerRevision !== replacementAttempt.answerVersion) return current;
          return {
            ...current,
            questions: current.questions.filter(({ id }) =>
              id !== `followup-${replacementAttempt.turnId}`),
          };
        });
      }
      if (followUp) {
        updateSessionState((current) => {
          if (!current || current.id !== target.id
            || current.answers[question.id]?.answerRevision
              !== (replacementAttempt?.answerVersion ?? answerVersion)
            || current.questions.some(({ id }) => id === followUp.id)) return current;
          const questions = [...current.questions];
          const index = questions.findIndex(({ id }) => id === question.id);
          if (index < 0) return current;
          questions.splice(index + 1, 0, followUp);
          return { ...current, questions };
        });
      }
      if (replacementAttempt) {
        updateSessionState((current) => {
          if (!current || current.id !== target.id
            || current.retryQuestionId !== question.id) return current;
          return commitAnswerRetry(current, question.id, {
            answer,
            covered: [],
            turnId,
            answerRevision: answerVersion,
            coverageStatus: 'pending',
            coachFeedbackStatus: 'pending',
            replacementOf: replacementAttempt,
          });
        });
        requestCoachResults(sessionRef.current ?? target, question, turn);
      } else {
        requestCoachResults(target, question, turn);
      }
      return { accepted: true, hasFollowUp: Boolean(followUp) };
    } catch (error) {
      if (!replacementAttempt) requestCoachResults(target, question, turn);
      if (replacementAttempt && saved) {
        const previousEvaluation = coachEvaluationForAnswer(
          target.id,
          question.id,
          saved,
        );
        setCoachEvaluation(previousEvaluation);
        coachEvaluationKeyRef.current = previousEvaluation
          ? `feedback:${target.id}:${previousEvaluation.turnId}:${previousEvaluation.answerVersion}`
          : '';
      }
      setTurnSubmissionFailed(!replacementAttempt);
      setAssessmentError(replacementAttempt
        ? 'The replacement was not accepted. Your previous answer is unchanged, and your refined draft is ready to submit again.'
        : cleanDesktopErrorMessage(error) === SUBMIT_TURN_REJECTED_MESSAGE
          ? 'Your answer is saved. The interviewer follow-up did not pass checks, so it is not shown. Select Retry interviewer to ask again.'
          : 'Your answer is saved. The interviewer could not prepare the next question.');
      return { accepted: false, hasFollowUp: false };
    }
  };

  const finishCurrentAnswer = async () => {
    const activeDesktopCapture = Boolean(desktopCaptureRef.current);
    if (screenRef.current !== 'call' || !session || !currentQuestion
      || pausePendingRef.current || assessmentPendingRef.current
      || (!answerDraft.trim() && !activeDesktopCapture)) return;
    if (!canSubmitCaseAnswer(session.mode ?? 'interview', session.caseRemainingSeconds)) {
      setAssessmentError('Case time is complete. Your draft is preserved.');
      return;
    }
    assessmentPendingRef.current = true;
    setAssessmentPending(true);
    if (feedbackPlaying || feedbackPlaybackPending) stopAudio();
    let activeTurnIdentity: ActiveTurnIdentity | null = null;
    try {
    let captureResult = null;
    if (activeDesktopCapture) {
      captureResult = await finishDesktopCapture();
    } else {
      const hadFinalResult = recognitionHadFinalRef.current;
      stopRecognition();
      if (listening && !hadFinalResult) {
        assessmentPendingRef.current = false;
        setAssessmentPending(false);
        return;
      }
    }
    if (activeDesktopCapture && (!captureResult || captureResult.status !== 'completed'
      || isCompletedEmptyCapture(captureResult)) && !answerDraftRef.current.trim()) {
      assessmentPendingRef.current = false;
      setAssessmentPending(false);
      if (!isCompletedEmptyCapture(captureResult)) {
        setMicRetrySuggested(true);
      }
      return;
    }
    const answer = answerDraftRef.current;
    if (!answer.trim()) {
      assessmentPendingRef.current = false;
      setAssessmentPending(false);
      setMicNote('No speech was captured. Type your answer or start the microphone again.');
      setMicRetrySuggested(true);
      return;
    }
    const question = currentQuestion;
    const sessionId = session.id;
    let answerResult = { accepted: true, hasFollowUp: false };
    const turnId = isDesktopApp || session.sampleMode ? crypto.randomUUID() : undefined;
    const answerVersion = isDesktopApp ? crypto.randomUUID() : undefined;
    if (turnId) {
      activeTurnIdentity = { interviewId: sessionId, questionId: question.id, turnId };
      setActiveTurn(activeTurnIdentity);
    }
    let covered: string[];
    if (isDesktopApp) {
      covered = [];
    } else if (session.sampleMode && turnId) {
      covered = recordLocalActivity(
        { kind: 'turn', interviewId: session.id, turnId },
        'local-answer-score',
        () => scoreAnswer(answer, question),
        (step) => mergeActivities([step]),
        (result) => ({ coveredCount: result.length, totalCount: question.points.length }),
      );
    } else {
      covered = scoreAnswer(answer, question);
    }
    const replacingAnswer = session.retryQuestionId === question.id;
    setAssessmentError('');
    updateSessionState((current) => current && current.id === sessionId
      ? {
          ...current,
          draft: answer,
          ...(!replacingAnswer ? {
            answers: {
              ...current.answers,
              [question.id]: {
                answer,
                covered,
                ...(turnId ? { turnId } : {}),
                ...(answerVersion ? { answerRevision: answerVersion } : {}),
                ...(isDesktopApp ? { coverageStatus: 'pending' as const, coachFeedbackStatus: 'pending' as const } : {}),
              },
            },
          } : {}),
        }
      : current);

    if (isDesktopApp) {
      if (!turnId || !answerVersion) throw new Error('The desktop turn identity is unavailable.');
      answerResult = await submitDesktopAnswer(session, question, turnId, answerVersion, answer);
    }

    assessmentPendingRef.current = false;
    setAssessmentPending(false);
    setMicRetrySuggested(false);
    const result = finishAnswer(feedback);
    setFeedback(result.state);
    if (result.playNow) {
      void playFeedbackAudio();
    } else if (session.settings.cueSoundsEnabled) {
      try {
        const context = new AudioContext();
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.value = 660;
        gain.gain.value = 0.045;
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start();
        oscillator.stop(context.currentTime + 0.12);
        oscillator.onended = () => void context.close();
      } catch {
        // Audio cues are optional when the browser blocks audio playback.
      }
    }
    if (answerResult.accepted) await nextQuestion(answerResult.hasFollowUp);
    } finally {
      assessmentPendingRef.current = false;
      setAssessmentPending(false);
      if (activeTurnIdentity) {
        const finishedTurn = activeTurnIdentity;
        setActiveTurn((current) => current
          && current.interviewId === finishedTurn.interviewId
          && current.questionId === finishedTurn.questionId
          && current.turnId === finishedTurn.turnId
          ? null
          : current);
      }
    }
  };

  const retryDesktopAnswer = async () => {
    if (screenRef.current !== 'call' || !session || !currentQuestion || !isDesktopApp
      || pausePendingRef.current || assessmentPendingRef.current) return;
    const saved = session.answers[currentQuestion.id];
    if (!saved?.turnId || !saved.answerRevision) return;
    const activeTurnIdentity: ActiveTurnIdentity = {
      interviewId: session.id,
      questionId: currentQuestion.id,
      turnId: saved.turnId,
    };
    setActiveTurn(activeTurnIdentity);
    assessmentPendingRef.current = true;
    setAssessmentPending(true);
    setAssessmentError('');
    let result: Awaited<ReturnType<typeof submitDesktopAnswer>>;
    try {
      result = await submitDesktopAnswer(
        session,
        currentQuestion,
        saved.turnId,
        saved.answerRevision,
        saved.answer,
      );
    } finally {
      assessmentPendingRef.current = false;
      setAssessmentPending(false);
      setActiveTurn((current) => current
        && current.interviewId === activeTurnIdentity.interviewId
        && current.questionId === activeTurnIdentity.questionId
        && current.turnId === activeTurnIdentity.turnId
        ? null
        : current);
    }
    if (result.accepted) await nextQuestion(result.hasFollowUp);
  };

  const tryAnswerAgain = () => {
    const active = sessionRef.current;
    if (!active || !coachEvaluation || coachEvaluation.interviewId !== active.id
      || assessmentPendingRef.current || pausePendingRef.current) return;
    const activeQuestion = active.questions[active.currentIndex];
    if (activeQuestion?.id !== coachEvaluation.questionId && answerDraftRef.current.trim()) {
      setAssessmentError('Submit or clear this question’s draft before trying a different answer again.');
      return;
    }
    const retry = beginAnswerRetry(active, coachEvaluation.questionId);
    if (!retry) return;
    cancelQuestionPrefetch(active);
    stopRecognition(true);
    stopAudio();
    updateSessionState(() => retry);
    answerDraftRef.current = retry.draft;
    setAnswerDraft(retry.draft);
    setAssessmentError('');
    setTurnSubmissionFailed(false);
    composerDestinationRef.current = 'interviewer';
    composerDestinationIntentRef.current = 'interviewer';
    setComposerDestination('interviewer');
    window.requestAnimationFrame(() => {
      answerRef.current?.focus();
      answerRef.current?.select();
    });
  };

  const persistCompletedAttempt = async (target: InterviewSession) => {
    const completed = {
      ...target,
      completed: true,
      scorecard: buildHiringCommitteeScorecard(target),
    };
    const attempt = toSavedAttempt(completed, completed.draft);
    try {
      await saveAttempt(attempt);
      setSavedAttempts((items) => [
        attempt,
        ...items.filter((item) => item.id !== attempt.id),
      ]);
    } catch {
      setSaveMessage('Interview completed, but the saved review could not be updated.');
    }
  };

  const requestDesktopReview = (target: InterviewSession) => {
    if (!isDesktopApp || !window.interviewCoach || closedDesktopInterviewsRef.current.has(target.id)) {
      return desktopReviewPromisesRef.current.get(target.id) ?? Promise.resolve();
    }
    const existing = desktopReviewPromisesRef.current.get(target.id);
    if (existing) return existing;

    latestDesktopReviewRef.current = target.id;
    setDesktopReview(null);
    setDesktopReviewError('');
    setDesktopReviewPending(true);
    const task = (async () => {
      try {
        if (!target.bundleRevision || !target.evidenceRevision || !target.rubricVersion) {
          throw new Error('Review revisions are unavailable.');
        }
        const reply: ReviewReply | null = await window.interviewCoach!.interview.review({
          interviewId: target.id,
          bundleRevision: target.bundleRevision,
          evidenceRevision: target.evidenceRevision,
          rubricVersion: target.rubricVersion,
        });
        mergeActivities(reply?.activities);
        if (latestDesktopReviewRef.current === target.id) {
          if (reply) {
            setDesktopReview({
              interviewId: target.id,
              keep: reply.review.keep.map(({ text }) => text),
              change: reply.review.change.map(({ text }) => text),
              exercise: reply.review.exercise.map(({ text }) => text),
              rewrites: reply.review.rewrites ?? [],
            });
            updateSessionState((current) => current?.id === target.id
              ? applyCoachCoverage(current, reply)
              : current);
          } else {
            setDesktopReviewError('Coach feedback is not ready yet. The local coverage summary remains available.');
          }
        }
      } catch {
        if (latestDesktopReviewRef.current === target.id) {
          setDesktopReviewError('Coach review is unavailable. The local coverage summary remains available.');
        }
      } finally {
        try {
          await window.interviewCoach?.interview.close({ interviewId: target.id });
        } catch {
          // A closed or unavailable runtime needs no renderer recovery.
        }
        closedDesktopInterviewsRef.current.add(target.id);
        if (latestDesktopReviewRef.current === target.id) setDesktopReviewPending(false);
        const latest = sessionRef.current?.id === target.id ? sessionRef.current : target;
        await persistCompletedAttempt(latest);
      }
    })();
    desktopReviewPromisesRef.current.set(target.id, task);
    return task;
  };

  const cancelQuestionPrefetch = (target: InterviewSession) => {
    const pendingPrefetch = prefetchRef.current;
    if (pendingPrefetch?.interviewId !== target.id) return;
    prefetchRef.current = null;
    setActivePrefetch(null);
    setQuestionGenerationPending(false);
    if (window.interviewCoach && target.bundleRevision
      && target.evidenceRevision && target.rubricVersion) {
      void window.interviewCoach.interview.cancelPrefetch({
        interviewId: target.id,
        bundleRevision: target.bundleRevision,
        evidenceRevision: target.evidenceRevision,
        rubricVersion: target.rubricVersion,
        sequence: ++prefetchSequenceRef.current,
      }).catch(() => {});
    }
  };

  const showReview = (target: InterviewSession) => {
    const activeTarget = sessionRef.current?.id === target.id ? sessionRef.current : target;
    const latestTarget = {
      ...activeTarget,
      completed: true,
      scorecard: buildHiringCommitteeScorecard(activeTarget),
    };
    updateSessionState((current) => current?.id === latestTarget.id ? latestTarget : current);
    cancelQuestionPrefetch(latestTarget);
    stopRecognition(true);
    stopAudio();
    setFeedback(freshFeedback());
    setScreen('review');
    if (isDesktopApp) {
      void requestDesktopReview(latestTarget);
    } else {
      void persistCompletedAttempt(latestTarget);
    }
    if (!isDesktopApp && latestTarget.sampleMode) {
      recordLocalActivity(
        { kind: 'review', interviewId: latestTarget.id },
        'local-review',
        () => {
          const answered = Object.keys(latestTarget.answers).length;
          const covered = latestTarget.questions.reduce(
            (total, question) => total + (latestTarget.answers[question.id]?.covered.length ?? 0),
            0,
          );
          const total = latestTarget.questions.reduce(
            (count, question) => count + (latestTarget.answers[question.id] ? question.points.length : 0),
            0,
          );
          return { answered, covered, total };
        },
        (step) => mergeActivities([step]),
        (summary) => ({ coveredCount: summary.covered, totalCount: summary.total }),
      );
    }
  };

  const nextQuestion = async (hasFollowUp: boolean, skip = false) => {
    const target = sessionRef.current ?? session;
    const question = target?.questions[target.currentIndex] ?? currentQuestion;
    if (!target || !question) return;
    const ready = nextReadyQuestion(target.questions, question);
    if (!hasFollowUp && !ready && target.dynamicQuestions) {
      const currentIndex = target.questions.findIndex(({ id }) => id === question.id);
      const prefetchAnchor = isFollowUpQuestion(question)
        ? [...target.questions.slice(0, currentIndex)].reverse().find((item) =>
          !isFollowUpQuestion(item))
        : question;
      setQuestionGenerationPending(true);
      const pending = prefetchAnchor ? prefetchNextBase(target, prefetchAnchor) : null;
      const generationRequest = prefetchRef.current;
      const generation = pending ? await pending : 'failed';
      if (prefetchRef.current !== generationRequest || screenRef.current !== 'call') return;
      setQuestionGenerationPending(false);
      if (generation !== 'ready') {
        setQuestionGenerationError(true);
        return;
      }
    }
    const latestTarget = sessionRef.current;
    if (!latestTarget || latestTarget.id !== target.id
      || latestTarget.questions[latestTarget.currentIndex]?.id !== question.id
      || screenRef.current !== 'call') return;
    if (skip && isDesktopApp) {
      if (pausePendingRef.current || assessmentPendingRef.current || latestTarget.answers[question.id]) return;
      assessmentPendingRef.current = true;
      setAssessmentPending(true);
      try {
        if (!window.interviewCoach || !latestTarget.bundleRevision || !latestTarget.evidenceRevision
          || !latestTarget.rubricVersion) throw new Error('The desktop interviewer is unavailable.');
        await window.interviewCoach.interview.skipQuestion({
          interviewId: latestTarget.id,
          bundleRevision: latestTarget.bundleRevision,
          evidenceRevision: latestTarget.evidenceRevision,
          rubricVersion: latestTarget.rubricVersion,
          questionId: question.id,
        });
      } catch {
        setAssessmentError('Could not skip this question. Try again.');
        return;
      } finally {
        assessmentPendingRef.current = false;
        setAssessmentPending(false);
      }
    }
    if (skip) {
      updateSessionState((current) => {
        if (!current || current.id !== latestTarget.id
          || current.skippedQuestionIds?.includes(question.id)) return current;
        return {
          ...current,
          skippedQuestionIds: [...(current.skippedQuestionIds ?? []), question.id],
        };
      });
    }
    if ((!hasFollowUp && !latestTarget.dynamicQuestions
      && latestTarget.currentIndex >= latestTarget.questions.length - 1)
      || (!hasFollowUp && latestTarget.mode === 'writing')) {
      if (latestTarget.mode === 'writing'
        || shouldOpenReviewAfterAdvance(isDesktopApp, true, skip)) showReview(latestTarget);
      return;
    }
    setQuestionGenerationError(false);
    setAssessmentError('');
    stopAudio();
    updateSessionState((current) => {
      if (!current || current.id !== latestTarget.id) return current;
      const currentIndex = current.questions.findIndex(({ id }) => id === question.id);
      if (currentIndex < 0 || current.currentIndex !== currentIndex
        || currentIndex >= current.questions.length - 1) return current;
      return { ...current, currentIndex: currentIndex + 1, draft: '' };
    });
  };

  const skipCurrentQuestion = async () => {
    if (screenRef.current !== 'call' || pausePendingRef.current) return;
    const target = sessionRef.current ?? session;
    const question = target?.questions[target.currentIndex] ?? currentQuestion;
    if (!target || !question || !canSkipQuestion({
      hasSavedAnswer: Boolean(target.answers[question.id]),
      assessmentPending: assessmentPendingRef.current,
      questionGenerationPending: questionGenerationPendingRef.current,
      coachRequestPending,
      speechCapturePending,
    })) return;
    if (desktopCapturePurposeRef.current === 'answer') {
      await cancelDesktopCapture('Question skipped. Microphone stopped.');
    } else {
      stopRecognition(true);
    }
    const active = sessionRef.current;
    if (pausePendingRef.current || screenRef.current !== 'call' || active?.id !== target.id
      || active.questions[active.currentIndex]?.id !== question.id) return;
    setAssessmentError('');
    setQuestionGenerationError(false);
    await nextQuestion(false, true);
  };

  const retryQuestionGeneration = async () => {
    if (!session || !currentQuestion || !session.dynamicQuestions
      || pausePendingRef.current || assessmentPendingRef.current || turnSubmissionFailed) return;
    const currentIndex = session.questions.findIndex(({ id }) => id === currentQuestion.id);
    const prefetchAnchor = isFollowUpQuestion(currentQuestion)
      ? [...session.questions.slice(0, currentIndex)].reverse().find((question) =>
        !isFollowUpQuestion(question))
      : currentQuestion;
    if (!prefetchAnchor) return;
    prefetchRef.current = null;
    setActivePrefetch(null);
    setQuestionGenerationError(false);
    setQuestionGenerationPending(true);
    const pending = prefetchNextBase(session, prefetchAnchor);
    const generationRequest = prefetchRef.current;
    const result = await pending;
    if (prefetchRef.current !== generationRequest || screenRef.current !== 'call') return;
    setQuestionGenerationPending(false);
    if (result === 'ready') {
      setQuestionGenerationError(false);
      if (session.answers[currentQuestion.id]) await nextQuestion(false);
    } else if (result !== 'stale') {
      setQuestionGenerationError(true);
    }
  };

  const endInterview = () => {
    if (!session || pausePendingRef.current || assessmentPendingRef.current) return;
    showReview(session);
  };

  const pauseInterview = async () => {
    const target = sessionRef.current;
    if (screenRef.current !== 'call' || !target || pausePendingRef.current || assessmentPendingRef.current) return;
    pausePendingRef.current = true;
    setPausePending(true);
    try {
      cancelQuestionPrefetch(target);
      await finishDesktopCapture();
      const latest = sessionRef.current;
      if (screenRef.current !== 'call' || latest?.id !== target.id) return;
      stopRecognition(true);
      stopAudio();
      const question = latest.questions[latest.currentIndex];
      const questionKey = question ? `${latest.id}:${question.id}` : '';
      const draft = callQuestionKeyRef.current === questionKey ? answerDraftRef.current : latest.draft;
      changeCoachQuestion(questionKey);
      const paused = { session: { ...latest, draft }, coach: snapshotCoachConversation() };
      updatePausedSessions((items) => [
        paused, ...items.filter((item) => item.session.id !== latest.id),
      ]);
      // In-flight Coach checks still settle the paused copy. Resume starts fresh checks.
      for (const key of [...coachResultRequestsRef.current.keys()]) {
        if (key.startsWith(`coverage:${latest.id}:`) || key.startsWith(`feedback:${latest.id}:`)) {
          coachResultRequestsRef.current.delete(key);
        }
      }
      updateSessionState(() => paused.session);
      screenRef.current = 'setup';
      setScreen('setup');
      setSetupMessage('');
    } finally {
      pausePendingRef.current = false;
      setPausePending(false);
    }
  };

  const resumeInterview = (item: InterviewSession) => {
    const issue = !item.sampleMode && customConnectionIssue(item.providerSettings ?? providerSettings, endpointConsent, true);
    if (issue) { setSetupMessage(issue); return; }
    if (desktopCapturePurposeRef.current === 'setup') void cancelDesktopCapture();
    else stopSetupDictation();
    setupChatGeneration.current += 1;
    setupConversationIdRef.current = crypto.randomUUID();
    if (setupChatPendingRef.current) setSetupChatFailed(true);
    setupChatPendingRef.current = false;
    setSetupChatPending(false);
    const currentIndex = isDesktopApp ? item.currentIndex : nextUnansweredIndex(item);
    const resumed = {
      ...item,
      currentIndex: currentIndex,
      draft: currentIndex === item.currentIndex ? item.draft : '',
      settings: pinVoiceSettings(item.settings, voices),
      providerSettings: normalizeProviderSettings(item.providerSettings ?? providerSettings),
    };
    const question = resumed.questions[currentIndex];
    const pausedCoach = pausedSessionsRef.current.find(({ session }) => session.id === item.id)?.coach;
    changeCoachQuestion(question ? `${item.id}:${question.id}` : '', pausedCoach);
    setSession(resumed);
    updatePausedSessions((items) => items.filter(({ session }) => session.id !== item.id));
    setScreen('call');
    setDraft('');
    draftRef.current = '';
    setupPromptHistoryRef.current = freshSetupPromptHistory();
    setPacket(item.packet);
    answerDraftRef.current = resumed.draft;
    setAnswerDraft(resumed.draft);
  };

  const resumeSavedAttempt = async (attempt: SavedAttempt) => {
    const active = sessionRef.current;
    if (screenRef.current === 'call' && active && active.id !== attempt.id) {
      await pauseInterview();
      if (screenRef.current === 'call' || pausePendingRef.current) {
        setAttemptsError('The active interview did not pause. Finish or pause it before switching.');
        return;
      }
    } else {
      stopRecognition(true);
      stopAudio();
    }
    const savedSettings = pinVoiceSettings(attempt.settings, voices);
    const savedProviderSettings = normalizeProviderSettings(
      attempt.providerSettings ?? providerSettings,
    );
    const issue = !attempt.sampleMode && customConnectionIssue(savedProviderSettings, endpointConsent, true);
    if (issue) { setAttemptsError(issue); return; }
    if (isDesktopApp) {
      const inMemory = pausedSessionsRef.current.find(({ session }) => session.id === attempt.id)?.session
        ?? (session?.id === attempt.id ? session : null);
      if (inMemory?.bundleRevision && inMemory.evidenceRevision && inMemory.rubricVersion
        && !desktopReviewPromisesRef.current.has(attempt.id)
        && !closedDesktopInterviewsRef.current.has(attempt.id)) {
        resumeInterview(inMemory);
        setSettingsOpen(false);
        return;
      }

      if (attempt.bundleRevision && attempt.evidenceRevision && attempt.rubricVersion
        && attempt.roleBrief
        && attempt.sourceCount !== undefined
        && attempt.sourceStatus
        && attempt.agentWarnings) {
        setupPendingRef.current = true;
        setSetupPending(true);
        try {
          await desktopReviewPromisesRef.current.get(attempt.id);
          desktopReviewPromisesRef.current.delete(attempt.id);
          closedDesktopInterviewsRef.current.delete(attempt.id);
          const questions = attempt.questions.map(practiceQuestionFromApp);
          const currentIndex = Math.min(
            attempt.currentIndex,
            attempt.questions.length - 1,
          );
          const nextQuestionIndex = restoreProgressIndex(
            attempt.questions,
            attempt.answers,
            currentIndex,
            attempt.skippedQuestionIds,
          );
          const answeredQuestions = attempt.questions.filter(({ id }) => Boolean(attempt.answers[id]));
          const answeredTurns = answeredQuestions.map((question) => {
            const saved = attempt.answers[question.id];
            if (!saved?.turnId || !saved.answerRevision) {
              throw new Error('The saved desktop answer is incomplete.');
            }
            return submittedTurn(
              attempt,
              question,
              saved.turnId,
              saved.answerRevision,
              saved.answer,
              saved.replacementOf,
            );
          });
          const restored = await prepareDesktopInterview(
            attempt.id,
            attempt.brief,
            attempt.role,
            attempt.interviewType,
            attempt.packet,
            1,
            savedProviderSettings,
            {
              bundleRevision: attempt.bundleRevision,
              evidenceRevision: attempt.evidenceRevision,
              rubricVersion: attempt.rubricVersion,
              questions,
              answeredTurns,
              nextQuestionIndex,
              roleBrief: attempt.roleBrief,
              ...(attempt.sourceLabels ? { sourceLabels: attempt.sourceLabels } : {}),
              sourceCount: attempt.sourceCount,
              sourceStatus: attempt.sourceStatus,
              warnings: attempt.agentWarnings,
              evaluationObservationsByTurnId: completedCoachSnapshots(attempt.answers),
            },
            Boolean(attempt.sampleMode),
            undefined,
            savedSettings.maxFollowUpsPerQuestion,
            attempt.mode ?? 'interview',
          );
          const restoredSession: InterviewSession = {
            ...attempt,
            questions: restored.questions.map(practiceQuestionToApp),
            currentIndex,
            settings: savedSettings,
            providerSettings: savedProviderSettings,
            dynamicQuestions: attempt.mode === 'case' || attempt.mode === 'writing'
              ? false
              : attempt.dynamicQuestions ?? false,
            roleBrief: restored.roleBrief,
            ...(restored.sourceLabels ? { sourceLabels: restored.sourceLabels } : {}),
            sourceCount: restored.sourceCount,
            sourceStatus: restored.sourceStatus,
            agentWarnings: [...restored.warnings],
          };
          setSession(restoredSession);
          answerDraftRef.current = attempt.draft;
          setAnswerDraft(answerDraftRef.current);
          setupPromptHistoryRef.current = freshSetupPromptHistory();
          draftRef.current = attempt.brief;
          setDraft(attempt.brief);
          setPacket(attempt.packet);
          setFeedback(freshFeedback());
          setFeedbackPlaying(false);
          setSpokenTurn(false);
          setAudioNote('');
          setDesktopReview(null);
          setDesktopReviewError('');
          setScreen('call');
          setSettingsOpen(false);
          window.requestAnimationFrame(() => answerRef.current?.focus());
          return;
        } catch {
          setAttemptsError('Could not restore this saved interview. The saved copy is unchanged.');
          return;
        } finally {
          setupPendingRef.current = false;
          setSetupPending(false);
        }
      }

      setupPendingRef.current = true;
      setSetupPending(true);
      try {
        await desktopReviewPromisesRef.current.get(attempt.id);
        desktopReviewPromisesRef.current.delete(attempt.id);
        closedDesktopInterviewsRef.current.delete(attempt.id);
        const prepared = await prepareDesktopInterview(
          attempt.id,
          attempt.brief,
          attempt.role,
          attempt.interviewType,
          attempt.packet,
          Math.max(1, attempt.questions.filter(({ id }) => !id.startsWith('followup-')).length),
          savedProviderSettings,
          undefined,
          Boolean(attempt.sampleMode),
          undefined,
          savedSettings.maxFollowUpsPerQuestion,
          attempt.mode ?? 'interview',
        );
        const preparedQuestions = prepared.questions.map(practiceQuestionToApp);
        const answers = { ...attempt.answers };
        let expectedQuestions = [...preparedQuestions];
        let answeredGap = false;

        for (let index = 0; index < attempt.questions.length; index += 1) {
          const savedQuestion = attempt.questions[index];
          const expectedQuestion = expectedQuestions[index];
          if (!expectedQuestion
            || savedQuestion.id !== expectedQuestion.id
            || savedQuestion.text !== expectedQuestion.text
            || JSON.stringify(savedQuestion.rubricAnchors) !== JSON.stringify(expectedQuestion.rubricAnchors)) {
            if (Object.keys(attempt.answers).length) {
              throw new Error('The saved interview questions no longer match the active agent profile.');
            }
            expectedQuestions = preparedQuestions;
            break;
          }
          const savedAnswer = answers[savedQuestion.id];
          if (!savedAnswer) {
            answeredGap = true;
            continue;
          }
          if (answeredGap) throw new Error('The saved interview answers are out of order.');

          const turnId = savedAnswer.turnId ?? crypto.randomUUID();
          const answerVersion = savedAnswer.answerRevision ?? crypto.randomUUID();
          answers[savedQuestion.id] = { ...savedAnswer, turnId, answerRevision: answerVersion };
          const replaySession: InterviewSession = {
            ...attempt,
            questions: expectedQuestions,
            bundleRevision: prepared.bundleRevision,
            evidenceRevision: prepared.evidenceRevision,
            rubricVersion: prepared.rubricVersion,
            settings: savedSettings,
            providerSettings: savedProviderSettings,
          };
          const reply = await window.interviewCoach!.interview.submitTurn(
            submittedTurn(
              replaySession,
              expectedQuestion,
              turnId,
              answerVersion,
              savedAnswer.answer,
              savedAnswer.replacementOf,
            ),
          );
          const nextSavedQuestion = attempt.questions[index + 1];
          const followUp = probeQuestion(reply, expectedQuestion, turnId, expectedQuestions);
          if (followUp) {
            if (!nextSavedQuestion
              || nextSavedQuestion.id !== followUp.id
              || nextSavedQuestion.text !== followUp.text
              || JSON.stringify(nextSavedQuestion.rubricAnchors) !== JSON.stringify(followUp.rubricAnchors)) {
              throw new Error('The saved follow-up no longer matches the interviewer result.');
            }
            expectedQuestions.splice(index + 1, 0, followUp);
          } else if (nextSavedQuestion?.id === `followup-${turnId}`) {
            throw new Error('The saved follow-up could not be restored.');
          }
        }

        const restored: InterviewSession = {
          ...attempt,
          questions: expectedQuestions,
          answers,
          bundleRevision: prepared.bundleRevision,
          evidenceRevision: prepared.evidenceRevision,
          rubricVersion: prepared.rubricVersion,
          backend: prepared.backend,
          settings: savedSettings,
          providerSettings: savedProviderSettings,
          dynamicQuestions: attempt.mode === 'case' || attempt.mode === 'writing'
            ? false
            : attempt.dynamicQuestions,
          currentIndex: nextUnansweredIndex({ ...attempt, questions: expectedQuestions, answers }),
        };
        setSession(restored);
        answerDraftRef.current = attempt.draft;
        setAnswerDraft(attempt.draft);
        setupPromptHistoryRef.current = freshSetupPromptHistory();
        draftRef.current = attempt.brief;
        setDraft(attempt.brief);
        setPacket(attempt.packet);
        setFeedback(freshFeedback());
        setFeedbackPlaying(false);
        setSpokenTurn(false);
        setAudioNote('');
        setDesktopReview(null);
        setDesktopReviewError('');
        setScreen('call');
        setSettingsOpen(false);
        window.requestAnimationFrame(() => answerRef.current?.focus());
        return;
      } catch {
        try {
          await window.interviewCoach?.interview.close({ interviewId: attempt.id });
        } catch {
          // A failed restore leaves the saved browser copy untouched.
        }
        setAttemptsError('Could not resume this desktop interview. Its saved copy is unchanged; start a new interview or try again.');
        return;
      } finally {
        setupPendingRef.current = false;
        setSetupPending(false);
      }
    }

    stopSetupDictation();
    const { schemaVersion: _schemaVersion, updatedAt: _updatedAt, ...restored } = attempt;
    restored.settings = savedSettings;
    restored.providerSettings = savedProviderSettings;
    restored.dynamicQuestions = attempt.mode === 'case' || attempt.mode === 'writing'
      ? false
      : attempt.dynamicQuestions;
    stopMicTest();
    window.speechSynthesis?.cancel();
    settingsOpenerRef.current = null;
    setSession(restored);
    answerDraftRef.current = attempt.draft;
    setAnswerDraft(attempt.draft);
    setupPromptHistoryRef.current = freshSetupPromptHistory();
    draftRef.current = attempt.brief;
    setDraft(attempt.brief);
    setPacket(attempt.packet);
    setFeedback(freshFeedback());
    setFeedbackPlaying(false);
    setSpokenTurn(false);
    setAudioNote('');
    setScreen('call');
    setSettingsOpen(false);
    window.requestAnimationFrame(() => answerRef.current?.focus());
  };

  // Starts a new interview from a saved or active one; an active call is paused first so it stays in Interview loops.
  const startPracticeCopy = async (source: InterviewSession, launch?: PracticeLaunch) => {
    const drillQuestion = launch?.drill ? createDrillQuestion(source, launch.drill) : null;
    if (launch?.drill && !drillQuestion) return;
    if (screenRef.current === 'call' && sessionRef.current) {
      // Pause finishes any dictation into the draft before it stops the microphone.
      await pauseInterview();
      if (screenRef.current === 'call' || pausePendingRef.current) {
        setAttemptsError('The active interview did not pause. Finish or pause it before starting fresh.');
        return;
      }
    } else {
      stopRecognition(true);
      stopAudio();
    }
    setSettingsOpen(false);
    setupConversationIdRef.current = crypto.randomUUID();
    setupCompanyRef.current = source.company ?? null;
    const savedCompany = source.company
      ?? companyFromText(source.brief, source.role, urlsFromText(source.brief));
    await startInterview(
      source.brief,
      source.role,
      source.interviewType,
      source.packet,
      drillQuestion ?? undefined,
      Boolean(source.sampleMode),
      launch?.mode ?? source.mode ?? 'interview',
      savedCompany,
    );
  };

  const startFreshSavedAttempt = (attempt: SavedAttempt) => startPracticeCopy(attempt);

  const startNewRole = () => {
    if (session && isDesktopApp && screen === 'call') {
      showReview(session);
    }
    if (desktopCapturePurposeRef.current === 'setup') void cancelDesktopCapture('Dictation cancelled.');
    else stopSetupDictation();
    stopAudio();
    stopRecognition(true);
    setSession(null);
    setActivitySteps([]);
    setSetupActivityTarget(null);
    setCoachActivityRequestId(null);
    setupChatGeneration.current += 1;
    setupConversationIdRef.current = crypto.randomUUID();
    setupChatPendingRef.current = false;
    setSetupChatPending(false);
    setSetupMessages([]);
    setLocalReview(null);
    setSetupReply(null);
    setSetupChatFailed(false);
    setSetupChoice('');
    setSentPacketIds([]);
    setPacketExtractingCount(0);
    setPrepareInterviewId(null);
    setSetupAnnouncement('');
    draftRef.current = '';
    setDraft('');
    setupPromptHistoryRef.current = freshSetupPromptHistory();
    setPacket([]);
    setSetupMessage('');
    answerDraftRef.current = '';
    setAnswerDraft('');
    setScreen('setup');
  };

  const restartInterview = (question?: Question) => {
    if (!session) return;
    stopAudio();
    stopRecognition(true);
    if (isDesktopApp) {
      void window.interviewCoach?.interview.close({ interviewId: session.id });
      prefetchRef.current = null;
      void startInterview(
        session.brief,
        session.role,
        session.interviewType,
        session.packet,
        question,
        Boolean(session.sampleMode),
        session.mode ?? 'interview',
      );
      return;
    }
    const questions = question ? [question] : QUESTIONS;
    setSession(createSession(
      session.brief,
      session.role,
      session.interviewType,
      session.packet,
      pinVoiceSettings(preferredSettings, voices),
      questions,
    ));
    setScreen('call');
  };

  const startAnchorDrill = (entry: ReturnType<typeof selectDrillTarget>) => {
    if (!session || !entry) return;
    const question = createDrillQuestion(session, entry);
    if (question) restartInterview(question);
  };

  const saveCurrentAttempt = async () => {
    if (!session || savePending) return;
    setSavePending(true);
    setSaveMessage('Saving interview…');
    const attempt = toSavedAttempt({
      ...session,
      scorecard: session.completed ? buildHiringCommitteeScorecard(session) : session.scorecard,
    }, answerDraft);
    try {
      await saveAttempt(attempt);
      setSavedAttempts((items) => [
        attempt,
        ...items.filter((item) => item.id !== attempt.id),
      ]);
      setSaveMessage('Interview saved in this browser.');
    } catch (error) {
      setSaveMessage(`Could not save interview: ${error instanceof Error ? error.message : 'Browser storage is unavailable.'}`);
    } finally {
      setSavePending(false);
    }
  };

  const deleteSavedAttempt = async (attempt: SavedAttempt) => {
    if (!window.confirm(`Delete the saved copy of ${attempt.role}? Your active interview will stay unchanged.`)) return;
    setAttemptsError('');
    try {
      await deleteAttempt(attempt.id);
      setSavedAttempts((items) => items.filter((item) => item.id !== attempt.id));
    } catch (error) {
      setAttemptsError(`Could not delete saved interview: ${error instanceof Error ? error.message : 'Browser storage is unavailable.'}`);
    }
  };

  const changePreferredSettings = (settings: InterviewSettings) => {
    setSpeechPreviewMessage({});
    setPreferredSettings(settings);
  };

  const changeEndpointConsent = (role: keyof EndpointConsent, endpoint?: string) => {
    setEndpointConsent(current => ({ ...current, [role]: endpoint }));
  };
  useEffect(() => saveEndpointConsent(endpointConsent), [endpointConsent]);

  const changeProviderSettings = (settings: ProviderSettings) => {
    if (settings.customEndpoint !== providerSettings.customEndpoint) changeEndpointConsent('inference');
    if (settings.customDecisionEndpoint !== providerSettings.customDecisionEndpoint) changeEndpointConsent('decision');
    testRevisions.current.responses++;
    testRevisions.current.decision++;
    testRevisions.current.speech++;
    setProviderSettings(settings);
    setConnectionTests({
      responses: { pending: false, message: '', ok: null },
      decision: { pending: false, message: '', ok: null },
      speech: { pending: false, message: '', ok: null },
    });
  };

  const useLocalChatModel = (id: string, endpoint: string) => {
    testRevisions.current.responses++;
    setRunningLocalModel({ id, endpoint });
    setLocalRestoreError('');
    setProviderSettings((current) => ({ ...current, localDeployment: id, localManaged: true }));
    setConnectionTests((current) => ({
      ...current,
      responses: { pending: false, message: '', ok: null },
    }));
  };

  const useLocalDecisionModel = (id: string) => {
    testRevisions.current.decision++;
    setProviderSettings((current) => ({ ...current, localDecisionModel: id }));
    setConnectionTests((current) => ({
      ...current,
      decision: { pending: false, message: '', ok: null },
    }));
  };

  const saveConnectionKey = async (
    service: ConnectionService,
    endpoint: string,
    draftKey: string,
  ): Promise<ConnectionKeyResult> => {
    if (!window.interviewCoach) return { ok: false, error: 'provider_unavailable' };
    const result = await window.interviewCoach.connections.saveKey({ service, endpoint, draftKey });
    setConnectionKeyStatuses((current) => ({
      ...current,
      [service]: { endpoint, configured: result.ok, ...(result.error ? { error: result.error } : {}) },
    }));
    return result;
  };

  const removeConnectionKey = async (
    service: ConnectionService,
    endpoint: string,
  ): Promise<ConnectionKeyResult> => {
    if (!window.interviewCoach) return { ok: false, error: 'provider_unavailable' };
    const result = await window.interviewCoach.connections.removeKey({ service, endpoint });
    if (result.ok) {
      setConnectionKeyStatuses((current) => ({
        ...current,
        [service]: { endpoint, configured: false },
      }));
    }
    return result;
  };

  const runConnectionTest = async (
    key: 'responses' | 'decision' | 'speech',
    test: () => Promise<{ ok: boolean; message: string }>,
  ) => {
    const revision = ++testRevisions.current[key];
    setConnectionTests((current) => ({
      ...current,
      [key]: { pending: true, message: 'Testing…', ok: null },
    }));
    try {
      const result = await test();
      if (revision !== testRevisions.current[key]) return;
      setConnectionTests((current) => ({
        ...current,
        [key]: { pending: false, message: result.message, ok: result.ok },
      }));
    } catch {
      if (revision !== testRevisions.current[key]) return;
      setConnectionTests((current) => ({
        ...current,
        [key]: { pending: false, message: 'Connection test could not run.', ok: false },
      }));
    }
  };

  const testResponses = (draftKey?: string) => {
    if (!window.interviewCoach) return;
    void runConnectionTest('responses', () => window.interviewCoach!.connections.testResponses({
      endpoint: modelConnection.endpoint,
      deployment: modelConnection.deployment,
      ...(modelConnection.provider === 'custom' ? { provider: 'custom' as const, wireApi: providerSettings.customWireApi } : {}),
      ...(draftKey ? { draftKey } : {}),
    }));
  };

  const testDecision = (draftKey?: string) => {
    if (!window.interviewCoach) return;
    const modelId = providerSettings.localDecisionModel;
    if (providerSettings.decisionProvider === 'local') {
      if (modelId) void runConnectionTest('decision', () => window.interviewCoach!.foundryLocal.testDecisionModel(modelId));
      return;
    }
    void runConnectionTest('decision', () => window.interviewCoach!.connections.testDecision({
      ...(providerSettings.decisionProvider === 'custom' ? {
        provider: 'custom' as const, endpoint: providerSettings.customDecisionEndpoint ?? '',
        deployment: providerSettings.customDecisionDeployment ?? '',
        wireApi: providerSettings.customDecisionWireApi,
      } : { endpoint: providerSettings.decisionEndpoint, deployment: providerSettings.decisionDeployment }),
      ...(draftKey ? { draftKey } : {}),
    }));
  };

  const testSpeech = (draftKey?: string) => {
    if (!window.interviewCoach) return;
    void runConnectionTest('speech', () => window.interviewCoach!.connections.testSpeech({
      endpoint: providerSettings.speechEndpoint,
      region: providerSettings.speechRegion,
      locale: providerSettings.speechLocale,
      voice: providerSettings.speechVoice,
      ...(draftKey ? { draftKey } : {}),
    }));
  };

  const downloadLocalModel = () => {
    if (!window.interviewCoach) return;
    void window.interviewCoach.foundryLocal.download().then(setLocalModelStatus).catch(() => {
      setLocalModelTestMessage('The model download could not start. Retry.');
    });
  };

  const cancelLocalModelDownload = () => {
    if (!window.interviewCoach) return;
    void window.interviewCoach.foundryLocal.cancelDownload().then(setLocalModelStatus).catch(() => {});
  };

  const retryLocalModel = () => {
    if (!window.interviewCoach) return;
    void window.interviewCoach.foundryLocal.retry().then(setLocalModelStatus).catch(() => {});
  };

  const testLocalModel = async () => {
    if (!window.interviewCoach || !localModelStatus?.ready || !speechCaptureStatus?.ready) return;
    if (microphoneMissing) {
      setLocalModelTestMessage('The selected microphone is unavailable. Choose another microphone, then retry.');
      return;
    }
    if (desktopCapturePurposeRef.current === 'test') {
      localModelTestGenerationRef.current += 1;
      if (localModelTestTimeoutRef.current !== null) {
        window.clearTimeout(localModelTestTimeoutRef.current);
        localModelTestTimeoutRef.current = null;
      }
      await finishDesktopCapture();
      return;
    }
    if (desktopCaptureRef.current) {
      setLocalModelTestMessage('Stop the active microphone before you start the Settings microphone test.');
      return;
    }
    const generation = ++localModelTestGenerationRef.current;
    localModelTestTranscriptRef.current = '';
    setLocalModelTestTranscript('');
    setLocalModelTestMessage('Starting the microphone test…');
    setLocalModelTestRunning(true);
    await startDesktopCapture('test');
    if (generation !== localModelTestGenerationRef.current
      || !desktopCaptureRef.current) return;
    localModelTestTimeoutRef.current = window.setTimeout(() => {
      if (generation !== localModelTestGenerationRef.current) return;
      void finishDesktopCapture();
    }, 8000);
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closePacketMenu();
    }
  };

  const chooseFeedback = () => {
    const queued = requestFeedback(feedback);
    setFeedback(queued);
    if (queued.answerActive || queued.played) return;
    setFeedback({ ...queued, pending: false, played: true });
    void playFeedbackAudio();
  };

  const renderSetupActions = () => {
    const local = modelConnection.provider === 'local';
    const review = local && localReview?.turns === setupMessages ? localReview : null;
    if (!local && setupReply?.kind === 'question' && !setupChatPending) {
      return (
        <div className="setup-picker" aria-label="Suggested answers">
          {setupReply.choices.map((choice) => (
            <button
              type="button"
              key={choice}
              className={setupChoice === choice ? 'setup-choice setup-choice--selected' : 'setup-choice'}
              aria-pressed={setupChoice === choice}
              disabled={setupDictationListening || setupDictationPending || speechCapturePending}
              onClick={() => {
                flushSync(() => {
                  setupPromptHistoryRef.current = freshSetupPromptHistory();
                  draftRef.current = choice;
                  setDraft(choice);
                  setSetupChoice(choice);
                  setSetupMessage('');
                });
                const field = setupDraftElementRef.current;
                if (field) {
                  field.focus();
                  field.setSelectionRange(choice.length, choice.length);
                }
              }}
            >{choice}</button>
          ))}
          {setupReply.optional && (
            <button
              type="button"
              className="setup-action"
              disabled={(Boolean(draft.trim()) && draft !== setupChoice) || setupDictationListening || setupDictationPending || speechCapturePending}
              onClick={() => sendSetupMessage('Skip this question.')}
            >Skip</button>
          )}
        </div>
      );
    }
    if (setupReply && (local || setupReply.kind === 'plan') && setupResearch?.status !== 'running') {
      return (
        <div className="setup-plan">
          {review && <fieldset className="setup-review">
            <legend>Review practice details</legend>
            {(['role', 'company', 'interviewType'] as const).map(key => <label key={key}>
              {key === 'interviewType' ? 'Interview stage' : key === 'company' ? 'Company (optional)' : 'Role'}
              <input value={review[key]} maxLength={key === 'interviewType' ? 80 : 200}
                onChange={event => setLocalReview({ ...review, [key]: event.target.value })} />
            </label>)}
          </fieldset>}
          <div className="mode-picker" role="group" aria-label="Practice mode">
            {(['interview', 'case', 'writing'] as const).map((mode) => (
              <button
                className={practiceMode === mode ? 'setup-choice setup-choice--selected' : 'setup-choice'}
                type="button"
                key={mode}
                aria-pressed={practiceMode === mode}
                onClick={() => setPracticeMode(mode)}
              >
                {mode === 'writing' ? 'Writing / Pitch' : titleCase(mode)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="primary-button setup-action setup-start-button"
            disabled={setupPending || setupChatPending || packetExtracting || Boolean(draft.trim()) || unsentPackets.length > 0 || setupDictationListening || setupDictationPending || speechCapturePending || Boolean(review && (!review.role.trim() || !review.interviewType.trim()))}
            onClick={startFromSetup}
          >{setupPending ? 'Preparing practice…' : review ? 'Confirm and start practice' : 'Start practice'}</button>
          <span className="setup-plan-hint">Send a message below to change the plan.</span>
        </div>
      );
    }
    return null;
  };

  const inlineSetupActions = setupMessages.length > 0
    && setupMessages.at(-1)?.role === 'assistant'
    && setupReply !== null
    && !setupChatPending;

  return (
    <div className={`app app--${screen}${settingsOpen ? ' app--settings' : ''}${isDesktopApp ? ' app--desktop' : ''}`}>
      <header className="brand-bar" inert={settingsOpen} aria-hidden={settingsOpen}>
        <button
          className="brand"
          type="button"
          onClick={startNewRole}
          disabled={assessmentPending}
        >
          <BrandMark />
          <span>Interview Coach</span>
        </button>
        {screen === 'setup' && (
          <div className="settings-trigger-wrap">
            <button
              className="toolbar-button setup-settings-button"
              type="button"
              onClick={(event) => openSettings(event.currentTarget)}
            >
              Settings
            </button>
            {showFoundrySetupCue && (
              <div className="required-key-cue">
                <span>{modelConnection.provider === 'custom' ? 'Set up your custom endpoint to start'
                  : modelConnection.provider === 'local' ? 'Choose a local model to start' : 'Add a Foundry API key to start'}</span>
                <svg viewBox="0 0 78 50" aria-hidden="true">
                  <path d="M3 43c29 0 42-13 45-34M48 9l-9 7m9-7 8 8" />
                </svg>
              </div>
            )}
          </div>
        )}
        {screen === 'call' && session && (
          <div className="call-toolbar">
            <span className="toolbar-spacer" />
            <button className="toolbar-button toolbar-button--quiet" type="button" onClick={pauseInterview} disabled={assessmentPending || pausePending}>
              <Icon name="pause" />
              Pause
            </button>
            <button
              className="toolbar-button"
              type="button"
              onClick={() => void saveCurrentAttempt()}
              disabled={savePending || assessmentPending}
            >
              {savePending ? 'Saving…' : 'Save interview'}
            </button>
            <span className="save-status" role="status" aria-live="polite">{saveMessage}</span>
            <button
              className="toolbar-button"
              type="button"
              onClick={(event) => openSettings(event.currentTarget)}
            >
              Settings
            </button>
            <button className="toolbar-button toolbar-button--danger" type="button" onClick={endInterview} disabled={assessmentPending || pausePending}>
              <Icon name="stop" />
              End practice
            </button>
          </div>
        )}
        {screen === 'review' && session && (
          <span className="header-context">{session.role} · {session.interviewType}</span>
        )}
        <WindowControls />
      </header>

      <div className="app-content" inert={settingsOpen} aria-hidden={settingsOpen}>
      {screen === 'setup' && (
        <main className={`setup-screen${setupMessages.length ? ' setup-screen--chat' : ''}${researchBrowserStatus ? ' setup-screen--research' : ''}`}>
          <section className="setup-stage" aria-labelledby="setup-title">
            <div className="sr-only" role="status" aria-live="polite">{setupAnnouncement}</div>
            <div className={`setup-copy${setupMessages.length ? ' sr-only' : ''}`}>
              <h1 id="setup-title">What interview are you preparing for?</h1>
              <p>Share the role and interview type. Add a packet if you have one.</p>
            </div>
            {setupMessages.length > 0 && (
              <div
                ref={setupTranscriptRef}
                className="setup-transcript"
                aria-label="Setup conversation"
                onScroll={(event) => {
                  const element = event.currentTarget;
                  setupScrollNearBottomRef.current = isNearBottom(
                    element.scrollTop,
                    element.clientHeight,
                    element.scrollHeight,
                  );
                }}
              >
                {setupMessages.map((message, index) => {
                  const turnSteps = message.role === 'assistant'
                    && message.requestId !== undefined
                    && message.turnIndex !== undefined
                    ? activitySteps.filter((step) => matchesActivityTarget(step.target, {
                        kind: 'setup',
                        requestId: message.requestId!,
                        turnIndex: message.turnIndex!,
                      }))
                    : [];
                  return (
                    <div className={`setup-chat-message setup-chat-message--${message.role}`} key={index}>
                      <strong className={message.role === 'user' ? 'sr-only' : 'setup-chat-author'}>
                        {message.role === 'user' ? 'You' : 'Interview Coach'}
                      </strong>
                      {turnSteps.length > 0 && (
                        <ActivityTrace label="Setup activity" steps={turnSteps} />
                      )}
                      {message.attachments && message.attachments.length > 0 && (
                        <div className="setup-turn-packets">
                          {message.attachments.map((name, attachmentIndex) => (
                            <span className="setup-turn-packet" key={`${name}-${attachmentIndex}`}>
                              <Icon name="document" size={15} />
                              <span>{name}</span>
                            </span>
                          ))}
                        </div>
                      )}
                      {!message.syntheticOnly && <MarkdownText text={message.text} />}
                      {message.planRole && message.planInterviewType && (
                        <div className="setup-plan-tags">
                          <span className="setup-plan-tag">Role: {message.planRole}</span>
                          <span className="setup-plan-tag">Interview type: {message.planInterviewType}</span>
                        </div>
                      )}
                      <SetupSourceSummaryRows sources={message.sources} packets={message.packetSources} />
                      {index === latestSetupPlanIndex && setupResearch && (
                        <div className="setup-research">
                          <p className="setup-chat-wait" role="status">
                            {setupResearchLabel(setupResearch)}
                          </p>
                          <ActivityTrace label="Setup research" steps={setupResearchSteps} />
                          {(setupResearch.readUrls.length > 0 || setupResearch.unreadableUrls.length > 0) && (
                            <div className="setup-sources" aria-label="Sources read">
                              {setupResearch.readUrls.map((url) => (
                                <span className="setup-source" key={`read-${url}`}>Read: {url}</span>
                              ))}
                              {setupResearch.unreadableUrls.map((url) => (
                                <span className="setup-source setup-source--unreadable" key={`unreadable-${url}`}>
                                  Cannot read: {url}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      {inlineSetupActions
                        && index === setupMessages.length - 1
                        && message.role === 'assistant'
                        && (
                          <div className="setup-inline-actions">{renderSetupActions()}</div>
                        )}
                    </div>
                  );
                })}
                {(setupChatPending || setupActivitySteps.length > 0) && (
                  <div className="setup-chat-message setup-chat-message--assistant">
                    <strong className="setup-chat-author">Interview Coach</strong>
                    {setupChatPending && (
                      <p className="setup-chat-wait">Preparing your setup…</p>
                    )}
                    <ActivityTrace label="Setup activity" steps={setupActivitySteps} />
                    {setupPendingPacketSources.length > 0 && (
                      <SetupSourceSummaryRows packets={setupPendingPacketSources} />
                    )}
                  </div>
                )}
                {(setupPending || prepareActivitySteps.length > 0) && (
                  <div className="setup-chat-message setup-chat-message--assistant">
                    <strong className="setup-chat-author">Interview Coach</strong>
                    {setupPending && (
                      <p className="setup-chat-wait">Preparing your interview…</p>
                    )}
                    <ActivityTrace label="Interview preparation" steps={prepareActivitySteps} />
                  </div>
                )}
              </div>
            )}
            <form className="setup-form" onSubmit={submitSetup}>
              {setupMessages.length === 0 && renderSetupActions()}
              {setupMessages.length === 0 && (
                <ActivityTrace label="Interview preparation" steps={prepareActivitySteps} />
              )}
              {setupChatFailed && (
                <button type="button" className="setup-action setup-retry-button" disabled={setupChatPending}
                  onClick={() => void requestSetupReply(setupMessages, packet)}>Retry</button>
              )}
              {isDesktopApp && submittedPackets.length > 0 && (
                <div className="setup-packet-bar" aria-label="Active interview packets">
                  <span className="setup-packet-bar__label">
                    {submittedPackets.length === 1 ? 'Active packet' : 'Active packets'}
                  </span>
                  <div className="setup-packet-bar__items">
                    {submittedPackets.map((attachment, index) => (
                      <div key={attachment.id ?? `${attachment.name}-${index}`} className="packet-chip packet-chip--compact">
                        <Icon name="document" />
                        <span title={attachment.name}>{attachment.name}</span>
                        <button
                          type="button"
                          className="icon-button"
                          onClick={() => removeSetupPacket(attachment)}
                          aria-label={`Remove ${attachment.name}`}
                        >
                          <Icon name="close" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="setup-composer">
                {packetExtracting && (
                  <p className="setup-packet-extracting" role="status">Reading interview packet…</p>
                )}
                {(isDesktopApp ? unsentPackets : packet).map((attachment, index) => (
                  <div key={attachment.id ?? `${attachment.name}-${index}`} className="packet-chip">
                    <Icon name="document" />
                    <span title={attachment.name}>{attachment.name}</span>
                    <button
                      type="button"
                      className="icon-button"
                      onClick={() => removeSetupPacket(attachment, index)}
                      aria-label={`Remove ${attachment.name}`}
                    >
                      <Icon name="close" />
                    </button>
                  </div>
                ))}
                <div className="composer-row">
                  <div className="add-menu-wrap" onKeyDown={handleMenuKeyDown}>
                    <button
                      ref={addButtonRef}
                      className="add-button"
                      type="button"
                      aria-label="Add interview packet"
                      aria-expanded={menuOpen}
                      aria-haspopup="menu"
                      onClick={() => setMenuOpen((open) => !open)}
                    >
                      <Icon name={menuOpen ? 'close' : 'add'} />
                    </button>
                    {menuOpen && (
                      <div className="packet-menu" role="menu">
                        <button type="button" role="menuitem" onClick={choosePacket}>
                          <Icon name="document" />
                          Add interview packet
                        </button>
                      </div>
                    )}
                  </div>
                  <label className="sr-only" htmlFor="setup-draft">Role and interview type</label>
                  <textarea
                    id="setup-draft"
                    ref={setupDraftElementRef}
                    rows={1}
                    value={draft}
                    aria-describedby="setup-history-help"
                    aria-expanded={setupCommandListVisible}
                    aria-controls={setupQuery !== null ? 'setup-command-list' : undefined}
                    aria-activedescendant={setupCommandListVisible && setupCommandItems.length > 0
                      ? `setup-command-option-${activeSetupCommandIndex}`
                      : undefined}
                    onKeyDown={(event) => {
                      if (handleSetupCommandKeyDown(event)) return;
                      if (handleSetupPromptHistoryKeyDown(event)) return;
                      handleComposerKeyDown(
                        event,
                        () => event.currentTarget.form?.requestSubmit(),
                        (value) => {
                          setupPromptHistoryRef.current = freshSetupPromptHistory();
                          draftRef.current = value;
                          setDraft(value);
                          if (setupChoice && value !== setupChoice) setSetupChoice('');
                          setSetupMessage('');
                        },
                        canSendSetup,
                      );
                    }}
                    onChange={(event) => {
                      const nextValue = event.target.value;
                      setupPromptHistoryRef.current = freshSetupPromptHistory();
                      setDraft(nextValue);
                      draftRef.current = nextValue;
                      if (setupChoice && nextValue !== setupChoice) setSetupChoice('');
                      setSetupMessage('');
                    }}
                    placeholder="Role, type, company, job link"
                  />
                  <button
                    className="add-button setup-dictation-button"
                    type="button"
                    aria-label={
                      speechCapturePending
                        ? 'Starting dictation'
                        : setupDictationPending
                        ? 'Cancel dictation'
                        : setupDictationListening
                          ? 'Stop dictation'
                          : 'Start voice dictation'
                    }
                    aria-pressed={setupDictationListening}
                    onClick={toggleSetupDictation}
                    disabled={speechCapturePending}
                  >
                    <Icon name={setupDictationListening ? 'stop' : 'mic'} />
                  </button>
                  <button
                    className="send-button"
                    type="submit"
                    aria-label={isDesktopApp ? 'Send setup message' : 'Start interview'}
                    disabled={!canSendSetup}
                  >
                    <Icon name="arrow" />
                  </button>
                </div>
                <p id="setup-history-help" className="sr-only">
                  At the start of the draft, use Arrow Up and Arrow Down to recall prompts sent
                  in this setup conversation.
                </p>
                {setupCommandListVisible && (
                  <div
                    className="setup-command-list"
                    id="setup-command-list"
                    role="listbox"
                    aria-label="Setup commands"
                  >
                    {setupCommandItems.map((command, index) => (
                      <button
                        className="setup-command-option"
                        id={`setup-command-option-${index}`}
                        key={command.name}
                        type="button"
                        role="option"
                        aria-selected={index === activeSetupCommandIndex}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => runSetupCommand(command)}
                      >
                        <strong>{command.name}</strong>
                        <span>{command.description}</span>
                        <span className="setup-command-action">{command.action}</span>
                      </button>
                    ))}
                  </div>
                )}
                <input
                  ref={fileRef}
                  className="sr-only"
                  type="file"
                  accept=".txt,.md,.markdown,.html,.htm,.pdf,application/pdf,text/plain,text/markdown,text/html"
                  multiple
                  onChange={loadPacket}
                  tabIndex={-1}
                />
              </div>
              <div
                className={`setup-dictation-status${setupDictationListening ? ' setup-dictation-status--listening' : ''}${setupMessage ? ' setup-dictation-status--message' : ''}`}
                role="status"
                aria-live="polite"
              >
                {setupDictationListening && <span className="listening-dot" aria-hidden="true" />}
                <p>{setupMessage || (
                  setupDictationPending
                    ? 'Checking local speech recognition…'
                    : setupDictationListening
                      ? 'Listening. Final speech is added to your draft. You can keep typing.'
                      : setupDictationNote
                )}</p>
              </div>
              {setupDictationListening && desktopCaptureInterim && (
                <p className="capture-interim" role="status" aria-live="polite">
                      <strong>Live transcript · not saved</strong>
                      <span>{desktopCaptureInterim}</span>
                </p>
              )}
              <div className="setup-meta setup-footer">
                <button
                  className="sample-button"
                  type="button"
                  disabled={setupChatPending || setupPending || setupDictationListening || setupDictationPending || speechCapturePending}
                  onClick={() => {
                    setSetupMessage('');
                    void startInterview(
                      'Product manager. Behavioral interview.',
                      'Product manager',
                      'Behavioral interview',
                      [],
                      undefined,
                      true,
                    );
                  }}
                >
                  Try a sample interview
                </button>
              </div>

            </form>

            {pausedSessions.length > 0 && (
              <section className="interview-loops" aria-label="Interview loops">
                <button
                  className="loops-toggle"
                  type="button"
                  aria-expanded={loopsOpen}
                  onClick={() => setLoopsOpen((open) => !open)}
                >
                  <span>Interview loops</span>
                  <span className="loops-count">{pausedSessions.length} paused</span>
                  <Icon name="chevron" />
                </button>
                {loopsOpen && (
                  <div className="loop-list">
                    {pausedSessions.map(({ session: item }) => (
                      <button
                        className="loop-row"
                        key={item.id}
                        type="button"
                        onClick={() => resumeInterview(item)}
                      >
                        <span>
                          <strong>{item.role}</strong>
                          <small>{item.packet.map(({ name }) => name).join(', ') || 'No interview packet'}</small>
                        </span>
                        <span className="loop-progress">
                          Question {nextUnansweredIndex(item) + 1} of {item.questions.length}
                          <Icon name="arrow" />
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}
          </section>
          {researchBrowserStatus && (
            <ResearchBrowserPanel
              status={researchBrowserStatus}
              visible={!settingsOpen}
              onDismiss={() => setResearchBrowserStatus(null)}
            />
          )}
        </main>
      )}

      {screen === 'call' && session && currentQuestion && (
        <main className="call-screen">
          <section className="interview-stage" aria-labelledby="question-title">
            <div className="stage-context">
              <span>{session.role}</span>
              <span>
                {session.sampleMode ? 'Sample · ' : ''}
                {practiceModeLabel(session.mode ?? 'interview')} ·
                Question {session.questions.slice(0, session.currentIndex + 1)
                  .filter((question) => !isFollowUpQuestion(question)).length}
                {!session.dynamicQuestions && ` of ${session.questions.length}`}
                {session.mode === 'case' && ` · ${Math.floor((session.caseRemainingSeconds ?? 300) / 60)}:${String((session.caseRemainingSeconds ?? 300) % 60).padStart(2, '0')}`}
              </span>
            </div>
            <div className="interview-stage-inner">
              <div className={`portrait-wrap ${speakerState ? 'portrait-wrap--speaking' : ''}`}>
                <img src="/interviewer.jpg" alt="Your interviewer" />
              </div>
              <div className="speaker-status">
                <span className="speaker-dot" />
                {interviewerStatusText({
                  speaking: speakerState,
                  failed: turnSubmissionFailed,
                  preparing: assessmentPending || questionGenerationPending,
                })}
              </div>
              <h1
                id="question-title"
                data-length={currentQuestion.text.length <= 95
                  ? 'short'
                  : currentQuestion.text.length <= 190 ? 'medium' : 'long'}
              >
                {currentQuestion.text}
              </h1>
              <button
                className="play-question"
                type="button"
                onClick={() => void playQuestion()}
              >
                <Icon name="play" size={16} />
                Play again
              </button>
              <p className="audio-note" aria-live="polite">{audioNote}</p>
              <audio
                ref={questionAudioRef}
                src={currentQuestion.audio}
                onPlay={() => setSpeakerState(true)}
                onEnded={() => setSpeakerState(false)}
                onPause={() => setSpeakerState(false)}
                onError={() => setSpeakerState(false)}
              />
            </div>
          </section>

          <section className="guide-pane" aria-label="Answer guide and approach">
            <div className="pane-heading">
              <h2>Answer guide</h2>
              <button
                className="guide-toggle"
                type="button"
                aria-expanded={answerGuideVisible}
                onClick={() => setAnswerGuideVisible((visible) => !visible)}
              >
                {answerGuideVisible ? 'Hide guide' : 'Show guide'}
              </button>
            </div>
            {answerGuideVisible && <span>{liveCovered.length} of {currentQuestion.points.length} covered</span>}
            {answerGuideVisible && savedAnswer?.coverageStatus && (
              <p className="coverage-status" role="status">
                {savedAnswer.coverageStatus === 'pending'
                  ? 'Coach is checking coverage…'
                  : savedAnswer.coverageStatus === 'decision'
                    ? 'Decision-1 assessed coverage'
                    : savedAnswer.coverageStatus === 'coach'
                      ? 'Coach assessed coverage'
                      : 'Coach coverage is unavailable'}
              </p>
            )}
            {answerGuideVisible && <ol className="answer-points">
              {currentQuestion.points.map((point) => {
                const covered = liveCovered.includes(point.id);
                return (
                  <li key={point.id} className={covered ? 'covered' : ''}>
                    <span className="point-state">
                      {covered && <Icon name="check" size={14} />}
                    </span>
                    <span>{point.label}</span>
                    <strong>{covered ? 'Covered' : 'Open'}</strong>
                  </li>
                );
              })}
            </ol>}
            <ActivityTrace label="Interview activity" steps={callActivitySteps} />
            <div className={`feedback-cue${feedbackPlaying || feedbackPlaybackPending
              ? ' feedback-cue--speaking'
              : ''}`}
            >
              <div className="coach-identity">
                <span className="coach-avatar">
                  <img src="/coach-avatar.jpg" alt="" />
                  <span className="coach-voice-bars" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                </span>
                <span className="coach-role">
                  <strong>Coach</strong>
                  <span aria-live="polite">
                    {feedbackPlaying ? 'Speaking' : feedbackPlaybackPending ? 'Preparing' : 'Ready'}
                  </span>
                </span>
              </div>
              <div className="feedback-cue-copy">
                <span>{playingLastAnswerFeedback ? 'From your previous answer' : 'For this question'}</span>
                <strong>
                  {playingLastAnswerFeedback
                    ? 'Feedback on your last answer'
                    : runtimeFeedback
                    ? 'Want a suggested approach?'
                    : feedback.pending ? 'Feedback waits until you finish your answer' : 'Hear feedback when you are ready'}
                </strong>
              </div>
              {runtimeFeedback ? (
                <div className="coach-approach">
                  <button
                    type="button"
                    onClick={hearApproach}
                    disabled={approachRequestBlocked}
                    aria-pressed={Boolean(latestApproach && playingCoachKey === latestApproach.key)}
                  >
                    <Icon name={latestApproach && playingCoachKey === latestApproach.key ? 'stop' : 'play'} size={16} />
                    {coachRequestPending && coachRequestKind === 'approach' ? 'Preparing approach…'
                      : latestApproach && playingCoachKey === latestApproach.key ? 'Stop approach' : 'Hear approach'}
                  </button>
                  <button
                    type="button"
                    aria-expanded={approachReadOpen}
                    aria-controls="coach-approach-text"
                    onClick={toggleReadApproach}
                    disabled={!approachReadOpen && !latestApproach && approachRequestBlocked}
                  >
                    <Icon name="document" size={16} />
                    Read approach
                  </button>
                </div>
              ) : (
                <div className="feedback-actions">
                  {feedback.pending ? (
                    <span className="feedback-queued" role="status">Feedback queued</span>
                  ) : (!feedback.answerActive || feedbackPlaying || feedbackPlaybackPending) ? (
                    <button
                      type="button"
                      aria-pressed={feedbackPlaying || feedbackPlaybackPending}
                      disabled={assessmentPending
                        || (feedback.played && !feedbackPlaying && !feedbackPlaybackPending)}
                      onClick={feedbackPlaying || feedbackPlaybackPending ? stopAudio : chooseFeedback}
                    >
                      <Icon name={feedbackPlaying || feedbackPlaybackPending ? 'stop' : 'play'} size={16} />
                      {feedbackPlaying || feedbackPlaybackPending ? 'Stop feedback' : 'Hear feedback'}
                    </button>
                  ) : null}
                </div>
              )}
              {coachAudioNote && (
                <p className="coach-audio-note" role="status">{coachAudioNote}</p>
              )}
            </div>
            {!runtimeFeedback && savedAnswer && feedback.played && (
              <div className="answer-feedback" aria-live="polite">
                <strong>Coach note</strong>
                <MarkdownText text={currentQuestion.feedback} />
              </div>
            )}
            <section className="call-practice-launch" aria-labelledby="call-practice-launch-title">
              <h3 id="call-practice-launch-title">Practice another mode</h3>
              <p>This interview pauses in Interview loops with its draft and answers.</p>
              <PracticeModeLaunch
                session={session}
                className="call-practice-launch-actions"
                buttonClassName="secondary-button"
                disabled={assessmentPending || pausePending || setupPending}
                showDrillHint
                onLaunch={(launch) => void startPracticeCopy(session, launch)}
              />
            </section>
            <InterviewExportActions session={session} />
          </section>

          <aside className="answer-pane" aria-label="Your response and Coach">
            <div
              className="answer-content"
              ref={answerContentRef}
              onScroll={(event) => {
                const element = event.currentTarget;
                answerScrollNearBottomRef.current = isNearBottom(
                  element.scrollTop,
                  element.clientHeight,
                  element.scrollHeight,
                );
              }}
            >
              {coachEvaluation?.interviewId === session.id && (
                <div className="coach-evaluation" aria-label="Coach evaluation">
                  <div className="coach-evaluation-heading">
                    <div>
                      <span>From your previous answer</span>
                      <h3>Coach feedback</h3>
                    </div>
                    <span role="status">
                      {coachFeedbackBadgeLabel(coachEvaluation.status, evaluatedFeedback)}
                    </span>
                  </div>
                  <p className="coach-evaluation-status">
                    {coachEvaluationMessage(coachEvaluation.status, evaluatedFeedback)}
                  </p>
                  {evaluatedFeedback?.status === 'ready' && (
                    <>
                      <dl className="coach-feedback">
                        {evaluatedFeedback.lines.map(({ label, text }) => (
                          <div key={label}>
                            <dt>{label}</dt>
                            <dd>{text}</dd>
                          </div>
                        ))}
                      </dl>
                      {evaluatedGrades.length > 0 && (
                        <section className="coach-rubric-grades" aria-label="Rubric grading">
                          <h4>Rubric grading</h4>
                          <ul>
                            {evaluatedGrades.map((entry) => (
                              <li key={entry.anchorId}>
                                <span>{entry.anchorLabel}</span>
                                <strong>{rubricGradeLabel(entry)}</strong>
                                {entry.reason && <p>{entry.reason}</p>}
                              </li>
                            ))}
                          </ul>
                        </section>
                      )}
                      {evaluatedFeedback.answerStructure.length > 0 && (
                        <section className="coach-answer-structure" aria-label="Answer structure">
                          <h4>Answer structure</h4>
                          <ol>
                            {evaluatedFeedback.answerStructure.map(({ anchorId, text }) => (
                              <li key={anchorId}>
                                {evaluatedAnchorLabels.has(anchorId) && (
                                  <span>{evaluatedAnchorLabels.get(anchorId)}</span>
                                )}
                                <p>{text}</p>
                              </li>
                            ))}
                          </ol>
                        </section>
                      )}
                      {evaluatedFeedback.missedOpportunities.length > 0 && (
                        <section className="coach-missed-opportunities">
                          <h4>Missed opportunities</h4>
                          <ul>
                            {evaluatedFeedback.missedOpportunities.map(({ anchorId, text, source }) => (
                              <li key={anchorId}>
                                {text}
                                {source && <cite>Source: {source}</cite>}
                              </li>
                            ))}
                          </ul>
                        </section>
                      )}
                      {evaluatedFeedback.rewrite && (
                        <section className="coach-answer-rewrite" aria-label="30–60-second model rewrite">
                          <h4>30–60-second model rewrite</h4>
                          <p>{evaluatedFeedback.rewrite.text}</p>
                          <p className="coach-answer-rewrite-note">
                            Built from your answer. Fill each [add …] with your own detail.
                          </p>
                          <details>
                            <summary>From your answer</summary>
                            {evaluatedFeedback.rewrite.evidenceSpans.map(({ start, quote }) => (
                              <blockquote key={`${start}:${quote}`}>{quote}</blockquote>
                            ))}
                          </details>
                        </section>
                      )}
                      {evaluatedFeedback.speech && (
                        <button
                          className="secondary-button coach-feedback-play"
                          type="button"
                          aria-pressed={playingCoachKey === evaluatedFeedbackKey}
                          onClick={toggleEvaluatedFeedback}
                        >
                          <Icon name={playingCoachKey === evaluatedFeedbackKey ? 'stop' : 'play'} size={16} />
                          {playingCoachKey === evaluatedFeedbackKey ? 'Stop feedback' : 'Hear feedback'}
                        </button>
                      )}
                    </>
                  )}
                  {isDesktopApp && evaluatedFeedbackSettled && (
                    <div className="coach-feedback-actions">
                      {canRetryEvaluatedAnswer && (
                        <button
                          className="secondary-button"
                          type="button"
                          onClick={tryAnswerAgain}
                          disabled={assessmentPending || pausePending
                            || session.retryQuestionId === coachEvaluation.questionId}
                        >
                          Try again
                        </button>
                      )}
                      {evaluatedQuestionIsFinal && (
                        <button
                          className="secondary-button"
                          type="button"
                          onClick={() => showReview(session)}
                          disabled={assessmentPending || pausePending}
                        >
                          View review
                        </button>
                      )}
                    </div>
                  )}
                  <ActivityTrace label="Coach evaluation activity" steps={coachEvaluationSteps} />
                </div>
              )}
              {assessmentError && (
                <div className="assessment-error" role="status">
                  <p>{assessmentError}</p>
                  {turnSubmissionFailed && savedAnswer && (
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => void retryDesktopAnswer()}
                      disabled={assessmentPending || pausePending}
                    >
                      Retry interviewer
                    </button>
                  )}
                </div>
              )}
              {savedAnswer && session.dynamicQuestions && questionGenerationPending && (
                <div className="question-generation question-generation--pending" role="status">
                  <p>Preparing the next question…</p>
                </div>
              )}
              {session.dynamicQuestions && questionGenerationError && !questionGenerationPending
                && !assessmentPending && !turnSubmissionFailed && (
                <div className="question-generation" role="alert">
                  <p>
                    The next question is unavailable.
                    {savedAnswer ? ' Your answer is saved.' : ' Retry to continue or end practice.'}
                  </p>
                  <div className="question-generation-actions">
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => void retryQuestionGeneration()}
                      disabled={pausePending}
                    >
                      Retry
                    </button>
                    <button className="secondary-button" type="button" onClick={endInterview} disabled={pausePending}>
                      End practice
                    </button>
                  </div>
                </div>
              )}
              <section className="coach-thread" aria-label="Coach conversation for this question">
                <div className="coach-thread-heading">
                  <h2>Coach conversation</h2>
                  <span>{coachRequestPending && coachRequestKind === 'message' ? 'Replying' : 'Private to this question'}</span>
                </div>
                <p className="coach-pane-copy">
                  Ask Coach about this question or the guide. Your answer draft stays unchanged.
                </p>
                {runtimeFeedback && (
                  <div
                    id="coach-approach-text"
                    className="coach-approach-text"
                    role="region"
                    aria-label="Suggested approach"
                    tabIndex={-1}
                    ref={approachReadRegionRef}
                    hidden={!approachReadOpen}
                  >
                    {latestApproach ? (
                      <>
                        <p className="sr-only" role="status">Suggested approach is ready.</p>
                        <MarkdownText text={latestApproach.text} />
                      </>
                    ) : coachRequestPending && coachRequestKind !== 'message' ? (
                      <p role="status">Preparing approach…</p>
                    ) : (
                      <p role="status">
                        {(coachRequestKind !== 'message' && coachRequestError)
                          || 'Coach has not suggested an approach yet.'}
                      </p>
                    )}
                  </div>
                )}
                {coachRequestPending && coachRequestKind === 'message' && (
                  <div className="coach-request-status" role="status">
                    <span className="activity-trace__spinner" aria-hidden="true" />
                    <span>Thinking…</span>
                  </div>
                )}
                {coachRequestError && coachRequestKind === 'message' && (
                  <p className="assessment-error" role="alert">{coachRequestError}</p>
                )}
                {coachThread.length === 0 && !approachReadOpen
                  && !(coachRequestPending && coachRequestKind === 'message') && (
                  <p className="coach-thread-empty">Your conversation with Coach will appear here.</p>
                )}
                {coachThread.map((turn, index) => (
                  <article
                    className={`coach-thread-turn coach-thread-turn--${turn.role}${turn.role === 'coach' ? ' coach-reply' : ''}`}
                    key={`${currentQuestion.id}-${index}`}
                  >
                    <strong>{turn.role === 'user' ? 'You' : 'Coach'}</strong>
                    <div className="coach-thread-message">
                      <MarkdownText text={turn.text} />
                      {turn.role === 'coach' && turn.key && turn.key === latestCoachKey && (
                        <button
                          className="secondary-button"
                          type="button"
                          onClick={() => void hearCoachReply(turn)}
                          aria-pressed={playingCoachKey === turn.key}
                        >
                          <Icon name={playingCoachKey === turn.key ? 'stop' : 'play'} size={16} />
                          {playingCoachKey === turn.key ? 'Stop reply' : 'Hear reply'}
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </section>
            </div>
            <div className="answer-compose-wrap">
              <div className="composer-recipient-row">
                <button
                  className={`recipient-toggle recipient-toggle--${composerDestination}`}
                  type="button"
                  aria-label={`Current recipient: ${composerDestination === 'coach' ? 'Coach' : 'Interviewer'}. Switch recipient to ${composerDestination === 'coach' ? 'Interviewer' : 'Coach'}.`}
                  onClick={() => void selectRecipient(
                    composerDestinationIntentRef.current === 'coach' ? 'interviewer' : 'coach',
                  )}
                  disabled={assessmentPending || coachRequestPending || speechCapturePending}
                >
                  To: {composerDestination === 'coach' ? 'Coach' : 'Interviewer'}
                  <Icon name="chevron" size={14} />
                </button>
                <span className="sr-only" role="status" aria-live="polite">{composerAnnouncement}</span>
              </div>
              <div className="mic-status">
                <span className={listening ? 'listening-dot' : ''} />
                <p id="microphone-status-note" role="status" aria-live="polite">
                  {microphoneBlockReason ?? micNote}
                </p>
              </div>
              {listening && desktopCaptureInterim && (
                <p className="capture-interim capture-interim--call" role="status" aria-live="polite">
                  <strong>Live transcript · not saved</strong>
                  <span>{desktopCaptureInterim}</span>
                </p>
              )}
              <div className={`answer-composer${composerDestination === 'coach' ? ' coach-composer' : ''}`}>
                <label className="sr-only" htmlFor="answer-draft">
                  {composerDestination === 'coach' ? 'Message to Coach' : 'Type your answer'}
                </label>
                <textarea
                  id="answer-draft"
                  ref={answerRef}
                  value={composerDestination === 'coach' ? coachDraft : answerDraft}
                  onKeyDown={(event) => handleComposerKeyDown(
                    event,
                    () => composerDestination === 'coach'
                      ? void sendCoachMessage()
                      : !savedAnswer || retryingAnswer ? void finishCurrentAnswer() : undefined,
                    (value) => {
                      if (composerDestination === 'coach') {
                        coachDraftRef.current = value;
                        setCoachDraft(value);
                        setCoachRequestError('');
                      } else {
                        answerDraftRef.current = value;
                        setAnswerDraft(value);
                        setMicRetrySuggested(false);
                        setSession((current) => current ? { ...current, draft: value } : current);
                      }
                    },
                    composerDestination === 'coach'
                      ? !pausePending && !coachRequestPending && Boolean(coachDraft.trim())
                        && !speechCapturePending
                        && !(listening && !desktopCaptureRef.current)
                      : !pausePending && (!savedAnswer || retryingAnswer)
                        && Boolean(answerDraft.trim() || desktopCaptureRef.current)
                        && !speechCapturePending
                        && !assessmentPending
                        && !questionGenerationPending
                        && !(listening && !desktopCaptureRef.current),
                  )}
                  onChange={(event) => {
                    if (composerDestination === 'coach') {
                      coachDraftRef.current = event.target.value;
                      setCoachDraft(event.target.value);
                      setCoachRequestError('');
                    } else {
                      answerDraftRef.current = event.target.value;
                      setAnswerDraft(event.target.value);
                      setMicRetrySuggested(false);
                      setSession((current) => current ? { ...current, draft: event.target.value } : current);
                    }
                  }}
                  placeholder={composerDestination === 'coach'
                    ? 'Ask Coach about this question'
                    : 'Type your answer'}
                  rows={4}
                  disabled={assessmentPending
                    || (composerDestination === 'interviewer' && Boolean(savedAnswer) && !retryingAnswer)
                    || (composerDestination === 'coach' && coachRequestPending)}
                />
                <div className="composer-actions">
                  {!caseSubmissionAllowed && (
                    <p className="timer-expired" role="status">
                      Case time is complete. Your draft is preserved.
                    </p>
                  )}
                  <button
                    className="mic-link"
                    type="button"
                    aria-describedby="microphone-status-note"
                    title={microphoneBlockReason ?? undefined}
                    onClick={listening
                      ? () => desktopCaptureRef.current
                        ? void finishDesktopCapture()
                        : stopRecognition(false, 'Microphone stopped. You can keep editing.')
                      : startRecognition}
                    disabled={pausePending || Boolean(microphoneBlockReason)}
                  >
                    <Icon name="mic" />
                    {listening ? 'Stop microphone' : micRetrySuggested
                      ? 'Try microphone again'
                      : 'Use microphone'}
                  </button>
                  {composerDestination === 'interviewer' && !savedAnswer && (
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => void skipCurrentQuestion()}
                      disabled={pausePending || !canSkipQuestion({
                        hasSavedAnswer: Boolean(savedAnswer),
                        assessmentPending,
                        questionGenerationPending,
                        coachRequestPending,
                        speechCapturePending,
                      })}
                    >
                      Skip question
                    </button>
                  )}
                  <button
                    className="primary-button"
                    type="button"
                    onClick={() => composerDestination === 'coach'
                      ? void sendCoachMessage()
                      : savedAnswer && !retryingAnswer ? undefined : void finishCurrentAnswer()}
                    disabled={pausePending || (composerDestination === 'coach'
                      ? coachRequestPending || !coachDraft.trim() || speechCapturePending
                        || (listening && !desktopCaptureRef.current)
                      : savedAnswer && !retryingAnswer
                        ? true
                        : !answerDraft.trim() && !desktopCaptureRef.current
                          || speechCapturePending
                          || assessmentPending
                          || questionGenerationPending
                          || !caseSubmissionAllowed
                          || (listening && !desktopCaptureRef.current))}
                  >
                    {composerDestination === 'coach'
                      ? coachRequestPending ? 'Sending…' : 'Ask coach'
                      : savedAnswer && !retryingAnswer
                        ? questionGenerationPending ? 'Preparing next…' : 'Answer saved'
                        : assessmentPending
                          ? 'Checking answer…'
                          : listening && !desktopCaptureRef.current
                            ? 'Listening…'
                            : spokenTurn && listening ? 'Finish answer' : 'Submit answer'}
                  </button>
                </div>
              </div>
            </div>
            <audio
              ref={feedbackAudioRef}
              src={currentQuestion.feedbackAudio}
              onPlay={() => setFeedbackPlaying(true)}
              onEnded={() => setFeedbackPlaying(false)}
              onError={() => setFeedbackPlaying(false)}
            />
          </aside>
        </main>
      )}

      {screen === 'review' && session && (
        <main className="review-screen">
          <section className="review-header">
            <h1>Interview review</h1>
            <p>Local sample session · {session.role} · {session.interviewType}</p>
            <InterviewExportActions session={session} className="review-export" />
          </section>
          <ActivityTrace label="Review activity" steps={reviewActivitySteps} />

          <ReviewCoach
            interviewId={session.id}
            review={desktopReview}
            pending={desktopReviewPending}
            error={desktopReviewError}
            scorecard={buildHiringCommitteeScorecard(session)}
            onDrill={startAnchorDrill}
          />

          <section className={`review-summary${reviewAnswerCount === 0 ? ' review-summary--empty' : ''}`}>
            {reviewAnswerCount > 0 ? (
              <>
                <div className="coverage-total">
                  <strong>
                    {session.questions.reduce(
                      (total, question) => total + (session.answers[question.id]?.covered.length ?? 0),
                      0,
                    )}{' '}
                    of{' '}
                    {session.questions.reduce(
                      (total, question) =>
                        total + (session.answers[question.id] ? question.points.length : 0),
                      0,
                    )}
                  </strong>
                  <span>answer points covered</span>
                </div>
                <div>
                  <strong>{reviewAnswerCount} questions answered</strong>
                  <span>
                    {session.questions.length - reviewAnswerCount} not practiced
                  </span>
                </div>
              </>
            ) : (
              <div>
                <strong>No questions were answered</strong>
                <span>The question list is ready for another practice run.</span>
              </div>
            )}
          </section>

          <section className="question-review" aria-labelledby="question-review-title">
            <h2 id="question-review-title">Question review</h2>
            <div className="review-list">
              {session.questions.map((question) => {
                const result = session.answers[question.id];
                const missed = question.points.filter((point) => !result?.covered.includes(point.id));
                return (
                  <article className="review-row" key={question.id}>
                    <div>
                      <h3>{question.text}</h3>
                      {result ? (
                        <>
                          <span className="review-coverage">
                            {result.covered.length} of {question.points.length} covered
                          </span>
                          {missed.map((point) => (
                            <p key={point.id}>
                              <strong>Missed: {point.label}.</strong> {point.tip}
                            </p>
                          ))}
                          {missed.length === 0 && <p>All answer points were covered.</p>}
                        </>
                      ) : (
                        <p>Not practiced · The interview ended before this question.</p>
                      )}
                    </div>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => restartInterview(question)}
                    >
                      Practice question
                    </button>
                  </article>
                );
              })}
            </div>
          </section>

          <div className="review-actions">
            <div>
              <button className="primary-button" type="button" onClick={() => restartInterview()}>
                Start new interview
              </button>
              <small>Keep the role and packet.</small>
            </div>
            <div>
              <button className="secondary-button" type="button" onClick={startNewRole}>
                Start new role
              </button>
              <small>Start with a blank setup.</small>
            </div>
          </div>
        </main>
      )}
      </div>
      {settingsOpen && (
        <SettingsPanel
          closeRef={settingsCloseRef}
          onClose={closeSettings}
          settings={preferredSettings}
          voices={voices}
          desktopApp={isDesktopApp}
          speechStatus={speechStatus}
          speechCaptureStatus={speechCaptureStatus}
          localModelStatus={localModelStatus}
          localModelTestMessage={localModelTestMessage}
          localModelTestRunning={localModelTestRunning}
          localModelTestTranscript={localModelTestTranscript}
          localModelTestInterimTranscript={desktopCaptureInterim}
          microphoneDevices={microphoneDevices}
          microphoneDeviceId={microphoneDeviceId}
          microphoneDeviceMissing={microphoneMissing}
          onMicrophoneDeviceChange={setMicrophoneDeviceId}
          providerSettings={providerSettings}
          connectionKeyStatuses={connectionKeyStatuses}
          onSaveConnectionKey={saveConnectionKey}
          onRemoveConnectionKey={removeConnectionKey}
          connectionTests={connectionTests}
          speechPreviewMessage={speechPreviewMessage}
          onSettingsChange={changePreferredSettings}
          onProviderSettingsChange={changeProviderSettings}
          endpointConsent={endpointConsent}
          onEndpointConsentChange={changeEndpointConsent}
          onUseLocalChatModel={useLocalChatModel}
          onUseLocalDecisionModel={useLocalDecisionModel}
          localConnectionReady={modelConnection.provider === 'local' && foundryConfigured}
          localRestoreError={modelConnection.provider === 'local' && providerSettings.localManaged ? localRestoreError : ''}
          onPreview={playVoicePreview}
          onDownloadModel={downloadLocalModel}
          onCancelModelDownload={cancelLocalModelDownload}
          onRetryModel={retryLocalModel}
          onTestLocalModel={() => void testLocalModel()}
          onTestResponses={testResponses}
          onTestDecision={testDecision}
          onTestSpeech={testSpeech}
          micTestStatus={micTestStatus}
          micTestRunning={micTestRunning}
          onMicTest={() => void startMicTest()}
          attempts={savedAttempts}
          attemptsLoading={attemptsLoading}
          attemptsError={attemptsError}
          onRefresh={() => setAttemptsRefreshToken((value) => value + 1)}
          onResume={resumeSavedAttempt}
          onStartFresh={startFreshSavedAttempt}
          onPracticeMode={(attempt, launch) => void startPracticeCopy(attempt, launch)}
          onDelete={(attempt) => void deleteSavedAttempt(attempt)}
        />
      )}
    </div>
  );
}

export default App;
