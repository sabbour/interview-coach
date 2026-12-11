import { QUESTIONS, type Question } from './data';
import type { PrepareReply, ProviderSettings } from '../desktop/contracts';
import {
  DEFAULT_MAX_FOLLOW_UPS_PER_QUESTION,
  MAX_FOLLOW_UPS_PER_QUESTION,
} from './agent/types';

export type Packet = {
  id?: string;
  name: string;
  text: string;
  file: File;
  contentHash?: string;
  extractionTruncated?: boolean;
  extractionError?: string;
};

export type AnswerResult = {
  answer: string;
  covered: string[];
  turnId?: string;
  answerRevision?: string;
  coverageStatus?: 'pending' | 'decision' | 'coach' | 'unavailable';
  coachFeedbackStatus?: 'pending' | 'ready' | 'unavailable';
  coachFeedback?: { strength: string | null; improvement: string | null };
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
  packet: Packet[];
  questions: Question[];
  currentIndex: number;
  answers: Record<string, AnswerResult>;
  suggestedApproaches?: Record<string, { key: string; text: string }>;
  draft: string;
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
  sourceCount?: number;
  sourceStatus?: PrepareReply['sourceStatus'];
  agentWarnings?: PrepareReply['warnings'];
  sampleMode?: boolean;
};

export type SavedAttempt = InterviewSession & {
  schemaVersion: 2;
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

export function migrateSavedAttempt(value: unknown): SavedAttempt {
  const attempt = value as InterviewSession & { updatedAt: number; schemaVersion?: number };
  const hadProbeLimit = attempt.settings
    && typeof attempt.settings.maxFollowUpsPerQuestion === 'number';
  return {
    ...attempt,
    settings: {
      ...normalizeInterviewSettings(attempt.settings),
      ...(!hadProbeLimit ? { maxFollowUpsPerQuestion: 1 } : {}),
    },
    schemaVersion: 2,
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
): InterviewSession {
  return {
    id: createAttemptId(),
    brief,
    role,
    interviewType,
    packet,
    questions: structuredClone(questions),
    currentIndex: 0,
    answers: {},
    draft: '',
    settings: normalizeInterviewSettings(settings),
    createdAt: Date.now(),
  };
}

export function toSavedAttempt(session: InterviewSession, draft: string): SavedAttempt {
  return {
    ...session,
    draft,
    settings: normalizeInterviewSettings(session.settings),
    schemaVersion: 2,
    updatedAt: Date.now(),
  };
}

export function answeredCount(attempt: Pick<InterviewSession, 'answers'>) {
  return Object.keys(attempt.answers).length;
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
