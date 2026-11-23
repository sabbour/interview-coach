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

export type DecisionCoverageResult = {
  coveredAnchorIds: string[];
  model: string;
};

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
): DecisionCoverageResult {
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
  return {
    model: value.model,
    coveredAnchorIds: anchors.filter((_, index) =>
      (answers[keys[index]] as JsonRecord).choice === 'covered')
      .map(({ id }) => id),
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
}) {
  const url = normalizeDecisionEndpoint(options.endpoint);
  const fetcher = options.fetch ?? globalThis.fetch;
  return {
    async classify(answer: string, anchors: readonly RubricAnchor[]) {
      const body = JSON.stringify(buildCoveragePayload(options.model, answer, anchors));
      if (new TextEncoder().encode(body).byteLength > MAX_DECISION_REQUEST_BYTES) {
        throw new DecisionShadowError('Decision-1 coverage request exceeds the size limit.');
      }
      if (!options.apiKey) {
        throw new DecisionShadowError('Decision-1 API key is required.', 'key_required');
      }
      let response: Response;
      try {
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
    },
  };
}
