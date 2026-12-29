import type { InterviewSession } from './attempts';
import { QUESTIONS, type AnswerPoint, type Question } from './data';
import { practiceModeLabel, practiceProbeLimit } from './practice-modes';

const INTERVIEWER_INSTRUCTIONS = [
  'Ask one question at a time.',
  'Use the listed context and answer criteria as the frozen interview plan.',
  'Ask short, neutral follow-up questions about one uncovered answer criterion.',
  'Do not reveal a model answer or add a new scoring criterion.',
  'Do not invent company practices, candidate facts, metrics, or private packet details.',
  'For a case, follow each case turn and its criteria in order.',
  'For Writing / Pitch, use one draft followed by one skeptical follow-up at a time.',
];

const COACH_INSTRUCTIONS = [
  'Assess an answer only against the frozen criteria for that question.',
  'Mark each criterion as covered, partial, missing, or not assessed.',
  'Quote answer evidence when a criterion is covered or partial.',
  'Do not score a skipped or refused answer as missing evidence.',
  'Give direct feedback with one concrete action and a reason.',
  'Ask one open-ended question that lets the candidate close the gap.',
  'Do not invent candidate facts, metrics, names, scope, or a hiring decision.',
  'Do not rewrite an answer with facts that the candidate did not provide.',
];

const GENERAL_FALLBACKS: readonly {
  text: string;
  points: AnswerPoint[];
}[] = [
  {
    text: 'Tell me about a time you had to make progress with incomplete information. How did you decide what to do?',
    points: [
      { id: 'uncertainty', label: 'Name the uncertainty', keywords: ['unknown', 'assumption', 'risk'], tip: 'State what was unknown and why it mattered.' },
      { id: 'decision', label: 'Explain the decision', keywords: ['decided', 'chose', 'prioritized'], tip: 'Describe the reversible and irreversible parts of the decision.' },
      { id: 'learning', label: 'Check the result', keywords: ['learned', 'result', 'measure'], tip: 'Explain what evidence changed or confirmed the choice.' },
    ],
  },
  {
    text: 'Describe a situation where two important stakeholders wanted different outcomes. How did you create a workable path?',
    points: [
      { id: 'interests', label: 'Clarify competing interests', keywords: ['goal', 'stakeholder', 'priority'], tip: 'State each side’s goal without taking sides.' },
      { id: 'process', label: 'Describe the alignment process', keywords: ['listened', 'data', 'option'], tip: 'Explain how you tested options and created shared understanding.' },
      { id: 'resolution', label: 'Close with the resolution', keywords: ['agreed', 'decision', 'result'], tip: 'Name the decision and its effect.' },
    ],
  },
  {
    text: 'What would strong performance look like in this role after six months, and which early signals would tell you it was on track?',
    points: [
      { id: 'outcomes', label: 'Define outcomes', keywords: ['customer', 'team', 'business', 'result'], tip: 'Name a small set of role-relevant outcomes.' },
      { id: 'indicators', label: 'Choose leading indicators', keywords: ['measure', 'signal', 'indicator'], tip: 'Explain how early signals connect to the outcomes.' },
      { id: 'tradeoffs', label: 'Name a trade-off', keywords: ['trade-off', 'risk', 'balance'], tip: 'Explain what you would not optimize at the expense of the core outcome.' },
    ],
  },
  {
    text: 'Tell me about a plan that did not work as expected. How did you detect it and change course?',
    points: [
      { id: 'signal', label: 'Name the warning signal', keywords: ['signal', 'feedback', 'measure'], tip: 'Explain when the plan began to look wrong.' },
      { id: 'response', label: 'Describe the response', keywords: ['changed', 'paused', 'tested'], tip: 'State what you changed and why.' },
      { id: 'lesson', label: 'Explain the learning', keywords: ['learned', 'prevent', 'next time'], tip: 'Describe how the lesson changed later work.' },
    ],
  },
  {
    text: 'How do you decide which problem to solve first when several are urgent?',
    points: [
      { id: 'criteria', label: 'Set decision criteria', keywords: ['impact', 'risk', 'effort', 'customer'], tip: 'Name the criteria used to compare work.' },
      { id: 'sequence', label: 'Explain the sequence', keywords: ['first', 'priority', 'defer'], tip: 'Show what comes now, later, or not at all.' },
      { id: 'review', label: 'Plan to reassess', keywords: ['review', 'signal', 'change'], tip: 'Say what evidence would cause you to reprioritize.' },
    ],
  },
  {
    text: 'Describe a decision where you had to explain a technical, financial, or operational trade-off to a non-expert.',
    points: [
      { id: 'translation', label: 'Translate the issue', keywords: ['plain', 'simple', 'explain'], tip: 'Make the issue understandable without losing the key constraint.' },
      { id: 'options', label: 'Compare the options', keywords: ['option', 'versus', 'trade-off'], tip: 'Explain what each path gave up and gained.' },
      { id: 'action', label: 'Secure an action', keywords: ['decision', 'next step', 'agreed'], tip: 'Close with the decision, owner, or next step.' },
    ],
  },
  {
    text: 'What is one change you would investigate in this role, and what evidence would you need before recommending it?',
    points: [
      { id: 'hypothesis', label: 'State a testable hypothesis', keywords: ['hypothesis', 'because', 'problem'], tip: 'Name a specific problem and a tentative explanation.' },
      { id: 'evidence', label: 'Choose evidence', keywords: ['data', 'customer', 'experiment'], tip: 'Identify evidence from users, operations, or systems.' },
      { id: 'recommendation', label: 'Define a recommendation threshold', keywords: ['threshold', 'recommend', 'measure'], tip: 'Say what result would justify action, more testing, or no change.' },
    ],
  },
];

