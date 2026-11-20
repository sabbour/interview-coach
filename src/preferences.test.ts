import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from './attempts';
import {
  DEFAULT_PROVIDER_SETTINGS,
  loadLoopsOpen,
  loadProviderSettings,
  loadSettings,
  saveLoopsOpen,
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
    const settings = { ...DEFAULT_SETTINGS, character: 'challenging' as const, cueSoundsEnabled: false };

    saveSettings(settings, storage);
    saveLoopsOpen(true, storage);

    expect(loadSettings(storage)).toEqual(settings);
    expect(loadLoopsOpen(storage)).toBe(true);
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
    });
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
