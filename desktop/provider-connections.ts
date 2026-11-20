import { randomUUID } from 'node:crypto';
import { AgentAdapterError, type ResponsesRequest } from '@agent-core';
import type {
  ConnectionErrorCode,
  ConnectionTestReply,
  ProviderSettings,
  SpeechConnectionTestRequest,
} from './contracts';
import { createDecisionShadowClient } from './decision-shadow';
import { createFoundryAdapters } from './foundry';
import {
  DEFAULT_SPEECH_LOCALE,
  DEFAULT_SPEECH_VOICE,
  createSpeechAdapter,
  SpeechError,
} from './speech';

type Environment = Record<string, string | undefined>;

export function readProviderSettings(env: Environment = process.env): ProviderSettings {
  return {
    responsesEndpoint: env.INTERVIEW_COACH_FOUNDRY_ENDPOINT?.trim() ?? '',
    responsesDeployment: env.INTERVIEW_COACH_FOUNDRY_DEPLOYMENT?.trim() ?? '',
    decisionEndpoint: env.INTERVIEW_COACH_DECISION_ENDPOINT?.trim()
      ?? env.INTERVIEW_COACH_SYSTEMONE_ENDPOINT?.trim()
      ?? '',
    decisionDeployment: env.INTERVIEW_COACH_DECISION_DEPLOYMENT?.trim() || 'Decision-1',
    speechEndpoint: env.INTERVIEW_COACH_SPEECH_ENDPOINT?.trim() ?? '',
    speechRegion: env.INTERVIEW_COACH_SPEECH_REGION?.trim() ?? '',
    speechLocale: env.INTERVIEW_COACH_SPEECH_LOCALE && /^[a-z]{2}-[A-Z]{2}$/.test(env.INTERVIEW_COACH_SPEECH_LOCALE)
      ? env.INTERVIEW_COACH_SPEECH_LOCALE
      : DEFAULT_SPEECH_LOCALE,
    speechVoice: env.INTERVIEW_COACH_SPEECH_VOICE?.trim() || DEFAULT_SPEECH_VOICE,
  };
}

function testRequest(): ResponsesRequest {
  const bundleRevision = '0'.repeat(64);
  return {
    operation: 'prepare',
    roleId: 'interviewer',
    roleVersion: 'connection-test',
    skillId: 'prepare',
    skillVersion: 'connection-test',
    promptVersion: 'connection-test',
    schemaVersion: 'connection-test',
    bundleVersion: 'connection-test',
    bundleRevision,
    correlation: {
      operation: 'prepare',
      interviewId: 'connection-test',
      requestId: randomUUID(),
      bundleRevision,
      evidenceRevision: `sha256:${'1'.repeat(64)}`,
    },
    instructions: 'Return exactly the JSON object {"ok":true}. This is a synthetic connection test.',
    input: 'Synthetic connection test. No interview or candidate data is included.',
    text: {
      format: {
        type: 'json_schema',
        name: 'connection_test',
        strict: true,
        schema: {
          type: 'object',
          properties: { ok: { type: 'boolean' } },
          required: ['ok'],
          additionalProperties: false,
        },
      },
    },
    maxOutputTokens: 48,
    store: false,
  };
}

function safeConnectionError(error: unknown): ConnectionErrorCode {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (code === 'key_required' || code === 'access_denied' || code === 'store_unavailable'
      || code === 'endpoint_invalid' || code === 'rate_limited' || code === 'timeout'
      || code === 'redirect_rejected') return code;
  }
  if (error instanceof AgentAdapterError) {
    if (error.code === 'credential_required') return 'key_required';
    if (error.code === 'rate_limited') return 'rate_limited';
    if (error.code === 'deadline') return 'timeout';
    if (error.message === 'Redirect rejected.') return 'redirect_rejected';
  }
  if (error instanceof SpeechError) {
    if (error.code === 'credentials') return 'key_required';
    if (error.code === 'rate_limited') return 'rate_limited';
    if (error.code === 'timeout') return 'timeout';
    if (error.code === 'redirect_rejected') return 'redirect_rejected';
    if (error.code === 'not_configured') return 'endpoint_invalid';
  }
  if (error instanceof TypeError && /endpoint|route/i.test(error.message)) return 'endpoint_invalid';
  return 'provider_unavailable';
}

export function connectionErrorMessage(code: ConnectionErrorCode) {
  switch (code) {
    case 'endpoint_invalid': return 'Endpoint is invalid. Check the URL and route.';
    case 'key_required': return 'The API key is missing or was rejected. Save a key for this endpoint.';
    case 'store_unavailable': return 'Windows Credential Manager is unavailable.';
    case 'access_denied': return 'Windows denied access to the saved key.';
    case 'rate_limited': return 'The service is rate limited. Try again shortly.';
    case 'timeout': return 'The connection test timed out.';
    case 'redirect_rejected': return 'The service redirect was rejected.';
    case 'provider_unavailable': return 'The service is unavailable. Check the endpoint and deployment.';
  }
}

function reply(backend: ConnectionTestReply['backend'], message: string): ConnectionTestReply {
  return { ok: true, backend, message };
}

function failure(backend: ConnectionTestReply['backend'], error: unknown): ConnectionTestReply {
  const code = safeConnectionError(error);
  return { ok: false, backend, message: connectionErrorMessage(code), error: code };
}

export function connectionFailureReply(
  backend: ConnectionTestReply['backend'],
  error: unknown,
): ConnectionTestReply {
  return failure(backend, error);
}

export async function testResponsesConnection(
  input: { endpoint: string; deployment: string },
  apiKey: string,
  fetch?: typeof globalThis.fetch,
) {
  try {
    const adapter = createFoundryAdapters({
      endpoint: input.endpoint,
      deployment: input.deployment,
      apiKey,
      fetch,
    });
    const response = await adapter.responses.create(testRequest());
    const output: unknown = JSON.parse(response.outputText);
    if (!output || typeof output !== 'object' || Array.isArray(output)
      || Object.keys(output).length !== 1 || (output as { ok?: unknown }).ok !== true) {
      throw new Error('Invalid synthetic response.');
    }
    return reply('foundry', 'Foundry connection works.');
  } catch (error) {
    return failure('foundry', error);
  }
}

export async function testDecisionConnection(
  input: { endpoint: string; deployment: string },
  apiKey: string,
  fetch?: typeof globalThis.fetch,
) {
  try {
    const client = createDecisionShadowClient({
      endpoint: input.endpoint,
      model: input.deployment,
      apiKey,
      fetch,
    });
    await client.classify('Synthetic answer: I led the test and measured a 10 percent improvement.');
    return reply('decision', 'Decision connection works.');
  } catch (error) {
    return failure('decision', error);
  }
}

export async function testSpeechConnection(
  input: SpeechConnectionTestRequest,
  apiKey: string,
  fetch?: typeof globalThis.fetch,
) {
  try {
    const speech = createSpeechAdapter({
      env: {
        INTERVIEW_COACH_SPEECH_ENDPOINT: input.endpoint,
        INTERVIEW_COACH_SPEECH_REGION: input.region,
        INTERVIEW_COACH_SPEECH_LOCALE: input.locale,
        INTERVIEW_COACH_SPEECH_VOICE: input.voice,
      },
      apiKey,
      fetch,
    });
    await speech.synthesize('Synthetic voice connection test.');
    return reply('speech', 'MAI Voice 2 connection works.');
  } catch (error) {
    return failure('speech', error);
  }
}
