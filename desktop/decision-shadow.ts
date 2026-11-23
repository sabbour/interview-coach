import { mkdir, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import type { ResponsesRequest } from '@agent-core';
import { APIError, TypeSafeClient } from '@typesafe-ai/sdk';
import type { ConnectionErrorCode } from './contracts';
import { createFoundryAdapters } from './foundry';

export const MAX_DECISION_REQUEST_BYTES = 16 * 1024;
export const MAX_DECISION_RESPONSE_BYTES = 64 * 1024;
const DECISION_TIMEOUT_MS = 45_000;
const CHOICES = ['covered', 'missing'] as const;
const COVERED_CRITERION = 'The state explicitly gives a personal action and a concrete, verifiable result.';
const MISSING_CRITERION = 'The state omits the personal action or verifiable result, or says the result was not measured.';
const INSTRUCTIONS = 'Classify only the supplied synthetic state. Choose covered only when the covered criterion is explicit. Choose missing when evidence is absent or ambiguous.';
const CASES = [
  { id: 'covered-metric', label: 'covered', state: 'Synthetic answer: I led a 12-service migration and reduced deployment time from 40 minutes to 15.' },
  { id: 'covered-impact', label: 'covered', state: 'Synthetic answer: I ran weekly customer interviews, then our onboarding change raised activation by 8 percentage points.' },
  { id: 'covered-decision', label: 'covered', state: 'Synthetic answer: I chose caching after comparing latency and cost, then shipped it with 99.95% availability.' },
  { id: 'missing-team', label: 'missing', state: 'Synthetic answer: We redesigned onboarding. The team shipped the flow and it was successful.' },
  { id: 'missing-ownership', label: 'missing', state: 'Synthetic answer: I helped with the API migration and worked with the team.' },
  { id: 'missing-unmeasured', label: 'missing', state: 'Synthetic answer: I do not know the effect because we did not measure it.' },
  { id: 'ambiguous-performance', label: 'ambiguous', state: 'Synthetic answer: The launch went better after we focused on performance.' },
  { id: 'ambiguous-satisfaction', label: 'ambiguous', state: 'Synthetic answer: I helped improve the workflow, and people seemed happier.' },
] as const;

type Choice = typeof CHOICES[number];
type ShadowLabel = typeof CASES[number]['label'];
type Fetch = typeof globalThis.fetch;
type JsonRecord = Record<string, unknown>;

export interface DecisionShadowReply {
  model: string;
  choice: Choice;
  confidence: number;
  probabilities: { covered: number; missing: number };
  usage: Record<string, number>;
}

export class DecisionShadowError extends Error {
  constructor(message: string, readonly code: ConnectionErrorCode = 'provider_unavailable') {
    super(message);
    this.name = 'DecisionShadowError';
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: JsonRecord, keys: readonly string[]) {
  const actual = Object.keys(value).sort();
  return actual.length === keys.length && actual.every((key, index) => key === [...keys].sort()[index]);
}

export function normalizeDecisionEndpoint(endpoint: string) {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new TypeError('INTERVIEW_COACH_FOUNDRY_ENDPOINT is invalid.');
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const allowedHost = [
    'cognitiveservices.azure.com',
    'services.ai.azure.com',
    'openai.azure.com',
  ].some((domain) => host === domain || host.endsWith(`.${domain}`));
  if (url.protocol !== 'https:' || !url.hostname || !allowedHost || url.username || url.password
    || (url.port && url.port !== '443') || url.search || url.hash) {
    throw new TypeError('INTERVIEW_COACH_FOUNDRY_ENDPOINT is invalid.');
  }
  let basePath = url.pathname.replace(/\/+$/, '');
  if (basePath.endsWith('/providers/microsoft/v1/systemone')) return url;
  if (basePath.endsWith('/providers/microsoft/v1')) {
    url.pathname = `${basePath}/systemone`;
    return url;
  }
  if (basePath.endsWith('/providers/microsoft')) {
    url.pathname = `${basePath}/v1/systemone`;
    return url;
  }
  if (basePath.startsWith('/api/projects/')
    && !basePath.endsWith('/openai/v1')
    && !basePath.endsWith('/openai/v1/responses')) {
    url.pathname = `${basePath}/providers/microsoft/v1/systemone`;
    return url;
  }
  if (basePath && !basePath.endsWith('/openai/v1') && !basePath.endsWith('/openai/v1/responses')) {
    throw new TypeError('Decision endpoint route is invalid.');
  }
  basePath = basePath.replace(/\/openai\/v1(?:\/responses)?$/, '');
  url.pathname = `${basePath}/providers/microsoft/v1/systemone`;
  return url;
}

export function decisionSdkBaseUrl(endpoint: string) {
  const fullUrl = normalizeDecisionEndpoint(endpoint);
  fullUrl.pathname = fullUrl.pathname.replace(/\/v1\/systemone$/, '');
  return fullUrl.href;
}

export function buildDecisionPayload(model: string, state: string) {
  if (!model.trim() || model.length > 128 || !state.trim() || state.length > 4_000) {
    throw new DecisionShadowError('Decision-1 request is invalid.');
  }
  return {
    model,
    state,
    questions: {
      coverage: {
        type: 'choice',
        instructions: INSTRUCTIONS,
        criteria: { covered: COVERED_CRITERION, missing: MISSING_CRITERION },
      },
    },
  };
}

function validateDecisionReply(value: unknown, expectedModel: string): DecisionShadowReply {
  const invalid = (reason: string): never => {
    throw new DecisionShadowError(`Decision-1 response has an invalid shape (${reason}).`);
  };
  if (!isRecord(value)) return invalid('top level must be an object');
  if (!exactKeys(value, ['model', 'answers', 'usage'])) return invalid('top-level keys');
  if (typeof value.model !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value.model)) return invalid('model');
  const actualModel = value.model.toLowerCase();
  const expected = expectedModel.toLowerCase();
  if (actualModel !== expected && actualModel !== `microsoft-${expected}`) {
    return invalid(`model mismatch: ${value.model}`);
  }
  if (!isRecord(value.answers) || !exactKeys(value.answers, ['coverage'])
    || !isRecord(value.answers.coverage)) return invalid('answers.coverage');
  const coverage = value.answers.coverage;
  const probabilities = isRecord(coverage.probabilities) ? coverage.probabilities : null;
  const usage = isRecord(value.usage) ? value.usage : null;
  if (!exactKeys(coverage, ['choice', 'confidence', 'probabilities', 'type'])) return invalid('coverage keys');
  if (coverage.type !== 'choice' || !CHOICES.includes(coverage.choice as Choice)) return invalid('coverage choice');
  if (typeof coverage.confidence !== 'number' || !Number.isFinite(coverage.confidence)
    || coverage.confidence < 0 || coverage.confidence > 1) return invalid('coverage confidence');
  if (!probabilities || !exactKeys(probabilities, CHOICES)
    || !CHOICES.every((key) => typeof probabilities[key] === 'number'
      && Number.isFinite(probabilities[key] as number)
      && (probabilities[key] as number) >= 0
      && (probabilities[key] as number) <= 1)) return invalid('coverage probabilities');
  if (!usage || !Object.keys(usage).length
    || !Object.values(usage).every((count) => typeof count === 'number'
      && Number.isFinite(count) && count >= 0)) return invalid('usage');
  return {
    model: value.model,
    choice: coverage.choice as Choice,
    confidence: coverage.confidence,
    probabilities: probabilities as DecisionShadowReply['probabilities'],
    usage: usage as Record<string, number>,
  };
}

export function createDecisionShadowClient(options: {
  endpoint: string;
  model: string;
  apiKey: string;
  fetch?: Fetch;
}) {
  const url = normalizeDecisionEndpoint(options.endpoint);
  const baseURL = decisionSdkBaseUrl(options.endpoint);
  const fetcher = options.fetch ?? globalThis.fetch;
  const sdk = new TypeSafeClient({
    apiKey: options.apiKey,
    baseURL,
    defaultModel: options.model,
    logLevel: 'off',
    compression: false,
    timeout: DECISION_TIMEOUT_MS,
    retry: { maxRetries: 0 },
    fetch: async (input, init = {}) => {
      const requestUrl = new URL(String(input));
      if (requestUrl.href !== url.href) {
        throw new DecisionShadowError('Decision-1 SDK URL is invalid.');
      }
      const headers = new Headers(init.headers);
      headers.delete('authorization');
      for (const key of [
        'x-typesafe-retry-count',
        'x-typesafe-sdk',
        'x-typesafe-runtime',
        'user-agent',
      ]) {
        headers.delete(key);
      }
      headers.set('api-key', options.apiKey);
      const response = await fetcher(requestUrl, {
        ...init,
        headers,
        redirect: 'error',
      });
      const announcedLength = Number(response.headers.get('content-length'));
      if (Number.isFinite(announcedLength) && announcedLength > MAX_DECISION_RESPONSE_BYTES) {
        throw new DecisionShadowError('Decision-1 response exceeds the size limit.');
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > MAX_DECISION_RESPONSE_BYTES) {
        throw new DecisionShadowError('Decision-1 response exceeds the size limit.');
      }
      return new Response(bytes, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    },
  });

  return {
    async classify(state: string): Promise<DecisionShadowReply> {
      const body = JSON.stringify(buildDecisionPayload(options.model, state));
      if (new TextEncoder().encode(body).byteLength > MAX_DECISION_REQUEST_BYTES) {
        throw new DecisionShadowError('Decision-1 request exceeds the size limit.');
      }
      if (!options.apiKey) throw new DecisionShadowError('Decision-1 API key is required.', 'key_required');

      let result;
      try {
        const payload = JSON.parse(body) as {
          model: string;
          state: string;
          questions: Record<string, {
            type: 'choice';
            instructions: string;
            criteria: Record<string, string>;
          }>;
        };
        result = await sdk.systemOne(payload, { timeout: DECISION_TIMEOUT_MS });
      } catch (error) {
        if (error instanceof DecisionShadowError) throw error;
        if (error instanceof APIError) {
          if (error.status === 401 || error.status === 403) {
            throw new DecisionShadowError('Decision-1 API key was rejected.', 'key_required');
          }
          if (error.status === 429) throw new DecisionShadowError('Decision-1 is rate limited.', 'rate_limited');
          if (error.status === 404) throw new DecisionShadowError('Decision-1 route was not found.', 'provider_unavailable');
          throw new DecisionShadowError('Decision-1 provider is unavailable.');
        }
        const cause = error && typeof error === 'object' ? (error as { cause?: unknown }).cause : undefined;
        if (cause instanceof DecisionShadowError) throw cause;
        if ([error, cause].some((value) => value instanceof Error && /redirect/i.test(value.message))) {
          throw new DecisionShadowError('Decision-1 redirect was rejected.', 'redirect_rejected');
        }
        if (error instanceof Error && /timeout/i.test(error.message)) {
          throw new DecisionShadowError('Decision-1 request timed out.', 'timeout');
        }
        throw new DecisionShadowError('Decision-1 request failed before a response was received.');
      }
      try {
        return validateDecisionReply(result, options.model);
      } catch (error) {
        if (error instanceof DecisionShadowError) throw error;
        throw new DecisionShadowError('Decision-1 response is invalid.');
      }
    },
  };
}

function buildBaselineRequest(deployment: string, id: string, state: string): ResponsesRequest {
  const revision = '0'.repeat(64);
  return {
    operation: 'prepare',
    roleId: 'interviewer',
    roleVersion: 'decision-shadow',
    skillId: 'prepare',
    skillVersion: 'decision-shadow',
    promptVersion: 'decision-shadow',
    schemaVersion: 'decision-shadow',
    bundleVersion: 'decision-shadow',
    bundleRevision: revision,
    correlation: {
      operation: 'prepare',
      interviewId: 'decision-shadow',
      requestId: id,
      bundleRevision: revision,
      evidenceRevision: `sha256:${'1'.repeat(64)}`,
    },
    instructions: INSTRUCTIONS,
    input: JSON.stringify({
      state,
      questions: {
        coverage: {
          type: 'choice',
          instructions: INSTRUCTIONS,
          criteria: { covered: COVERED_CRITERION, missing: MISSING_CRITERION },
        },
      },
    }),
    text: {
      format: {
        type: 'json_schema',
        name: 'decision_shadow_choice',
        strict: true,
        schema: {
          type: 'object',
          properties: { choice: { type: 'string', enum: [...CHOICES] } },
          required: ['choice'],
          additionalProperties: false,
        },
      },
    },
    maxOutputTokens: 48,
    store: false,
  };
}

function readBaselineChoice(output: string): Choice {
  try {
    const parsed: unknown = JSON.parse(output);
    if (isRecord(parsed) && exactKeys(parsed, ['choice']) && CHOICES.includes(parsed.choice as Choice)) {
      return parsed.choice as Choice;
    }
  } catch {
    // The smoke report records choices only; provider output is never printed.
  }
  throw new Error('GPT baseline response did not contain exactly one allowed choice.');
}

function summary(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    average_ms: Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 10) / 10,
    p95_ms: Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1] * 10) / 10,
  };
}

