import OpenAI from 'openai';
import { OPERATION_DEADLINES } from './agent-assets';
import { foundrySdkBaseUrl, normalizeFoundryEndpoint } from './foundry';
import { setupHttpSummary, setupResponseSummary } from './foundry-setup-log';

const fixtureEndpoint = 'https://fixture.services.ai.azure.com';
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function diagnosticArguments(args: string[]) {
  const dryRun = args[0] === '--dry-run';
  if (!dryRun && args[0] !== '--approve-one-foundry-request') {
    throw new Error('Explicit diagnostic approval is required.');
  }
  const values = new Map<string, string>();
  for (const arg of args.slice(1)) {
    const match = /^--(endpoint|deployment)=(.+)$/.exec(arg);
    if (!match || values.has(match[1])) throw new Error('Diagnostic arguments are invalid.');
    values.set(match[1], match[2]);
  }
  const endpoint = values.get('endpoint') ?? (dryRun ? fixtureEndpoint : '');
  const deployment = values.get('deployment') ?? (dryRun ? 'fixture' : '');
  normalizeFoundryEndpoint(endpoint);
  if (!deployment.trim() || deployment.length > 128) throw new Error('Foundry deployment is invalid.');
  return { dryRun, endpoint, deployment };
}

function responseSummary(value: unknown) {
  const output = record(value) && Array.isArray(value.output) ? value.output : [];
  const canonicalTextLength = output.reduce((total: number, item: unknown) => {
    if (!record(item) || item.type !== 'message' || !Array.isArray(item.content)) return total;
    return total + item.content.reduce((length: number, part: unknown) =>
      length + (record(part) && part.type === 'output_text' && typeof part.text === 'string' ? part.text.length : 0), 0);
  }, 0);
  return { ...setupResponseSummary(value), canonicalTextLength };
}

export async function runFoundryDiagnostic(options: {
  endpoint: string;
  deployment: string;
  apiKey: string;
  fetch?: typeof globalThis.fetch;
}) {
  const expected = normalizeFoundryEndpoint(options.endpoint);
  if (!options.deployment.trim() || options.deployment.length > 128) throw new Error('Foundry deployment is invalid.');
  let requestCount = 0;
  let http = setupHttpSummary();
  let raw: ReturnType<typeof responseSummary> | null = null;
  let decodeFailed = false;
  const client = new OpenAI({
    apiKey: options.apiKey,
    baseURL: foundrySdkBaseUrl(options.endpoint),
    timeout: OPERATION_DEADLINES.prepare,
    maxRetries: 0,
    logLevel: 'off',
    fetch: async (input, init = {}) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (requestCount !== 0 || url.href !== expected.href) throw new Error('Diagnostic request was rejected.');
      requestCount++;
      const response = await (options.fetch ?? globalThis.fetch)(url, { ...init, redirect: 'error' });
      http = setupHttpSummary(response.status, response.headers.get('x-request-id')
        ?? response.headers.get('apim-request-id') ?? response.headers.get('x-ms-request-id'));
      try {
        raw = responseSummary(await response.clone().json());
      } catch {
        decodeFailed = true;
      }
      return response;
    },
  });
  try {
    const pending = client.responses.create({
      model: options.deployment,
      store: false,
      input: 'Synthetic connection test. Reply with ok.',
      max_output_tokens: 8192,
    });
    const { data } = await pending.withResponse();
    return { requestCount, http, raw, parsed: responseSummary(data), failure: null };
  } catch {
    return {
      requestCount, http, raw, parsed: null,
      failure: decodeFailed ? 'response_decode_failed' : http.status === null ? 'transport_failed' : 'request_failed',
    };
  }
}
