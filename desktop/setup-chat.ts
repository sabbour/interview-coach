import { isActivitySteps } from './contracts';
import type { ActivityStep } from './activity';

export type SetupMessage = { role: 'user' | 'assistant'; text: string };
export type SetupExcerpt = {
  id: string;
  name: string;
  text: string;
  contentHash?: string;
  extractionStatus?: 'complete' | 'partial' | 'failed' | 'empty';
  extractionReason?: string;
};
export const MAX_SETUP_PACKETS = 10;
export const MAX_SETUP_PACKET_CHUNKS = 20;

export class SetupContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SetupContractError';
  }
}
export type SetupSourceSummary = {
  readUrls: string[];
  unreadableUrls: string[];
  packetNames: string[];
  packetStatuses?: readonly {
    id: string;
    name: string;
    status: 'analyzed' | 'retrieval' | 'partial' | 'failed' | 'timed_out' | 'duplicate' | 'limit' | 'empty';
    reason: string;
  }[];
};
export type SetupReply = {
  kind: 'question' | 'plan' | 'draft';
  message: string;
  choices: string[];
  optional: boolean;
  role: string;
  interviewType: string;
  company?: string;
};
export type SetupRequest = {
  requestId: string;
  reviewPlan?: true;
  provider?: 'custom';
  wireApi?: 'completions' | 'responses';
  localWebSearch?: true;
  foundrySearch?: 'duckduckgo';
  conversationId?: string;
  company?: string;
  messages: SetupMessage[];
  endpoint: string;
  deployment: string;
  excerpts?: readonly SetupExcerpt[];
};
export type SetupResult = (SetupReply & {
  activities?: readonly ActivityStep[];
  sources?: SetupSourceSummary;
}) | { kind: 'error'; message: string; activities?: readonly ActivityStep[] };
export type SetupResearchUpdate = {
  conversationId: string;
  status: 'running' | 'completed' | 'failed';
  readUrls: string[];
  unreadableUrls: string[];
};

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => key in value);
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

function validSetupExcerpts(value: unknown): value is readonly SetupExcerpt[] {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > MAX_SETUP_PACKET_CHUNKS) return false;
  const ids = new Set<string>();
  let totalChars = 0;
  const packetNames = new Map<string, string>();
  const packetContent = new Set<string>();
  for (const item of value) {
    if (!record(item)
      || !exactOptional(item, ['id', 'name', 'text'], [
        'contentHash', 'extractionStatus', 'extractionReason',
      ])
      || !text(item.id, 128)
      || ids.has(item.id)
      || !text(item.name, 300)
      || typeof item.text !== 'string'
      || (item.text.length === 0 && item.extractionStatus !== 'failed'
        && item.extractionStatus !== 'empty')
      || item.text.length > 250_000
      || (item.contentHash !== undefined
        && (typeof item.contentHash !== 'string'
          || !/^[a-f0-9]{64}$/i.test(item.contentHash)))
      || (item.extractionStatus !== undefined
        && !['complete', 'partial', 'failed', 'empty'].includes(String(item.extractionStatus)))
      || (item.extractionReason !== undefined && !text(item.extractionReason, 200))) {
      return false;
    }
    ids.add(item.id);
    const packetId = item.id.replace(/-part-\d+$/, '');
    const priorName = packetNames.get(packetId);
    if (priorName !== undefined && priorName !== item.name) return false;
    packetNames.set(packetId, item.name);
    if (item.text.trim()
      || item.extractionStatus === 'failed'
      || item.extractionStatus === 'empty') packetContent.add(packetId);
    totalChars += item.text.length;
    if (totalChars > 10 * 250_000) return false;
  }
  return packetNames.size <= MAX_SETUP_PACKETS && packetContent.size === packetNames.size;
}

