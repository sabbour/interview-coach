import { QUESTIONS } from '../src/data';
import type {
  AgentAdapters,
  AgentOperation,
  PublicReaderAdapter,
  ResponsesAdapter,
  ResponsesRequest,
} from '@agent-core';

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readInput(request: ResponsesRequest): JsonRecord {
  const value: unknown = JSON.parse(request.input);
  if (!isRecord(value)) throw new Error('Fixture model input is invalid.');
  return value;
}

function fixtureOutput(operation: AgentOperation, input: JsonRecord, includeFrameworkClaims = false) {
  if (operation === 'research') {
    const context = isRecord(input.publicContext) ? input.publicContext : {};
    return {
      roleScope: `Interview practice for ${String(context.role ?? 'the supplied role')}.`,
      seniority: 'Not specified.',
      competencies: [],
      employerClaims: [],
      ...(includeFrameworkClaims ? { frameworkClaims: [] } : {}),
      suppliedClaims: [],
      generalSuggestions: [{
        id: 'general-answer-structure',
        text: 'Use a specific example, explain your decisions, and describe the result.',
        label: 'general',
      }],
      gaps: ['The fixture research adapter does not provide external sources.'],
      sourceStatus: 'general_only',
    };
  }

  if (operation === 'prepare') {
    const count = Number(input.questionCount);
    if (!Number.isInteger(count) || count < 1 || count > QUESTIONS.length) {
      throw new Error('Fixture question count is invalid.');
    }
    return {
      questions: QUESTIONS.slice(0, count).map((question, questionIndex) => ({
        id: question.id,
        text: question.text,
        competency: String(input.role ?? 'Interview practice'),
        difficulty: 'intermediate',
        claimIds: [],
        generic: true,
        followUpIntent: 'Explore a decision or result.',
        anchors: question.points.map((point) => ({
          id: `q${questionIndex + 1}-${point.id}`,
          label: point.label,
          coveredWhen: point.keywords.join(' | '),
          partialWhen: point.tip,
        })),
      })),
    };
  }

  if (operation === 'proposeProbe') {
    const ids = Array.isArray(input.allowedAnchorIds) ? input.allowedAnchorIds : [];
    return {
      followUp: typeof ids[0] === 'string'
        ? { anchorId: ids[0], text: 'What did you decide, and why?' }
        : null,
    };
  }

  if (operation === 'observe') {
    const turn = isRecord(input.turn) ? input.turn : {};
    const answer = isRecord(turn.committedAnswer) && typeof turn.committedAnswer.text === 'string'
      ? turn.committedAnswer.text
      : '';
    const rubric = Array.isArray(turn.rubric) ? turn.rubric : [];
    const observations = rubric.flatMap((raw: unknown) => {
      if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.coveredWhen !== 'string') return [];
      const keyword = raw.coveredWhen.split('|').map((item) => item.trim()).find((item) =>
        item.length > 1 && answer.toLowerCase().includes(item.toLowerCase()));
      const start = keyword ? answer.toLowerCase().indexOf(keyword.toLowerCase()) : -1;
      return [{
        anchorId: raw.id,
        rating: keyword ? 'covered' : 'missing',
        quote: keyword ? answer.slice(start, start + keyword.length) : null,
        reason: keyword ? 'The committed answer includes a matching detail.' : 'The committed answer does not include this detail.',
      }];
    });
    const hasCoverage = observations.some((item) => item.rating === 'covered');
    return {
      observations,
      feedback: {
        strength: hasCoverage ? 'The answer includes a specific detail.' : null,
        improvement: hasCoverage ? null : 'Add one specific example from your experience.',
      },
    };
  }

  if (operation === 'review') {
    const observations = Array.isArray(input.observations) ? input.observations : [];
    const covered = observations.find((item: unknown) => isRecord(item) && item.rating === 'covered');
    const missing = observations.find((item: unknown) =>
      isRecord(item) && (item.rating === 'missing' || item.rating === 'partial'));
    return {
      keep: covered && isRecord(covered)
        ? [{ observationIds: [String(covered.id)], text: 'Keep using specific evidence in your answers.' }]
        : [],
      change: missing && isRecord(missing)
        ? [{ observationIds: [String(missing.id)], text: 'Add a specific example where an answer point was not covered.' }]
        : [],
      exercise: missing && isRecord(missing)
        ? [{ observationIds: [String(missing.id)], text: 'Practice one concise example that addresses the open point.' }]
        : [],
    };
  }

  throw new Error('Fixture operation is unsupported.');
}

export function createFixtureResponsesAdapter(options: { probeDelayMs?: number } = {}): ResponsesAdapter {
  return {
    async create(request) {
      if (request.operation === 'proposeProbe' && options.probeDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.probeDelayMs));
      }
      return {
        outputText: JSON.stringify(fixtureOutput(
          request.operation,
          readInput(request),
          request.operation === 'research'
            && isRecord(request.text.format.schema.properties)
            && Object.hasOwn(request.text.format.schema.properties, 'frameworkClaims'),
        )),
        providerVersion: 'fixture-v1',
      };
    },
  };
}

export function createFixtureAgentAdapters(
  reader: PublicReaderAdapter,
  options: { probeDelayMs?: number } = {},
): AgentAdapters {
  return {
    responses: createFixtureResponsesAdapter(options),
    reader,
    discovery: { discover: async () => [] },
  };
}