const CASE_FALLBACKS: readonly {
  text: string;
  points: AnswerPoint[];
}[] = [
  {
    text: 'A product is losing repeat purchases. What two or three clarifying questions would you ask before proposing a solution?',
    points: [
      { id: 'clarify-scope', label: 'Clarify the problem', keywords: ['scope', 'segment', 'trend'], tip: 'Ask a focused question that narrows who, what, or when.' },
      { id: 'clarify-constraint', label: 'Check constraints', keywords: ['constraint', 'capacity', 'time'], tip: 'Ask what limits the available options.' },
      { id: 'clarify-customer', label: 'Understand the customer', keywords: ['customer', 'need', 'behavior'], tip: 'Ask how customer behavior changed.' },
    ],
  },
  {
    text: 'Using the facts you would request in turn one, frame the case as a measurable hypothesis, decision, and success threshold.',
    points: [
      { id: 'hypothesis', label: 'Testable hypothesis', keywords: ['hypothesis', 'because', 'assume'], tip: 'Connect the proposed action to a customer or business mechanism.' },
      { id: 'decision', label: 'Decision and trade-off', keywords: ['decision', 'trade-off', 'option'], tip: 'Name the option, cost, and benefit.' },
      { id: 'threshold', label: 'Success threshold', keywords: ['threshold', 'metric', 'success'], tip: 'Set a measurable condition for continuing or stopping.' },
    ],
  },
  ...GENERAL_FALLBACKS,
];

const WRITING_FALLBACKS: readonly {
  text: string;
  points: AnswerPoint[];
}[] = [
  {
    text: 'Write a one-page executive pitch for one decision in this role. Include the customer value, evidence, trade-offs, and next step.',
    points: [
      { id: 'decision', label: 'Clear decision', keywords: ['recommend', 'decision', 'next step'], tip: 'State the requested decision in the opening.' },
      { id: 'evidence', label: 'Evidence and value', keywords: ['evidence', 'customer', 'value'], tip: 'Connect evidence to customer and business value.' },
      { id: 'tradeoff', label: 'Trade-offs', keywords: ['trade-off', 'risk', 'cost'], tip: 'Name what the decision gives up or risks.' },
    ],
  },
  {
    text: 'Draft a short proposal that explains why a project should be paused. Add the evidence, conditions to restart, and owner.',
    points: [
      { id: 'reason', label: 'Reason to pause', keywords: ['risk', 'evidence', 'because'], tip: 'Explain why continuing now is worse than pausing.' },
      { id: 'restart', label: 'Restart conditions', keywords: ['restart', 'threshold', 'condition'], tip: 'Set clear, observable conditions to resume.' },
      { id: 'ownership', label: 'Owner and next step', keywords: ['owner', 'next step', 'date'], tip: 'Name who will act and what happens next.' },
    ],
  },
  ...GENERAL_FALLBACKS,
];

