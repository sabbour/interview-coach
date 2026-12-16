import { QUESTIONS } from '../src/data';
import {
  roleFocusPhrase,
  type AgentAdapters,
  type AgentOperation,
  type ResponsesAdapter,
  type ResponsesRequest,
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

interface FixturePoint {
  id: string;
  label: string;
  keywords: string[];
  tip: string;
}

function point(id: string, label: string, keywords: string[], tip: string): FixturePoint {
  return { id, label, keywords, tip };
}

// Ten question frames, each with anchors that grade what the frame asks for.
const FRAMES: readonly { text: (subject: string) => string; points: FixturePoint[] }[] = [
  {
    text: (s) => `Walk me through ${s} you handled end to end.`,
    points: [
      point('context', 'Context and goal', ['goal', 'situation', 'constraint'], 'Name the situation and what you set out to do.'),
      point('steps', 'Key steps you took', ['first', 'then', 'decided'], 'Explain the main steps and one decision you made.'),
      point('outcome', 'Outcome', ['result', 'outcome', 'impact'], 'Describe the result, with a measure if you have one.'),
    ],
  },
  {
    text: (s) => `Tell me about ${s} that shifted your priorities.`,
    points: [
      point('change', 'What changed', ['changed', 'shift', 'new information'], 'Say what changed and why it mattered.'),
      point('reprioritize', 'How you reprioritized', ['priority', 'dropped', 'deferred'], 'Explain what moved up, what moved down, and why.'),
      point('shift-result', 'Result of the shift', ['result', 'outcome', 'impact'], 'Describe what the new priorities produced.'),
    ],
  },
  {
    text: (s) => `How did ${s} affect your team's plans?`,
    points: [
      point('plan-impact', 'Impact on the plan', ['plan', 'roadmap', 'timeline'], 'Name what the event changed in the plan.'),
      point('adjustment', 'How you adjusted', ['adjusted', 'replanned', 'communicated'], 'Explain the adjustment you led.'),
      point('team-outcome', 'Team outcome', ['team', 'delivered', 'result'], 'Describe how the team came through it.'),
    ],
  },
  {
    text: (s) => `What did ${s} teach you about judgment?`,
    points: [
      point('situation', 'The situation', ['situation', 'context', 'decision'], 'Set up the moment that tested your judgment.'),
      point('lesson', 'Lesson learned', ['learned', 'lesson', 'realized'], 'State the lesson in one sentence.'),
      point('applied', 'How you apply it now', ['now', 'since', 'apply'], 'Give an example of using the lesson later.'),
    ],
  },
  {
    text: (s) => `Describe ${s} where you had to persuade a skeptic.`,
    points: [
      point('concern', "The skeptic's concern", ['concern', 'skeptic', 'objection'], 'Name the objection fairly.'),
      point('persuasion', 'How you persuaded', ['evidence', 'data', 'convinced'], 'Explain the evidence or approach that moved them.'),
      point('persuasion-outcome', 'Outcome', ['agreed', 'result', 'outcome'], 'Describe what changed after the conversation.'),
    ],
  },
  {
    text: (s) => `Looking back on ${s}, which call would you make differently?`,
    points: [
      point('original-call', 'The original call', ['decided', 'call', 'chose'], 'Name the decision you made at the time.'),
      point('different-call', "What you'd change", ['differently', 'instead', 'change'], 'Say what you would do instead.'),
      point('reasoning', 'Why it is better', ['because', 'better', 'avoid'], 'Explain why the new call would work better.'),
    ],
  },
  {
    text: (s) => `Which trade-off in ${s} was hardest to defend?`,
    points: [
      point('options', 'Options weighed', ['option', 'versus', 'trade-off'], 'Name the options and what each cost.'),
      point('defense', 'How you defended the choice', ['defended', 'because', 'rationale'], 'Explain how you justified the choice to others.'),
      point('tradeoff-result', 'Result', ['result', 'outcome', 'impact'], 'Describe how the trade-off played out.'),
    ],
  },
  {
    text: (s) => `If ${s} happened again, what would you do first?`,
    points: [
      point('first-move', 'First move', ['first', 'start', 'immediately'], 'Name the first action you would take.'),
      point('rationale', 'Rationale', ['because', 'reason', 'risk'], 'Explain why that action comes first.'),
      point('signal', 'Signal it is working', ['signal', 'measure', 'know'], 'Say what would tell you it is working.'),
    ],
  },
  {
    text: (s) => `During ${s}, who disagreed with you, and how did you respond?`,
    points: [
      point('disagreement', 'The disagreement', ['disagreed', 'pushback', 'conflict'], 'Name who disagreed and about what.'),
      point('response', 'Your response', ['listened', 'responded', 'proposed'], 'Explain how you engaged with the disagreement.'),
      point('resolution', 'Resolution', ['resolved', 'agreed', 'outcome'], 'Describe how it was resolved.'),
    ],
  },
  {
    text: (s) => `Facing ${s} here, which risk would you reduce, and how would you know it worked?`,
    points: [
      point('risk', 'Name the risk', ['risk', 'exposure', 'threat'], 'Name the specific risk and why it matters.'),
      point('mitigation', 'Mitigation and rationale', ['mitigate', 'reduce', 'because'], 'Explain the mitigation and why you would choose it.'),
      point('success-measure', 'Success measure', ['measure', 'metric', 'success'], 'Say how you would know the risk went down.'),
    ],
  },
];

// Twenty scenarios. The ones with a preposition add the role's domain when the title names one.
const SUBJECTS: readonly [string, string?][] = [
  ['an early bet', 'on'],
  ['a pricing change'],
  ['a hiring decision'],
  ['a slipped deadline'],
  ['a slow quarter', 'in'],
  ['a customer escalation'],
  ['a vendor dispute'],
  ['a sudden reorg'],
  ['a messy handoff', 'in'],
  ['a budget cut'],
  ['a failed experiment'],
  ['a compliance audit'],
  ['a rushed rollout'],
  ['a risky partnership', 'in'],
  ['a scope negotiation'],
  ['a coaching conversation'],
  ['a metrics debate'],
  ['a platform migration', 'in'],
  ['a performance review'],
  ['a competitive threat'],
];

// Every extended question pairs a distinct frame and scenario, so the full 200-question history
// never repeats one. Frames rotate fastest, so nearby questions open differently.
function extendedQuestion(index: number, input: JsonRecord) {
  const domain = roleFocusPhrase(
    typeof input.role === 'string' ? input.role : null,
    typeof input.level === 'string' ? input.level : null,
  );
  const frame = FRAMES[index % FRAMES.length];
  const cycle = Math.floor(index / FRAMES.length);
  const [subject, preposition] = SUBJECTS[(11 * cycle + index % FRAMES.length) % SUBJECTS.length];
  const scenario = preposition && domain ? `${subject} ${preposition} ${domain}` : subject;
  return { text: frame.text(scenario), points: frame.points };
}

const PROBE_FOLLOW_UPS: readonly ((subject: string) => string)[] = [
  (subject) => `What specific decision shaped your answer to ${subject}, and why?`,
  (subject) => `Which option did you rule out for ${subject}, and what made you rule it out?`,
  (subject) => `How did you check that ${subject} held up afterward?`,
  (subject) => `Who disagreed with your approach to ${subject}, and how did you respond?`,
  (subject) => `If you had half the time for ${subject}, what would you cut first?`,
];

const WRITING_FOLLOW_UPS: readonly ((subject: string) => string)[] = [
  (subject) => `What evidence would make a skeptical VP believe ${subject}, and what trade-off would you make explicit?`,
  (subject) => `Which assumption in ${subject} would a skeptical VP challenge first, and how would you defend it?`,
  (subject) => `If the VP doubted the customer value in ${subject}, what proof would you bring?`,
  (subject) => `How would you answer a VP who says ${subject} costs more than it returns?`,
  (subject) => `Where would a skeptical VP say ${subject} is weakest, and what would you change?`,
];

function probeDepth(input: JsonRecord) {
  const history = isRecord(input.answerHistory) ? input.answerHistory : {};
  return Array.isArray(history.priorTurns) ? history.priorTurns.length : 0;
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
      const extended = extendedQuestion(generatedNumber - 1, input);
      return {
        id: `extended-question-${generatedNumber}`,
        text: extended.text,
        points: extended.points,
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
    const depth = probeDepth(input);
    if (typeof ids[0] !== 'string') return { followUp: null };
    const followUps = turn.mode === 'writing' ? WRITING_FOLLOW_UPS : PROBE_FOLLOW_UPS;
    return {
      followUp: {
        anchorId: ids[0],
        text: turn.mode !== 'writing' && depth === 0 && questionId === 'project-led'
          ? 'What did you decide, and why?'
          : followUps[depth % followUps.length](questionId || 'this pitch'),
      },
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
