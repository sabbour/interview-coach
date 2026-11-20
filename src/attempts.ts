import { QUESTIONS, type Question } from './data';
import type { ProviderSettings } from '../desktop/contracts';

export type Packet = {
  name: string;
  text: string;
  file: File;
};

export type AnswerResult = {
  answer: string;
  covered: string[];
  turnId?: string;
  answerRevision?: string;
};

export type Character = 'supportive' | 'neutral' | 'challenging';

export type InterviewSettings = {
  voiceURI: string;
  character: Character;
  cueSoundsEnabled: boolean;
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
};

export type SavedAttempt = InterviewSession & {
  schemaVersion: 1;
  updatedAt: number;
};

export const DEFAULT_SETTINGS: InterviewSettings = {
  voiceURI: '',
  character: 'supportive',
  cueSoundsEnabled: true,
};

const DATABASE_NAME = 'interview-coach';
const DATABASE_VERSION = 1;
const STORE_NAME = 'attempts';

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
    settings: { ...settings },
    createdAt: Date.now(),
  };
}

export function toSavedAttempt(session: InterviewSession, draft: string): SavedAttempt {
  return {
    ...session,
    draft,
    schemaVersion: 1,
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
        attempts = request.result;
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
