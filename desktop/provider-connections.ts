import { AgentAdapterError } from '@agent-core';
import { isLoopbackFoundryEndpoint } from './contracts';
import type {
  ConnectionErrorCode,
  ConnectionTestRequest,
  ConnectionTestReply,
  ProviderSettings,
  SpeechConnectionTestRequest,
} from './contracts';
import { createDecisionShadowClient } from './decision-shadow';
import { createDecisionCoverageClient, createCustomDecisionConnection } from './decision-coverage';
import {
  FoundryResponseError,
  createFoundryAdapters,
  testFoundryResponsesConnection,
} from './foundry';
import {
  DEFAULT_COACH_SPEECH_VOICE,
  DEFAULT_SPEECH_LOCALE,
  DEFAULT_SPEECH_VOICE,
  createSpeechAdapter,
  SpeechError,
} from './speech';
import { SetupContractError } from './setup-chat';

type Environment = Record<string, string | undefined>;

export function readProviderSettings(env: Environment = process.env): ProviderSettings {
  return {
    responsesEndpoint: env.INTERVIEW_COACH_FOUNDRY_ENDPOINT?.trim() ?? '',
    responsesDeployment: env.INTERVIEW_COACH_FOUNDRY_DEPLOYMENT?.trim() ?? '',
    decisionEndpoint: env.INTERVIEW_COACH_DECISION_ENDPOINT?.trim()
      ?? env.INTERVIEW_COACH_SYSTEMONE_ENDPOINT?.trim()
      ?? '',
    decisionDeployment: env.INTERVIEW_COACH_DECISION_DEPLOYMENT?.trim() || 'Decision-1',
    decisionCoverageEnabled: true,
    speechEndpoint: env.INTERVIEW_COACH_SPEECH_ENDPOINT?.trim() ?? '',
    speechRegion: env.INTERVIEW_COACH_SPEECH_REGION?.trim() ?? '',
    speechLocale: env.INTERVIEW_COACH_SPEECH_LOCALE && /^[a-z]{2}-[A-Z]{2}$/.test(env.INTERVIEW_COACH_SPEECH_LOCALE)
      ? env.INTERVIEW_COACH_SPEECH_LOCALE
      : DEFAULT_SPEECH_LOCALE,
    speechVoice: env.INTERVIEW_COACH_SPEECH_VOICE?.trim() || DEFAULT_SPEECH_VOICE,
    speechCoachVoice: env.INTERVIEW_COACH_SPEECH_COACH_VOICE?.trim()
      || DEFAULT_COACH_SPEECH_VOICE,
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

function safeDiagnosticField(value: string | undefined, values?: ReadonlySet<string>) {
  if (!value || value.length > 128) return null;
  if (values) return values.has(value) ? value : null;
  return /^[A-Za-z0-9_.:-]+$/.test(value) ? value : null;
}

function foundryDiagnostic(error: FoundryResponseError) {
  const details = [`HTTP ${error.status}`];
  if (error.requestId && /^[A-Za-z0-9._:-]{1,128}$/.test(error.requestId)) {
    details.push(`request ID ${error.requestId}`);
  }
  const code = safeDiagnosticField(error.providerCode, new Set([
    'invalid_request_error',
    'unsupported_parameter',
    'invalid_value',
    'model_not_found',
    'deployment_not_found',
    'BadArgument',
  ]));
  const param = safeDiagnosticField(error.providerParam, new Set([
    'model',
    'input',
    'store',
    'text',
    'text.format',
    'text.format.type',
    'text.format.name',
    'text.format.strict',
    'text.format.schema',
    'input[0].role',
    'input[0].content',
    'input[1].role',
    'input[1].content',
    'input.0.role',
    'input.0.content',
    'input.1.role',
    'input.1.content',
    'max_output_tokens',
  ]));
  if (code) details.push(`code ${code}`);
  if (param) details.push(`parameter ${param}`);
  return ` (${details.join('; ')})`;
}

function failure(
  backend: ConnectionTestReply['backend'],
  error: unknown,
  replyLabel: 'connection test reply' | 'setup reply' = 'connection test reply',
): ConnectionTestReply {
  const code = safeConnectionError(error);
  if (backend === 'foundry' && error instanceof FoundryResponseError) {
    if (error.reason === 'context_length') {
      return {
        ok: false, backend, error: 'provider_unavailable',
        message: `The request exceeds the local model's context limit. Shorten the input or choose a model with a larger context.${foundryDiagnostic(error)}`,
      };
    }
    if (error.reason === 'max_output_tokens') {
      return {
        ok: false,
        backend,
        error: 'provider_unavailable',
        message: 'Foundry used the response token limit before it returned a reply. Retry the request.',
      };
    }
    if (error.reason === 'invalid_output' || error.reason === 'incomplete_output') {
      return {
        ok: false,
        backend,
        error: 'provider_unavailable',
        message: error.reason === 'invalid_output'
          ? `Foundry returned an invalid ${replyLabel}. Retry the request.${foundryDiagnostic(error)}`
          : `Foundry did not return a completed ${replyLabel}. Retry the request.${foundryDiagnostic(error)}`,
      };
    }
    if (error.reason === 'not_found') {
      return {
        ok: false,
        backend,
        error: 'provider_unavailable',
        message: `The Foundry endpoint or deployment was not found. Check the project endpoint and deployment name.${foundryDiagnostic(error)}`,
      };
    }
    if (error.reason === 'request_rejected') {
      return {
        ok: false,
        backend,
        error: 'provider_unavailable',
        message: `Foundry rejected the request. Check the endpoint route and deployment settings.${foundryDiagnostic(error)}`,
      };
    }
  }
  if (backend === 'speech' && error instanceof SpeechError && error.code === 'not_found') {
    return {
      ok: false,
      backend,
      error: 'provider_unavailable',
      message: 'The Speech endpoint was not found. Check the regional host and `/cognitiveservices/v1` route.',
    };
  }
  if (backend === 'speech' && error instanceof SpeechError && error.code === 'invalid_request') {
    return {
      ok: false,
      backend,
      error: 'provider_unavailable',
      message: 'Speech rejected the request. Check the endpoint, region, key, and MAI-Voice-2.1 voice ID.',
    };
  }
  return { ok: false, backend, message: connectionErrorMessage(code), error: code };
}

export function connectionFailureReply(
  backend: ConnectionTestReply['backend'],
  error: unknown,
): ConnectionTestReply {
  return failure(backend, error);
}

export function customConnectionFailure(backend: 'foundry' | 'decision', error: unknown): ConnectionTestReply {
  const code = safeConnectionError(error);
  return { ok: false, backend, error: code, message: code === 'provider_unavailable'
    ? 'The custom endpoint did not return a valid reply. Check the base URL and model ID.'
    : connectionErrorMessage(code) };
}

export function setupFailureMessage(error: unknown, local = false): string {
  if (local && error instanceof FoundryResponseError && error.reason === 'invalid_output') {
    return 'The local model replied, but the reply did not match the Setup format. Choose another chat model in Settings.';
  }
  if (error instanceof SetupContractError) {
    return `Setup reply failed local contract validation: ${error.message}`;
  }
  const result = failure('foundry', error, 'setup reply');
  if (result.error === 'timeout') return 'Foundry setup timed out. Retry the request.';
  if (result.message === connectionErrorMessage('provider_unavailable')) {
    return `Foundry could not complete setup. Retry the request.${error instanceof FoundryResponseError
      ? foundryDiagnostic(error)
      : ''}`;
  }
  return result.message;
}

export function prepareFailureMessage(error: unknown): string {
  if (error instanceof Error && /endpoint, deployment, and key are required/i.test(error.message)) {
    return 'Add a Foundry endpoint, deployment, and saved API key in Settings to start a tailored interview.';
  }
  if (error instanceof AgentAdapterError) {
    if (error.code === 'credential_required') {
      return 'Foundry rejected the API key, or no key is saved. Save a key in Settings, then try again.';
    }
    if (error.code === 'rate_limited') {
      return 'Foundry rate-limited the request. Wait a moment, then select Start practice again.';
    }
    if (error.code === 'deadline') {
      return 'Interview preparation timed out. Select Start practice to try again.';
    }
    if (error.code === 'invalid_bundle') {
      return 'The agent profiles are invalid. Restore the default profiles in Settings, then try again.';
    }
    if (error.code === 'invalid_input') {
      if (/exceed|too large/i.test(error.message)) {
        return 'The researched interview plan is too large to prepare. Remove a packet or shorten the setup details, then try again.';
      }
      return 'The agent profiles are out of date. Install the latest Interview Coach update, then try again.';
    }
    if (error.code === 'invalid_output'
      || error.message === 'Foundry returned no completed model output.') {
      return 'Foundry returned an incomplete interview plan. Select Start practice to try again.';
    }
    if (error.message === 'Foundry output token budget was exhausted.') {
      return 'Foundry reached the response token limit during preparation. Select Start practice to try again.';
    }
    if (error.message === 'Foundry route or deployment was not found.') {
      return 'Foundry did not find the endpoint or deployment. Update the endpoint URL and deployment name in Settings.';
    }
    if (error.message === 'Foundry rejected the request.') {
      return 'Foundry rejected the preparation request. Update the endpoint URL and deployment name in Settings.';
    }
    if (error.message === 'Redirect rejected.') {
      return 'Foundry returned a redirect that was rejected. Update the endpoint URL in Settings.';
    }
  }
  return 'Interview preparation failed. Your setup plan is unchanged. Select Start practice to try again.';
}

export async function testResponsesConnection(
  input: ConnectionTestRequest & { headers?: Record<string, string> },
  apiKey: string,
  fetch?: typeof globalThis.fetch,
  localSetup?: ReturnType<typeof createFoundryAdapters>['setup'],
) {
  if (input.provider === 'custom' || isLoopbackFoundryEndpoint(input.endpoint)) {
    try {
      const setup = localSetup ?? createFoundryAdapters({ ...input, apiKey, fetch }).setup;
      const plan = await setup([{ role: 'user', text: 'Practice a phone screen for a product manager role at Alpine.' }], { reviewPlan: true });
      if (plan.kind !== 'plan' || !/product manager/i.test(plan.role)
        || !/phone/i.test(plan.interviewType) || plan.company?.toLowerCase() !== 'alpine') {
        return { ok: false, backend: 'foundry', error: 'provider_unavailable',
          message: 'The model replied but did not identify the sample role, employer, and stage.' } satisfies ConnectionTestReply;
      }
      return reply('foundry', input.provider === 'custom' ? 'The custom model completed a sample Setup.' : 'This model completed a sample Setup on this PC.');
    } catch (error) {
      if (input.provider === 'custom') return customConnectionFailure('foundry', error);
      return {
        ok: false, backend: 'foundry', error: safeConnectionError(error), message: setupFailureMessage(error, true),
      } satisfies ConnectionTestReply;
    }
  }
  try {
    await testFoundryResponsesConnection({
      endpoint: input.endpoint,
      deployment: input.deployment,
      apiKey,
      fetch,
    });
    return reply('foundry', 'Foundry connection works.');
  } catch (error) {
    return failure('foundry', error);
  }
}

export async function testDecisionConnection(
  input: ConnectionTestRequest & { headers?: Record<string, string> },
  apiKey: string,
  fetch?: typeof globalThis.fetch,
) {
  try {
    if (input.provider === 'custom') {
      await createDecisionCoverageClient(createCustomDecisionConnection({
        endpoint: input.endpoint, model: input.deployment, apiKey, fetch, wireApi: input.wireApi, headers: input.headers,
      })).classify('I measured a ten percent reduction in wait time.', [{
        id: 'impact', label: 'Impact', coveredWhen: 'The answer gives a measured outcome.',
        partialWhen: 'The answer gives an outcome without a measurement.',
      }]);
      return reply('decision', 'The custom Decision model classified a sample answer.');
    }
    const client = createDecisionShadowClient({
      endpoint: input.endpoint,
      model: input.deployment,
      apiKey,
      fetch,
    });
    await client.classify('Synthetic answer: I led the test and measured a 10 percent improvement.');
    return reply('decision', 'Decision connection works.');
  } catch (error) {
    if (input.provider === 'custom') return customConnectionFailure('decision', error);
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
      synthesize: fetch
        ? async (options) => {
            const response = await fetch(options.endpoint, {
              method: 'POST',
              redirect: 'error',
              headers: {
                'api-key': options.apiKey,
                'Content-Type': 'application/ssml+xml',
                'X-Microsoft-OutputFormat': 'audio-24khz-160kbitrate-mono-mp3',
              },
              body: buildSpeechTestBody(options.voice, options.locale, options.text),
              signal: AbortSignal.timeout(options.timeoutMs),
            });
            if (response.status === 400) throw new SpeechError('invalid_request');
            if (response.status === 404) throw new SpeechError('not_found');
            if (response.status === 401 || response.status === 403) throw new SpeechError('credentials');
            if (response.status === 429) throw new SpeechError('rate_limited');
            if (!response.ok) throw new SpeechError('unavailable');
            return new Uint8Array(await response.arrayBuffer());
          }
        : undefined,
    });
    await speech.synthesize('Synthetic voice connection test.');
    return reply('speech', 'MAI Voice 2.1 connection works.');
  } catch (error) {
    return failure('speech', error);
  }

  function buildSpeechTestBody(voice: string, locale: string, text: string) {
    return `<speak version="1.0" xml:lang="${locale}"><voice name="${voice}">${text}</voice></speak>`;
  }
}
