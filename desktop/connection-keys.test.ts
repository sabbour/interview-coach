import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ConnectionKeyRequest, ProviderSettings } from './contracts';
import {
  canonicalConnectionEndpoint,
  captureInterviewSecrets,
  ConnectionKeyManager,
  connectionSecretTarget,
} from './connection-keys';
import type { SecretStore } from './secret-store';

class FakeSecretStore implements SecretStore {
  readonly values = new Map<string, string>();
  reads: string[] = [];

  async get(target: string) {
    this.reads.push(target);
    return this.values.get(target) ?? null;
  }

  async set(target: string, secret: string) {
    this.values.set(target, secret);
  }

  async delete(target: string) {
    this.values.delete(target);
  }
}

const settings: ProviderSettings = {
  responsesEndpoint: '',
  responsesDeployment: '',
  decisionEndpoint: '',
  decisionDeployment: 'Decision-1',
  decisionCoverageEnabled: false,
  speechEndpoint: '',
  speechRegion: '',
  speechLocale: 'en-US',
  speechVoice: 'en-US-Harper:MAI-Voice-2-Preview',
  speechCoachVoice: 'en-US-Sage:MAI-Voice-2-Preview',
};

describe('connection key storage', () => {
  it('scopes custom credentials by role and full base path, including keyless models', async () => {
    const keys = new ConnectionKeyManager(new FakeSecretStore());
    const endpoint = 'https://models.example/api/v1';
    await keys.save({ service: 'custom-inference', endpoint, draftKey: 'test-inference' });
    const providers: ProviderSettings = { ...settings, modelProvider: 'custom', decisionProvider: 'custom',
      customEndpoint: `${endpoint}/`, customDeployment: 'vendor/chat', customDecisionEndpoint: endpoint,
      customDecisionDeployment: 'vendor/judge', decisionCoverageEnabled: true };
    const captured = await captureInterviewSecrets(providers, keys);
    expect(captured.foundry).toMatchObject({ key: 'test-inference', deployment: 'vendor/chat' });
    expect(captured.decision).toMatchObject({ key: null, deployment: 'vendor/judge' });
    await keys.save({ service: 'custom-decision', endpoint, draftKey: 'test-decision' });
    const switched = await captureInterviewSecrets({ ...providers, customEndpoint: endpoint + '/tenant' }, keys);
    expect(switched.foundry?.key).toBeNull();
    expect(switched.decision?.key).toBe('test-decision');
  });

  it('stores custom headers by role and endpoint and rejects reserved headers', async () => {
    const keys = new ConnectionKeyManager(new FakeSecretStore());
    const endpoint = 'https://provider.example/v1';
    expect(await keys.save({ service: 'custom-inference-headers', endpoint, draftKey: '{"X-Org":"tenant"}' })).toEqual({ ok: true });
    expect(await keys.save({ service: 'custom-decision-headers', endpoint, draftKey: '{"X-Org":"judge"}' })).toEqual({ ok: true });
    expect(await keys.save({ service: 'custom-decision-headers', endpoint, draftKey: '{"Authorization":"override"}' })).toMatchObject({ ok: false });
    const captured = await captureInterviewSecrets({ ...settings, modelProvider: 'custom', customEndpoint: endpoint, customDeployment: 'chat',
      customWireApi: 'responses', decisionProvider: 'custom', customDecisionEndpoint: endpoint,
      customDecisionDeployment: 'judge', customDecisionWireApi: 'completions', decisionCoverageEnabled: true }, keys);
    expect(captured.foundry).toMatchObject({ wireApi: 'responses', headers: { 'X-Org': 'tenant' } });
    expect(captured.decision).toMatchObject({ wireApi: 'completions', headers: { 'X-Org': 'judge' } });
  });

  it.each(['http://provider.example/v1', 'https://user:secret@provider.example', 'https://x.example/?key=test',
    'https://x.example/#fragment', 'https://127.1/v1', 'https://local.localhost'])('rejects unsafe custom base %s before credential lookup', async (endpoint) => {
    const store = new FakeSecretStore();
    expect(await new ConnectionKeyManager(store).status({ service: 'custom-inference', endpoint }))
      .toEqual({ configured: false, error: 'endpoint_invalid' });
    expect(store.reads).toEqual([]);
  });

  it('scopes keys to a canonical endpoint and keeps replaced endpoints separate', async () => {
    const store = new FakeSecretStore();
    const keys = new ConnectionKeyManager(store);
    const firstEndpoint = 'https://resource.cognitiveservices.azure.com/';
    const firstCanonical = canonicalConnectionEndpoint('foundry', firstEndpoint);
    const firstTarget = connectionSecretTarget('foundry', firstCanonical);

    expect(await keys.save({ service: 'foundry', endpoint: firstEndpoint, draftKey: 'first-key' }))
      .toEqual({ ok: true });
    expect(await keys.save({
      service: 'foundry',
      endpoint: 'https://other.cognitiveservices.azure.com',
      draftKey: 'replacement-key',
    })).toEqual({ ok: true });
    expect(await keys.resolve('foundry', firstEndpoint)).toMatchObject({
      target: firstTarget,
      key: 'first-key',
    });
    expect(await keys.resolve('foundry', 'https://other.cognitiveservices.azure.com'))
      .toMatchObject({ key: 'replacement-key' });
    expect(await keys.status({ service: 'foundry', endpoint: firstEndpoint })).toEqual({ configured: true });
    expect(await keys.remove({ service: 'foundry', endpoint: firstEndpoint })).toEqual({ ok: true });
    expect(await keys.resolve('foundry', firstEndpoint)).toMatchObject({ key: null });
    expect(await keys.resolve('foundry', 'https://other.cognitiveservices.azure.com'))
      .toMatchObject({ key: 'replacement-key' });
  });

  it('rejects invalid endpoints before it reads a key', async () => {
    const store = new FakeSecretStore();
    const keys = new ConnectionKeyManager(store);
    const request: ConnectionKeyRequest = { service: 'foundry', endpoint: 'https://example.net' };

    expect(await keys.status(request)).toEqual({ configured: false, error: 'endpoint_invalid' });
    expect(store.reads).toEqual([]);
    await expect(keys.resolve('speech', 'https://example.net')).rejects.toMatchObject({ code: 'endpoint_invalid' });
    expect(store.reads).toEqual([]);
  });

  it('allows keyless loopback Foundry endpoints without reading the secret store', async () => {
    const store = new FakeSecretStore();
    const keys = new ConnectionKeyManager(store);
    const endpoint = 'http://127.0.0.1:54722/v1/chat/completions';

    await expect(keys.status({ service: 'foundry', endpoint }))
      .resolves.toEqual({ configured: true });
    const captured = await captureInterviewSecrets({
      ...settings,
      responsesEndpoint: endpoint,
      responsesDeployment: 'qwen3-vl-8b-instruct',
    }, keys);
    expect(captured.foundry).toMatchObject({
      endpoint,
      key: null,
      deployment: 'qwen3-vl-8b-instruct',
    });
    expect(store.reads).toHaveLength(0);
  });

  it('keeps test drafts in memory and captures interview keys for the exact endpoint', async () => {
    const store = new FakeSecretStore();
    const keys = new ConnectionKeyManager(store);
    const endpoint = 'https://resource.cognitiveservices.azure.com';
    const canonicalEndpoint = canonicalConnectionEndpoint('foundry', endpoint);
    const target = connectionSecretTarget('foundry', canonicalEndpoint);
    store.values.set(target, 'saved-key');

    const draft = await keys.resolve('foundry', endpoint, 'draft-key');
    expect(draft.key).toBe('draft-key');
    expect(store.reads).toEqual([]);

    const captured = await captureInterviewSecrets({
      ...settings,
      responsesEndpoint: endpoint,
      responsesDeployment: 'gpt-test',
      decisionEndpoint: endpoint,
      speechEndpoint: 'https://eastus.tts.speech.microsoft.com',
    }, keys);
    expect(captured.foundry).toMatchObject({ endpoint: canonicalEndpoint, target, key: 'saved-key' });
    expect(captured.decision).toMatchObject({
      key: null,
      coverageEnabled: false,
    });
    expect(captured.speech).toMatchObject({
      key: null,
      coachVoice: settings.speechCoachVoice,
      settings: {
        speechEndpoint: 'https://eastus.tts.speech.microsoft.com/cognitiveservices/v1',
        speechRegion: '',
      },
    });
  });

  it('enables legacy Decision coverage for the exact saved endpoint and respects a later Off', async () => {
    const keys = new ConnectionKeyManager(new FakeSecretStore());
    const decisionEndpoint = 'https://resource.cognitiveservices.azure.com';
    const legacy = { ...settings, decisionEndpoint };
    await keys.save({ service: 'decision', endpoint: decisionEndpoint, draftKey: 'decision-key' });

    await expect(captureInterviewSecrets(legacy, keys)).resolves.toMatchObject({
      decision: { key: 'decision-key', coverageEnabled: true },
    });
    await expect(captureInterviewSecrets({ ...legacy, decisionEnabledDefaultV2: true }, keys)).resolves.toMatchObject({
      decision: { key: 'decision-key', coverageEnabled: false },
    });
    await expect(captureInterviewSecrets({ ...legacy, decisionEndpoint: 'https://example.net' }, keys))
      .resolves.toMatchObject({ decision: null });
  });

  it('keeps the saved Azure Decision key when switching to and from local Decision', async () => {
    const store = new FakeSecretStore();
    const keys = new ConnectionKeyManager(store);
    const decisionEndpoint = 'https://resource.cognitiveservices.azure.com';
    await keys.save({ service: 'decision', endpoint: decisionEndpoint, draftKey: 'decision-key' });
    const preferences = { ...settings, decisionEndpoint, localDecisionModel: 'kev-0.8b-generic-cpu:2' };
    expect((await captureInterviewSecrets({ ...preferences, decisionProvider: 'local' }, keys)).decision)
      .toMatchObject({ local: true, key: null, deployment: preferences.localDecisionModel });
    expect(store.reads).toHaveLength(0);
    expect((await captureInterviewSecrets({ ...preferences, decisionProvider: 'azure' }, keys)).decision)
      .toMatchObject({ key: 'decision-key', deployment: preferences.decisionDeployment });
  });

  it('uses the required target format and rejects missing or oversized drafts', async () => {
    const canonicalEndpoint = canonicalConnectionEndpoint('speech', 'https://eastus.tts.speech.microsoft.com');
    const digest = createHash('sha256').update(canonicalEndpoint, 'utf8').digest('hex');
    expect(connectionSecretTarget('speech', canonicalEndpoint))
      .toBe(`InterviewCoach/v1/speech/${digest}`);

    const keys = new ConnectionKeyManager(new FakeSecretStore());
    await expect(keys.resolve('speech', 'https://eastus.tts.speech.microsoft.com', ''))
      .rejects.toMatchObject({ code: 'key_required' });
    await expect(keys.save({
      service: 'speech',
      endpoint: 'https://eastus.tts.speech.microsoft.com',
      draftKey: 'x'.repeat(4_097),
    })).resolves.toEqual({ ok: false, error: 'key_required' });
  });
});
