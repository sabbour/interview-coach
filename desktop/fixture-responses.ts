import { QUESTIONS } from '../src/data';
import type {
  AgentAdapters,
  AgentOperation,
  ResponsesAdapter,
  ResponsesRequest,
} from '@agent-core';

type JsonRecord = Record<string, unknown>;

// Framing and blanks that bring the fixture rewrite to 30–60 seconds without new facts.
export const FIXTURE_REWRITE_FRAME = [
  'The situation was [add the situation and why it mattered].',
  'My task was [add the goal you owned and the constraint you faced].',
  'First, I [add the first action you took and why you chose it].',
  'Then I [add the next action and the tradeoff you weighed].',
  'The result was [add the result you saw, with a measure if you have one].',
  'Next time I would [add what you would change and why].',
  'The lesson for this role is [add the skill this example proves].',
].join(' ');

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readInput(request: ResponsesRequest): JsonRecord {
  const value: unknown = JSON.parse(request.input);
  if (!isRecord(value)) throw new Error('Fixture model input is invalid.');
  return value;
}

function fixtureOutput(
  operation: AgentOperation,
  input: JsonRecord,
  includeFrameworkClaims = false,
  markdownCoachReply = false,
) {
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
    if (!Number.isInteger(count) || count < 1 || count > 20) {
      throw new Error('Fixture question count is invalid.');
    }
    const previous = Array.isArray(input.previousQuestions) ? input.previousQuestions : [];
    const start = previous.length;
    const questions = Array.from({ length: count }, (_, questionOffset) => {
      const questionIndex = start + questionOffset;
      const fixed = QUESTIONS[questionIndex];
      if (fixed) {
        return {
          id: fixed.id,
          text: fixed.text,
          points: fixed.points,
        };
      }
      const generatedNumber = questionIndex - QUESTIONS.length + 1;
      return {
        id: `extended-question-${generatedNumber}`,
        text: `Tell me about another project where you handled a distinct challenge ${generatedNumber}?`,
        points: [
          {
            id: `context-${generatedNumber}`,
            label: 'Relevant context',
            keywords: [`challenge ${generatedNumber}`],
            tip: 'Name the situation and constraints.',
          },
          {
            id: `action-${generatedNumber}`,
            label: 'Your action',
            keywords: [`decision ${generatedNumber}`],
            tip: 'Explain one decision you made.',
          },
          {
            id: `result-${generatedNumber}`,
            label: 'Result',
            keywords: [`result ${generatedNumber}`],
            tip: 'Describe the measurable outcome.',
          },
        ],
      };
    });
    return {
      questions: questions.map((question, questionOffset) => ({
        id: question.id,
        text: input.mode === 'case'
          ? questionOffset === 0
            ? 'A product is losing repeat purchases. What two or three clarifying questions would you ask?'
            : 'With a 30-day retention constraint, a 5% margin, and a 2x acquisition cost, do the math and state the trade-off, success threshold, and kill threshold.'
          : input.mode === 'writing'
            ? 'Write a substantial one-page executive pitch for the decision, its customer value, evidence, trade-offs, and next step.'
            : question.text,
        competency: String(input.role ?? 'Interview practice'),
        difficulty: 'intermediate',
        claimIds: [],
        generic: true,
        followUpIntent: 'Explore a decision or result.',
        anchors: input.mode === 'case'
          ? questionOffset === 0
            ? [
                { id: 'case-clarifying', label: 'Clarifying questions', coveredWhen: 'two questions | three questions | scope | constraint | customer', partialWhen: 'Ask a focused question before solving.' },
                { id: 'case-assumptions', label: 'Assumptions to test', coveredWhen: 'assume | assumption | validate | baseline', partialWhen: 'Name one assumption that changes the case.' },
              ]
            : [
                { id: 'case-math', label: 'Math and constraint check', coveredWhen: 'percent | % | margin | cost | calculate', partialWhen: 'Show the relevant calculation.' },
                { id: 'case-tradeoff', label: 'Trade-off', coveredWhen: 'trade-off | instead | versus | risk', partialWhen: 'State what is gained and lost.' },
                { id: 'case-thresholds', label: 'Success and kill thresholds', coveredWhen: 'success | kill | stop | threshold', partialWhen: 'Set explicit success and stop conditions.' },
              ]
          : question.points.map((point) => ({
              id: `q${start + questionOffset + 1}-${point.id}`,
              label: point.label,
              coveredWhen: point.keywords.join(' | '),
              partialWhen: point.tip,
            })),
      })),
    };
  }

  if (operation === 'proposeProbe') {
    const ids = Array.isArray(input.allowedAnchorIds) ? input.allowedAnchorIds : [];
    const turn = isRecord(input.turn) ? input.turn : {};
    const question = isRecord(turn.question) ? turn.question : {};
    const questionId = String(question.id ?? '');
    return {
      followUp: typeof ids[0] === 'string'
        ? {
            anchorId: ids[0],
            text: turn.mode === 'writing'
              ? `What evidence would make a skeptical VP believe ${String(questionId || 'this pitch')}, and what trade-off would you make explicit?`
              : questionId === 'project-led'
              ? 'What did you decide, and why?'
              : `What specific decision shaped your answer to ${questionId}, and why?`,
          }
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
    const openingSentence = answer.trim().split(/(?<=[.!?])\s+/)[0] ?? '';
    const rewriteText = `${/[.!?]$/.test(openingSentence) ? openingSentence : `${openingSentence}.`} ${FIXTURE_REWRITE_FRAME}`;
    return {
      observations,
      feedback: {
        strength: hasCoverage ? 'The answer includes a specific detail.' : null,
        improvement: hasCoverage ? null : 'Add one specific example from your experience.',
        missedOpportunities: observations
          .filter((item) => item.rating === 'missing' || item.rating === 'partial')
          .map((item) => ({
            anchorId: item.anchorId,
            text: 'Add one concrete detail that shows this part of your answer.',
          })),
        answerStructure: observations.map((item, index) => ({
          anchorId: item.anchorId,
          text: item.rating === 'covered'
            ? `${index === 0 ? 'Open with' : 'Then keep'} the detail you already gave for this part.`
            : `${index === 0 ? 'Open with' : 'Then add'} one concrete detail for this part.`,
        })),
        rewrite: hasCoverage && openingSentence && openingSentence.length <= 1000
          ? {
              text: rewriteText,
              evidenceQuotes: [openingSentence],
            }
          : null,
      },
    };
  }

  if (operation === 'review') {
    if (typeof input.message === 'string') {
      return {
        text: markdownCoachReply
          ? '**Start with a clear result.** Then explain the decision.\n\n1. Name the evidence.\n2. Add the outcome with `metrics`.'
          : 'Start with one short sentence about the team, problem, and goal. Then focus on your own decision and the result.',
      };
    }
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

export function createFixtureResponsesAdapter(options: {
  probeDelayMs?: number;
  prefetchDelayMs?: number;
  coachReplyDelayMs?: number;
  markdownCoachReply?: boolean;
} = {}): ResponsesAdapter {
  return {
    async create(request) {
      if (request.operation === 'proposeProbe' && options.probeDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.probeDelayMs));
      }
      const input = readInput(request);
      if (request.operation === 'review' && typeof input.message === 'string'
        && options.coachReplyDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.coachReplyDelayMs));
      }
      if (request.operation === 'prepare'
        && options.prefetchDelayMs
        && Array.isArray(input.previousQuestions)
        && input.previousQuestions.length > 0) {
        await new Promise((resolve) => setTimeout(resolve, options.prefetchDelayMs));
      }
      return {
        outputText: JSON.stringify(fixtureOutput(
          request.operation,
          input,
          request.operation === 'research'
            && isRecord(request.text.format.schema.properties)
            && Object.hasOwn(request.text.format.schema.properties, 'frameworkClaims'),
          options.markdownCoachReply,
        )),
        providerVersion: 'fixture-v1',
      };
    },
  };
}

export function createFixtureAgentAdapters(
  options: {
    probeDelayMs?: number;
    prefetchDelayMs?: number;
    coachReplyDelayMs?: number;
    markdownCoachReply?: boolean;
  } = {},
): AgentAdapters {
  return {
    responses: createFixtureResponsesAdapter(options),
  };
}