type ExportQuestion = {
  question: Question;
  source: 'prepared' | 'practice bank' | 'general fallback';
};

export type InterviewExport = {
  filename: string;
  markdown: string;
  questionCount: number;
  missingCriteriaCount: number;
};

function publicText(value: string | undefined, fallback = 'Not available'): string {
  const clean = (value ?? '')
    .replace(/\b(?:bearer|api[_ -]?key|token|secret|password)\s*[:=]\s*\S+/gi, '[redacted]')
    .replace(/https?:\/\/\S+/gi, '[link removed]')
    .replace(/\s+/g, ' ')
    .trim();
  return clean || fallback;
}

function exportFilename(role: string) {
  const stem = publicText(role, 'interview-plan')
    .toLowerCase()
    .replace(/\[[^\]]+\]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `${stem || 'interview-plan'}.md`;
}

function fallbackQuestion(question: { text: string; points: AnswerPoint[] }, index: number): Question {
  return {
    id: `export-fallback-${index + 1}`,
    text: question.text,
    points: structuredClone(question.points),
    feedback: '',
    rubricAnchors: question.points.map((point) => ({
      id: point.id,
      label: point.label,
      coveredWhen: point.keywords.join(' | '),
      partialWhen: point.tip,
    })),
  };
}

function isSafePreparedQuestion(question: Question) {
  const prepared = question.agentQuestion;
  if (prepared) return prepared.generic && prepared.claimIds.length === 0;
  return QUESTIONS.some(({ id, text }) => id === question.id && text === question.text);
}

function exportQuestions(session: InterviewSession) {
  const candidates: ExportQuestion[] = [];
  const add = (question: Question, source: ExportQuestion['source']) => {
    const text = question.text.trim();
    if (!text || candidates.some((entry) => entry.question.text.trim().toLocaleLowerCase() === text.toLocaleLowerCase())) return;
    candidates.push({ question, source });
  };

  for (const question of session.questions ?? []) {
    if (isSafePreparedQuestion(question)) add(question, 'prepared');
  }

  if ((session.mode ?? 'interview') === 'interview') {
    for (const question of QUESTIONS) add(structuredClone(question), 'practice bank');
  }

  const fallbacks = session.mode === 'case'
    ? CASE_FALLBACKS
    : session.mode === 'writing'
      ? WRITING_FALLBACKS
      : GENERAL_FALLBACKS;
  fallbacks.forEach((question, index) => add(fallbackQuestion(question, index), 'general fallback'));
  return candidates;
}

function criteriaFor(question: Question) {
  return question.rubricAnchors?.length
    ? question.rubricAnchors.map((anchor) => ({
        label: anchor.label,
        coveredWhen: anchor.coveredWhen,
        partialWhen: anchor.partialWhen,
      }))
    : question.points.map((point) => ({
        label: point.label,
        coveredWhen: point.keywords.join(' | '),
        partialWhen: point.tip,
      }));
}

