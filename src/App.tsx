import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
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
  loadProviderSettings,
  loadSettings,
  saveLoopsOpen,
  saveProviderSettings,
  saveSettings,
} from './preferences';
import { MAI_VOICE_URI, SettingsPanel, type LocalVoice } from './SettingsPanel';
import {
  appendDictationText,
  createLocalDictationController,
  recognitionConstructor,
  type DictationController,
  type LocalRecognition,
} from './dictation';
import { Icon } from './ui';
import type {
  PrepareReply,
  ProviderSettings,
  ConnectionErrorCode,
  ConnectionKeyResult,
  ConnectionService,
  FoundryLocalModelStatusReply,
  ReviewReply,
  SpeechSettings,
  SpeechCaptureStatusReply,
  SpeechStatusReply,
} from '../desktop/contracts';
import { applyCoachCoverage, practiceQuestionToApp, probeQuestion, submittedTurn } from './interview-agent';
import { createDesktopCaptureLifecycle, startPcmAudioWorklet } from './speech-capture';

type Screen = 'setup' | 'call' | 'review';
type ConnectionKeyStatuses = Record<
  ConnectionService,
  { endpoint: string; configured: boolean; error?: ConnectionErrorCode }
>;

export const createPackets = async (files: File[]): Promise<Packet[]> => {
  const packets = await Promise.all(files.map(async (file) => {
    const extension = file.name.split('.').pop()?.toLowerCase();
    if (!extension || !['txt', 'md', 'markdown', 'html', 'htm', 'pdf'].includes(extension)) {
      return null;
    }
    return { name: file.name, text: extension === 'pdf' ? '' : await file.text(), file };
  }));
  return packets.filter((packet): packet is Packet => packet !== null);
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
  const found = new Set<string>();
  for (const match of value.matchAll(/https:\/\/[^\s<>"']+/gi)) {
    const candidate = match[0].replace(/[),.;\]}]+$/, '');
    try {
      const url = new URL(candidate);
      if (!url.username && !url.password) found.add(url.href);
    } catch {
      continue;
    }
  }
  return [...found];
}

function companyFromText(value: string) {
  const match = value.match(/\b(?:company\s*[:=]\s*|(?:at|with)\s+)([^,\n.!?]+)/i);
  const company = match?.[1]?.trim().replace(/\s+(?:behavioral|technical|system design|leadership)(?: interview)?$/i, '');
  return company && !/^(?:a|an|the)\b/i.test(company) ? company.slice(0, 200) : 'Not specified';
}

