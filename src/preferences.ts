import { DEFAULT_SETTINGS, type Character, type InterviewSettings } from './attempts';
import type { ProviderSettings } from '../desktop/contracts';

type LocalStore = Pick<Storage, 'getItem' | 'setItem'>;

const SETTINGS_KEY = 'interview-coach-settings';
const LOOPS_KEY = 'interview-coach-loops-open';
const PROVIDER_SETTINGS_KEY = 'interview-coach-provider-settings';
const characters: Character[] = ['supportive', 'neutral', 'challenging'];

export const DEFAULT_PROVIDER_SETTINGS: ProviderSettings = {
  responsesEndpoint: '',
  responsesDeployment: '',
  decisionEndpoint: '',
  decisionDeployment: 'Decision-1',
  speechEndpoint: '',
  speechRegion: '',
  speechLocale: 'en-US',
  speechVoice: 'en-US-Harper:MAI-Voice-2-Preview',
};

function providerSettings(value: unknown, defaults: ProviderSettings): ProviderSettings {
  if (!value || typeof value !== 'object') return { ...defaults };
  const saved = value as Partial<ProviderSettings>;
  return {
    responsesEndpoint: typeof saved.responsesEndpoint === 'string' ? saved.responsesEndpoint.slice(0, 500) : defaults.responsesEndpoint,
    responsesDeployment: typeof saved.responsesDeployment === 'string' ? saved.responsesDeployment.slice(0, 128) : defaults.responsesDeployment,
    decisionEndpoint: typeof saved.decisionEndpoint === 'string' ? saved.decisionEndpoint.slice(0, 500) : defaults.decisionEndpoint,
    decisionDeployment: typeof saved.decisionDeployment === 'string' ? saved.decisionDeployment.slice(0, 128) : defaults.decisionDeployment,
    speechEndpoint: typeof saved.speechEndpoint === 'string' ? saved.speechEndpoint.slice(0, 500) : defaults.speechEndpoint,
    speechRegion: typeof saved.speechRegion === 'string' ? saved.speechRegion.slice(0, 63) : defaults.speechRegion,
    speechLocale: typeof saved.speechLocale === 'string' && /^[a-z]{2}-[A-Z]{2}$/.test(saved.speechLocale)
      ? saved.speechLocale
      : defaults.speechLocale,
    speechVoice: typeof saved.speechVoice === 'string' && /^[A-Za-z0-9:._-]{1,120}$/.test(saved.speechVoice)
      ? saved.speechVoice
      : defaults.speechVoice,
  };
}

export function loadProviderSettings(defaults: ProviderSettings = DEFAULT_PROVIDER_SETTINGS, storage?: LocalStore): ProviderSettings {
  try {
    const saved: unknown = JSON.parse((storage ?? globalThis.localStorage).getItem(PROVIDER_SETTINGS_KEY) ?? 'null');
    return providerSettings(saved, defaults);
  } catch {
    return { ...defaults };
  }
}

export function saveProviderSettings(settings: ProviderSettings, storage?: LocalStore) {
  try {
    const metadata = providerSettings(settings, DEFAULT_PROVIDER_SETTINGS);
    (storage ?? globalThis.localStorage).setItem(PROVIDER_SETTINGS_KEY, JSON.stringify(metadata));
  } catch {
    // Keep the app usable when browser storage is blocked.
  }
}

export function loadSettings(storage?: LocalStore): InterviewSettings {
  try {
    const store = storage ?? globalThis.localStorage;
    const saved: unknown = JSON.parse(store.getItem(SETTINGS_KEY) ?? 'null');
    if (!saved || typeof saved !== 'object') return { ...DEFAULT_SETTINGS };
    const value = saved as Partial<InterviewSettings>;
    return {
      voiceURI: typeof value.voiceURI === 'string' ? value.voiceURI : '',
      character: characters.includes(value.character as Character) ? value.character as Character : 'supportive',
      cueSoundsEnabled: typeof value.cueSoundsEnabled === 'boolean'
        ? value.cueSoundsEnabled
        : DEFAULT_SETTINGS.cueSoundsEnabled,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: InterviewSettings, storage?: LocalStore) {
  try {
    (storage ?? globalThis.localStorage).setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Keep the app usable when browser storage is blocked.
  }
}

export function loadLoopsOpen(storage?: LocalStore) {
  try {
    return (storage ?? globalThis.localStorage).getItem(LOOPS_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveLoopsOpen(open: boolean, storage?: LocalStore) {
  try {
    (storage ?? globalThis.localStorage).setItem(LOOPS_KEY, String(open));
  } catch {
    // Keep the app usable when browser storage is blocked.
  }
}
