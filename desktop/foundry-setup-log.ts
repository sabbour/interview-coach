import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { APIConnectionError, APIConnectionTimeoutError } from 'openai';

type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const state = (value: unknown, allowed: readonly string[]) =>
  value === undefined ? 'missing' : value === null ? 'null'
    : typeof value === 'string' && allowed.includes(value) ? value : 'other';
const states = ['completed', 'failed', 'in_progress', 'cancelled', 'queued', 'incomplete'];
const length = (value: unknown) => typeof value === 'string' ? value.length : null;

function errorSummary(value: unknown) {
  if (!record(value)) return { present: value != null };
  const message = typeof value.message === 'string' ? value.message.slice(0, 8192).toLowerCase() : '';
  return {
    present: true,
    code: state(value.code, [
      'invalid_request_error', 'unsupported_parameter', 'invalid_value', 'model_not_found',
      'deployment_not_found', 'BadArgument', 'server_error', 'rate_limit_exceeded',
      'rate_limited', 'provider_unavailable', 'invalid_prompt', 'content_filter',
      'context_length_exceeded', 'authentication_error',
    ]),
    parameter: state(value.param, [
      'model', 'input', 'store', 'text', 'text.format', 'text.format.type', 'text.format.name',
      'text.format.strict', 'text.format.schema', 'input[0].role', 'input[0].content',
      'input[1].role', 'input[1].content', 'input.0.role', 'input.0.content', 'input.1.role',
      'input.1.content', 'max_output_tokens',
    ]),
    messageLength: length(value.message),
    detailCategories: ([
      ['unsupported_parameter', /unsupported|not supported/],
      ['format', /text\.format|response format/],
      ['schema', /json schema/],
      ['deployment', /deployment|model not found/],
      ['authentication', /authentication|credential|api key/],
      ['rate_limit', /rate limit/],
      ['content_filter', /content filter/],
      ['token_limit', /max_output_tokens|token limit/],
      ['timeout', /timeout|timed out/],
    ] as const).filter(([, pattern]) => pattern.test(message)).map(([category]) => category),
  };
}

export function setupResponseSummary(value: unknown) {
  if (!record(value)) return { bodyType: value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value };
  const output = Array.isArray(value.output) ? value.output : [];
  return {
    bodyType: 'object',
    object: state(value.object, ['response']),
    status: state(value.status, states),
    error: errorSummary(value.error),
    incompleteReason: state(record(value.incomplete_details) ? value.incomplete_details.reason : undefined,
      ['max_output_tokens', 'content_filter']),
    incompleteDetailsPresent: value.incomplete_details != null,
    outputTextLength: length(value.output_text),
    outputArrayPresent: Array.isArray(value.output),
    outputCount: output.length,
    outputPresent: output.length > 0 || (typeof value.output_text === 'string' && value.output_text.length > 0),
    outputItems: output.slice(0, 20).map((item: unknown) => {
      if (!record(item)) return { type: 'non_object' };
      const content = Array.isArray(item.content) ? item.content : [];
      return {
        type: state(item.type, [
          'message', 'output_message', 'reasoning', 'function_call', 'web_search_call',
          'file_search_call', 'mcp_call', 'mcp_list_tools', 'computer_call',
        ]),
        status: state(item.status, states),
        role: state(item.role, ['assistant', 'user', 'system', 'developer']),
        phase: state(item.phase, ['commentary', 'final_answer']),
        contentArrayPresent: Array.isArray(item.content),
        contentCount: content.length,
        content: content.slice(0, 10).map((part: unknown) => !record(part) ? { type: 'non_object' } : {
          type: state(part.type, ['output_text', 'refusal']),
          textLength: length(part.text),
          refusalLength: length(part.refusal),
        }),
        omittedContentCount: Math.max(0, content.length - 10),
      };
    }),
    omittedOutputCount: Math.max(0, output.length - 20),
  };
}