function App() {
  const isDesktopApp = window.location.protocol === 'app:';
  const [screen, setScreen] = useState<Screen>('setup');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [packet, setPacket] = useState<Packet[]>([]);
  const [setupMessage, setSetupMessage] = useState('');
  const [setupPending, setSetupPending] = useState(false);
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
  const [connectionKeyStatuses, setConnectionKeyStatuses] = useState<ConnectionKeyStatuses>({
    foundry: { endpoint: '', configured: false },
    decision: { endpoint: '', configured: false },
    speech: { endpoint: '', configured: false },
  });
  const [localModelStatus, setLocalModelStatus] = useState<FoundryLocalModelStatusReply | null>(null);
  const [localModelTestMessage, setLocalModelTestMessage] = useState('');
  const [localModelTestRunning, setLocalModelTestRunning] = useState(false);
  const [connectionTests, setConnectionTests] = useState({
    responses: { pending: false, message: '', ok: null as boolean | null },
    decision: { pending: false, message: '', ok: null as boolean | null },
    speech: { pending: false, message: '', ok: null as boolean | null },
  });
  const [voices, setVoices] = useState<LocalVoice[]>([]);
  const [speechStatus, setSpeechStatus] = useState<SpeechStatusReply | null>(null);
  const [speechCaptureStatus, setSpeechCaptureStatus] = useState<SpeechCaptureStatusReply | null>(null);
  const [speechCapturePending, setSpeechCapturePending] = useState(false);
  const [speechPreviewMessage, setSpeechPreviewMessage] = useState('');
  const [savedAttempts, setSavedAttempts] = useState<SavedAttempt[]>([]);
  const [attemptsLoading, setAttemptsLoading] = useState(false);
  const [attemptsError, setAttemptsError] = useState('');
  const [attemptsRefreshToken, setAttemptsRefreshToken] = useState(0);
  const [saveMessage, setSaveMessage] = useState('');
  const [savePending, setSavePending] = useState(false);
  const [micTestStatus, setMicTestStatus] = useState('No test yet');
  const [micTestRunning, setMicTestRunning] = useState(false);
  const [playbackRequest, setPlaybackRequest] = useState(0);
  const [answerDraft, setAnswerDraft] = useState('');
  const draftRef = useRef('');
  const answerDraftRef = useRef('');
  const [assessmentPending, setAssessmentPending] = useState(false);
  const [assessmentError, setAssessmentError] = useState('');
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
  const [spokenTurn, setSpokenTurn] = useState(false);
  const [speakerState, setSpeakerState] = useState(false);
  const [audioNote, setAudioNote] = useState('');
  const [micNote, setMicNote] = useState('Type your answer, or use a local microphone when it is available.');
  const [listening, setListening] = useState(false);
  const [micAvailable, setMicAvailable] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const answerRef = useRef<HTMLTextAreaElement>(null);
  const settingsCloseRef = useRef<HTMLButtonElement>(null);
  const settingsOpenerRef = useRef<HTMLElement | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const questionAudioRef = useRef<HTMLAudioElement>(null);
  const feedbackAudioRef = useRef<HTMLAudioElement>(null);
  const cloudAudioRef = useRef<HTMLAudioElement | null>(null);
  const cloudAudioUrlRef = useRef<string | null>(null);
  const cloudAudioGenerationRef = useRef(0);
  const recognitionRef = useRef<LocalRecognition | null>(null);
  const testRecognitionRef = useRef<LocalRecognition | null>(null);
  const setupDictationRef = useRef<DictationController | null>(null);
  const desktopCaptureRef = useRef<ReturnType<typeof createDesktopCaptureLifecycle> | null>(null);
  const desktopCapturePurposeRef = useRef<'setup' | 'answer' | null>(null);
  const desktopCaptureStartRef = useRef<Promise<void> | null>(null);
  const micTestGenerationRef = useRef(0);
  const micTestTimeoutRef = useRef<number | null>(null);
  const attemptsRequestRef = useRef(0);
  const assessmentPendingRef = useRef(false);
  const pendingTurnRef = useRef<{
    questionId: string;
    promise: Promise<boolean>;
  } | null>(null);
  const setupPendingRef = useRef(false);
  const currentQuestionKeyRef = useRef('');
  const desktopReviewPromisesRef = useRef(new Map<string, Promise<void>>());
  const closedDesktopInterviewsRef = useRef(new Set<string>());
  const latestDesktopReviewRef = useRef<string | null>(null);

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

  const currentQuestion = session?.questions[session.currentIndex] ?? null;
  const savedAnswer = currentQuestion ? session?.answers[currentQuestion.id] : undefined;
  const liveCovered = currentQuestion
    ? savedAnswer?.covered ?? (isDesktopApp ? [] : scoreAnswer(answerDraft, currentQuestion))
    : [];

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
  ): Promise<PrepareReply> => {
    if (!window.interviewCoach) throw new Error('Desktop bridge is unavailable.');
    const urls = urlsFromText(brief);
    return window.interviewCoach.interview.prepare({
      interviewId,
      publicContext: { company: companyFromText(brief), role },
      approvedDomains: [...new Set(urls.map((value) => new URL(value).hostname))],
      interviewType,
      brief,
      questionCount,
      publicLinks: urls.map((url) => ({ url })),
      providerSettings: connectionSnapshot,
      privateExcerpts: selectedPacket
        .filter(({ text }) => text.trim())
        .slice(0, 30)
        .map(({ name, text }, index) => ({
          id: `packet-${index + 1}`,
          label: name.slice(0, 200),
          locator: name.slice(0, 300),
          text: text.slice(0, 12_000),
        })),
    });
  };

  const startDesktopCapture = async (purpose: 'setup' | 'answer') => {
    if (!window.interviewCoach || desktopCaptureRef.current) return;
    const capture = createDesktopCaptureLifecycle({
      openCapture: () => window.interviewCoach!.speech.openCapture(),
      startAudio: startPcmAudioWorklet,
      onFinalText: (text) => {
        if (purpose === 'setup') {
          const next = appendDictationText(draftRef.current, text);
          draftRef.current = next;
          setDraft(next);
          setSetupMessage('');
        } else {
          const next = appendDictationText(answerDraftRef.current, text);
          answerDraftRef.current = next;
          setAnswerDraft(next);
          setSession((current) => current ? {
            ...current,
            draft: appendDictationText(current.draft, text),
          } : current);
        }
      },
      onError: (message) => {
        if (purpose === 'setup') {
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
    } else {
      stopAudio();
      setMicNote('Starting Foundry Local. You can keep typing.');
    }

    const starting = capture.start();
    desktopCaptureStartRef.current = starting;
    try {
      await starting;
      if (desktopCaptureRef.current !== capture || !capture.isActive()) return;
      if (purpose === 'setup') {
        setSetupDictationListening(true);
        setSetupDictationNote('Listening on this PC. Final text is added to your draft.');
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
      }
    } finally {
      if (desktopCaptureStartRef.current === starting) desktopCaptureStartRef.current = null;
      if (desktopCaptureRef.current === capture) {
        setSpeechCapturePending(false);
        if (purpose === 'setup') setSetupDictationPending(false);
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
      return await capture.finish();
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
        } else {
          setListening(false);
          setMicNote('Speech capture finished. You can continue typing.');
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
      } else {
        setListening(false);
        if (note) setMicNote(note);
      }
    }
  };

  const stopRecognition = (abort = false, note?: string) => {
    if (desktopCapturePurposeRef.current === 'answer') void cancelDesktopCapture(note);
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
    if (note) setMicNote(note);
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
    } else if (isDesktopApp && speechCaptureStatus?.backend === 'foundry-local') {
      void startDesktopCapture('setup');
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

  const speechSettings = (settings: ProviderSettings): SpeechSettings => ({
    speechEndpoint: settings.speechEndpoint,
    speechRegion: settings.speechRegion,
    speechLocale: settings.speechLocale,
    speechVoice: settings.speechVoice,
  });

  const playCloudAudio = async (
    text: string,
    trackQuestion: boolean,
    settings: ProviderSettings = providerSettings,
    interviewId?: string,
  ) => {
    if (!window.interviewCoach) return false;
    window.speechSynthesis?.cancel();
    stopCloudAudio();
    const generation = cloudAudioGenerationRef.current;
    let result;
    try {
      const options = speechSettings(settings);
      const request = { settings: options, ...(interviewId ? { interviewId } : {}) };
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
    const release = () => {
      if (generation !== cloudAudioGenerationRef.current) return;
      stopCloudAudio();
      if (trackQuestion) setSpeakerState(false);
    };
    audio.onplay = () => {
      if (trackQuestion) setSpeakerState(true);
    };
    audio.onended = release;
    audio.onerror = release;
    try {
      await audio.play();
      return true;
    } catch {
      release();
      return false;
    }
  };

  const stopAudio = () => {
    questionAudioRef.current?.pause();
    feedbackAudioRef.current?.pause();
    stopCloudAudio();
    window.speechSynthesis?.cancel();
    if (questionAudioRef.current) questionAudioRef.current.currentTime = 0;
    if (feedbackAudioRef.current) feedbackAudioRef.current.currentTime = 0;
    setSpeakerState(false);
    setFeedbackPlaying(false);
  };

  const closeSettings = () => {
    stopMicTest();
    stopAudio();
    setSettingsOpen(false);
  };

  const openSettings = async (opener: HTMLElement) => {
    if (assessmentPendingRef.current) return;
    settingsOpenerRef.current = opener;
    await finishDesktopCapture();
    stopSetupDictation('Dictation stopped for Settings. You can continue typing.');
    stopAudio();
    stopRecognition(
      false,
      listening ? 'Microphone stopped for Settings. Your draft is still here.' : undefined,
    );
    stopMicTest();
    setSettingsOpen(true);
  };

  const playVoicePreview = () => {
    setSpeechPreviewMessage('');
    if (isDesktopApp && preferredSettings.voiceURI === MAI_VOICE_URI) {
      void playCloudAudio('Tell me about a project you led.', false).then((played) => {
        if (!played) {
          setSpeechPreviewMessage('MAI Voice 2 could not play. Try a local voice.');
        }
      });
      return;
    }
    const synth = window.speechSynthesis;
    if (!synth || !voices.length) return;
    stopCloudAudio();
    const utterance = new SpeechSynthesisUtterance('Tell me about a project you led.');
    const localVoices = synth.getVoices().filter((voice) => voice.localService);
    utterance.voice = localVoices.find((voice) => voice.voiceURI === preferredSettings.voiceURI)
      ?? localVoices[0]
      ?? null;
    synth.cancel();
    synth.speak(utterance);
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
  }, [session?.id, currentQuestion?.id]);

  const playQuestion = async () => {
    if (!currentQuestion) return;
    if (isDesktopApp && session?.settings.voiceURI === MAI_VOICE_URI) {
      if (await playCloudAudio(
        currentQuestion.text,
        true,
        session.providerSettings ?? providerSettings,
        session.id,
      )) {
        setAudioNote('');
        return;
      }
      setAudioNote('MAI Voice 2 could not play. Using local audio.');
    }
    if (!currentQuestion.audio) {
      const synth = window.speechSynthesis;
      if (!synth) {
        setAudioNote('Question audio is unavailable. You can read the question below.');
        return;
      }
      const utterance = new SpeechSynthesisUtterance(currentQuestion.text);
      const localVoices = synth.getVoices().filter((voice) => voice.localService);
      utterance.voice = localVoices.find((voice) => voice.voiceURI === preferredSettings.voiceURI)
        ?? localVoices[0]
        ?? null;
      utterance.onstart = () => setSpeakerState(true);
      utterance.onend = () => setSpeakerState(false);
      utterance.onerror = () => {
        setSpeakerState(false);
        setAudioNote('Question audio could not start. You can read the question below.');
      };
      setAudioNote('');
      synth.cancel();
      synth.speak(utterance);
      return;
    }
    if (!questionAudioRef.current) return;
    questionAudioRef.current.currentTime = 0;
    try {
      setAudioNote('');
      setSpeakerState(true);
      await questionAudioRef.current.play();
    } catch {
      setSpeakerState(false);
      setAudioNote('Select Play question to hear it.');
    }
  };

  useLayoutEffect(() => {
    if (!session || !currentQuestion) return;
    const questionKey = `${session.id}:${currentQuestion.id}`;
    if (currentQuestionKeyRef.current !== questionKey) {
      currentQuestionKeyRef.current = questionKey;
      answerDraftRef.current = session.draft;
      setAnswerDraft(session.draft);
      setFeedback(freshFeedback());
      setFeedbackPlaying(false);
      setSpokenTurn(false);
      setAudioNote('');
      setAssessmentError('');
    }
  }, [session?.id, currentQuestion?.id]);

  useEffect(() => {
    if (!session || !currentQuestion) return;
    void playQuestion();
  }, [session?.id, currentQuestion?.id, playbackRequest, speechStatus?.ready]);

  useEffect(() => () => {
    const answerRecognition = recognitionRef.current;
    const testRecognition = testRecognitionRef.current;
    recognitionRef.current = null;
    testRecognitionRef.current = null;
    micTestGenerationRef.current += 1;
    if (micTestTimeoutRef.current !== null) window.clearTimeout(micTestTimeoutRef.current);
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

  const loadPacket = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (!files.length) return;
    const accepted = await createPackets(files);
    if (accepted.length) setPacket((items) => appendPackets(items, accepted));
    setSetupMessage(accepted.length === files.length ? '' : 'Paste the relevant text from this file into the composer.');
  };

  const startInterview = async (
    brief: string,
    role: string,
    interviewType: string,
    selectedPacket: Packet[],
    practiceQuestion?: Question,
  ) => {
    if (setupPendingRef.current) return;
    setupPendingRef.current = true;
    setSetupPending(true);
    stopSetupDictation();
    await finishDesktopCapture();
    stopAudio();
    stopRecognition(true);
    const normalizedRole = titleCase(role);
    try {
      let nextSession = createSession(
      brief,
      normalizedRole,
      interviewType,
      selectedPacket,
      preferredSettings,
      practiceQuestion ? [practiceQuestion] : QUESTIONS,
      );
      if (isDesktopApp) {
        const prepared = await prepareDesktopInterview(
          nextSession.id,
          brief,
          normalizedRole,
          interviewType,
          selectedPacket,
          practiceQuestion ? 1 : 3,
        );
        nextSession = {
          ...nextSession,
          questions: prepared.questions.map(practiceQuestionToApp),
          bundleRevision: prepared.bundleRevision,
          evidenceRevision: prepared.evidenceRevision,
          rubricVersion: prepared.rubricVersion,
          backend: prepared.backend,
          providerSettings: { ...providerSettings },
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
      setSetupMessage('');
      setScreen('call');
    } catch {
      setSetupMessage('Interview preparation failed. Your setup is still here. Check the role details and try again.');
    } finally {
      setupPendingRef.current = false;
      setSetupPending(false);
    }
  };

  const submitSetup = async (event: FormEvent) => {
    event.preventDefault();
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
    if (isDesktopApp && speechCaptureStatus?.backend === 'foundry-local') {
      void startDesktopCapture('answer');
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
    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return;
      const transcript = Array.from(event.results).map((result) => result[0].transcript).join(' ');
      answerDraftRef.current = transcript;
      setAnswerDraft(transcript);
      setSession((current) => current ? { ...current, draft: transcript } : current);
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
      }
    };
    recognitionRef.current = recognition;
    stopAudio();
    try {
      recognition.start();
      setListening(true);
      setSpokenTurn(true);
      setMicNote('Listening on this device. Select Finish answer when you are done.');
    } catch {
      recognitionRef.current = null;
      setMicNote('The microphone could not start. Type your answer below.');
      answerRef.current?.focus();
    }
  };

  const finishCurrentAnswer = async () => {
    const activeDesktopCapture = Boolean(desktopCaptureRef.current);
    if (!session || !currentQuestion || assessmentPendingRef.current
      || (!answerDraft.trim() && !activeDesktopCapture)) return;
    assessmentPendingRef.current = true;
    setAssessmentPending(true);
    if (activeDesktopCapture) await finishDesktopCapture();
    else stopRecognition();
    const answer = answerDraftRef.current;
    if (!answer.trim()) {
      assessmentPendingRef.current = false;
      setAssessmentPending(false);
      setMicNote('No speech was captured. Type your answer or start the microphone again.');
      return;
    }
    const question = currentQuestion;
    const sessionId = session.id;
    const turnId = isDesktopApp ? crypto.randomUUID() : undefined;
    const answerVersion = isDesktopApp ? crypto.randomUUID() : undefined;
    const covered = isDesktopApp ? [] : scoreAnswer(answer, question);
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
            },
          },
        }
      : current);

    if (isDesktopApp) {
      const pendingTurn = (async () => {
        try {
          if (!window.interviewCoach || !turnId || !answerVersion) {
            throw new Error('The desktop interviewer is unavailable.');
          }
          const reply = await window.interviewCoach.interview.submitTurn(
            submittedTurn(session, question, turnId, answerVersion, answer),
          );
          if (reply.key.interviewId !== sessionId
            || reply.key.turnId !== turnId
            || reply.key.answerVersion !== answerVersion
            || reply.bundleRevision !== session.bundleRevision) {
            setAssessmentError('Your answer is saved. The interviewer result was out of date; continue to the next question.');
          } else if (reply.status !== 'completed') {
            setAssessmentError('Your answer is saved. No follow-up is available; continue to the next question.');
          } else {
            const followUp = probeQuestion(reply, question, turnId);
            if (followUp) {
              setSession((current) => {
                if (!current || current.id !== sessionId
                  || current.answers[question.id]?.answerRevision !== answerVersion
                  || current.questions.some(({ id }) => id === followUp.id)) return current;
                const questions = [...current.questions];
                const index = questions.findIndex(({ id }) => id === question.id);
                if (index < 0) return current;
                questions.splice(index + 1, 0, followUp);
                return { ...current, questions };
              });
              return true;
            }
          }
        } catch {
          setAssessmentError('Your answer is saved. No follow-up is available; continue to the next question.');
        }
        return false;
      })();
      pendingTurnRef.current = { questionId: question.id, promise: pendingTurn };
      await pendingTurn;
    }

    assessmentPendingRef.current = false;
    setAssessmentPending(false);
    const result = finishAnswer(feedback);
    setFeedback(result.state);
    if (result.playNow && feedbackAudioRef.current) {
      questionAudioRef.current?.pause();
      setFeedbackPlaying(true);
      feedbackAudioRef.current.currentTime = 0;
      void feedbackAudioRef.current.play().catch(() => {
        setFeedbackPlaying(false);
        setAudioNote('Select Next question to continue. Feedback audio could not start.');
      });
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

  const showReview = (target: InterviewSession) => {
    stopRecognition(true);
    stopAudio();
    setFeedback(freshFeedback());
    setScreen('review');
    if (isDesktopApp) void requestDesktopReview(target);
  };

  const nextQuestion = async () => {
    if (!session || !currentQuestion) return;
    const pendingTurn = pendingTurnRef.current?.questionId === currentQuestion.id
      ? pendingTurnRef.current
      : null;
    const hasFollowUp = pendingTurn ? await pendingTurn.promise : false;
    if (pendingTurn && pendingTurnRef.current === pendingTurn) pendingTurnRef.current = null;
    if (!hasFollowUp && session.currentIndex >= session.questions.length - 1) {
      showReview(session);
      return;
    }
    stopAudio();
    setSession((current) => {
      if (!current || current.id !== session.id) return current;
      const currentIndex = current.questions.findIndex(({ id }) => id === currentQuestion.id);
      if (currentIndex < 0 || current.currentIndex !== currentIndex
        || currentIndex >= current.questions.length - 1) return current;
      return { ...current, currentIndex: currentIndex + 1, draft: '' };
    });
  };

  const endInterview = () => {
    if (!session) return;
    showReview(session);
  };

  const pauseInterview = async () => {
    if (!session) return;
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
    stopSetupDictation();
    const currentIndex = nextUnansweredIndex(item);
    const resumed = { ...item, currentIndex, draft: currentIndex === item.currentIndex ? item.draft : '' };
    setSession(resumed);
    setPausedSessions((items) => items.filter((entry) => entry.id !== item.id));
    setScreen('call');
    setDraft('');
    draftRef.current = '';
    setPacket(item.packet);
    answerDraftRef.current = resumed.draft;
    setAnswerDraft(resumed.draft);
    setPlaybackRequest((value) => value + 1);
  };

  const resumeSavedAttempt = async (attempt: SavedAttempt) => {
    if (isDesktopApp) {
      const inMemory = pausedSessions.find(({ id }) => id === attempt.id)
        ?? (session?.id === attempt.id ? session : null);
      if (inMemory?.bundleRevision && inMemory.evidenceRevision && inMemory.rubricVersion) {
        resumeInterview(inMemory);
        setSettingsOpen(false);
        return;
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
          attempt.providerSettings ?? providerSettings,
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
            providerSettings: attempt.providerSettings ?? providerSettings,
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
          providerSettings: attempt.providerSettings ?? providerSettings,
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
        setPlaybackRequest((value) => value + 1);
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
    setPlaybackRequest((value) => value + 1);
    window.requestAnimationFrame(() => answerRef.current?.focus());
  };

  const startNewRole = () => {
    if (session && isDesktopApp && screen === 'call') void requestDesktopReview(session);
    if (desktopCapturePurposeRef.current === 'setup') void cancelDesktopCapture('Dictation cancelled.');
    else stopSetupDictation();
    stopAudio();
    stopRecognition(true);
    setSession(null);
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
      void startInterview(session.brief, session.role, session.interviewType, session.packet, question);
      return;
    }
    const questions = question ? [question] : QUESTIONS;
    setSession(createSession(
      session.brief,
      session.role,
      session.interviewType,
      session.packet,
      preferredSettings,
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
    setSpeechPreviewMessage('');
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
    if (!window.interviewCoach) return;
    setLocalModelTestRunning(true);
    setLocalModelTestMessage('');
    try {
      const result = await window.interviewCoach.foundryLocal.testTranscription();
      setLocalModelTestMessage(
        result.finalSegments
          ? `PCM test completed · ${result.finalSegments} final segments.`
          : 'PCM test completed. The synthetic tone contained no speech.',
      );
    } catch {
      setLocalModelTestMessage('The local transcription test failed. Retry the model load.');
    } finally {
      setLocalModelTestRunning(false);
    }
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
    if (queued.answerActive || queued.played || !feedbackAudioRef.current) return;
    questionAudioRef.current?.pause();
    setFeedback({ ...queued, pending: false, played: true });
    setFeedbackPlaying(true);
    feedbackAudioRef.current.currentTime = 0;
    void feedbackAudioRef.current.play().catch(() => {
      setFeedbackPlaying(false);
      setAudioNote('Select Next question to continue. Feedback audio could not start.');
    });
  };

  return (
    <div className={`app app--${screen}${settingsOpen ? ' app--settings' : ''}`}>
      <header className="brand-bar" inert={settingsOpen} aria-hidden={settingsOpen}>
        <button
          className="brand"
          type="button"
          onClick={startNewRole}
          disabled={assessmentPending}
        >
          Interview Coach
        </button>
        {screen === 'setup' && (
          <button
            className="toolbar-button setup-settings-button"
            type="button"
            onClick={(event) => openSettings(event.currentTarget)}
          >
            Settings
          </button>
        )}
        {screen === 'call' && session && (
          <div className="call-toolbar">
            <button
              className="toolbar-button"
              type="button"
              onClick={listening
                ? () => desktopCaptureRef.current
                  ? void finishDesktopCapture()
                  : stopRecognition(false, 'Microphone stopped. You can type or start it again.')
                : startRecognition}
              disabled={speechCapturePending || Boolean(savedAnswer)
                || (!micAvailable && speechCaptureStatus?.backend !== 'foundry-local' && !listening)}
              aria-pressed={listening}
            >
              <Icon name={listening ? 'stop' : 'mic'} />
              {listening ? 'Stop mic' : 'Mic'}
            </button>
            <button
              className="toolbar-button"
              type="button"
              onClick={() => {
                stopRecognition(true, 'Microphone stopped. Type your answer below.');
                setSpokenTurn(false);
                answerRef.current?.focus();
              }}
              disabled={Boolean(savedAnswer)}
            >
              <Icon name="keyboard" />
              Type answer
            </button>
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
      </header>

      <div className="app-content" inert={settingsOpen} aria-hidden={settingsOpen}>
      {screen === 'setup' && (
        <main className="setup-screen">
          <section className="setup-stage" aria-labelledby="setup-title">
            <div className="setup-copy">
              <h1 id="setup-title">What interview are you preparing for?</h1>
              <p>Share the role and interview type. Add a packet if you have one.</p>
            </div>
            <form className="setup-form" onSubmit={submitSetup}>
              <div className="setup-composer">
                {packet.map((attachment, index) => (
                  <div key={`${attachment.name}-${index}`} className="packet-chip">
                    <Icon name="document" />
                    <span title={attachment.name}>{attachment.name}</span>
                    <button
                      type="button"
                      className="icon-button"
                      onClick={() => setPacket((items) => removePacket(items, index))}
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
                    rows={1}
                    value={draft}
                    onChange={(event) => {
                      setDraft(event.target.value);
                      draftRef.current = event.target.value;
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
                  <button className="send-button" type="submit" aria-label="Start interview">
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
              <div className="setup-meta">
                <button
                  className="sample-button"
                  type="button"
                  onClick={() => {
                    draftRef.current = 'Product manager. Behavioral interview.';
                    setDraft('Product manager. Behavioral interview.');
                    setSetupMessage('');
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
              <span>Question {session.currentIndex + 1} of {session.questions.length}</span>
            </div>
            <div className={`portrait-wrap ${speakerState ? 'portrait-wrap--speaking' : ''}`}>
              <img src="/interviewer.jpg" alt="Your interviewer" />
            </div>
            <div className="speaker-status">
              <span className="speaker-dot" />
              {speakerState ? 'Interviewer speaking' : 'Interviewer ready'}
            </div>
            <h1 id="question-title">{currentQuestion.text}</h1>
            <button
              className="play-question"
              type="button"
              onClick={() => void playQuestion()}
              disabled={feedbackPlaying}
            >
              <Icon name="play" size={16} />
              {speakerState ? 'Play again' : 'Play question'}
            </button>
            <p className="audio-note" aria-live="polite">{audioNote}</p>
            <audio
              ref={questionAudioRef}
              src={currentQuestion.audio}
              onPlay={() => setSpeakerState(true)}
              onEnded={() => setSpeakerState(false)}
              onPause={() => setSpeakerState(false)}
            />
          </section>

          <aside className="answer-pane" aria-label="Answer guide and response">
            <div className="answer-content">
              <div className="pane-heading">
                <h2>Answer guide</h2>
                <span>{liveCovered.length} of {currentQuestion.points.length} covered</span>
              </div>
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
              {assessmentError && <p className="assessment-error" role="status">{assessmentError}</p>}
              <div className="feedback-cue">
                <div>
                  <span>Coaching cue</span>
                  <strong>{feedback.pending ? 'Queued for after your answer' : 'Hear feedback when you are ready'}</strong>
                </div>
                <button
                  type="button"
                  aria-pressed={feedback.pending}
                  disabled={assessmentPending || feedback.played || feedback.pending || feedbackPlaying}
                  onClick={chooseFeedback}
                >
                  <Icon name="play" size={16} />
                  {feedback.pending ? 'Feedback queued' : 'Hear feedback'}
                </button>
              </div>
              {savedAnswer && feedback.played && (
                <div className="answer-feedback" aria-live="polite">
                  <strong>Coach note</strong>
                  <p>{currentQuestion.feedback}</p>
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
                  onChange={(event) => {
                    answerDraftRef.current = event.target.value;
                    setAnswerDraft(event.target.value);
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
                    <button
                      className="mic-link"
                      type="button"
                      onClick={listening
                        ? () => desktopCaptureRef.current
                          ? void finishDesktopCapture()
                          : stopRecognition(false, 'Microphone stopped. You can type or start it again.')
                        : startRecognition}
                      disabled={assessmentPending || speechCapturePending
                        || (!micAvailable && speechCaptureStatus?.backend !== 'foundry-local' && !listening)}
                    >
                      <Icon name="mic" />
                      {listening ? 'Stop microphone' : 'Use microphone'}
                    </button>
                  )}
                  <button
                    className="primary-button"
                    type="button"
                    onClick={savedAnswer ? nextQuestion : finishCurrentAnswer}
                    disabled={
                      (!savedAnswer && !answerDraft.trim() && !desktopCaptureRef.current) ||
                      speechCapturePending ||
                      (assessmentPending && !savedAnswer) ||
                      feedbackPlaying ||
                      (listening && !desktopCaptureRef.current)
                    }
                  >
                    {savedAnswer
                      ? session.currentIndex === session.questions.length - 1
                        ? 'Review interview'
                        : 'Next question'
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
            <audio
              ref={feedbackAudioRef}
              src={currentQuestion.feedbackAudio}
              onPlay={() => setFeedbackPlaying(true)}
              onEnded={() => setFeedbackPlaying(false)}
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
                      <p>{text}</p>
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
