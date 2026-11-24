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
import { finishAnswer, freshFeedback, requestFeedback, type FeedbackState } from './feedback';
import {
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
import {
  MAI_VOICE_URI,
  pinVoiceSettings,
  resolveLocalVoice,
  VOICE_PREVIEW_TEXT,
  voiceURIForRole,
  type LocalVoice,
  type VoiceRole,
} from './voice-settings';
import {
  appendDictationText,
  createLocalDictationController,
  recognitionConstructor,
  takeFinalDictationText,
  type DictationController,
  type LocalRecognition,
} from './dictation';
import { BrandMark, Icon } from './ui';
import {
  ActivityTrace,
  matchesActivityTarget,
  mergeActivitySteps,
  recordLocalActivity,
} from './activity-trace';
import { WindowControls } from './WindowControls';
import { isFoundryReady } from './provider-readiness';
import { composerEnterAction, insertComposerNewline } from './composer-keyboard';
import {
  activityTraceRevision,
  callPaneAttributes,
  isNearBottom,
  paneModeAfterKey,
  selectCallActivitySteps,
  type ActivePrefetchIdentity,
  type ActiveTurnIdentity,
  type PaneMode,
} from './call-activity';
import { MarkdownText, stripMarkdownForSpeech } from './markdown';
import {
  microphoneChoices,
  selectedMicrophoneMissing,
  type MicrophoneChoice,
} from './microphones';
import {
  MAX_PACKET_FILE_BYTES,
  type PrepareReply,
  type PrepareRequest,
  type ProviderSettings,
  type ConnectionErrorCode,
  type ConnectionKeyResult,
  type ConnectionService,
  type FoundryLocalModelStatusReply,
  type ReviewReply,
  type SpeechSettings,
  type SpeechCaptureStatusReply,
  type SpeechStatusReply,
} from '../desktop/contracts';
import type { ActivityStep, ActivityTarget } from '../desktop/activity';
import type {
  SetupExcerpt,
  SetupMessage as ProviderSetupMessage,
  SetupReply,
  SetupSourceSummary,
} from '../desktop/setup-chat';
import {
  applyCoachCoverage,
  applyCoverageReply,
  isFollowUpQuestion,
  practiceQuestionFromApp,
  practiceQuestionToApp,
  probeQuestion,
  submittedTurn,
} from './interview-agent';
import { contiguousAnsweredCount, nextReadyQuestion, shouldPrefetchBase } from './question-buffer';
import {
  createDesktopCaptureLifecycle,
  isCompletedEmptyCapture,
  startPcmAudioWorklet,
} from './speech-capture';

type Screen = 'setup' | 'call' | 'review';
type ComposerDestination = 'interviewer' | 'coach';
type ConnectionKeyStatuses = Record<
  ConnectionService,
  { endpoint: string; configured: boolean; error?: ConnectionErrorCode }
>;
type SetupTurn = ProviderSetupMessage & {
  requestId?: string;
  turnIndex?: number;
  sources?: SetupSourceSummary;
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

export const appendPackets = (packets: Packet[], additions: Packet[]) => [...packets, ...additions];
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
    (question, index) => index >= item.currentIndex && !item.answers[question.id],
  );
  return nextIndex < 0 ? item.currentIndex : nextIndex;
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

function buildPacketExcerpts(packets: readonly Packet[], maxTotalChars: number): SetupExcerpt[] {
  const excerpts: SetupExcerpt[] = [];
  let remaining = maxTotalChars;
  for (let index = 0; index < packets.length && excerpts.length < 10 && remaining > 0; index += 1) {
    const item = packets[index];
    const clean = item.text.trim();
    if (!clean) continue;
    const baseId = `packet-${index + 1}`;
    let offset = 0;
    let part = 1;
    while (offset < clean.length && excerpts.length < 10 && remaining > 0) {
      const sliceLength = Math.min(12_000, remaining, clean.length - offset);
      const slice = clean.slice(offset, offset + sliceLength).trim();
      if (slice) {
        excerpts.push({
          id: part === 1 ? baseId : `${baseId}-part-${part}`,
          name: item.name.slice(0, 200),
          text: slice,
        });
        remaining -= slice.length;
        part += 1;
      }
      offset += sliceLength;
    }
  }
  return excerpts;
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
  const [packet, setPacket] = useState<Packet[]>([]);
  const [setupMessage, setSetupMessage] = useState('');
  const [setupPending, setSetupPending] = useState(false);
  const [setupMessages, setSetupMessages] = useState<SetupTurn[]>([]);
  const [setupReply, setSetupReply] = useState<SetupReply | null>(null);
  const [setupChatPending, setSetupChatPending] = useState(false);
  const [setupChatFailed, setSetupChatFailed] = useState(false);
  const [setupChoice, setSetupChoice] = useState('');
  const [sentPacketIds, setSentPacketIds] = useState<string[]>([]);
  const [packetExtractingCount, setPacketExtractingCount] = useState(0);
  const [setupAnnouncement, setSetupAnnouncement] = useState('');
  const [prepareInterviewId, setPrepareInterviewId] = useState<string | null>(null);
  const [setupActivityTarget, setSetupActivityTarget] = useState<
    Extract<ActivityTarget, { kind: 'setup' }> | null
  >(null);
  const [activitySteps, setActivitySteps] = useState<ActivityStep[]>([]);
  const setupChatGeneration = useRef(0);
  const setupConversationIdRef = useRef<string>(crypto.randomUUID());
  const setupChatPendingRef = useRef(false);
  const setupTranscriptRef = useRef<HTMLDivElement>(null);
  const setupScrollNearBottomRef = useRef(true);
  const setupPendingWasRef = useRef(false);
  const paneSelectionSequenceRef = useRef(0);
  const setupDraftElementRef = useRef<HTMLTextAreaElement>(null);
  const [setupDictationNote, setSetupDictationNote] = useState('Type anytime or start local dictation.');
  const [setupDictationListening, setSetupDictationListening] = useState(false);
  const [setupDictationPending, setSetupDictationPending] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [session, setSession] = useState<InterviewSession | null>(null);
  const [pausedSessions, setPausedSessions] = useState<InterviewSession[]>([]);
  const [loopsOpen, setLoopsOpen] = useState(loadLoopsOpen);
  const [preferredSettings, setPreferredSettings] = useState(loadSettings);
  const [providerSettings, setProviderSettings] = useState(loadProviderSettings);
  const [providerSettingsHydrated, setProviderSettingsHydrated] = useState(!isDesktopApp);
  const [foundryKeyStatusHydrated, setFoundryKeyStatusHydrated] = useState(!isDesktopApp);
  const [connectionKeyStatuses, setConnectionKeyStatuses] = useState<ConnectionKeyStatuses>({
    foundry: { endpoint: '', configured: false },
    decision: { endpoint: '', configured: false },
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
  const [coachReply, setCoachReply] = useState('');
  const [coachRequestPending, setCoachRequestPending] = useState(false);
  const [coachRequestError, setCoachRequestError] = useState('');
  const [coachActivityRequestId, setCoachActivityRequestId] = useState<string | null>(null);
  const draftRef = useRef('');
  const answerDraftRef = useRef('');
  const coachDraftRef = useRef('');
  const [assessmentPending, setAssessmentPending] = useState(false);
  const [activeTurn, setActiveTurn] = useState<ActiveTurnIdentity | null>(null);
  const [activePrefetch, setActivePrefetch] = useState<ActivePrefetchIdentity | null>(null);
  const [assessmentError, setAssessmentError] = useState('');
  const [turnSubmissionFailed, setTurnSubmissionFailed] = useState(false);
  const [questionGenerationPending, setQuestionGenerationPending] = useState(false);
  const [questionGenerationError, setQuestionGenerationError] = useState(false);
  const [desktopReview, setDesktopReview] = useState<{
    interviewId: string;
    keep: string[];
    change: string[];
    exercise: string[];
  } | null>(null);
  const [desktopReviewPending, setDesktopReviewPending] = useState(false);
  const [desktopReviewError, setDesktopReviewError] = useState('');
  const [feedback, setFeedback] = useState<FeedbackState>(freshFeedback);
  const [feedbackPlaying, setFeedbackPlaying] = useState(false);
  const [feedbackPlaybackPending, setFeedbackPlaybackPending] = useState(false);
  const [spokenTurn, setSpokenTurn] = useState(false);
  const [speakerState, setSpeakerState] = useState(false);
  const [audioNote, setAudioNote] = useState('');
  const [micNote, setMicNote] = useState('Type your answer, or use a local microphone when it is available.');
  const [micRetrySuggested, setMicRetrySuggested] = useState(false);
  const [listening, setListening] = useState(false);
  const [micAvailable, setMicAvailable] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const answerRef = useRef<HTMLTextAreaElement>(null);
  const coachMessageRef = useRef<HTMLTextAreaElement>(null);
  const interviewTabRef = useRef<HTMLButtonElement>(null);
  const coachTabRef = useRef<HTMLButtonElement>(null);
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
  const localModelTestTranscriptRef = useRef('');
  const localModelTestGenerationRef = useRef(0);
  const localModelTestTimeoutRef = useRef<number | null>(null);
  const micTestGenerationRef = useRef(0);
  const micTestTimeoutRef = useRef<number | null>(null);
  const attemptsRequestRef = useRef(0);
  const assessmentPendingRef = useRef(false);
  const pendingTurnRef = useRef<{
    questionId: string;
    promise: Promise<{ accepted: boolean; hasFollowUp: boolean }>;
  } | null>(null);
  const setupPendingRef = useRef(false);
  const currentQuestionKeyRef = useRef('');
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
  const coachRequestGenerationRef = useRef(0);
  sessionRef.current = session;
  screenRef.current = screen;
  composerDestinationRef.current = composerDestination;

  const mergeActivities = (steps: readonly ActivityStep[] | undefined) => {
    if (steps?.length) {
      setActivitySteps((current) => mergeActivitySteps(current, steps));
    }
  };

  useEffect(() => {
    const agent = window.interviewCoach?.agent;
    if (!agent) return;
    return agent.onActivity((step) => {
      setActivitySteps((current) => mergeActivitySteps(current, [step]));
    });
  }, []);

  if (!setupDictationRef.current) {
    setupDictationRef.current = createLocalDictationController({
      getConstructor: recognitionConstructor,
      onFinalText: (text) => {
        const next = appendDictationText(draftRef.current, text);
        draftRef.current = next;
        setDraft(next);
        setSetupMessage('');
      },
      onStatus: setSetupDictationNote,
      onListeningChange: setSetupDictationListening,
      onPendingChange: setSetupDictationPending,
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
  const paneAttributes = callPaneAttributes(isDesktopApp);
  const setupActivitySteps = setupActivityTarget === null
    ? []
    : activitySteps.filter((step) => matchesActivityTarget(
      step.target,
      setupActivityTarget,
    ));
  const prepareActivitySteps = prepareInterviewId === null
    ? []
    : activitySteps.filter((step) => matchesActivityTarget(
      step.target,
      { kind: 'prepare', interviewId: prepareInterviewId },
    ));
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
  const coachActivitySteps = session && coachActivityRequestId
    ? activitySteps.filter((step) => matchesActivityTarget(
      step.target,
      { kind: 'askCoach', interviewId: session.id, requestId: coachActivityRequestId },
    ))
    : [];
  const reviewActivitySteps = session
    ? activitySteps.filter((step) => matchesActivityTarget(
      step.target,
      { kind: 'review', interviewId: session.id },
    ))
    : [];
  const liveCovered = currentQuestion
    ? savedAnswer?.covered ?? (isDesktopApp ? [] : scoreAnswer(answerDraft, currentQuestion))
    : [];
  const foundryConfigured = isFoundryReady(
    providerSettings,
    connectionKeyStatuses.foundry,
  );
  const showFoundrySetupCue = isDesktopApp
    && screen === 'setup'
    && providerSettingsHydrated
    && foundryKeyStatusHydrated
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
      speech: providerSettings.speechEndpoint,
    };
    const foundryEndpoint = endpoints.foundry;
    if (!foundryEndpoint.trim()) setFoundryKeyStatusHydrated(true);
    else setFoundryKeyStatusHydrated(false);
    for (const service of ['foundry', 'decision', 'speech'] as const) {
      const endpoint = endpoints[service];
      if (!endpoint.trim()) {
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
    providerSettings.responsesEndpoint,
    providerSettings.speechEndpoint,
    providerSettingsHydrated,
  ]);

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
  ): Promise<PrepareReply> => {
    if (!window.interviewCoach) throw new Error('Desktop bridge is unavailable.');
    const urls = urlsFromText(brief);
    const packetExcerpts = buildPacketExcerpts(
      selectedPacket,
      urls.length > 0 ? 16_000 : 24_000,
    );
    return window.interviewCoach.interview.prepare({
      interviewId,
      publicContext: { company: companyFromText(brief, role, urls), role },
      interviewType,
      brief,
      questionCount,
      publicLinks: urls.map((url) => ({ url })),
      providerSettings: sample
        ? {
            ...connectionSnapshot,
            responsesEndpoint: '',
            responsesDeployment: '',
          }
        : connectionSnapshot,
      privateExcerpts: packetExcerpts.map((item) => ({
        id: item.id,
        label: item.name,
        locator: item.name,
        text: item.text,
      })),
      ...(restore ? { restore } : {}),
      ...(sample ? { sample: true } : {}),
    });
  };

  const startDesktopCapture = async (purpose: 'setup' | 'answer' | 'coach' | 'test') => {
    if (!window.interviewCoach || desktopCaptureRef.current) return;
    let capture: ReturnType<typeof createDesktopCaptureLifecycle>;
    capture = createDesktopCaptureLifecycle({
      openCapture: () => window.interviewCoach!.speech.openCapture(),
      startAudio: (sendFrame) => startPcmAudioWorklet(sendFrame, microphoneDeviceId),
      onFinalText: (text) => {
        if (desktopCaptureRef.current !== capture) return;
        if (purpose === 'test') {
          const next = appendDictationText(localModelTestTranscriptRef.current, text);
          localModelTestTranscriptRef.current = next;
          setLocalModelTestTranscript(next);
          return;
        }
        if (purpose === 'setup') {
          const next = appendDictationText(draftRef.current, text);
          draftRef.current = next;
          setDraft(next);
          setSetupMessage('');
        } else if (purpose === 'coach') {
          const next = appendDictationText(coachDraftRef.current, text);
          coachDraftRef.current = next;
          setCoachDraft(next);
        } else {
          const next = appendDictationText(answerDraftRef.current, text);
          answerDraftRef.current = next;
          setAnswerDraft(next);
          setMicRetrySuggested(false);
          setSession((current) => current ? {
            ...current,
            draft: next,
          } : current);
        }
      },
      onError: (message) => {
        if (desktopCaptureRef.current !== capture) return;
        if (purpose === 'test') {
          desktopCaptureRef.current = null;
          desktopCapturePurposeRef.current = null;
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
        } else {
          setMicNote(message);
          setListening(false);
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
      if (desktopCaptureRef.current !== capture || !capture.isActive()) return;
      if (purpose === 'setup') {
        setSetupDictationListening(true);
        setSetupDictationNote('Listening on this PC. Final text is added to your draft.');
      } else if (purpose === 'test') {
        setLocalModelTestRunning(true);
        setLocalModelTestMessage('Listening. Say a few words, then select Stop test.');
      } else if (purpose === 'coach') {
        setListening(true);
        setMicNote('Listening on this PC. Select Send to coach when you are done.');
      } else {
        setListening(true);
        setSpokenTurn(true);
        setMicNote('Listening on this PC. Finish answer when you are done.');
      }
    } catch {
      // The helper reports a safe message; typed input remains available.
      if (desktopCaptureRef.current === capture) {
        desktopCaptureRef.current = null;
        desktopCapturePurposeRef.current = null;
        if (purpose === 'test') setLocalModelTestRunning(false);
      }
    } finally {
      if (desktopCaptureStartRef.current === starting) desktopCaptureStartRef.current = null;
      if (desktopCaptureRef.current === capture) {
        setSpeechCapturePending(false);
        if (purpose === 'setup') setSetupDictationPending(false);
        if (purpose === 'test' && !capture.isActive()) setLocalModelTestRunning(false);
      }
    }
  };

  const finishDesktopCapture = async () => {
    const capture = desktopCaptureRef.current;
    const purpose = desktopCapturePurposeRef.current;
    if (!capture || !purpose) return null;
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
      if (purpose === 'test') {
        const transcript = localModelTestTranscriptRef.current.trim() || result.text.trim();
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
      } else if (purpose === 'answer') {
        if (isCompletedEmptyCapture(result)) {
          setMicRetrySuggested(true);
          setMicNote('No speech was captured. Try the microphone again or continue typing.');
        } else if (result.status === 'completed') {
          setMicRetrySuggested(false);
          setMicNote('Speech capture finished. You can continue typing.');
        } else {
          setMicNote('Speech capture stopped before it completed. Continue typing or try the microphone again.');
        }
      } else if (purpose === 'coach') {
        setMicNote('Speech capture finished. You can continue typing to Coach.');
      }
      return result;
    } catch {
      return null;
    } finally {
      if (desktopCaptureRef.current === capture) {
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

  const cancelDesktopCapture = async (note?: string) => {
    const capture = desktopCaptureRef.current;
    const purpose = desktopCapturePurposeRef.current;
    if (!capture || !purpose) return;
    desktopCaptureRef.current = null;
    desktopCapturePurposeRef.current = null;
    try {
      await capture.cancel();
    } finally {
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

  const stopSetupDictation = (status?: string) => {
    if (desktopCapturePurposeRef.current === 'setup') {
      void finishDesktopCapture();
      if (status) setSetupDictationNote(status);
    }
    if (setupDictation.isActive()) setupDictation.stop(status);
  };

  const toggleSetupDictation = () => {
    setSetupMessage('');
    if (desktopCapturePurposeRef.current === 'setup') {
      void finishDesktopCapture();
    } else if (setupDictation.isActive()) {
      stopSetupDictation('Dictation stopped. You can continue typing.');
    } else if (isDesktopApp) {
      if (speechCaptureStatus?.ready) {
        void startDesktopCapture('setup');
      } else {
        setSetupDictationNote('Local speech capture is not ready. You can keep typing.');
      }
    } else {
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
      result = await window.interviewCoach.speech.synthesize({ text, ...request });
    } catch {
      return generation !== cloudAudioGenerationRef.current;
    }
    if (generation !== cloudAudioGenerationRef.current) return true;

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
    questionAudioRef.current?.pause();
    feedbackAudioRef.current?.pause();
    stopCloudAudio();
    window.speechSynthesis?.cancel();
    if (questionAudioRef.current) questionAudioRef.current.currentTime = 0;
    if (feedbackAudioRef.current) feedbackAudioRef.current.currentTime = 0;
    setSpeakerState(false);
    setFeedbackPlaying(false);
    setFeedbackPlaybackPending(false);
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
      if (generation !== localSpeechGenerationRef.current) return false;
      if (audio?.getAttribute('src')) {
        try {
          audio.currentTime = 0;
          await audio.play();
          if (role === 'interviewer') setSpeakerState(true);
          else setFeedbackPlaying(true);
          return true;
        } catch {
          // The local role voice remains available below.
        }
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
    } else if (voiceURI && playLocalSpeech(role, text, voiceURI, () => { void fallback(); })) {
      return true;
    }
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

    if (isDesktopApp) {
      const ready = speechCaptureStatus?.ready === true && !microphoneMissing;
      setMicAvailable(ready);
      setMicNote(microphoneMissing
        ? 'The selected microphone is unavailable. Choose another microphone in Settings, then retry.'
        : ready
          ? 'Local microphone capture is ready. Select Use microphone to start.'
          : 'Local speech capture is loading. You can keep typing.');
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
  ]);

  const playQuestion = async () => {
    if (!session || !currentQuestion || feedbackPlaying || feedbackPlaybackPending) return;
    setAudioNote('');
    const played = await playRoleAudio(
      'interviewer',
      currentQuestion.text,
      questionAudioRef.current,
      session.settings,
      session.providerSettings ?? providerSettings,
      session.id,
    );
    if (!played) setAudioNote('Question audio could not start. You can read the question below.');
  };

  const playFeedbackAudio = async () => {
    if (!session || !currentQuestion) return;
    const speechText = stripMarkdownForSpeech(currentQuestion.feedback);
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

  const selectPaneMode = async (mode: PaneMode): Promise<boolean> => {
    if (mode === 'coach' && (assessmentPending || assessmentPendingRef.current)) return false;
    if (composerDestinationRef.current === mode) return true;
    const selectionSequence = ++paneSelectionSequenceRef.current;
    const micStatus = mode === 'coach'
      ? 'Microphone stopped. You can keep editing.'
      : 'Microphone stopped. Type your answer below.';
    try {
      if (desktopCaptureRef.current) await cancelDesktopCapture();
      else stopRecognition(true);
    } catch {
      if (selectionSequence === paneSelectionSequenceRef.current) {
        setMicNote('Microphone did not stop. Use the microphone control before switching panes.');
      }
      return false;
    }
    if (selectionSequence !== paneSelectionSequenceRef.current) return false;
    if (mode === 'coach' && (assessmentPending || assessmentPendingRef.current)) return false;
    composerDestinationRef.current = mode;
    setComposerDestination(mode);
    setMicNote(micStatus);
    return true;
  };

  const handlePaneTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    current: PaneMode,
  ) => {
    const next = paneModeAfterKey(current, event.key, assessmentPending);
    if (!next) return;
    event.preventDefault();
    void selectPaneMode(next).then((selected) => {
      if (!selected) return;
      window.requestAnimationFrame(() => {
        (next === 'interviewer' ? interviewTabRef.current : coachTabRef.current)?.focus();
      });
    });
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

  const sendCoachMessage = async () => {
    if (!session || !currentQuestion || coachRequestPending
      || speechCapturePending || (listening && !desktopCaptureRef.current)
      || !coachDraftRef.current.trim() || !window.interviewCoach) return;
    if (desktopCaptureRef.current) await finishDesktopCapture();
    else stopRecognition();
    const message = coachDraftRef.current.trim();
    if (!message || !currentQuestion.rubricAnchors) return;
    const requestId = crypto.randomUUID();
    const questionKey = `${session.id}:${currentQuestion.id}`;
    const generation = ++coachRequestGenerationRef.current;
    const isCurrentRequest = () => generation === coachRequestGenerationRef.current
      && sessionRef.current?.id === session.id
      && `${sessionRef.current.id}:${sessionRef.current.questions[sessionRef.current.currentIndex]?.id}` === questionKey;
    setCoachActivityRequestId(requestId);
    stopAudio();
    setCoachReply('');
    setCoachRequestPending(true);
    setCoachRequestError('');
    try {
      const reply = await window.interviewCoach.interview.askCoach({
        interviewId: session.id,
        requestId,
        bundleRevision: session.bundleRevision!,
        evidenceRevision: session.evidenceRevision!,
        rubricVersion: session.rubricVersion!,
        question: { id: currentQuestion.id, text: currentQuestion.text },
        rubric: currentQuestion.rubricAnchors,
        message,
      });
      mergeActivities(reply.activities);
      if (!isCurrentRequest()) return;
      setCoachReply(reply.text);
    } catch {
      if (isCurrentRequest()) {
        setCoachRequestError('Coach could not reply. Your message is still here.');
      }
    } finally {
      if (isCurrentRequest()) setCoachRequestPending(false);
    }
  };

  const hearCoachReply = async () => {
    if (feedbackPlaying || feedbackPlaybackPending) {
      stopAudio();
      return;
    }
    if (!session || !coachReply) return;
    const speechText = stripMarkdownForSpeech(coachReply);
    if (!speechText) return;
    const playback = playRoleAudio(
      'coach',
      speechText,
      null,
      session.settings,
      session.providerSettings ?? providerSettings,
      session.id,
    );
    const generation = localSpeechGenerationRef.current;
    setFeedbackPlaybackPending(true);
    const played = await playback;
    if (generation !== localSpeechGenerationRef.current) return;
    setFeedbackPlaybackPending(false);
    if (!played) setCoachRequestError('The reply is ready. Audio could not start.');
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
      setSession((current) => {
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
    setupPendingWasRef.current = pending;
    if (!transcript) return;
    if (setupScrollNearBottomRef.current && (pendingStarted || setupMessages.length > 0)) {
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
    activityTraceRevision(setupActivitySteps),
    activityTraceRevision(prepareActivitySteps),
  ]);

  useLayoutEffect(() => {
    const questionKey = session && currentQuestion ? `${session.id}:${currentQuestion.id}` : '';
    if (currentQuestionKeyRef.current !== questionKey) {
      currentQuestionKeyRef.current = questionKey;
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
      if (!session || !currentQuestion) {
        coachRequestGenerationRef.current += 1;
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
      setAssessmentError('');
      setTurnSubmissionFailed(false);
      setQuestionGenerationPending(false);
      setQuestionGenerationError(false);
      coachRequestGenerationRef.current += 1;
      composerDestinationRef.current = 'interviewer';
      setComposerDestination('interviewer');
      coachDraftRef.current = '';
      setCoachDraft('');
      setCoachReply('');
      setCoachRequestPending(false);
      setCoachRequestError('');
    }
  }, [session?.id, currentQuestion?.id]);

  useLayoutEffect(() => {
    if (assessmentPending && composerDestination === 'coach') {
      void selectPaneMode('interviewer').then((selected) => {
        if (selected) interviewTabRef.current?.focus();
      });
    }
  }, [assessmentPending, composerDestination]);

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
    if (!isDesktopApp || !window.interviewCoach) {
      const accepted = await createPackets(files);
      if (accepted.length) setPacket((items) => appendPackets(items, accepted));
      setSetupMessage(accepted.length === files.length ? '' : 'Paste the relevant text from this file into the composer.');
      return;
    }

    const generation = setupChatGeneration.current;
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
          const bytes = new Uint8Array(await file.arrayBuffer());
          const extracted = await window.interviewCoach.interview.extractPacket({
            name: file.name,
            bytes,
          });
          if (generation !== setupChatGeneration.current) return;
          if (!extracted.text.trim()) {
            warningMessage = 'This file has no readable text. Paste the role details into the composer.';
            continue;
          }
          additions.push({
            id: crypto.randomUUID(),
            name: file.name,
            text: extracted.text,
            file,
          });
        } catch {
          if (generation !== setupChatGeneration.current) return;
          warningMessage = 'Interview Coach cannot read this file. Paste the role details into the composer.';
        }
      }
      if (generation !== setupChatGeneration.current) return;
      if (additions.length > 0) {
        setPacket((items) => appendPackets(items, additions));
      }
      setSetupMessage(warningMessage);
    } finally {
      setPacketExtractingCount((count) => Math.max(0, count - 1));
    }
  };

  const startInterview = async (
    brief: string,
    role: string,
    interviewType: string,
    selectedPacket: Packet[],
    practiceQuestion?: Question,
    sample = false,
  ) => {
    if (setupPendingRef.current) return;
    setupPendingRef.current = true;
    setSetupPending(true);
    setSetupMessage('');
    if (desktopCapturePurposeRef.current === 'setup') await finishDesktopCapture();
    else stopSetupDictation();
    stopAudio();
    stopRecognition(true);
    const normalizedRole = titleCase(role);
    try {
      let nextSession = createSession(
        brief,
        normalizedRole,
        interviewType,
        selectedPacket,
        pinVoiceSettings(preferredSettings, voices),
        !isDesktopApp && sample ? [] : practiceQuestion ? [practiceQuestion] : QUESTIONS,
      );
      nextSession = { ...nextSession, sampleMode: sample };
      setPrepareInterviewId(nextSession.id);
      if (!isDesktopApp && sample) {
        recordLocalActivity(
          { kind: 'prepare', interviewId: nextSession.id },
          'sample-question',
          () => {
            nextSession = {
              ...nextSession,
              questions: structuredClone(practiceQuestion ? [practiceQuestion] : QUESTIONS),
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
          1,
          providerSettings,
          undefined,
          sample,
        );
        mergeActivities(prepared.activities);
        nextSession = {
          ...nextSession,
          questions: prepared.questions.map(practiceQuestionToApp),
          bundleRevision: prepared.bundleRevision,
          evidenceRevision: prepared.evidenceRevision,
          rubricVersion: prepared.rubricVersion,
          backend: prepared.backend,
          providerSettings: { ...providerSettings },
          dynamicQuestions: !practiceQuestion && !sample,
          roleBrief: prepared.roleBrief,
          sourceCount: prepared.sourceCount,
          sourceStatus: prepared.sourceStatus,
          agentWarnings: [...prepared.warnings],
          sampleMode: sample,
        };
        closedDesktopInterviewsRef.current.delete(nextSession.id);
        desktopReviewPromisesRef.current.delete(nextSession.id);
      }
      setSession(nextSession);
      setDesktopReview(null);
      setDesktopReviewError('');
      answerDraftRef.current = '';
      setAnswerDraft('');
      draftRef.current = '';
      setDraft('');
      setupChatGeneration.current += 1;
      setupConversationIdRef.current = crypto.randomUUID();
      setSetupMessages([]);
      setSetupReply(null);
      setSetupChatFailed(false);
      setSetupChoice('');
      setSentPacketIds([]);
      setPrepareInterviewId(null);
      setSetupAnnouncement('');
      setSetupMessage('');
      setScreen('call');
    } catch (error) {
      const desktopDetail = isDesktopApp ? cleanDesktopErrorMessage(error) : null;
      setSetupMessage(isDesktopApp && !foundryConfigured && !sample
        ? 'Add a Foundry endpoint, deployment, and saved API key in Settings to start a tailored interview.'
        : desktopDetail || 'Interview preparation stopped. Retry Start practice, or revise the setup below.');
    } finally {
      setupPendingRef.current = false;
      setSetupPending(false);
    }
  };

  const requestSetupReply = async (turns: SetupTurn[], activePackets: Packet[] = packet) => {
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
    setSetupActivityTarget({ kind: 'setup', requestId, turnIndex });
    const generation = setupChatGeneration.current;
    try {
      if (!window.interviewCoach) throw new Error('Desktop bridge is unavailable.');
      const urls = urlsFromText(wireMessages.map((message) => message.text).join('\n'));
      const excerpts = buildPacketExcerpts(activePackets, urls.length > 0 ? 16_000 : 24_000);
      const reply = await window.interviewCoach.interview.setup({
        requestId,
        conversationId: setupConversationIdRef.current,
        messages: wireMessages,
        endpoint: providerSettings.responsesEndpoint,
        deployment: providerSettings.responsesDeployment,
        ...(excerpts.length > 0 ? { excerpts } : {}),
      });
      if (generation !== setupChatGeneration.current) return;
      mergeActivities(reply.activities);
      if (reply.kind === 'error') {
        setSetupChatFailed(true);
        setSetupMessage(reply.message);
        return;
      }
      setSetupActivityTarget(null);
      setSetupReply(reply);
      setSetupMessages([...turns, {
        role: 'assistant',
        text: reply.message,
        requestId,
        turnIndex,
        ...(reply.sources ? { sources: reply.sources } : {}),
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
      setSetupChatFailed(true);
      setSetupMessage('Setup stopped before a reply arrived. Select Retry.');
    } finally {
      if (generation === setupChatGeneration.current) {
        setupChatPendingRef.current = false;
        setSetupChatPending(false);
      }
    }
  };

  const sendSetupMessage = (value: string) => {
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
    setSetupReply(null);
    setSetupChoice('');
    draftRef.current = '';
    setDraft('');
    void requestSetupReply(nextTurns, packet);
  };

  const submitSetup = async (event: FormEvent) => {
    event.preventDefault();
    if (isDesktopApp) {
      sendSetupMessage(draftRef.current);
      return;
    }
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
    const destination = composerDestinationRef.current;
    if (isDesktopApp) {
      if (!speechCaptureStatus?.ready) {
        setMicNote('Local speech capture is not ready. You can keep typing.');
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
        setSession((current) => current ? { ...current, draft: next } : current);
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

  const submitDesktopAnswer = async (
    target: InterviewSession,
    question: Question,
    turnId: string,
    answerVersion: string,
    answer: string,
  ) => {
    try {
      if (!window.interviewCoach) throw new Error('The desktop interviewer is unavailable.');
      const turn = submittedTurn(target, question, turnId, answerVersion, answer);
      const reply = await window.interviewCoach.interview.submitTurn(turn);
      mergeActivities(reply.activities);
      if (reply.key.interviewId !== target.id
        || reply.key.turnId !== turnId
        || reply.key.answerVersion !== answerVersion
        || reply.bundleRevision !== target.bundleRevision) {
        throw new Error('The interviewer result was out of date.');
      }
      void window.interviewCoach.interview.coverage(turn).then((coverage) => {
        mergeActivities(coverage.activities);
        setSession((current) => current ? applyCoverageReply(current, coverage) : current);
      }).catch(() => {
        setSession((current) => {
          if (!current || current.id !== target.id
            || current.answers[question.id]?.answerRevision !== answerVersion
            || current.answers[question.id]?.coverageStatus !== 'pending') return current;
          return {
            ...current,
            answers: {
              ...current.answers,
              [question.id]: {
                ...current.answers[question.id],
                coverageStatus: 'unavailable',
              },
            },
          };
        });
      });
      setTurnSubmissionFailed(false);
      if (reply.status === 'completed') {
        const followUp = probeQuestion(reply, question, turnId);
        if (followUp) {
          setSession((current) => {
            if (!current || current.id !== target.id
              || current.answers[question.id]?.answerRevision !== answerVersion
              || current.questions.some(({ id }) => id === followUp.id)) return current;
            const questions = [...current.questions];
            const index = questions.findIndex(({ id }) => id === question.id);
            if (index < 0) return current;
            questions.splice(index + 1, 0, followUp);
            return { ...current, questions };
          });
          return { accepted: true, hasFollowUp: true };
        }
      } else {
        setAssessmentError('Your answer is saved. No follow-up is available; continue to the next question.');
      }
      return { accepted: true, hasFollowUp: false };
    } catch {
      setTurnSubmissionFailed(true);
      setAssessmentError('Your answer is saved. Retry the interviewer before the next question.');
      return { accepted: false, hasFollowUp: false };
    }
  };

  const finishCurrentAnswer = async () => {
    const activeDesktopCapture = Boolean(desktopCaptureRef.current);
    if (!session || !currentQuestion || assessmentPendingRef.current
      || (!answerDraft.trim() && !activeDesktopCapture)) return;
    assessmentPendingRef.current = true;
    setAssessmentPending(true);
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
      || isCompletedEmptyCapture(captureResult))) {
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
    setAssessmentError('');
    setSession((current) => current && current.id === sessionId
      ? {
          ...current,
          draft: answer,
          answers: {
            ...current.answers,
            [question.id]: {
              answer,
              covered,
              ...(turnId ? { turnId } : {}),
              ...(answerVersion ? { answerRevision: answerVersion } : {}),
              ...(isDesktopApp ? { coverageStatus: 'pending' as const } : {}),
            },
          },
        }
      : current);

    if (isDesktopApp) {
      if (!turnId || !answerVersion) throw new Error('The desktop turn identity is unavailable.');
      const pendingTurn = submitDesktopAnswer(session, question, turnId, answerVersion, answer);
      pendingTurnRef.current = { questionId: question.id, promise: pendingTurn };
      await pendingTurn;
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
    if (!session || !currentQuestion || !isDesktopApp || assessmentPendingRef.current) return;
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
    try {
      const pendingTurn = submitDesktopAnswer(
        session,
        currentQuestion,
        saved.turnId,
        saved.answerRevision,
        saved.answer,
      );
      pendingTurnRef.current = { questionId: currentQuestion.id, promise: pendingTurn };
      await pendingTurn;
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
            });
            setSession((current) => current?.id === target.id ? applyCoachCoverage(current, reply) : current);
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
      }
    })();
    desktopReviewPromisesRef.current.set(target.id, task);
    return task;
  };

  const cancelQuestionPrefetch = (target: InterviewSession) => {
    const pendingPrefetch = prefetchRef.current;
    if (pendingPrefetch && window.interviewCoach && target.bundleRevision
      && target.evidenceRevision && target.rubricVersion) {
      void window.interviewCoach.interview.cancelPrefetch({
        interviewId: target.id,
        bundleRevision: target.bundleRevision,
        evidenceRevision: target.evidenceRevision,
        rubricVersion: target.rubricVersion,
        sequence: ++prefetchSequenceRef.current,
      });
      prefetchRef.current = null;
      setActivePrefetch(null);
    }
  };

  const showReview = (target: InterviewSession) => {
    cancelQuestionPrefetch(target);
    stopRecognition(true);
    stopAudio();
    setFeedback(freshFeedback());
    setScreen('review');
    if (isDesktopApp) {
      void requestDesktopReview(target);
    } else if (target.sampleMode) {
      recordLocalActivity(
        { kind: 'review', interviewId: target.id },
        'local-review',
        () => {
          const answered = Object.keys(target.answers).length;
          const covered = target.questions.reduce(
            (total, question) => total + (target.answers[question.id]?.covered.length ?? 0),
            0,
          );
          const total = target.questions.reduce(
            (count, question) => count + (target.answers[question.id] ? question.points.length : 0),
            0,
          );
          return { answered, covered, total };
        },
        (step) => mergeActivities([step]),
        (summary) => ({ coveredCount: summary.covered, totalCount: summary.total }),
      );
    }
  };

  const nextQuestion = async () => {
    if (!session || !currentQuestion) return;
    const pendingTurn = pendingTurnRef.current?.questionId === currentQuestion.id
      ? pendingTurnRef.current
      : null;
    const result = pendingTurn ? await pendingTurn.promise : { accepted: true, hasFollowUp: false };
    if (pendingTurn && pendingTurnRef.current === pendingTurn) pendingTurnRef.current = null;
    if (!result.accepted) return;
    const ready = nextReadyQuestion(session.questions, currentQuestion);
    if (!ready && session.dynamicQuestions) {
      const currentIndex = session.questions.findIndex(({ id }) => id === currentQuestion.id);
      const prefetchAnchor = isFollowUpQuestion(currentQuestion)
        ? [...session.questions.slice(0, currentIndex)].reverse().find((question) =>
          !isFollowUpQuestion(question))
        : currentQuestion;
      setQuestionGenerationPending(true);
      const generation = prefetchAnchor
        ? await prefetchNextBase(session, prefetchAnchor)
        : 'failed';
      setQuestionGenerationPending(false);
      if (generation !== 'ready') {
        setQuestionGenerationError(true);
        return;
      }
    }
    if (!result.hasFollowUp && !session.dynamicQuestions && session.currentIndex >= session.questions.length - 1) {
      showReview(session);
      return;
    }
    setQuestionGenerationError(false);
    stopAudio();
    setSession((current) => {
      if (!current || current.id !== session.id) return current;
      const currentIndex = current.questions.findIndex(({ id }) => id === currentQuestion.id);
      if (currentIndex < 0 || current.currentIndex !== currentIndex
        || currentIndex >= current.questions.length - 1) return current;
      return { ...current, currentIndex: currentIndex + 1, draft: '' };
    });
  };

  const retryQuestionGeneration = async () => {
    if (!session || !currentQuestion || !session.dynamicQuestions) return;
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
    const result = await prefetchNextBase(session, prefetchAnchor);
    setQuestionGenerationPending(false);
    if (result === 'ready') {
      setQuestionGenerationError(false);
    } else if (result !== 'stale') {
      setQuestionGenerationError(true);
    }
  };

  const endInterview = () => {
    if (!session) return;
    showReview(session);
  };

  const pauseInterview = async () => {
    if (!session) return;
    cancelQuestionPrefetch(session);
    await finishDesktopCapture();
    stopRecognition(true);
    stopAudio();
    const paused = { ...session, draft: answerDraftRef.current };
    setPausedSessions((items) => [
      paused,
      ...items.filter((item) => item.id !== paused.id),
    ]);
    setSession(paused);
    setScreen('setup');
    setSetupMessage('');
  };

  const resumeInterview = (item: InterviewSession) => {
    if (desktopCapturePurposeRef.current === 'setup') void cancelDesktopCapture();
    else stopSetupDictation();
    setupChatGeneration.current += 1;
    setupConversationIdRef.current = crypto.randomUUID();
    if (setupChatPendingRef.current) setSetupChatFailed(true);
    setupChatPendingRef.current = false;
    setSetupChatPending(false);
    const currentIndex = nextUnansweredIndex(item);
    const resumed = {
      ...item,
      currentIndex,
      draft: currentIndex === item.currentIndex ? item.draft : '',
      settings: pinVoiceSettings(item.settings, voices),
      providerSettings: normalizeProviderSettings(item.providerSettings ?? providerSettings),
    };
    setSession(resumed);
    setPausedSessions((items) => items.filter((entry) => entry.id !== item.id));
    setScreen('call');
    setDraft('');
    draftRef.current = '';
    setPacket(item.packet);
    answerDraftRef.current = resumed.draft;
    setAnswerDraft(resumed.draft);
  };

  const resumeSavedAttempt = async (attempt: SavedAttempt) => {
    const savedSettings = pinVoiceSettings(attempt.settings, voices);
    const savedProviderSettings = normalizeProviderSettings(
      attempt.providerSettings ?? providerSettings,
    );
    if (isDesktopApp) {
      const inMemory = pausedSessions.find(({ id }) => id === attempt.id)
        ?? (session?.id === attempt.id ? session : null);
      if (inMemory?.bundleRevision && inMemory.evidenceRevision && inMemory.rubricVersion) {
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
          const currentIndex = Math.min(attempt.currentIndex, attempt.questions.length - 1);
          const answeredQuestions = attempt.questions.slice(
            0,
            contiguousAnsweredCount(attempt.questions, attempt.answers),
          );
          const answeredTurns = answeredQuestions.map((question) => {
            const saved = attempt.answers[question.id];
            if (!saved?.turnId || !saved.answerRevision) {
              throw new Error('The saved desktop answer is incomplete.');
            }
            return submittedTurn(attempt, question, saved.turnId, saved.answerRevision, saved.answer);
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
              nextQuestionIndex: answeredTurns.length,
              roleBrief: attempt.roleBrief,
              sourceCount: attempt.sourceCount,
              sourceStatus: attempt.sourceStatus,
              warnings: attempt.agentWarnings,
            },
            Boolean(attempt.sampleMode),
          );
          const restoredSession: InterviewSession = {
            ...attempt,
            questions: restored.questions.map(practiceQuestionToApp),
            currentIndex,
            settings: savedSettings,
            providerSettings: savedProviderSettings,
            dynamicQuestions: attempt.dynamicQuestions ?? false,
            roleBrief: restored.roleBrief,
            sourceCount: restored.sourceCount,
            sourceStatus: restored.sourceStatus,
            agentWarnings: [...restored.warnings],
          };
          setSession(restoredSession);
          answerDraftRef.current = attempt.draft;
          setAnswerDraft(answerDraftRef.current);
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
            submittedTurn(replaySession, expectedQuestion, turnId, answerVersion, savedAnswer.answer),
          );
          const nextSavedQuestion = attempt.questions[index + 1];
          const followUp = probeQuestion(reply, expectedQuestion, turnId);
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
          currentIndex: nextUnansweredIndex({ ...attempt, questions: expectedQuestions, answers }),
        };
        setSession(restored);
        answerDraftRef.current = attempt.draft;
        setAnswerDraft(attempt.draft);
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
    stopMicTest();
    window.speechSynthesis?.cancel();
    settingsOpenerRef.current = null;
    setSession(restored);
    answerDraftRef.current = attempt.draft;
    setAnswerDraft(attempt.draft);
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
    setSetupReply(null);
    setSetupChatFailed(false);
    setSetupChoice('');
    setSentPacketIds([]);
    setPacketExtractingCount(0);
    setPrepareInterviewId(null);
    setSetupAnnouncement('');
    draftRef.current = '';
    setDraft('');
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
      void startInterview(session.brief, session.role, session.interviewType, session.packet, question);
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

  const saveCurrentAttempt = async () => {
    if (!session || savePending) return;
    setSavePending(true);
    setSaveMessage('Saving interview…');
    const attempt = toSavedAttempt(session, answerDraft);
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

  const changeProviderSettings = (settings: ProviderSettings) => {
    setProviderSettings(settings);
    setConnectionTests({
      responses: { pending: false, message: '', ok: null },
      decision: { pending: false, message: '', ok: null },
      speech: { pending: false, message: '', ok: null },
    });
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
    setConnectionTests((current) => ({
      ...current,
      [key]: { pending: true, message: 'Testing…', ok: null },
    }));
    try {
      const result = await test();
      setConnectionTests((current) => ({
        ...current,
        [key]: { pending: false, message: result.message, ok: result.ok },
      }));
    } catch {
      setConnectionTests((current) => ({
        ...current,
        [key]: { pending: false, message: 'Connection test could not run.', ok: false },
      }));
    }
  };

  const testResponses = (draftKey?: string) => {
    if (!window.interviewCoach) return;
    void runConnectionTest('responses', () => window.interviewCoach!.connections.testResponses({
      endpoint: providerSettings.responsesEndpoint,
      deployment: providerSettings.responsesDeployment,
      ...(draftKey ? { draftKey } : {}),
    }));
  };

  const testDecision = (draftKey?: string) => {
    if (!window.interviewCoach) return;
    void runConnectionTest('decision', () => window.interviewCoach!.connections.testDecision({
      endpoint: providerSettings.decisionEndpoint,
      deployment: providerSettings.decisionDeployment,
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
                <span>Add a Foundry API key to start</span>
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
            <button className="toolbar-button toolbar-button--quiet" type="button" onClick={pauseInterview} disabled={assessmentPending}>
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
            <button className="toolbar-button toolbar-button--danger" type="button" onClick={endInterview} disabled={assessmentPending}>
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
        <main className={`setup-screen${setupMessages.length ? ' setup-screen--chat' : ''}`}>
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
                      {!message.syntheticOnly && <p>{message.text}</p>}
                      {message.planRole && message.planInterviewType && (
                        <div className="setup-plan-tags">
                          <span className="setup-plan-tag">Role: {message.planRole}</span>
                          <span className="setup-plan-tag">Interview type: {message.planInterviewType}</span>
                        </div>
                      )}
                      {message.sources && (
                        <div className="setup-sources" aria-label="Setup sources">
                          {message.sources.readUrls.map((url) => (
                            <span className="setup-source setup-source--read" key={`read-${url}`}>
                              Read {url}
                            </span>
                          ))}
                          {message.sources.unreadableUrls.map((url) => (
                            <span className="setup-source setup-source--unreadable" key={`unread-${url}`}>
                              Cannot read {url} — paste the job text if needed
                            </span>
                          ))}
                          {message.sources.packetNames.map((name) => (
                            <span className="setup-source setup-source--packet" key={`packet-${name}`}>
                              Packet: {name}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                {setupChatPending && <p className="setup-chat-wait">Preparing your setup…</p>}
                <ActivityTrace label="Setup activity" steps={setupActivitySteps} />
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
              {setupReply?.kind === 'question' && !setupChatPending && (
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
              )}
              {setupReply?.kind === 'plan' && (
                <div className="setup-plan">
                  <button
                    type="button"
                    className="primary-button setup-action setup-start-button"
                    disabled={setupPending || setupChatPending || packetExtracting || Boolean(draft.trim()) || unsentPackets.length > 0 || setupDictationListening || setupDictationPending || speechCapturePending}
                    onClick={() => {
                      const userText = setupMessages
                        .filter((message) => message.role === 'user' && !message.syntheticOnly)
                        .map((message) => message.text)
                        .join('\n');
                      const brief = userText || `${setupReply.role}\n${setupReply.interviewType}`;
                      void startInterview(brief, setupReply.role, setupReply.interviewType, packet);
                    }}
                  >{setupPending ? 'Preparing practice…' : 'Start practice'}</button>
                  <span className="setup-plan-hint">Send a message below to change the plan.</span>
                </div>
              )}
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
                    onKeyDown={(event) => {
                      handleComposerKeyDown(
                        event,
                        () => event.currentTarget.form?.requestSubmit(),
                        (value) => {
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
                    {pausedSessions.map((item) => (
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
        </main>
      )}

      {screen === 'call' && session && currentQuestion && (
        <main className="call-screen">
          <section className="interview-stage" aria-labelledby="question-title">
            <div className="stage-context">
              <span>{session.role}</span>
              <span>
                {session.sampleMode ? 'Sample · ' : ''}
                Question {session.questions.slice(0, session.currentIndex + 1)
                  .filter((question) => !isFollowUpQuestion(question)).length}
                {!session.dynamicQuestions && ` of ${session.questions.length}`}
              </span>
            </div>
            <div className="interview-stage-inner">
              <div className={`portrait-wrap ${speakerState ? 'portrait-wrap--speaking' : ''}`}>
                <img src="/interviewer.jpg" alt="Your interviewer" />
              </div>
              <div className="speaker-status">
                <span className="speaker-dot" />
                {speakerState ? 'Interviewer speaking' : 'Interviewer ready'}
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
                disabled={feedbackPlaying || feedbackPlaybackPending}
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

          <aside className="answer-pane" aria-label="Interview and Coach">
            {paneAttributes.tabListLabel && (
              <div
                className="character-options pane-mode-bar"
                role="tablist"
                aria-label={paneAttributes.tabListLabel}
              >
                <button
                  id="pane-tab-interview"
                  ref={interviewTabRef}
                  type="button"
                  role="tab"
                  data-mode="interviewer"
                  aria-selected={composerDestination === 'interviewer'}
                  aria-controls="pane-panel-interview"
                  tabIndex={composerDestination === 'interviewer' ? 0 : -1}
                  className={composerDestination === 'interviewer' ? 'is-selected' : ''}
                  onClick={() => void selectPaneMode('interviewer')}
                  onKeyDown={(event) => handlePaneTabKeyDown(event, 'interviewer')}
                >
                  Interview
                </button>
                <button
                  id="pane-tab-coach"
                  ref={coachTabRef}
                  type="button"
                  role="tab"
                  data-mode="coach"
                  aria-selected={composerDestination === 'coach'}
                  aria-controls="pane-panel-coach"
                  tabIndex={composerDestination === 'coach' ? 0 : -1}
                  className={composerDestination === 'coach' ? 'is-selected' : ''}
                  disabled={assessmentPending}
                  onClick={() => void selectPaneMode('coach')}
                  onKeyDown={(event) => handlePaneTabKeyDown(event, 'coach')}
                >
                  Coach
                </button>
              </div>
            )}
            <section
              className="answer-panel answer-panel--interview"
              {...paneAttributes.interviewPanel}
              hidden={isDesktopApp && composerDestination !== 'interviewer'}
            >
            <div className="answer-content">
              <div className="pane-heading">
                <h2>Answer guide</h2>
                <span>{liveCovered.length} of {currentQuestion.points.length} covered</span>
              </div>
              {savedAnswer?.coverageStatus && (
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
              <ol className="answer-points">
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
              </ol>
              <ActivityTrace label="Interview activity" steps={callActivitySteps} />
              {assessmentError && (
                <div className="assessment-error" role="status">
                  <p>{assessmentError}</p>
                  {turnSubmissionFailed && savedAnswer && (
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => void retryDesktopAnswer()}
                      disabled={assessmentPending}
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
              {savedAnswer && session.dynamicQuestions && questionGenerationError
                && !questionGenerationPending && (
                <div className="question-generation" role="alert">
                  <p>The next question is unavailable. Your answer is saved.</p>
                  <div className="question-generation-actions">
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => void retryQuestionGeneration()}
                    >
                      Retry
                    </button>
                    <button className="secondary-button" type="button" onClick={endInterview}>
                      End practice
                    </button>
                  </div>
                </div>
              )}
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
                  <span>Coaching cue</span>
                  <strong>{feedback.pending ? 'Feedback waits until you finish your answer' : 'Hear feedback when you are ready'}</strong>
                </div>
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
              </div>
              {savedAnswer && feedback.played && (
                <div className="answer-feedback" aria-live="polite">
                  <strong>Coach note</strong>
                  <MarkdownText text={currentQuestion.feedback} />
                </div>
              )}
            </div>

            <div className="answer-compose-wrap">
              <div className="mic-status">
                <span className={listening ? 'listening-dot' : ''} />
                <p>{micNote}</p>
              </div>
              <div className="answer-composer">
                <label className="sr-only" htmlFor="answer-draft">Type your answer</label>
                <textarea
                  id="answer-draft"
                  ref={answerRef}
                  value={answerDraft}
                  onKeyDown={(event) => {
                    handleComposerKeyDown(
                      event,
                      () => void finishCurrentAnswer(),
                      (value) => {
                        answerDraftRef.current = value;
                        setAnswerDraft(value);
                        setMicRetrySuggested(false);
                        setSession((current) => current ? { ...current, draft: value } : current);
                      },
                      !(Boolean(savedAnswer)
                        || (!answerDraft.trim() && !desktopCaptureRef.current)
                        || speechCapturePending
                        || assessmentPending
                        || questionGenerationPending
                        || feedbackPlaying
                        || feedbackPlaybackPending
                        || (listening && !desktopCaptureRef.current)),
                    );
                  }}
                  onChange={(event) => {
                    answerDraftRef.current = event.target.value;
                    setAnswerDraft(event.target.value);
                    setMicRetrySuggested(false);
                    setSession((current) => current ? { ...current, draft: event.target.value } : current);
                  }}
                  placeholder="Type your answer"
                  rows={4}
                  disabled={Boolean(savedAnswer) || assessmentPending}
                />
                <div className="composer-actions">
                  {savedAnswer ? (
                    <span className="answer-saved"><Icon name="check" /> Answer saved</span>
                  ) : (
                    <div className="answer-mode-controls">
                      <button
                        className="mic-link"
                        type="button"
                        onClick={listening
                          ? () => desktopCaptureRef.current
                            ? void finishDesktopCapture()
                            : stopRecognition(false, 'Microphone stopped. You can type or start it again.')
                          : startRecognition}
                        disabled={assessmentPending || speechCapturePending
                          || (!micAvailable && !speechCaptureStatus?.ready && !listening)}
                      >
                        <Icon name="mic" />
                        {listening ? 'Stop microphone' : micRetrySuggested
                          ? 'Try microphone again'
                          : 'Use microphone'}
                      </button>
                      <button
                        className="mic-link"
                        type="button"
                        onClick={() => {
                          stopRecognition(true, 'Microphone stopped. Type your answer below.');
                          setMicRetrySuggested(false);
                          setSpokenTurn(false);
                          answerRef.current?.focus();
                        }}
                        disabled={assessmentPending}
                      >
                        <Icon name="keyboard" />
                        Type answer
                      </button>
                    </div>
                  )}
                  <button
                    className="primary-button"
                    type="button"
                    onClick={savedAnswer ? nextQuestion : finishCurrentAnswer}
                    disabled={
                      (!savedAnswer && !answerDraft.trim() && !desktopCaptureRef.current) ||
                      speechCapturePending ||
                      (assessmentPending && !savedAnswer) ||
                      (Boolean(savedAnswer) && turnSubmissionFailed) ||
                      questionGenerationPending ||
                      feedbackPlaying ||
                      feedbackPlaybackPending ||
                      (listening && !desktopCaptureRef.current)
                    }
                  >
                    {savedAnswer
                      ? !session.dynamicQuestions && session.currentIndex === session.questions.length - 1
                        ? 'Review interview'
                        : questionGenerationPending ? 'Preparing next…' : 'Next question'
                      : assessmentPending
                        ? 'Checking answer…'
                        : listening && !desktopCaptureRef.current
                        ? 'Listening…'
                        : spokenTurn
                          ? 'Finish answer'
                          : 'Send answer'}
                  </button>
                </div>
              </div>
            </div>
            </section>

            {paneAttributes.coachPanel && (
              <section
                {...paneAttributes.coachPanel}
                className="answer-panel coach-pane"
                hidden={composerDestination !== 'coach'}
              >
              <div className="coach-scroll">
                <div className={`coach-identity${feedbackPlaying || feedbackPlaybackPending
                  ? ' coach-identity--speaking'
                  : ''}`}
                >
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
                <p className="coach-pane-copy">
                  Ask Coach about this question or the answer guide. Your interview draft stays unchanged.
                </p>
                {coachRequestPending && (
                  <p className="coach-request-status" role="status">Coach is preparing a reply…</p>
                )}
                <ActivityTrace label="Coach activity" steps={coachActivitySteps} />
                {coachRequestError && (
                  <p className="assessment-error" role="alert">{coachRequestError}</p>
                )}
                {coachReply && (
                  <section className="coach-reply" aria-live="polite">
                    <div className="coach-reply-heading">
                      <img src="/coach-avatar.jpg" alt="" />
                      <strong>Coach reply</strong>
                    </div>
                    <MarkdownText text={coachReply} />
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => void hearCoachReply()}
                      aria-pressed={feedbackPlaying || feedbackPlaybackPending}
                    >
                      <Icon name={feedbackPlaying || feedbackPlaybackPending ? 'stop' : 'play'} size={16} />
                      {feedbackPlaying || feedbackPlaybackPending ? 'Stop reply' : 'Hear reply'}
                    </button>
                  </section>
                )}
              </div>
              <div className="answer-compose-wrap coach-compose-wrap">
                <div className="mic-status">
                  <span className={listening ? 'listening-dot' : ''} />
                  <p>{micNote}</p>
                </div>
                <div className="answer-composer coach-composer" aria-label="Ask Coach">
                  <label className="sr-only" htmlFor="coach-message">Message to Coach</label>
                  <textarea
                    id="coach-message"
                    ref={coachMessageRef}
                    value={coachDraft}
                    onKeyDown={(event) => {
                      handleComposerKeyDown(
                        event,
                        () => void sendCoachMessage(),
                        (value) => {
                          coachDraftRef.current = value;
                          setCoachDraft(value);
                          setCoachReply('');
                          setCoachRequestError('');
                        },
                        !(coachRequestPending || !coachDraft.trim()
                          || speechCapturePending
                          || (listening && !desktopCaptureRef.current)),
                      );
                    }}
                    onChange={(event) => {
                      if (coachReply) stopAudio();
                      coachDraftRef.current = event.target.value;
                      setCoachDraft(event.target.value);
                      setCoachReply('');
                      setCoachRequestError('');
                    }}
                    placeholder="Ask Coach about this question"
                    rows={4}
                    disabled={coachRequestPending}
                  />
                  <div className="composer-actions">
                    <button
                      className="mic-link"
                      type="button"
                      onClick={listening
                        ? () => desktopCaptureRef.current
                          ? void finishDesktopCapture()
                          : stopRecognition(false, 'Microphone stopped. You can keep editing.')
                        : startRecognition}
                      disabled={coachRequestPending || speechCapturePending
                        || (!micAvailable && !speechCaptureStatus?.ready && !listening)}
                    >
                      <Icon name="mic" />
                      {listening ? 'Stop microphone' : 'Use microphone'}
                    </button>
                    <button
                      className="primary-button"
                      type="button"
                      onClick={() => void sendCoachMessage()}
                      disabled={coachRequestPending || !coachDraft.trim()
                        || speechCapturePending
                        || (listening && !desktopCaptureRef.current)}
                    >
                      {coachRequestPending ? 'Sending…' : 'Send to coach'}
                    </button>
                  </div>
                </div>
              </div>
              </section>
            )}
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
          </section>
          <ActivityTrace label="Review activity" steps={reviewActivitySteps} />

          {desktopReviewPending && (
            <section className="question-review" aria-label="Coach review status">
              <h2>Coach review</h2>
              <p>Coach review is in progress. Your answer summary is available below.</p>
            </section>
          )}
          {desktopReviewError && (
            <section className="question-review" aria-label="Coach review status">
              <h2>Coach review</h2>
              <p role="status">{desktopReviewError}</p>
            </section>
          )}
          {desktopReview?.interviewId === session.id && (
            <section className="question-review" aria-labelledby="desktop-review-title">
              <h2 id="desktop-review-title">Coach review</h2>
              {([
                ['Keep doing', desktopReview.keep],
                ['Change', desktopReview.change],
                ['Practice', desktopReview.exercise],
              ] as const).map(([label, items]) => items.length > 0 && (
                <div className="review-list" key={label}>
                  <h3>{label}</h3>
                  {items.map((text, index) => (
                    <article className="review-row" key={`${label}-${index}`}>
                      <MarkdownText text={text} />
                    </article>
                  ))}
                </div>
              ))}
            </section>
          )}

          <section className="review-summary">
            {Object.keys(session.answers).length > 0 ? (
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
                  <strong>{Object.keys(session.answers).length} questions answered</strong>
                  <span>
                    {session.questions.length - Object.keys(session.answers).length} not practiced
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
          activeCall={Boolean(session)}
          onRefresh={() => setAttemptsRefreshToken((value) => value + 1)}
          onResume={resumeSavedAttempt}
          onDelete={(attempt) => void deleteSavedAttempt(attempt)}
        />
      )}
    </div>
  );
}

export default App;