export function createInterviewExport(session: InterviewSession): InterviewExport {
  const mode = session.mode ?? 'interview';
  const probeLimit = practiceProbeLimit(mode, session.settings.maxFollowUpsPerQuestion);
  const interviewerInstructions = [
    ...INTERVIEWER_INSTRUCTIONS,
    probeLimit === 0
      ? 'Do not ask extra follow-up questions between the listed turns.'
      : `Ask no more than ${probeLimit} follow-up question${probeLimit === 1 ? '' : 's'} after each base question.`,
  ];
  const questions = exportQuestions(session);
  let missingCriteriaCount = 0;
  const questionMarkdown = questions.map(({ question, source }, index) => {
    const anchors = criteriaFor(question);
    const criteriaMarkdown = anchors.length > 0
      ? anchors.map((anchor, anchorIndex) => {
          const label = publicText(anchor.label, `Criterion ${anchorIndex + 1}`);
          const coveredWhen = publicText(anchor.coveredWhen, '');
          const partialWhen = publicText(anchor.partialWhen, '');
          if (!coveredWhen || !partialWhen) missingCriteriaCount += 1;
          return `- **${label}**\n  - Covered: ${coveredWhen || 'No covered-answer criteria are available.'}\n  - Partial: ${partialWhen || 'No partial-answer criteria are available.'}`;
        }).join('\n')
      : '- No answer criteria are available for this question. Ask for criteria before you assess an answer.';
    if (anchors.length === 0) missingCriteriaCount += 1;
    if (!question.text.trim()) missingCriteriaCount += 1;
    return [
      `## Question ${index + 1}`,
      '',
      `*Source: ${source}.*`,
      '',
      publicText(question.text, 'Question text is not available.'),
      '',
      '### What to look for',
      '',
      criteriaMarkdown,
    ].join('\n');
  });
  const roleBrief = session.roleBrief;
  const contextLines = [
    `- **Role:** ${publicText(session.role)}`,
    `- **Interview type:** ${publicText(session.interviewType)}`,
    `- **Company:** ${publicText(session.company)}`,
    `- **Practice mode:** ${practiceModeLabel(mode)}`,
    ...(roleBrief?.roleScope ? [`- **Role scope:** ${publicText(roleBrief.roleScope)}`] : []),
    ...(roleBrief?.seniority ? [`- **Seniority:** ${publicText(roleBrief.seniority)}`] : []),
    ...(roleBrief?.stage ? [`- **Stage:** ${publicText(roleBrief.stage)}`] : []),
    ...(roleBrief?.competencies.length
      ? [`- **Focus areas:** ${roleBrief.competencies.map(({ name }) => publicText(name, '')).filter(Boolean).join(', ')}`]
      : []),
  ];
  const preparedCount = questions.filter(({ source }) => source === 'prepared').length;
  const omittedPreparedCount = (session.questions ?? []).filter((question) => !isSafePreparedQuestion(question)).length;
  const questionStatus = [
    `${questions.length} questions are included: ${preparedCount} prepared in the current interview and ${questions.length - preparedCount} reusable practice questions.`,
    `${omittedPreparedCount > 0
      ? `${omittedPreparedCount} prepared question${omittedPreparedCount === 1 ? '' : 's'} tied to supplied or private sources ${omittedPreparedCount === 1 ? 'is' : 'are'} excluded.`
      : 'No prepared questions tied to supplied or private sources were excluded.'}`,
    ...(preparedCount === 0 ? ['The question list uses clearly labeled reusable fallback questions because no safe prepared questions were available.'] : []),
  ];
  const missingStatus = missingCriteriaCount > 0
    ? `${missingCriteriaCount} criterion or question ${missingCriteriaCount === 1 ? 'has' : 'have'} incomplete guidance. Do not invent the missing guidance.`
    : 'All listed questions have answer criteria.';
  const markdown = [
    'Act as the interviewer and coach for this role. Follow these rules.',
    '',
    '# Interviewer instructions',
    '',
    ...interviewerInstructions.map((instruction) => `- ${instruction}`),
    '',
    '# Coach instructions',
    '',
    ...COACH_INSTRUCTIONS.map((instruction) => `- ${instruction}`),
    '',
    '# Role context',
    '',
    ...contextLines,
    '',
    '# Reusable prompt for more questions',
    '',
    'Generate 8 to 12 additional questions for this role. Keep each question specific, neutral, and different from the listed questions. For every question, provide three observable answer criteria: what is covered and what is partial.',
    '',
    'Consult sources in this order: (1) the role and job description included or explicitly supplied by the candidate; (2) the company’s public role materials and other public sources; and (3) a packet or private material only when the candidate explicitly supplies it for this task. Cite public sources by link when you use them. Do not retrieve, guess, quote, or embed private material. Do not copy private excerpts into a saved plan.',
    '',
    '# Question coverage',
    '',
    ...questionStatus,
    missingStatus,
    '',
    '# Questions and answer criteria',
    '',
    ...questionMarkdown.flatMap((question) => [question, '']),
    '# Data boundaries',
    '',
    '- This export excludes credentials, packet text, private excerpts, and candidate answers.',
    '- Prepared questions tied to supplied or private sources are replaced with reusable questions that do not reveal that content.',
    '- Role and company names are included as interview context. Use public source research only within the instructions above.',
  ].join('\n').trim();
  return {
    filename: exportFilename(session.role),
    markdown,
    questionCount: questions.length,
    missingCriteriaCount,
  };
}
