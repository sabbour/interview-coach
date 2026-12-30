import { describe, expect, it } from 'vitest';
import { assertProviderSettings, migrateDecisionEnabledDefault } from '../desktop/contracts';
import { DEFAULT_SETTINGS } from './attempts';
import {
  DEFAULT_PROVIDER_SETTINGS,
  loadLoopsOpen,
  loadMicrophoneDeviceId,
  loadProviderSettings,
  normalizeProviderSettings,
  loadSettings,
  saveLoopsOpen,
  saveMicrophoneDeviceId,
  saveProviderSettings,
  saveSettings,
} from './preferences';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
    clear: () => { values.clear(); },
    key: (index) => Array.from(values.keys())[index] ?? null,
    get length() { return values.size; },
  };
}

describe('browser preferences', () => {
  it('stores settings and the interview-loop state', () => {
    const storage = memoryStorage();
    const settings = {
      ...DEFAULT_SETTINGS,
      character: 'challenging' as const,
      cueSoundsEnabled: false,
      maxFollowUpsPerQuestion: 2,
    };

    saveSettings(settings, storage);
    saveLoopsOpen(true, storage);

    expect(loadSettings(storage)).toEqual(settings);
    expect(loadLoopsOpen(storage)).toBe(true);
  });

  it('migrates legacy voice preferences', () => {
    const storage = memoryStorage();
    storage.setItem('interview-coach-settings', JSON.stringify({
      voiceURI: 'legacy-local',
      character: 'neutral',
      cueSoundsEnabled: false,
    }));

    expect(loadSettings(storage)).toEqual({
      interviewerVoiceURI: 'legacy-local',
      coachVoiceURI: '',
      character: 'neutral',
      cueSoundsEnabled: false,
      maxFollowUpsPerQuestion: 3,
    });

  });

  it('uses the default probe limit for old settings and bounds invalid saved values', () => {
    const storage = memoryStorage();
    storage.setItem('interview-coach-settings', JSON.stringify({ character: 'neutral' }));
    expect(loadSettings(storage).maxFollowUpsPerQuestion).toBe(3);

    storage.setItem('interview-coach-settings', JSON.stringify({
      ...DEFAULT_SETTINGS,
      maxFollowUpsPerQuestion: 99,
    }));
    expect(loadSettings(storage).maxFollowUpsPerQuestion).toBe(5);
  });

  it('stores the microphone device independently from interview settings', () => {
    const storage = memoryStorage();
    expect(loadMicrophoneDeviceId(storage)).toBe('');
    saveMicrophoneDeviceId('usb-microphone-2', storage);
    expect(loadMicrophoneDeviceId(storage)).toBe('usb-microphone-2');
    saveMicrophoneDeviceId('bad value with spaces', storage);
    expect(loadMicrophoneDeviceId(storage)).toBe('');
  });

  it('stores nonsecret provider settings and uses environment defaults for missing fields', () => {
    const storage = memoryStorage();
    const defaults = { ...DEFAULT_PROVIDER_SETTINGS, responsesEndpoint: 'https://resource.services.ai.azure.com/' };
    const settings = { ...defaults, responsesDeployment: 'interview-model', speechLocale: 'fr-FR' };
    saveProviderSettings(settings, storage);
    expect(loadProviderSettings(defaults, storage)).toEqual(settings);
    const withUnexpectedKey = { ...settings, apiKey: 'must-not-persist' } as typeof settings;
    saveProviderSettings(withUnexpectedKey, storage);
    expect(storage.getItem('interview-coach-provider-settings')).not.toContain('must-not-persist');
    expect(loadProviderSettings(defaults, storage)).toEqual(settings);
    expect(loadProviderSettings(defaults, {
      ...storage,
      getItem: () => JSON.stringify({ speechVoice: 'bad voice', speechEndpoint: 'https://speech.example.com' }),
    })).toMatchObject({
      responsesEndpoint: defaults.responsesEndpoint,
      speechEndpoint: 'https://speech.example.com',
      speechVoice: defaults.speechVoice,
      speechCoachVoice: defaults.speechCoachVoice,
      decisionCoverageEnabled: true,
    });
  });

  it('keeps saved MAI voice IDs instead of silently migrating them', () => {
    const storage = memoryStorage();
    storage.setItem('interview-coach-provider-settings', JSON.stringify({
      speechVoice: 'en-US-Harper:MAI-Voice-2-Preview',
      speechCoachVoice: 'en-US-Sage:MAI-Voice-2-Preview',
    }));
    const settings = loadProviderSettings(DEFAULT_PROVIDER_SETTINGS, storage);
    expect(settings.speechVoice).toBe('en-US-Harper:MAI-Voice-2-Preview');
    expect(settings.speechCoachVoice).toBe('en-US-Sage:MAI-Voice-2-Preview');
  });

  it('migrates a local variant and keeps both providers when the selection changes', () => {
    const storage = memoryStorage();
    storage.setItem('interview-coach-provider-settings', JSON.stringify({
      responsesEndpoint: 'http://127.0.0.1:54722/v1',
      responsesDeployment: 'qwen-generic-gpu:2',
    }));
    const local = loadProviderSettings(DEFAULT_PROVIDER_SETTINGS, storage);
    expect(local).toMatchObject({
      modelProvider: 'local', localManaged: true, localDeployment: 'qwen-generic-gpu:2',
      responsesEndpoint: '', responsesDeployment: '',
    });
    const azure = {
      ...local, modelProvider: 'azure' as const,
      responsesEndpoint: 'https://resource.example.com/', responsesDeployment: 'azure-model',
    };
    saveProviderSettings(azure, storage);
    expect(loadProviderSettings(DEFAULT_PROVIDER_SETTINGS, storage)).toEqual(azure);
    const switchedBack = { ...azure, modelProvider: 'local' as const };
    saveProviderSettings(switchedBack, storage);
    expect(loadProviderSettings(DEFAULT_PROVIDER_SETTINGS, storage)).toEqual(switchedBack);
    assertProviderSettings(switchedBack);
  });

  it('defaults new and missing Decision preferences to On', () => {
    const storage = memoryStorage();
    expect(loadProviderSettings(DEFAULT_PROVIDER_SETTINGS, storage).decisionCoverageEnabled).toBe(true);
    storage.setItem('interview-coach-provider-settings', JSON.stringify({
      decisionEndpoint: 'https://resource.services.ai.azure.com/',
      decisionDeployment: 'Decision-1',
    }));
    expect(loadProviderSettings(DEFAULT_PROVIDER_SETTINGS, storage).decisionCoverageEnabled).toBe(true);
  });

  it('round-trips independent custom routes without retaining URL credentials or tokens', () => {
    const storage = memoryStorage();
    const settings = { ...DEFAULT_PROVIDER_SETTINGS, modelProvider: 'custom' as const, decisionProvider: 'local' as const,
      customEndpoint: 'https://chat.example/v1', customDeployment: 'interview-model',
      customDecisionEndpoint: 'https://judge.example/v1', customDecisionDeployment: 'judge-model',
      localDecisionModel: 'local-judge', responsesDeployment: 'saved-azure-model' };
    saveProviderSettings(settings, storage);
    expect(loadProviderSettings(DEFAULT_PROVIDER_SETTINGS, storage)).toEqual(settings);
    saveProviderSettings({ ...settings, customEndpoint: 'https://example.com/v1?token=synthetic-token' }, storage);
    expect(storage.getItem('interview-coach-provider-settings')).not.toContain('synthetic-token');
  });

  it('migrates stale custom selections without valid endpoints back to Azure independently', () => {
    const storage = memoryStorage();
    storage.setItem('interview-coach-provider-settings', JSON.stringify({
      modelProvider: 'custom', decisionProvider: 'custom',
      responsesDeployment: 'saved-azure', customDeployment: 'unfinished-model',
    }));
    expect(loadProviderSettings(DEFAULT_PROVIDER_SETTINGS, storage)).toMatchObject({
      modelProvider: 'azure', decisionProvider: 'azure', responsesDeployment: 'saved-azure',
      customDeployment: 'unfinished-model',
    });
    const mixed = normalizeProviderSettings({ ...DEFAULT_PROVIDER_SETTINGS, modelProvider: 'custom',
      customEndpoint: 'https://chat.example/v1', decisionProvider: 'custom', customDecisionEndpoint: 'http://invalid.example' });
    expect(mixed.modelProvider).toBe('custom');
    expect(mixed.decisionProvider).toBe('azure');
  });

  it('migrates legacy Off with a saved Decision key and preserves a later manual Off', () => {
    const storage = memoryStorage();
    const endpoint = 'https://resource.services.ai.azure.com/';
    storage.setItem('interview-coach-provider-settings', JSON.stringify({
      decisionEndpoint: endpoint,
      decisionCoverageEnabled: false,
    }));
    const legacy = loadProviderSettings(DEFAULT_PROVIDER_SETTINGS, storage);
    expect(migrateDecisionEnabledDefault(legacy, false)).toBe(legacy);
    expect(migrateDecisionEnabledDefault({ ...legacy, decisionEndpoint: '' }, true).decisionCoverageEnabled).toBe(false);

    const migrated = migrateDecisionEnabledDefault(legacy, true);
    expect(migrated).toMatchObject({ decisionCoverageEnabled: true, decisionEnabledDefaultV2: true });
    const manualOff = { ...migrated, decisionCoverageEnabled: false };
    assertProviderSettings(manualOff);
    saveProviderSettings(manualOff, storage);
    const reloaded = loadProviderSettings(DEFAULT_PROVIDER_SETTINGS, storage);
    expect(migrateDecisionEnabledDefault(reloaded, true)).toBe(reloaded);
    expect(reloaded).toEqual(manualOff);
  });

  it('uses defaults when storage reads or writes fail', () => {
    const blockedStorage = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
    };

    expect(loadSettings(blockedStorage)).toEqual(DEFAULT_SETTINGS);
    expect(loadLoopsOpen(blockedStorage)).toBe(false);
    expect(() => saveSettings(DEFAULT_SETTINGS, blockedStorage)).not.toThrow();
    expect(() => saveLoopsOpen(true, blockedStorage)).not.toThrow();
  });
});
