import { isActivitySteps } from './contracts';
import type { ActivityStep } from './activity';

export type SetupMessage = { role: 'user' | 'assistant'; text: string };
export type SetupExcerpt = {
  id: string;
  name: string;
  text: string;
};
export type SetupSourceSummary = {
  readUrls: string[];
  unreadableUrls: string[];
  packetNames: string[];
};
export type SetupReply = {
  kind: 'question' | 'plan';
  message: string;
  choices: string[];
  optional: boolean;
  role: string;
  interviewType: string;
};
export type SetupRequest = {
  requestId: string;
  conversationId?: string;
  messages: SetupMessage[];
  endpoint: string;
  deployment: string;
  excerpts?: readonly SetupExcerpt[];
};
export type SetupResult = (SetupReply & {
  activities?: readonly ActivityStep[];
  sources?: SetupSourceSummary;
}) | { kind: 'error'; message: string; activities?: readonly ActivityStep[] };

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => key in value);
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

function validSetupExcerpts(value: unknown): value is readonly SetupExcerpt[] {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > 10) return false;
  const ids = new Set<string>();
  let totalChars = 0;
  for (const item of value) {
    if (!record(item)
      || !exact(item, ['id', 'name', 'text'])
      || !text(item.id, 128)
      || ids.has(item.id)
      || !text(item.name, 300)
      || !text(item.text, 12_000)) {
      return false;
    }
    ids.add(item.id);
    totalChars += item.text.length;
    if (totalChars > 24_000) return false;
  }
  return true;
}

function validSetupSourceList(value: unknown, requireCleanDisplay = false): value is string[] {
  if (!Array.isArray(value) || value.length > 10) return false;
  const seen = new Set<string>();
  for (const item of value) {
    if (!text(item, 300) || seen.has(item) || /[\u0000-\u001f\u007f]/.test(item)) return false;
    if (requireCleanDisplay && /[?#@]/.test(item)) return false;
    seen.add(item);
  }
  return true;
}

function validSetupSources(value: unknown): value is SetupSourceSummary {
  if (value === undefined) return true;
  return record(value)
    && exact(value, ['readUrls', 'unreadableUrls', 'packetNames'])
    && validSetupSourceList(value.readUrls, true)
    && validSetupSourceList(value.unreadableUrls, true)
    && validSetupSourceList(value.packetNames, false);
}

export function assertSetupRequest(value: unknown): asserts value is SetupRequest {
  const requiredKeys = ['requestId', 'messages', 'endpoint', 'deployment'];
  const allowedKeys = [...requiredKeys, 'excerpts', 'conversationId'];
  if (!record(value)
    || !requiredKeys.every((key) => Object.hasOwn(value, key))
    || !Object.keys(value).every((key) => allowedKeys.includes(key))
    || !text(value.requestId, 128)
    || (value.conversationId !== undefined
      && (!text(value.conversationId, 128) || !/^[A-Za-z0-9:_-]+$/.test(value.conversationId)))
    || typeof value.endpoint !== 'string' || value.endpoint.length > 2048
    || typeof value.deployment !== 'string' || value.deployment.length > 128
    || !Array.isArray(value.messages) || value.messages.length < 1 || value.messages.length > 40
    || !value.messages.every((message: unknown) => record(message)
      && exact(message, ['role', 'text'])
      && (message.role === 'user' || message.role === 'assistant')
      && text(message.text, 4000))
    || value.messages.reduce((total: number, message: SetupMessage) => total + message.text.length, 0) > 10_000
    || value.messages[value.messages.length - 1].role !== 'user'
    || !validSetupExcerpts(value.excerpts)) {
    throw new Error('Invalid setup request.');
  }
}

export function assertSetupReply(value: unknown): asserts value is SetupReply {
  if (!record(value)
    || !optionalFields(value, ['kind', 'message', 'choices', 'optional', 'role', 'interviewType'], ['activities'])
    || (value.kind !== 'question' && value.kind !== 'plan')
    || !text(value.message, 1000)
    || !Array.isArray(value.choices) || value.choices.length > 6
    || !value.choices.every((choice: unknown) => text(choice, 100))
    || new Set(value.choices).size !== value.choices.length
    || typeof value.optional !== 'boolean'
    || typeof value.role !== 'string' || value.role.length > 200
    || typeof value.interviewType !== 'string' || value.interviewType.length > 80
    || (value.kind === 'question' && (value.role !== '' || value.interviewType !== ''))
    || (value.kind === 'plan' && (!text(value.role, 200) || !text(value.interviewType, 80)
      || value.choices.length !== 0 || value.optional))) {
    throw new Error('Invalid setup response.');
  }
}

export function assertSetupResult(value: unknown): asserts value is SetupResult {
  if (record(value) && value.kind === 'error') {
    if (!optionalFields(value, ['kind', 'message'], ['activities']) || !text(value.message, 1000)) {
      throw new Error('Invalid setup error.');
    }
    return;
  }
  if (!record(value)
    || !optionalFields(value, ['kind', 'message', 'choices', 'optional', 'role', 'interviewType'], ['activities', 'sources'])
    || !validSetupSources(value.sources)) {
    throw new Error('Invalid setup response.');
  }
  const { sources: _sources, ...replyPart } = value;
  assertSetupReply(replyPart);
}

function optionalFields(value: Record<string, unknown>, required: string[], optional: string[]): boolean {
  const keys = [...required, ...optional];
  if (!required.every((key) => Object.hasOwn(value, key))
    || !Object.keys(value).every((key) => keys.includes(key))) return false;
  return !Object.hasOwn(value, 'activities') || isActivitySteps(value.activities);
}

export const setupSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', enum: ['question', 'plan'] },
    message: { type: 'string' },
    choices: { type: 'array', items: { type: 'string' } },
    optional: { type: 'boolean' },
    role: { type: 'string' },
    interviewType: { type: 'string' },
  },
  required: ['kind', 'message', 'choices', 'optional', 'role', 'interviewType'],
};

