import { DEFAULT_SETTINGS, normalizeInterviewSettings, type InterviewSettings } from './attempts';
import type { ProviderSettings } from '../desktop/contracts';

type LocalStore = Pick<Storage, 'getItem' | 'setItem'>;

const SETTINGS_KEY = 'interview-coach-settings';
const LOOPS_KEY = 'interview-coach-loops-open';
const PROVIDER_SETTINGS_KEY = 'interview-coach-provider-settings';
const MICROPHONE_DEVICE_KEY = 'interview-coach-microphone-device';

export const DEFAULT_PROVIDER_SETTINGS: ProviderSettings = {
  responsesEndpoint: '',
  responsesDeployment: '',
  decisionEndpoint: '',
  decisionDeployment: 'Decision-1',
  decisionCoverageEnabled: true,
  speechEndpoint: '',
  speechRegion: '',
  speechLocale: 'en-US',
  speechVoice: 'en-US-Harper:MAI-Voice-2.1',
  speechCoachVoice: 'en-US-Sage:MAI-Voice-2.1',
};

export function normalizeProviderSettings(
  value: unknown,
  defaults: ProviderSettings = DEFAULT_PROVIDER_SETTINGS,
): ProviderSettings {
  if (!value || typeof value !== 'object') return { ...defaults };
  const saved = value as Partial<ProviderSettings>;
  return {
    responsesEndpoint: typeof saved.responsesEndpoint === 'string' ? saved.responsesEndpoint.slice(0, 500) : defaults.responsesEndpoint,
    responsesDeployment: typeof saved.responsesDeployment === 'string' ? saved.responsesDeployment.slice(0, 128) : defaults.responsesDeployment,
    decisionEndpoint: typeof saved.decisionEndpoint === 'string' ? saved.decisionEndpoint.slice(0, 500) : defaults.decisionEndpoint,
    decisionDeployment: typeof saved.decisionDeployment === 'string' ? saved.decisionDeployment.slice(0, 128) : defaults.decisionDeployment,
    decisionCoverageEnabled: typeof saved.decisionCoverageEnabled === 'boolean'
      ? saved.decisionCoverageEnabled
      : defaults.decisionCoverageEnabled,
    ...(saved.decisionEnabledDefaultV2 === true ? { decisionEnabledDefaultV2: true } : {}),
    speechEndpoint: typeof saved.speechEndpoint === 'string' ? saved.speechEndpoint.slice(0, 500) : defaults.speechEndpoint,
    speechRegion: typeof saved.speechRegion === 'string' ? saved.speechRegion.slice(0, 63) : defaults.speechRegion,
    speechLocale: typeof saved.speechLocale === 'string' && /^[a-z]{2}-[A-Z]{2}$/.test(saved.speechLocale)
      ? saved.speechLocale
      : defaults.speechLocale,
    speechVoice: typeof saved.speechVoice === 'string' && /^[A-Za-z0-9:._-]{1,120}$/.test(saved.speechVoice)
      ? saved.speechVoice
      : defaults.speechVoice,
    speechCoachVoice: typeof saved.speechCoachVoice === 'string'
      && /^[A-Za-z0-9:._-]{1,120}$/.test(saved.speechCoachVoice)
      ? saved.speechCoachVoice
      : defaults.speechCoachVoice,
  };
}

export function loadProviderSettings(defaults: ProviderSettings = DEFAULT_PROVIDER_SETTINGS, storage?: LocalStore): ProviderSettings {
  try {
    const saved: unknown = JSON.parse((storage ?? globalThis.localStorage).getItem(PROVIDER_SETTINGS_KEY) ?? 'null');
    return normalizeProviderSettings(saved, defaults);
  } catch {
    return { ...defaults };
  }
}

export function saveProviderSettings(settings: ProviderSettings, storage?: LocalStore) {
  try {
    const metadata = normalizeProviderSettings(settings, DEFAULT_PROVIDER_SETTINGS);
    (storage ?? globalThis.localStorage).setItem(PROVIDER_SETTINGS_KEY, JSON.stringify(metadata));
  } catch {
    // Keep the app usable when browser storage is blocked.
  }
}

export function loadSettings(storage?: LocalStore): InterviewSettings {
  try {
    const store = storage ?? globalThis.localStorage;
    const saved: unknown = JSON.parse(store.getItem(SETTINGS_KEY) ?? 'null');
    return normalizeInterviewSettings(saved);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: InterviewSettings, storage?: LocalStore) {
  try {
    (storage ?? globalThis.localStorage).setItem(
      SETTINGS_KEY,
      JSON.stringify(normalizeInterviewSettings(settings)),
    );
  } catch {
    // Keep the app usable when browser storage is blocked.
  }
}

export function loadMicrophoneDeviceId(storage?: LocalStore) {
  try {
    const value = (storage ?? globalThis.localStorage).getItem(MICROPHONE_DEVICE_KEY) ?? '';
    return value.length <= 512 && /^[A-Za-z0-9._:-]*$/.test(value) ? value : '';
  } catch {
    return '';
  }
}

export function saveMicrophoneDeviceId(deviceId: string, storage?: LocalStore) {
  try {
    const value = deviceId.length <= 512 && /^[A-Za-z0-9._:-]*$/.test(deviceId) ? deviceId : '';
    (storage ?? globalThis.localStorage).setItem(MICROPHONE_DEVICE_KEY, value);
  } catch {
    // Keep capture available with the system default when storage is blocked.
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
