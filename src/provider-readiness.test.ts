import { describe, expect, it } from 'vitest';
import { DEFAULT_PROVIDER_SETTINGS } from './preferences';
import { activeModelConnection, customConnectionIssue, isFoundryReady } from './provider-readiness';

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

  it('requires separate destination consent for custom inference and enabled Decision, but no key', () => {
    const custom = { ...settings, modelProvider: 'custom' as const, decisionProvider: 'custom' as const,
      customEndpoint: 'https://chat.example/v1', customDeployment: 'interview',
      customDecisionEndpoint: 'https://judge.example/v1', customDecisionDeployment: 'grade' };
    expect(isFoundryReady(custom, { endpoint: '', configured: false })).toBe(true);
    expect(activeModelConnection(custom).endpoint).toBe(custom.customEndpoint);
    expect(customConnectionIssue(custom, {})).toContain('chat.example');
    const consent = { inference: custom.customEndpoint };
    expect(customConnectionIssue(custom, consent)).toBe('');
    expect(customConnectionIssue(custom, consent, true)).toContain('judge.example');
    expect(customConnectionIssue({ ...custom, decisionCoverageEnabled: false }, consent, true)).toBe('');
    expect(customConnectionIssue({ ...custom, customEndpoint: 'http://chat.example/v1' }, consent)).toContain('valid base URL');
  });

  it('routes only the selected provider and waits for a managed model to start', () => {
    const local = {
      ...settings,
      modelProvider: 'local' as const,
      localManaged: true as const,
      localEndpoint: 'http://127.0.0.1:1111/v1',
      localDeployment: 'model-generic-npu:1',
    };
    const savedKey = { endpoint: settings.responsesEndpoint, configured: true };
    const newEndpoint = 'http://127.0.0.1:2222/v1';
    expect(isFoundryReady(local, savedKey)).toBe(false);
    expect(isFoundryReady(local, savedKey, newEndpoint)).toBe(true);
    expect(activeModelConnection(local, newEndpoint)).toEqual({
      provider: 'local', endpoint: newEndpoint, deployment: local.localDeployment,
    });
    const azure = { ...local, modelProvider: 'azure' as const };
    expect(activeModelConnection(azure, newEndpoint)).toEqual({
      provider: 'azure', endpoint: settings.responsesEndpoint, deployment: settings.responsesDeployment,
    });
    expect(isFoundryReady(azure, { ...savedKey, configured: false }, newEndpoint)).toBe(false);
    expect(activeModelConnection({ ...azure, modelProvider: 'local' }, newEndpoint)).toEqual({
      provider: 'local', endpoint: newEndpoint, deployment: local.localDeployment,
    });
  });
});
