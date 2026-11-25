import { createHash } from 'node:crypto';
import type { RubricAnchor } from './contracts';
import {
  DecisionShadowError,
  MAX_DECISION_REQUEST_BYTES,
  MAX_DECISION_RESPONSE_BYTES,
  normalizeDecisionEndpoint,
} from './decision-shadow';

type JsonRecord = Record<string, unknown>;
type Choice = 'covered' | 'missing';
type Fetch = typeof globalThis.fetch;

export type DecisionAnchorClassification = {
  anchorId: string;
  label: string;
  choice: Choice;
  confidence: number;
  coveredProbability: number;
};

export type DecisionCoverageResult = {
  coveredAnchorIds: string[];
  model: string;
};

export type DecisionCoverageSummary = DecisionCoverageResult & {
  anchors: DecisionAnchorClassification[];
};

export type DecisionTraceStatus = 'called' | 'cached' | 'not_called' | 'failed' | 'unavailable';
export type DecisionTrace = {
  status: DecisionTraceStatus;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
  source: 'decision-api' | 'cache' | null;
  operation: 'classify' | null;
  errorCode: string | null;
};

const decisionErrorCodes = new Set([
  'key_required',
  'rate_limited',
  'timeout',
  'redirect_rejected',
  'provider_unavailable',
  'invalid_request',
  'invalid_response',
  'scope_closed',
]);

function safeDecisionErrorCode(error: unknown) {
  if (error instanceof DecisionShadowError && decisionErrorCodes.has(error.code)) return error.code;
  return 'provider_unavailable';
}

function makeDecisionTrace(
  status: DecisionTraceStatus,
  source: DecisionTrace['source'],
  startedAtMs: number,
  errorCode: string | null = null,
): DecisionTrace {
  const endedAtMs = Date.now();
  return {
    status,
    startedAt: new Date(startedAtMs).toISOString(),
    endedAt: new Date(endedAtMs).toISOString(),
    durationMs: Math.max(0, endedAtMs - startedAtMs),
    source,
    operation: 'classify',
    errorCode,
  };
}

const TIMEOUT_MS = 15_000;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: JsonRecord, keys: readonly string[]) {
  const sorted = Object.keys(value).sort();
  const expected = [...keys].sort();
  return sorted.length === expected.length && sorted.every((key, index) => key === expected[index]);
}

export function buildCoveragePayload(
  model: string,
  answer: string,
  anchors: readonly RubricAnchor[],
) {
  if (!model.trim() || model.length > 128
    || !answer.trim() || answer.length > 12_000
    || anchors.length < 1 || anchors.length > 10) {
    throw new DecisionShadowError('Decision-1 coverage request is invalid.');
  }
  const questions = Object.fromEntries(anchors.map((anchor, index) => [
    `criterion_${index}`,
    {
      type: 'choice',
      instructions: `Classify whether the submitted answer explicitly meets the ${anchor.label} criterion. Do not infer missing evidence.`,
      criteria: {
        covered: anchor.coveredWhen,
        missing: `The answer does not explicitly meet this criterion: ${anchor.coveredWhen}`,
      },
    },
  ]));
  return {
    model,
    state: answer,
    questions,
  };
}

function validChoiceAnswer(value: unknown) {
  if (!isRecord(value)
      || !exactKeys(value, ['choice', 'confidence', 'probabilities', 'type'])
      || value.type !== 'choice'
      || (value.choice !== 'covered' && value.choice !== 'missing')
      || typeof value.confidence !== 'number'
      || !Number.isFinite(value.confidence)
      || value.confidence < 0
      || value.confidence > 1
      || !isRecord(value.probabilities)
      || !exactKeys(value.probabilities, ['covered', 'missing'])) return false;
  const probabilities = value.probabilities;
  return ['covered', 'missing'].every((key) =>
      typeof probabilities[key] === 'number'
      && Number.isFinite(probabilities[key] as number)
      && (probabilities[key] as number) >= 0
      && (probabilities[key] as number) <= 1);
}