export function setupMessagesForProvider(messages: SetupMessage[]): SetupMessage[] {
  return messages.map(({ role, text: message }) => ({
    role,
    text: message.replace(/https?:\/\/[^\s<>"']+/gi, (match) => {
      const candidate = match.replace(/[),.;\]}]+$/, '');
      const suffix = match.slice(candidate.length);
      try {
        const url = new URL(candidate);
        url.username = '';
        url.password = '';
        for (const name of [...url.searchParams.keys()]) {
          if (/^(?:token|key|sig|signature|access_token|api_key|auth)$/i.test(name)) {
            url.searchParams.delete(name);
          }
        }
        url.hash = '';
        return `${url.href}${suffix}`;
      } catch {
        return `[link omitted]${suffix}`;
      }
    }),
  }));
}

export function extractSetupUrls(messages: readonly SetupMessage[], maxUrls = 10): string[] {
  const collected: string[] = [];
  for (const message of messages) {
    if (message.role !== 'user') continue;
    for (const match of message.text.matchAll(/https:\/\/[^\s<>"']+/gi)) {
      const candidate = match[0].replace(/[),.;\]}]+$/, '');
      if (candidate.length > 2048) continue;
      try {
        const url = new URL(candidate);
        if (url.protocol !== 'https:'
          || !url.hostname
          || url.username
          || url.password
          || (url.port && url.port !== '443')) continue;
        url.hash = '';
        const existingIndex = collected.indexOf(url.href);
        if (existingIndex >= 0) collected.splice(existingIndex, 1);
        collected.push(url.href);
      } catch {
        continue;
      }
    }
  }
  return collected.slice(-maxUrls);
}

export function sanitizeSetupUrlDisplay(rawUrl: string, hostOnly = false): string {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (hostOnly) return host.slice(0, 120);
    const cleanPath = url.pathname.replace(/\/+$/, '');
    const label = !cleanPath || cleanPath === '/' ? host : `${host}${cleanPath}`;
    return label.length <= 96 ? label : `${label.slice(0, 93)}…`;
  } catch {
    return 'link';
  }
}
