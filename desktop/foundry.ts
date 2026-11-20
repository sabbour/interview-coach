import { AgentAdapterError, type AgentAdapters, type AgentOperation, type PublicDiscoveryAdapter, type ResponsesRequest } from '@agent-core';
import { OPERATION_DEADLINES } from './agent-assets';

const OBSERVE_QUOTE_RULE = [
  'For every covered or partial observation, copy a short contiguous quote exactly from the submitted answer.',
  'Preserve its original case and punctuation. Do not paraphrase or normalize the quote.',
  'For missing or not-assessed observations, set quote to null.',
].join(' ');

type Fetch = typeof globalThis.fetch;
type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAzureFoundryHost(hostname: string) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return [
    'cognitiveservices.azure.com',
    'services.ai.azure.com',
    'openai.azure.com',
  ].some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export function normalizeFoundryEndpoint(endpoint: string) {
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password
    || !isAzureFoundryHost(url.hostname)
    || (url.port && url.port !== '443') || url.search || url.hash) {
    throw new TypeError('Foundry endpoint is invalid.');
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  if (pathname !== ''
    && !pathname.endsWith('/openai/v1')
    && !pathname.endsWith('/openai/v1/responses')) {
    throw new TypeError('Foundry endpoint route is invalid.');
  }
  url.pathname = pathname.endsWith('/responses') ? pathname : `${pathname || ''}/openai/v1/responses`;
  return url;
}

function isRedirectError(error: unknown) {
  const cause = error && typeof error === 'object' ? (error as { cause?: unknown }).cause : undefined;
  return [error, cause].some((value) => value instanceof Error && /redirect/i.test(value.message));
}

function adapterError(status: number): AgentAdapterError {
  if (status === 401 || status === 403) {
    return new AgentAdapterError('credential_required', 'Foundry credentials are required.');
  }
  if (status === 429) return new AgentAdapterError('rate_limited', 'Foundry is temporarily rate limited.', true);
  if (status === 408 || status === 504) return new AgentAdapterError('deadline', 'Foundry request timed out.', true);
  return new AgentAdapterError('provider_unavailable', 'Foundry is unavailable.', true);
}

function completedOutputText(payload: unknown) {
  if (!isRecord(payload) || payload.status !== 'completed') return null;
  if (typeof payload.output_text === 'string') return payload.output_text;
  if (!Array.isArray(payload.output)) return null;
  for (const item of payload.output) {
    if (!isRecord(item) || item.type !== 'message' || !Array.isArray(item.content)) continue;
    for (const content of item.content) {
      if (isRecord(content) && content.type === 'output_text' && typeof content.text === 'string') {
        return content.text;
      }
    }
  }
  return null;
}

function approvedSourceUrls(payload: unknown, domains: readonly string[], maxResults: number) {
  if (!isRecord(payload) || payload.status !== 'completed' || !Array.isArray(payload.output)) {
    throw new AgentAdapterError('provider_unavailable', 'Foundry search did not complete.');
  }
  const calls = payload.output.filter((item): item is JsonRecord =>
    isRecord(item) && item.type === 'web_search_call');
  if (!calls.length || calls.some((call) =>
    call.status !== 'completed' || !isRecord(call.action) || !Array.isArray(call.action.sources))) {
    throw new AgentAdapterError('provider_unavailable', 'Foundry search did not return approved sources.');
  }

  const allowedDomains = domains.map((domain) => domain.toLowerCase().replace(/\.$/, ''));
  const urls: string[] = [];
  for (const call of calls) {
    const action = call.action as JsonRecord;
    for (const source of action.sources as unknown[]) {
      if (!isRecord(source) || typeof source.url !== 'string' || source.url.length > 2048) continue;
      try {
        const url = new URL(source.url);
        const host = url.hostname.toLowerCase().replace(/\.$/, '');
        if (url.protocol !== 'https:' || url.username || url.password
          || (url.port && url.port !== '443')
          || !allowedDomains.some((domain) => host === domain || host.endsWith(`.${domain}`))) continue;
        url.hash = '';
        if (!urls.includes(url.href)) urls.push(url.href);
        if (urls.length >= maxResults) return urls;
      } catch {
        continue;
      }
    }
  }
  return urls;
}

export function createFoundryAdapters(options: {
  endpoint: string;
  deployment: string;
  apiKey: string;
  fetch?: Fetch;
}): Pick<AgentAdapters, 'responses' | 'discovery'> {
  const url = normalizeFoundryEndpoint(options.endpoint);
  if (!options.deployment.trim() || options.deployment.length > 128) {
    throw new TypeError('Foundry deployment is invalid.');
  }
  const fetcher = options.fetch ?? globalThis.fetch;

  const request = async (body: JsonRecord, deadlineMs: number) => {
    const signal = AbortSignal.timeout(deadlineMs);
    if (!options.apiKey) throw new AgentAdapterError('credential_required', 'Foundry API key is required.');
    let response: Response;
    try {
      response = await fetcher(url, {
        method: 'POST',
        signal,
        redirect: 'error',
        headers: {
          'api-key': options.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model: options.deployment, store: false, ...body }),
      });
    } catch (error) {
      if (isRedirectError(error)) {
        throw new AgentAdapterError('provider_unavailable', 'Redirect rejected.');
      }
      throw new AgentAdapterError(
        signal.aborted ? 'deadline' : 'provider_unavailable',
        signal.aborted ? 'Foundry request timed out.' : 'Foundry is unavailable.',
        true,
      );
    }
    if (!response.ok) throw adapterError(response.status);
    try {
      return await response.json() as unknown;
    } catch {
      throw new AgentAdapterError('provider_unavailable', 'Foundry returned an invalid response.');
    }
  };

  const responses: AgentAdapters['responses'] = {
    async create(input: ResponsesRequest) {
      const instructions = input.operation === 'observe'
        ? `${input.instructions}\n\n${OBSERVE_QUOTE_RULE}`
        : input.instructions;
      const payload = await request({
        input: [
          { role: 'system', content: instructions },
          { role: 'user', content: input.input },
        ],
        text: { format: input.text.format },
        max_output_tokens: input.maxOutputTokens,
      }, OPERATION_DEADLINES[input.operation]);
      const outputText = completedOutputText(payload);
      if (!outputText) throw new AgentAdapterError('provider_unavailable', 'Foundry returned no completed model output.');
      return {
        outputText,
        providerVersion: isRecord(payload) && typeof payload.model === 'string'
          ? payload.model
          : options.deployment,
      };
    },
  };

  const discovery: PublicDiscoveryAdapter = {
    async discover(input) {
      if (!input.approvedDomains.length || input.approvedDomains.length > 20
        || !Number.isInteger(input.maxResults) || input.maxResults < 1 || input.maxResults > 5) {
        throw new AgentAdapterError('invalid_input', 'Public search request is invalid.');
      }
      const payload = await request({
        input: `Find public interview guides for ${input.publicContext.company} and the role ${input.publicContext.role}. ` +
          'Find the interview stages, question styles, and answer frameworks that fit this role. ' +
          'Prefer official hiring guides for employer practices. Search the approved domains.',
        tools: [{
          type: 'web_search',
          filters: { allowed_domains: [...input.approvedDomains] },
        }],
        tool_choice: 'required',
        include: ['web_search_call.action.sources'],
        max_output_tokens: 400,
      }, OPERATION_DEADLINES.research);
      return approvedSourceUrls(payload, input.approvedDomains, input.maxResults);
    },
  };

  return { responses, discovery };
}
