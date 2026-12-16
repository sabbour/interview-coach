import { QUESTIONS, type DrillOrigin, type Question } from './data';
import type { CoachFeedbackText, PrepareReply, ProviderSettings } from '../desktop/contracts';
import {
  DEFAULT_MAX_FOLLOW_UPS_PER_QUESTION,
  MAX_FOLLOW_UPS_PER_QUESTION,
  type Observation,
  type PracticeMode,
} from './agent/types';
import type { ScorecardEntry } from './scorecard';

export type Packet = {
  id?: string;
  name: string;
  text: string;
  file: File;
  contentHash?: string;
  extractionTruncated?: boolean;
  extractionError?: string;
};

export type AnswerAttempt = {
  answer: string;
  covered: string[];
  turnId?: string;
  answerRevision?: string;
  coverageStatus?: 'pending' | 'decision' | 'coach' | 'unavailable';
  coachFeedbackStatus?: 'pending' | 'ready' | 'unavailable';
  observations?: readonly Observation[];
  coachFeedback?: CoachFeedbackText;
  replacementOf?: {
    turnId: string;
    answerVersion: string;
  };
};

export type AnswerResult = AnswerAttempt & {
  previousAttempts?: AnswerAttempt[];
};

export type Character = 'supportive' | 'neutral' | 'challenging';

export type InterviewSettings = {
  interviewerVoiceURI: string;
  coachVoiceURI: string;
  character: Character;
  cueSoundsEnabled: boolean;
  maxFollowUpsPerQuestion: number;
};

export type InterviewSession = {
  id: string;
  brief: string;
  role: string;
  interviewType: string;
  company?: string;
  mode?: PracticeMode;
  completed?: boolean;
  caseRemainingSeconds?: number;
  scorecard?: readonly ScorecardEntry[];
  packet: Packet[];
  questions: Question[];
  currentIndex: number;
  answers: Record<string, AnswerResult>;
  suggestedApproaches?: Record<string, { key: string; text: string }>;
  draft: string;
  retryQuestionId?: string;
  skippedQuestionIds?: string[];
  settings: InterviewSettings;
  createdAt: number;
  profileRevision?: string;
  evidenceRevision?: string;
  bundleRevision?: string;
  rubricVersion?: string;
  backend?: 'fixture' | 'foundry';
  agentWarning?: string;
  providerSettings?: ProviderSettings;
  dynamicQuestions?: boolean;
  roleBrief?: PrepareReply['roleBrief'];
  sourceLabels?: PrepareReply['sourceLabels'];
  sourceCount?: number;
  sourceStatus?: PrepareReply['sourceStatus'];
  agentWarnings?: PrepareReply['warnings'];
  sampleMode?: boolean;
  drillOf?: DrillOrigin;
};

export type SavedAttempt = InterviewSession & {
  schemaVersion: 4;
  updatedAt: number;
};

export const DEFAULT_SETTINGS: InterviewSettings = {
  interviewerVoiceURI: '',
  coachVoiceURI: '',
  character: 'supportive',
  cueSoundsEnabled: true,
  maxFollowUpsPerQuestion: DEFAULT_MAX_FOLLOW_UPS_PER_QUESTION,
};

const DATABASE_NAME = 'interview-coach';
const DATABASE_VERSION = 1;
const STORE_NAME = 'attempts';
const characters: Character[] = ['supportive', 'neutral', 'challenging'];