function makeReport(results: {
  id: string;
  label: ShadowLabel;
  gpt: Choice;
  decision: Choice;
  gptMs: number;
  decisionMs: number;
}[]) {
  const expected = (label: ShadowLabel): Choice => label === 'covered' ? 'covered' : 'missing';
  const gptAgreements = results.filter((result) => result.gpt === expected(result.label)).length;
  const decisionAgreements = results.filter((result) => result.decision === expected(result.label)).length;
  const gptFalseCovered = results.filter((result) => result.label === 'missing' && result.gpt === 'covered').length;
  const decisionFalseCovered = results.filter((result) => result.label === 'missing' && result.decision === 'covered').length;
  const pairAgreements = results.filter((result) => result.gpt === result.decision).length;
  const gptTime = summary(results.map((result) => result.gptMs));
  const decisionTime = summary(results.map((result) => result.decisionMs));
  const rate = (count: number) => Math.round(count / results.length * 1000) / 1000;

  return {
    sample_count: results.length,
    response_count: results.length * 2,
    cases: results.map(({ id, label }) => ({ id, label })),
    gpt: {
      agreement_with_labels: { count: gptAgreements, rate: rate(gptAgreements) },
      false_covered: gptFalseCovered,
      ...gptTime,
      response_count: results.length,
    },
    decision: {
      agreement_with_labels: { count: decisionAgreements, rate: rate(decisionAgreements) },
      false_covered: decisionFalseCovered,
      ...decisionTime,
      response_count: results.length,
    },
    pair_agreement: { count: pairAgreements, rate: rate(pairAgreements) },
    disagreements: results
      .filter((result) => result.gpt !== result.decision)
      .map(({ id, gpt, decision }) => ({ id, gpt, decision })),
  };
}

