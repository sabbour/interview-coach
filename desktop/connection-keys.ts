import { createHash } from 'node:crypto';
import {
  isLoopbackFoundryEndpoint,
  interviewInference,
  migrateDecisionEnabledDefault,
  normalizeCustomEndpoint,
  parseCustomHeaders,
  type ConnectionErrorCode,
  type ConnectionKeyRequest,
  type ConnectionKeyResult,
  type ConnectionKeySaveRequest,
  type ConnectionKeyStatusReply,
  type ConnectionService,
  type ProviderSettings,
  type SpeechSettings,
} from './contracts';
import { normalizeDecisionEndpoint } from './decision-shadow';
import { normalizeFoundryEndpoint } from './foundry';
import { normalizeSpeechEndpoint } from './speech';
import { SecretStoreError, type SecretStore } from './secret-store';

export class ConnectionKeyError extends Error {
  constructor(readonly code: ConnectionErrorCode) {
    super(code);
    this.name = 'ConnectionKeyError';
  }
}

export type ResolvedConnectionKey = {
  service: ConnectionService;
  endpoint: string;
  target: string;
  key: string | null;
};

export type ActiveConnectionSecrets = {
  foundry: (ResolvedConnectionKey & { deployment: string; wireApi?: 'completions' | 'responses'; headers?: Record<string, string> }) | null;
  decision: (ResolvedConnectionKey & {
    deployment: string;
    coverageEnabled: boolean;
    local?: true;
    wireApi?: 'completions' | 'responses';
    headers?: Record<string, string>;
  }) | null;
  speech: (ResolvedConnectionKey & { settings: SpeechSettings; coachVoice: string }) | null;
};

export function canonicalConnectionEndpoint(service: ConnectionService, endpoint: string) {
  try {
    switch (service) {
      case 'foundry': return normalizeFoundryEndpoint(endpoint).href;
      case 'decision': return normalizeDecisionEndpoint(endpoint).href;
      case 'speech': return normalizeSpeechEndpoint(endpoint);
      case 'custom-inference':
      case 'custom-decision':
      case 'custom-inference-headers':
      case 'custom-decision-headers': return normalizeCustomEndpoint(endpoint).href;
    }
  } catch {
    throw new ConnectionKeyError('endpoint_invalid');
  }
}

export function connectionSecretTarget(service: ConnectionService, canonicalEndpoint: string) {
  const digest = createHash('sha256').update(canonicalEndpoint, 'utf8').digest('hex');
  return `InterviewCoach/v1/${service}/${digest}`;
}

export function validateConnectionKeyDraft(draftKey: string): string {
  if (!draftKey || Buffer.byteLength(draftKey, 'utf8') > 4_096
    || !draftKey.trim() || /[\u0000-\u001f\u007f]/.test(draftKey)) {
    throw new ConnectionKeyError('key_required');
  }

  return draftKey;
}

export function storedCustomHeaders(key: string | null) {
  return key ? parseCustomHeaders(key) : undefined;
}

function storeErrorCode(error: unknown): ConnectionErrorCode {
  if (error instanceof ConnectionKeyError) return error.code;
  if (error instanceof SecretStoreError) return error.code;
  return 'store_unavailable';
}

export class ConnectionKeyManager {
  constructor(private readonly store: SecretStore) {}

  async status(request: ConnectionKeyRequest): Promise<ConnectionKeyStatusReply> {
    try {
      if (request.service === 'foundry' && isLoopbackFoundryEndpoint(request.endpoint)) {
        canonicalConnectionEndpoint(request.service, request.endpoint);
        return { configured: true };
      }
      const { key } = await this.resolveForEndpoint(request.service, request.endpoint);
      return {
        configured: key !== null,
      };
    } catch (error) {
      return { configured: false, error: storeErrorCode(error) };
    }
  }