export function normalizeInterviewSettings(value: unknown): InterviewSettings {
  if (!value || typeof value !== 'object') return { ...DEFAULT_SETTINGS };
  const settings = value as Partial<InterviewSettings> & { voiceURI?: unknown };
  const legacyVoiceURI = typeof settings.voiceURI === 'string' ? settings.voiceURI : '';
  return {
    interviewerVoiceURI: typeof settings.interviewerVoiceURI === 'string'
      ? settings.interviewerVoiceURI
      : legacyVoiceURI,
    coachVoiceURI: typeof settings.coachVoiceURI === 'string'
      ? settings.coachVoiceURI
      : '',
    character: characters.includes(settings.character as Character)
      ? settings.character as Character
      : DEFAULT_SETTINGS.character,
    cueSoundsEnabled: typeof settings.cueSoundsEnabled === 'boolean'
      ? settings.cueSoundsEnabled
      : DEFAULT_SETTINGS.cueSoundsEnabled,
    maxFollowUpsPerQuestion: typeof settings.maxFollowUpsPerQuestion === 'number'
      && Number.isInteger(settings.maxFollowUpsPerQuestion)
      ? Math.min(MAX_FOLLOW_UPS_PER_QUESTION, Math.max(0, settings.maxFollowUpsPerQuestion))
      : DEFAULT_SETTINGS.maxFollowUpsPerQuestion,
  };
}

// Schema 3 saves (0.2.5 and 0.2.6) appended the anchor labels to base and drill question text.
function withoutLegacyRubricFocus(question: Question): Question {
  const labels = question.rubricAnchors?.map(({ label }) => label.trim()).filter(Boolean) ?? [];
  if (!labels.length || question.id.startsWith('followup-')) return question;
  let text = question.text.trim();
  const strip = (suffix: string) => {
    if (!text.endsWith(suffix)) return false;
    text = text.slice(0, -suffix.length).trimEnd();
    return true;
  };
  strip(` Focus on ${labels.join('; ')}.`);
  if (question.id.startsWith('drill-') && labels.length === 1) {
    while (strip(` For this drill, focus specifically on ${labels[0]}.`));
  }
  if (text === question.text.trim()) return question;
  return {
    ...question,
    text,
    ...(question.agentQuestion ? { agentQuestion: { ...question.agentQuestion, text } } : {}),
  };
}

export function migrateSavedAttempt(value: unknown): SavedAttempt {
  const attempt = value as InterviewSession & { updatedAt: number; schemaVersion?: number };
  const hadProbeLimit = attempt.settings
    && typeof attempt.settings.maxFollowUpsPerQuestion === 'number';
  const answers = Object.fromEntries(Object.entries(attempt.answers ?? {}).map(([id, answer]) => [
    id,
    answer?.coachFeedback
      ? {
          ...answer,
          coachFeedback: {
            ...answer.coachFeedback,
            missedOpportunities: answer.coachFeedback.missedOpportunities ?? [],
          },
        }
      : answer,
  ]));
  return {
    ...attempt,
    questions: attempt.schemaVersion === 3 && Array.isArray(attempt.questions)
      ? attempt.questions.map(withoutLegacyRubricFocus)
      : attempt.questions,
    mode: attempt.mode === 'case' || attempt.mode === 'writing' ? attempt.mode : 'interview',
    completed: typeof attempt.completed === 'boolean'
      ? attempt.completed
      : attempt.currentIndex >= (attempt.questions?.length ?? 0)
        && !attempt.draft,
    caseRemainingSeconds: Number.isFinite(attempt.caseRemainingSeconds)
      ? Math.max(0, Number(attempt.caseRemainingSeconds))
      : attempt.mode === 'case' ? 300 : undefined,
    answers,
    settings: {
      ...normalizeInterviewSettings(attempt.settings),
      ...(!hadProbeLimit ? { maxFollowUpsPerQuestion: 1 } : {}),
    },
    schemaVersion: 4,
  };
}

export function createAttemptId() {
  return crypto.randomUUID();
}

