import { DEFAULT_SETTINGS, normalizeInterviewSettings, type InterviewSettings } from './attempts';
import { isCustomEndpoint, isLoopbackFoundryEndpoint, type ProviderSettings } from '../desktop/contracts';

type LocalStore = Pick<Storage, 'getItem' | 'setItem'>;

const SETTINGS_KEY = 'interview-coach-settings';
const LOOPS_KEY = 'interview-coach-loops-open';
const PROVIDER_SETTINGS_KEY = 'interview-coach-provider-settings';
const MICROPHONE_DEVICE_KEY = 'interview-coach-microphone-device';
const CONSENT_KEY = 'interview-coach-custom-endpoint-consent';

export type EndpointConsent = Partial<Record<'inference' | 'decision', string>>;

export function loadEndpointConsent(storage?: LocalStore): EndpointConsent {
  try {
    const value = JSON.parse((storage ?? globalThis.localStorage).getItem(CONSENT_KEY) ?? '{}');
    return Object.fromEntries((['inference', 'decision'] as const)
      .filter(role => typeof value?.[role] === 'string' && isCustomEndpoint(value[role]))
      .map(role => [role, value[role]]));
  } catch { return {}; }
}

export function saveEndpointConsent(consent: EndpointConsent, storage?: LocalStore) {
  try {
    (storage ?? globalThis.localStorage).setItem(CONSENT_KEY, JSON.stringify(consent));
  } catch { /* Consent still applies to this session. */ }
}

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
  const legacyLocal = saved.modelProvider === undefined
    && typeof saved.responsesEndpoint === 'string'
    && isLoopbackFoundryEndpoint(saved.responsesEndpoint);
  const customFields = { ...defaults, ...saved };
  const provider = saved.modelProvider === 'custom'
    ? (isCustomEndpoint(customFields.customEndpoint ?? '') ? 'custom' : 'azure')
    : saved.modelProvider === 'local' || legacyLocal ? 'local'
    : saved.modelProvider === 'azure'
      || (defaults.modelProvider === 'local' && typeof saved.responsesEndpoint === 'string') ? 'azure' : defaults.modelProvider;
  const localEndpoint = legacyLocal ? saved.responsesEndpoint : saved.localEndpoint ?? defaults.localEndpoint;
  const localDeployment = legacyLocal ? saved.responsesDeployment : saved.localDeployment ?? defaults.localDeployment;
  // Older versions stored SDK selections as a loopback /v1 URL and a full variant ID.
  const legacyManaged = legacyLocal && /\/v1\/?$/.test(localEndpoint ?? '')
    && /-(?:cpu|gpu|npu):\d+$/i.test(localDeployment ?? '');
  return {
    ...(provider ? { modelProvider: provider } : {}),
    ...(saved.localWebSearch === true ? { localWebSearch: true } : {}),
    ...(saved.foundrySearch === 'duckduckgo' ? { foundrySearch: 'duckduckgo' } : {}),
    ...Object.fromEntries((['customDisplayName', 'customDecisionDisplayName'] as const)
      .filter(key => typeof customFields[key] === 'string').map(key => [key, customFields[key]!.slice(0, 100)])),
    ...Object.fromEntries((['customWireApi', 'customDecisionWireApi'] as const)
      .filter(key => customFields[key] === 'completions' || customFields[key] === 'responses').map(key => [key, customFields[key]])),
    ...(typeof localEndpoint === 'string' && !legacyManaged ? { localEndpoint: localEndpoint.slice(0, 500) } : {}),
    ...(typeof localDeployment === 'string' ? { localDeployment: localDeployment.slice(0, 128) } : {}),
    ...(saved.localManaged === true || legacyManaged
      || (defaults.localManaged && saved.localDeployment === undefined && !legacyLocal) ? { localManaged: true } : {}),
    ...(saved.decisionProvider === 'local' || saved.decisionProvider === 'azure'
      ? { decisionProvider: saved.decisionProvider }
      : saved.decisionProvider === 'custom'
        ? { decisionProvider: isCustomEndpoint(customFields.customDecisionEndpoint ?? '') ? 'custom' : 'azure' }
        : {}),
    ...Object.fromEntries((['customEndpoint', 'customDecisionEndpoint'] as const)
      .filter(key => typeof customFields[key] === 'string' && customFields[key].length <= 500 && isCustomEndpoint(customFields[key]))
      .map(key => [key, customFields[key]])),
    ...Object.fromEntries((['customDeployment', 'customDecisionDeployment'] as const)
      .filter(key => typeof customFields[key] === 'string').map(key => [key, customFields[key]!.slice(0, 128)])),
    ...(typeof saved.localDecisionModel === 'string' ? { localDecisionModel: saved.localDecisionModel.slice(0, 128) } : {}),
    responsesEndpoint: !legacyLocal && typeof saved.responsesEndpoint === 'string'
      ? saved.responsesEndpoint.slice(0, 500) : defaults.responsesEndpoint,
    responsesDeployment: !legacyLocal && typeof saved.responsesDeployment === 'string'
      ? saved.responsesDeployment.slice(0, 128) : defaults.responsesDeployment,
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
  const normalizedDefaults = normalizeProviderSettings(defaults);
  try {
    const saved: unknown = JSON.parse((storage ?? globalThis.localStorage).getItem(PROVIDER_SETTINGS_KEY) ?? 'null');
    return normalizeProviderSettings(saved, normalizedDefaults);
  } catch {
    return normalizedDefaults;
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