async function runShadow() {
  const endpoint = process.env.INTERVIEW_COACH_FOUNDRY_ENDPOINT;
  const gptDeployment = process.env.INTERVIEW_COACH_FOUNDRY_DEPLOYMENT;
  if (!endpoint) throw new Error('Set INTERVIEW_COACH_FOUNDRY_ENDPOINT to run the Decision shadow gate.');
  if (!gptDeployment) throw new Error('Set INTERVIEW_COACH_FOUNDRY_DEPLOYMENT to run the Decision shadow gate.');
  const foundryApiKey = process.env.INTERVIEW_COACH_FOUNDRY_API_KEY;
  const decisionApiKey = process.env.INTERVIEW_COACH_DECISION_API_KEY;
  if (!foundryApiKey) throw new Error('Set INTERVIEW_COACH_FOUNDRY_API_KEY to run the Decision shadow gate.');
  if (!decisionApiKey) throw new Error('Set INTERVIEW_COACH_DECISION_API_KEY to run the Decision shadow gate.');
  const decisionDeployment = process.env.INTERVIEW_COACH_DECISION_DEPLOYMENT || 'Decision-1';
  const decisionEndpoint = process.env.INTERVIEW_COACH_DECISION_ENDPOINT
    || process.env.INTERVIEW_COACH_SYSTEMONE_ENDPOINT
    || endpoint;
  const gpt = createFoundryAdapters({ endpoint, deployment: gptDeployment, apiKey: foundryApiKey }).responses;
  const decision = createDecisionShadowClient({
    endpoint: decisionEndpoint,
    model: decisionDeployment,
    apiKey: decisionApiKey,
  });
  const results: Parameters<typeof makeReport>[0] = [];

  for (const testCase of CASES) {
    const gptStart = performance.now();
    const gptReply = await gpt.create(buildBaselineRequest(gptDeployment, testCase.id, testCase.state));
    const gptMs = performance.now() - gptStart;
    const gptChoice = readBaselineChoice(gptReply.outputText);
    const decisionStart = performance.now();
    const decisionReply = await decision.classify(testCase.state);
    const decisionMs = performance.now() - decisionStart;
    results.push({
      id: testCase.id,
      label: testCase.label,
      gpt: gptChoice,
      decision: decisionReply.choice,
      gptMs,
      decisionMs,
    });
  }

  const report = makeReport(results);
  await mkdir('release', { recursive: true });
  await writeFile('release/decision-shadow-report.json', `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1]?.toLowerCase().endsWith('decision-shadow.mjs')) {
  runShadow().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Decision shadow gate failed.';
    console.error(message);
    process.exitCode = 1;
  });
}