export function groupSetupExcerpts(excerpts: readonly SetupExcerpt[]) {
  const groups = new Map<string, {
    order: number;
    chunks: (SetupExcerpt & { part: number })[];
    name: string;
    contentHash?: string;
    extractionStatus?: 'complete' | 'partial' | 'failed' | 'empty';
    extractionReason?: string;
  }>();
  excerpts.forEach((excerpt, order) => {
    const match = excerpt.id.match(/^(.*)-part-(\d+)$/);
    const packetId = match?.[1] ?? excerpt.id;
    const part = Number(match?.[2] ?? 1);
    const group = groups.get(packetId) ?? { order, chunks: [], name: excerpt.name };
    group.chunks.push({ ...excerpt, part });
    if (excerpt.contentHash) group.contentHash = excerpt.contentHash;
    if (excerpt.extractionStatus) group.extractionStatus = excerpt.extractionStatus;
    if (excerpt.extractionReason) group.extractionReason = excerpt.extractionReason;
    groups.set(packetId, group);
  });
  return [...groups.entries()]
    .sort(([leftId, left], [rightId, right]) => {
      const leftNumber = leftId.match(/^packet-(\d+)$/)?.[1];
      const rightNumber = rightId.match(/^packet-(\d+)$/)?.[1];
      if (leftNumber && rightNumber) return Number(leftNumber) - Number(rightNumber);
      return left.order - right.order;
    })
    .map(([id, group]) => {
      let text = '';
      const sourceChunks = group.chunks.sort((left, right) => left.part - right.part)
        .map((chunk) => {
          const start = text.length;
          text += chunk.text;
          return { sourceId: chunk.id, start, end: text.length };
        });
      return {
        id,
        name: group.name,
        text,
        sourceChunks,
        ...(group.contentHash ? { contentHash: group.contentHash } : {}),
        ...(group.extractionStatus ? { extractionStatus: group.extractionStatus } : {}),
        ...(group.extractionReason ? { extractionReason: group.extractionReason } : {}),
      };
    });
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
    && exactOptional(value, ['readUrls', 'unreadableUrls', 'packetNames'], ['packetStatuses'])
    && validSetupSourceList(value.readUrls, true)
    && validSetupSourceList(value.unreadableUrls, true)
    && validSetupSourceList(value.packetNames, false)
    && (value.packetStatuses === undefined
      || (Array.isArray(value.packetStatuses) && value.packetStatuses.length <= MAX_SETUP_PACKETS
        && value.packetStatuses.every((item: unknown) => record(item)
          && exact(item, ['id', 'name', 'status', 'reason'])
          && text(item.id, 128)
          && text(item.name, 300)
          && ['analyzed', 'retrieval', 'partial', 'failed', 'timed_out', 'duplicate', 'limit', 'empty']
            .includes(String(item.status))
          && typeof item.reason === 'string' && item.reason.length <= 200)));
}

export function assertSetupRequest(value: unknown): asserts value is SetupRequest {
  const requiredKeys = ['requestId', 'messages', 'endpoint', 'deployment'];
  const allowedKeys = [...requiredKeys, 'excerpts', 'conversationId', 'company', 'localWebSearch', 'reviewPlan', 'provider', 'foundrySearch', 'wireApi'];
  if (!record(value)
    || (value.provider !== undefined && value.provider !== 'custom')
    || (value.wireApi !== undefined && value.wireApi !== 'completions' && value.wireApi !== 'responses')
    || !requiredKeys.every((key) => Object.hasOwn(value, key))
    || !Object.keys(value).every((key) => allowedKeys.includes(key))
    || (value.localWebSearch !== undefined && value.localWebSearch !== true)
    || (value.foundrySearch !== undefined && value.foundrySearch !== 'duckduckgo')
    || (value.reviewPlan !== undefined && value.reviewPlan !== true)
    || !text(value.requestId, 128)
    || (value.conversationId !== undefined
      && (!text(value.conversationId, 128) || !/^[A-Za-z0-9:_-]+$/.test(value.conversationId)))
    || (value.company !== undefined && !text(value.company, 200))
    || typeof value.endpoint !== 'string' || value.endpoint.length > 2048
    || typeof value.deployment !== 'string' || value.deployment.length > 128
    || !Array.isArray(value.messages) || value.messages.length < 1 || value.messages.length > 40
    || !value.messages.every((message: unknown) => record(message)
      && exact(message, ['role', 'text'])
      && (message.role === 'user' || message.role === 'assistant')
      && text(message.text, 4000))
    || value.messages.reduce((total: number, message: SetupMessage) => total + message.text.length, 0) > 10_000
    || (!value.reviewPlan && value.messages[value.messages.length - 1].role !== 'user')
    || !value.messages.some((message: SetupMessage) => message.role === 'user')
    || !validSetupExcerpts(value.excerpts)) {
    throw new Error('Invalid setup request.');
  }
}