export function setupHttpSummary(status?: number, requestId?: string | null, error?: unknown) {
  return {
    status: status ?? null,
    requestId: typeof requestId === 'string'
      && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(requestId)
      ? requestId : null,
    requestIdPresent: Boolean(requestId),
    providerError: errorSummary(error),
  };
}

export function setupTransportSummary(value: unknown) {
  const error = record(value) ? value : {};
  const cause = record(error.cause) ? error.cause : {};
  return {
    name: value instanceof APIConnectionTimeoutError ? 'APIConnectionTimeoutError'
      : value instanceof APIConnectionError ? 'APIConnectionError'
        : state(error.name, ['TypeError', 'AbortError', 'TimeoutError']),
    causeName: state(cause.name, ['TypeError', 'AbortError', 'TimeoutError', 'Error']),
    causeCode: state(cause.code, [
      'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN',
      'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID',
    ]),
  };
}

export function setupReplyShape(value: unknown) {
  if (!record(value)) return { type: value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value };
  const keys = ['kind', 'message', 'choices', 'optional', 'role', 'interviewType'];
  return {
    type: 'object',
    missingFields: keys.filter((key) => !(key in value)),
    extraFieldCount: Object.keys(value).filter((key) => !keys.includes(key)).length,
    kind: state(value.kind, ['question', 'plan']),
    messageLength: length(value.message),
    choicesArrayPresent: Array.isArray(value.choices),
    choiceCount: Array.isArray(value.choices) ? value.choices.length : null,
    choiceLengths: Array.isArray(value.choices) ? value.choices.slice(0, 7).map(length) : [],
    optionalType: typeof value.optional,
    roleLength: length(value.role),
    interviewTypeLength: length(value.interviewType),
  };
}

export type SetupFailureReason =
  | 'request_failed' | 'response_decode_failed' | 'transport_failed' | 'timeout' | 'redirect_rejected' | 'credential_required'
  | 'rate_limited' | 'provider_unavailable' | 'deadline' | 'invalid_output'
  | 'non_object' | 'response_incomplete' | 'token_limit' | 'response_status_missing'
  | 'response_status_null' | 'response_not_completed' | 'empty_output_text'
  | 'output_missing' | 'output_empty' | 'refusal' | 'output_text_missing'
  | 'invalid_json' | 'invalid_schema' | 'contract_rejected';
export type FoundryFailureOperation =
  | 'setup' | 'research' | 'prepare' | 'proposeProbe' | 'observe' | 'review' | 'discovery';
export type FoundrySetupFailure = {
  timestamp: string;
  operation?: FoundryFailureOperation;
  stage: 'request' | 'output' | 'json' | 'schema';
  reason: SetupFailureReason;
  http: ReturnType<typeof setupHttpSummary>;
  response: ReturnType<typeof setupResponseSummary>;
  transport?: ReturnType<typeof setupTransportSummary>;
  replyShape?: ReturnType<typeof setupReplyShape>;
};

export const SETUP_LOG_MAX_BYTES = 256 * 1024;

export function createSetupFailureLog(logsDirectory: string) {
  const filename = path.join(logsDirectory, 'foundry-setup-errors.jsonl');
  const previous = path.join(logsDirectory, 'foundry-setup-errors.previous.jsonl');
  let warned = false;
  const warn = () => {
    if (!warned) {
      warned = true;
      console.error('Foundry setup failure log could not be written.');
    }
  };
  try {
    mkdirSync(logsDirectory, { recursive: true });
  } catch {
    warn();
  }
  return (entry: FoundrySetupFailure) => {
    try {
      const line = `${JSON.stringify(entry)}\n`;
      const bytes = Buffer.byteLength(line);
      if (bytes > SETUP_LOG_MAX_BYTES) throw new Error('Setup log entry exceeds the size limit.');
      mkdirSync(logsDirectory, { recursive: true });
      if (existsSync(filename) && statSync(filename).size + bytes > SETUP_LOG_MAX_BYTES) {
        rmSync(previous, { force: true });
        renameSync(filename, previous);
      }
      appendFileSync(filename, line, 'utf8');
    } catch {
      warn();
    }
  };
}
