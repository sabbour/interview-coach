import { isActivitySteps } from './contracts';
import type { ActivityStep } from './activity';

export type SetupMessage = { role: 'user' | 'assistant'; text: string };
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
  messages: SetupMessage[];
  endpoint: string;
  deployment: string;
};
export type SetupResult = (SetupReply & { activities?: readonly ActivityStep[] })
  | { kind: 'error'; message: string; activities?: readonly ActivityStep[] };

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => key in value);
const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

export function assertSetupRequest(value: unknown): asserts value is SetupRequest {
  if (!record(value) || !exact(value, ['requestId', 'messages', 'endpoint', 'deployment'])
    || !text(value.requestId, 128)
    || typeof value.endpoint !== 'string' || value.endpoint.length > 2048
    || typeof value.deployment !== 'string' || value.deployment.length > 128
    || !Array.isArray(value.messages) || value.messages.length < 1 || value.messages.length > 40
    || !value.messages.every((message: unknown) => record(message)
      && exact(message, ['role', 'text'])
      && (message.role === 'user' || message.role === 'assistant')
      && text(message.text, 4000))
    || value.messages.reduce((total: number, message: SetupMessage) => total + message.text.length, 0) > 10_000
    || value.messages[value.messages.length - 1].role !== 'user') {
    throw new Error('Invalid setup request.');
  }
}

export function assertSetupReply(value: unknown): asserts value is SetupReply {
  if (!record(value)
    || !optionalActivities(value, ['kind', 'message', 'choices', 'optional', 'role', 'interviewType'])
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
    if (!optionalActivities(value, ['kind', 'message']) || !text(value.message, 1000)) {
      throw new Error('Invalid setup error.');
    }
    return;
  }
  assertSetupReply(value);
}

function optionalActivities(value: Record<string, unknown>, required: string[]): boolean {
  const keys = [...required, 'activities'];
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
      try {
        const url = new URL(match);
        url.username = '';
        url.password = '';
        url.search = '';
        url.hash = '';
        return url.href;
      } catch {
        return '[link omitted]';
      }
    }),
  }));
}