export function createSession(
  brief: string,
  role: string,
  interviewType: string,
  packet: Packet[],
  settings: InterviewSettings,
  questions: Question[] = QUESTIONS,
  mode: PracticeMode = 'interview',
): InterviewSession {
  const frozenQuestions = questions.map((question) => ({
    ...structuredClone(question),
    rubricAnchors: question.rubricAnchors ?? question.points.map((point) => ({
      id: point.id,
      label: point.label,
      coveredWhen: point.keywords.join(' | '),
      partialWhen: point.tip,
    })),
  }));
  return {
    id: createAttemptId(),
    brief,
    role,
    interviewType,
    mode,
    packet,
    questions: frozenQuestions,
    currentIndex: 0,
    answers: {},
    draft: '',
    settings: normalizeInterviewSettings(settings),
    createdAt: Date.now(),
    ...(mode === 'case' ? { caseRemainingSeconds: 300 } : {}),
  };
}

export function toSavedAttempt(session: InterviewSession, draft: string): SavedAttempt {
  return {
    ...session,
    draft,
    settings: normalizeInterviewSettings(session.settings),
    schemaVersion: 4,
    updatedAt: Date.now(),
  };
}

export function answeredCount(attempt: Pick<InterviewSession, 'answers'>) {
  return Object.keys(attempt.answers).length;
}

export function beginAnswerRetry(session: InterviewSession, questionId: string) {
  const currentIndex = session.questions.findIndex(({ id }) => id === questionId);
  const answer = session.answers[questionId];
  if (currentIndex < 0 || !answer?.answer || !canReplaceAnswer(session, questionId)) return null;
  return {
    ...session,
    currentIndex,
    draft: answer.answer,
    retryQuestionId: questionId,
  };
}

export function canReplaceAnswer(session: InterviewSession, questionId: string) {
  const currentIndex = session.questions.findIndex(({ id }) => id === questionId);
  const answer = session.answers[questionId];
  if (currentIndex < 0 || !answer?.turnId || !answer.answerRevision) return false;
  return session.questions.slice(currentIndex + 1).every(({ id }) =>
    !session.answers[id] && !session.skippedQuestionIds?.includes(id));
}

export function completedCoachSnapshots(answers: InterviewSession['answers']) {
  return Object.fromEntries(Object.values(answers).flatMap((answer) => {
    if (!answer.turnId || answer.coachFeedbackStatus !== 'ready'
      || !answer.observations?.length || !answer.coachFeedback) return [];
    return [[answer.turnId, {
      status: 'completed' as const,
      observations: answer.observations,
      feedback: answer.coachFeedback,
    }]];
  }));
}

export function commitAnswerRetry(
  session: InterviewSession,
  questionId: string,
  replacement: AnswerAttempt,
) {
  const answer = session.answers[questionId];
  if (!answer || session.retryQuestionId !== questionId) return session;
  const { previousAttempts = [], ...committed } = answer;
  return {
    ...session,
    retryQuestionId: undefined,
    draft: '',
    answers: {
      ...session.answers,
      [questionId]: {
        ...replacement,
        previousAttempts: [...previousAttempts, committed],
      },
    },
  };
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('This browser does not support local interview storage.'));
      return;
    }

    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onerror = () => reject(request.error ?? new Error('Could not open saved interviews.'));
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

export async function saveAttempt(attempt: SavedAttempt): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).put(attempt);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Could not save this interview.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Could not save this interview.'));
    });
  } finally {
    database.close();
  }
}

export async function listAttempts(): Promise<SavedAttempt[]> {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).getAll();
      let attempts: SavedAttempt[] = [];
      request.onsuccess = () => {
        attempts = request.result.map(migrateSavedAttempt);
      };
      request.onerror = () => reject(request.error ?? new Error('Could not read saved interviews.'));
      transaction.oncomplete = () => {
        resolve(attempts.sort((first, second) => second.updatedAt - first.updatedAt));
      };
      transaction.onerror = () => reject(transaction.error ?? new Error('Could not read saved interviews.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Could not read saved interviews.'));
    });
  } finally {
    database.close();
  }
}

export async function deleteAttempt(id: string): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).delete(id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Could not delete this interview.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Could not delete this interview.'));
    });
  } finally {
    database.close();
  }
}