export function assertSetupReply(value: unknown): asserts value is SetupReply {
  if (!record(value)) throw new SetupContractError('The setup reply must be an object.');
  if (!optionalFields(value, ['kind', 'message', 'choices', 'optional', 'role', 'interviewType'], ['activities', 'company'])) {
    throw new SetupContractError('The setup reply has missing or unsupported fields.');
  }
  if (value.company !== undefined && (typeof value.company !== 'string' || value.company.length > 200)) {
    throw new SetupContractError('The setup reply company must be 200 characters or fewer.');
  }
  if (value.kind !== 'question' && value.kind !== 'plan' && value.kind !== 'draft') {
    throw new SetupContractError('Invalid setup reply kind.');
  }
  if (!text(value.message, value.kind === 'question' ? 4000 : 1000)) {
    throw new SetupContractError('Invalid setup reply message length.');
  }
  if (!Array.isArray(value.choices) || value.choices.length > 6
    || !value.choices.every((choice: unknown) => text(choice, 100))
    || new Set(value.choices).size !== value.choices.length) {
    throw new SetupContractError('The setup reply must contain at most six unique choices of 100 characters each.');
  }
  if (typeof value.optional !== 'boolean') {
    throw new SetupContractError('The setup reply optional field must be a boolean.');
  }
  if (typeof value.role !== 'string' || value.role.length > 200) {
    throw new SetupContractError('The setup reply role must be 200 characters or fewer.');
  }
  if (typeof value.interviewType !== 'string' || value.interviewType.length > 80) {
    throw new SetupContractError('The setup reply interview type must be 80 characters or fewer.');
  }
  if (value.kind === 'question' && (value.role !== '' || value.interviewType !== '')) {
    throw new SetupContractError('A question reply must use an empty role and interview type.');
  }
  if (value.kind === 'plan' && (!text(value.role, 200) || !text(value.interviewType, 80)
    || value.choices.length !== 0 || value.optional)) {
    throw new SetupContractError('A plan reply needs a role and interview type, with no choices or optional skip.');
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
    || !optionalFields(value, ['kind', 'message', 'choices', 'optional', 'role', 'interviewType'], ['activities', 'sources', 'company'])
    || !validSetupSources(value.sources)) {
    throw new Error('Invalid setup response.');
  }
  const { sources: _sources, ...replyPart } = value;
  assertSetupReply(replyPart);
}

export function assertSetupResearchUpdate(value: unknown): asserts value is SetupResearchUpdate {
  if (!record(value)
    || !exact(value, ['conversationId', 'status', 'readUrls', 'unreadableUrls'])
    || !text(value.conversationId, 128) || !/^[A-Za-z0-9:_-]+$/.test(value.conversationId)
    || !['running', 'completed', 'failed'].includes(String(value.status))
    || !validSetupSourceList(value.readUrls, true)
    || !validSetupSourceList(value.unreadableUrls, true)) {
    throw new TypeError('Invalid Setup research update.');
  }
}

function optionalFields(value: Record<string, unknown>, required: string[], optional: string[]): boolean {
  const keys = [...required, ...optional];
  if (!required.every((key) => Object.hasOwn(value, key))
    || !Object.keys(value).every((key) => keys.includes(key))) return false;
  return !Object.hasOwn(value, 'activities') || isActivitySteps(value.activities);
}

function exactOptional(value: Record<string, unknown>, required: string[], optional: string[]): boolean {
  const keys = [...required, ...optional];
  return required.every((key) => Object.hasOwn(value, key))
    && Object.keys(value).every((key) => keys.includes(key));
}

export const setupSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', enum: ['question', 'plan'] },
    message: { type: 'string', maxLength: 1000 },
    choices: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 100 } },
    optional: { type: 'boolean' },
    role: { type: 'string', maxLength: 200 },
    interviewType: { type: 'string', maxLength: 80 },
    company: { type: 'string', maxLength: 200 },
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