  async save(request: ConnectionKeySaveRequest): Promise<ConnectionKeyResult> {
    try {
      if (request.service === 'foundry' && isLoopbackFoundryEndpoint(request.endpoint)) {
        canonicalConnectionEndpoint(request.service, request.endpoint);
        return { ok: true };
      }
      const key = validateConnectionKeyDraft(request.draftKey);
      if (request.service.endsWith('-headers')) {
        try { parseCustomHeaders(key); } catch { throw new ConnectionKeyError('key_required'); }
      }
      const endpoint = canonicalConnectionEndpoint(request.service, request.endpoint);
      const target = connectionSecretTarget(request.service, endpoint);
      await this.store.set(target, key);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: storeErrorCode(error) };
    }
  }

  async remove(request: ConnectionKeyRequest): Promise<ConnectionKeyResult> {
    try {
      const endpoint = canonicalConnectionEndpoint(request.service, request.endpoint);
      if (request.service === 'foundry' && isLoopbackFoundryEndpoint(request.endpoint)) {
        return { ok: true };
      }
      await this.store.delete(connectionSecretTarget(request.service, endpoint));
      return { ok: true };
    } catch (error) {
      return { ok: false, error: storeErrorCode(error) };
    }
  }

  async resolve(
    service: ConnectionService,
    endpoint: string,
    draftKey?: string,
  ): Promise<ResolvedConnectionKey> {
    const canonicalEndpoint = canonicalConnectionEndpoint(service, endpoint);
    const target = connectionSecretTarget(service, canonicalEndpoint);
    if (service === 'foundry' && isLoopbackFoundryEndpoint(endpoint)) {
      return { service, endpoint: canonicalEndpoint, target, key: null };
    }
    let key: string | null;
    if (draftKey !== undefined) {
      key = validateConnectionKeyDraft(draftKey);
      if (service.endsWith('-headers')) {
        try { parseCustomHeaders(key); } catch { throw new ConnectionKeyError('key_required'); }
      }
    } else {
      try {
        key = await this.store.get(target);
      } catch (error) {
        throw new ConnectionKeyError(storeErrorCode(error));
      }
    }
    return { service, endpoint: canonicalEndpoint, target, key };
  }

  private async resolveForEndpoint(service: ConnectionService, endpoint: string) {
    return this.resolve(service, endpoint);
  }
}

export function requireConnectionKey(connection: ResolvedConnectionKey) {
  if (!connection.key) throw new ConnectionKeyError('key_required');
  return connection.key;
}

export async function captureInterviewSecrets(
  settings: ProviderSettings,
  keys: ConnectionKeyManager,
): Promise<ActiveConnectionSecrets> {
  let foundry: ActiveConnectionSecrets['foundry'] = null;
  const custom = settings.modelProvider === 'custom';
  const { endpoint: foundryEndpoint, deployment: foundryDeployment } = interviewInference(settings);
  if (foundryEndpoint || foundryDeployment) {
    if (!foundryEndpoint || !foundryDeployment) throw new ConnectionKeyError('endpoint_invalid');
    const resolved = await keys.resolve(custom ? 'custom-inference' : 'foundry', foundryEndpoint);
    foundry = {
      ...resolved,
      key: custom || isLoopbackFoundryEndpoint(foundryEndpoint) ? resolved.key : requireConnectionKey(resolved),
      deployment: foundryDeployment,
      ...(custom ? { wireApi: settings.customWireApi, headers: storedCustomHeaders((await keys.resolve('custom-inference-headers', foundryEndpoint)).key) } : {}),
    };
  }

  let decision: ActiveConnectionSecrets['decision'] = null;
  if (settings.decisionProvider === 'local') {
    if (settings.localDecisionModel?.trim()) {
      decision = {
        service: 'decision', endpoint: '', target: '', key: null, local: true,
        deployment: settings.localDecisionModel.trim(),
        coverageEnabled: settings.decisionCoverageEnabled,
      };
    }
  } else if (settings.decisionProvider === 'custom') {
    if (settings.decisionCoverageEnabled) {
      if (!settings.customDecisionDeployment?.trim()) throw new ConnectionKeyError('endpoint_invalid');
      const resolved = await keys.resolve('custom-decision', settings.customDecisionEndpoint?.trim() ?? '');
      const endpoint = settings.customDecisionEndpoint?.trim() ?? '';
      decision = { ...resolved, deployment: settings.customDecisionDeployment.trim(), coverageEnabled: true,
        wireApi: settings.customDecisionWireApi, headers: storedCustomHeaders((await keys.resolve('custom-decision-headers', endpoint)).key) };
    }
  } else if (settings.decisionEndpoint.trim()) {
    try {
      const resolved = await keys.resolve('decision', settings.decisionEndpoint);
      decision = {
        ...resolved,
        deployment: settings.decisionDeployment.trim(),
        coverageEnabled: migrateDecisionEnabledDefault(settings, resolved.key !== null).decisionCoverageEnabled,
      };
    } catch (error) {
      if (!(error instanceof ConnectionKeyError)) throw error;
    }
  }

  let speech: ActiveConnectionSecrets['speech'] = null;
  if (settings.speechEndpoint.trim()) {
    const resolved = await keys.resolve('speech', settings.speechEndpoint);
    speech = {
      ...resolved,
      settings: {
        speechEndpoint: resolved.endpoint,
        speechRegion: settings.speechRegion,
        speechLocale: settings.speechLocale,
        speechVoice: settings.speechVoice,
      },
      coachVoice: settings.speechCoachVoice,
    };
  }
  return { foundry, decision, speech };
}