function validateCoverageReply(
  value: unknown,
  model: string,
  anchors: readonly RubricAnchor[],
): DecisionCoverageSummary {
  if (!isRecord(value)
    || !exactKeys(value, ['model', 'answers', 'usage'])
    || typeof value.model !== 'string'
    || !isRecord(value.answers)
    || !isRecord(value.usage)
    || !Object.keys(value.usage).length
    || !Object.values(value.usage).every((count) =>
      typeof count === 'number' && Number.isFinite(count) && count >= 0)) {
    throw new DecisionShadowError('Decision-1 coverage response is invalid.');
  }
  const expectedModel = model.toLowerCase();
  const actualModel = value.model.toLowerCase();
  if (actualModel !== expectedModel && actualModel !== `microsoft-${expectedModel}`) {
    throw new DecisionShadowError('Decision-1 coverage response model does not match.');
  }
  const keys = anchors.map((_, index) => `criterion_${index}`);
  const answers = value.answers as JsonRecord;
  if (!exactKeys(answers, keys)
    || !keys.every((key) => validChoiceAnswer(answers[key]))) {
    throw new DecisionShadowError('Decision-1 coverage response is incomplete.');
  }
  const classifiedAnchors: DecisionAnchorClassification[] = anchors.map((anchor, index) => {
    const answerRecord = answers[keys[index]] as JsonRecord;
    const probabilities = answerRecord.probabilities as JsonRecord;
    return {
      anchorId: anchor.id,
      label: anchor.label,
      choice: answerRecord.choice as Choice,
      confidence: answerRecord.confidence as number,
      coveredProbability: probabilities.covered as number,
    };
  });
  return {
    model: value.model,
    coveredAnchorIds: classifiedAnchors
      .filter((anchor) => anchor.choice === 'covered')
      .map((anchor) => anchor.anchorId),
    anchors: classifiedAnchors,
  };
}

async function readBoundedJson(response: Response) {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_DECISION_RESPONSE_BYTES) {
    throw new DecisionShadowError('Decision-1 coverage response exceeds the size limit.');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new DecisionShadowError('Decision-1 coverage response is empty.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_DECISION_RESPONSE_BYTES) {
        await reader.cancel();
        throw new DecisionShadowError('Decision-1 coverage response exceeds the size limit.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch (error) {
    if (error instanceof DecisionShadowError) throw error;
    throw new DecisionShadowError('Decision-1 coverage response is invalid JSON.');
  }
}

export function createDecisionCoverageClient(options: {
  endpoint: string;
  model: string;
  apiKey: string;
  fetch?: Fetch;
  onRequestStart?: () => void;
}) {
  const url = normalizeDecisionEndpoint(options.endpoint);
  const fetcher = options.fetch ?? globalThis.fetch;
  async function classifyDetailed(
    answer: string,
    anchors: readonly RubricAnchor[],
  ): Promise<DecisionCoverageSummary> {
    const body = JSON.stringify(buildCoveragePayload(options.model, answer, anchors));
    if (new TextEncoder().encode(body).byteLength > MAX_DECISION_REQUEST_BYTES) {
      throw new DecisionShadowError('Decision-1 coverage request exceeds the size limit.');
    }
    if (!options.apiKey) {
      throw new DecisionShadowError('Decision-1 API key is required.', 'key_required');
    }
    let response: Response;
    try {
      options.onRequestStart?.();
      response = await fetcher(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          'api-key': options.apiKey,
          'Content-Type': 'application/json',
        },
        body,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'TimeoutError') {
        throw new DecisionShadowError('Decision-1 coverage request timed out.', 'timeout');
      }
      const cause = error && typeof error === 'object'
        ? (error as { cause?: unknown }).cause
        : undefined;
      if ([error, cause].some((value) =>
        value instanceof Error && /redirect/i.test(value.message))) {
        throw new DecisionShadowError('Decision-1 redirect was rejected.', 'redirect_rejected');
      }
      throw new DecisionShadowError('Decision-1 coverage request failed.');
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new DecisionShadowError('Decision-1 API key was rejected.', 'key_required');
      }
      if (response.status === 429) throw new DecisionShadowError('Decision-1 is rate limited.', 'rate_limited');
      throw new DecisionShadowError('Decision-1 coverage is unavailable.');
    }
    return validateCoverageReply(await readBoundedJson(response), options.model, anchors);
  }
  return {
    classifyDetailed,
    async classify(answer: string, anchors: readonly RubricAnchor[]): Promise<DecisionCoverageResult> {
      const summary = await classifyDetailed(answer, anchors);
      return { model: summary.model, coveredAnchorIds: summary.coveredAnchorIds };
    },
  };
}

