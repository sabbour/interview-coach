import { describe, expect, it } from 'vitest';
import { DEFAULT_PROVIDER_SETTINGS } from './preferences';
import { isFoundryReady } from './provider-readiness';

describe('Foundry readiness', () => {
  const settings = {
    ...DEFAULT_PROVIDER_SETTINGS,
    responsesEndpoint: 'https://resource.cognitiveservices.azure.com/',
    responsesDeployment: 'interview-model',
  };

  it('requires endpoint, deployment, and the exact saved endpoint key', () => {
    expect(isFoundryReady(settings, { endpoint: settings.responsesEndpoint, configured: true })).toBe(true);
    expect(isFoundryReady(
      { ...settings, responsesDeployment: '' },
      { endpoint: settings.responsesEndpoint, configured: true },
    )).toBe(false);
    expect(isFoundryReady(
      settings,
      { endpoint: settings.responsesEndpoint, configured: false },
    )).toBe(false);
    expect(isFoundryReady(
      settings,
      { endpoint: 'https://other.cognitiveservices.azure.com/', configured: true },
    )).toBe(false);
  });

  it('allows a configured loopback model without a saved key', () => {
    const localSettings = {
      ...settings,
      responsesEndpoint: 'http://127.0.0.1:54722/v1/chat/completions',
      responsesDeployment: 'qwen3-vl-8b-instruct',
    };
    expect(isFoundryReady(localSettings, {
      endpoint: localSettings.responsesEndpoint,
      configured: false,
    })).toBe(true);
  });
});