export type DecisionCoverageCacheRequest = {
  scopeId: string;
  endpoint: string;
  model: string;
  apiKey: string;
  question: string;
  answer: string;
  anchors: readonly RubricAnchor[];
  fetch?: Fetch;
  onTrace?: (trace: DecisionTrace) => void;
};

export type DecisionCoverageCache = ReturnType<typeof createDecisionCoverageCache>;

function buildCoverageCacheKey(input: DecisionCoverageCacheRequest) {
  const normalizedUrl = normalizeDecisionEndpoint(input.endpoint);
  const digest = createHash('sha256')
    .update(JSON.stringify([
      input.scopeId,
      normalizedUrl,
      input.model.trim().toLowerCase(),
      input.question,
      input.answer,
      input.anchors.map((anchor) => [anchor.id, anchor.label, anchor.coveredWhen]),
    ]))
    .digest('hex');
  return `${input.scopeId}:${digest}`;
}

export function createDecisionCoverageCache() {
  const entries = new Map<string, { scopeId: string; promise: Promise<DecisionCoverageSummary> }>();
  const closedScopes = new Set<string>();
  function getOrCreate(input: DecisionCoverageCacheRequest) {
    if (closedScopes.has(input.scopeId)) {
      throw new DecisionShadowError('Decision coverage scope is closed.');
    }
    const key = buildCoverageCacheKey(input);
    const existing = entries.get(key);
    if (existing) {
      return {
        promise: existing.promise,
        source: 'cache' as const,
        requestStartedAt: () => null,
      };
    }
    let requestStartedAtMs: number | null = null;
    const client = createDecisionCoverageClient({
      endpoint: input.endpoint,
      model: input.model,
      apiKey: input.apiKey,
      fetch: input.fetch,
      onRequestStart: () => { requestStartedAtMs = Date.now(); },
    });
    const promise = client.classifyDetailed(input.answer, input.anchors).catch((error: unknown) => {
      if (entries.get(key)?.promise === promise) entries.delete(key);
      throw error;
    });
    entries.set(key, { scopeId: input.scopeId, promise });
    return {
      promise,
      source: 'decision-api' as const,
      requestStartedAt: () => requestStartedAtMs,
    };
  }
  async function classifyWithTrace(input: DecisionCoverageCacheRequest) {
    const startedAtMs = Date.now();
    const record = (trace: DecisionTrace) => input.onTrace?.(trace);
    let request: ReturnType<typeof getOrCreate>;
    try {
      request = getOrCreate(input);
    } catch (error) {
      const code = error instanceof DecisionShadowError && error.message === 'Decision coverage scope is closed.'
        ? 'scope_closed'
        : safeDecisionErrorCode(error);
      record(makeDecisionTrace('unavailable', null, startedAtMs, code));
      throw error;
    }
    try {
      const result = await request.promise;
      const requestStartedAt = request.requestStartedAt();
      record(request.source === 'cache'
        ? makeDecisionTrace('cached', 'cache', startedAtMs)
        : requestStartedAt === null
          ? makeDecisionTrace('unavailable', null, startedAtMs, 'provider_unavailable')
          : makeDecisionTrace('called', 'decision-api', requestStartedAt));
      return result;
    } catch (error) {
      const requestStartedAt = request.requestStartedAt();
      record(request.source === 'cache'
        ? makeDecisionTrace('failed', 'cache', startedAtMs, safeDecisionErrorCode(error))
        : requestStartedAt === null
          ? makeDecisionTrace('unavailable', null, startedAtMs, safeDecisionErrorCode(error))
          : makeDecisionTrace('failed', 'decision-api', requestStartedAt, safeDecisionErrorCode(error)));
      throw error;
    }
  }
  return {
    classify(input: DecisionCoverageCacheRequest): Promise<DecisionCoverageSummary> {
      if (input.onTrace) return classifyWithTrace(input);
      try {
        return getOrCreate(input).promise;
      } catch (error) {
        return Promise.reject(error);
      }
    },
    clearScope(scopeId: string) {
      closedScopes.add(scopeId);
      for (const [key, entry] of entries.entries()) {
        if (entry.scopeId === scopeId) entries.delete(key);
      }
    },
    clearAll() {
      for (const entry of entries.values()) closedScopes.add(entry.scopeId);
      entries.clear();
    },
  };
}
