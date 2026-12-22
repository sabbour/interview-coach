import type { InterviewSession } from './attempts';
import { practiceModeLabel, practiceProbeLimit } from './practice-modes';

const INTERVIEWER_INSTRUCTIONS = [
  'Act as the interviewer for this role, interview type, and practice mode.',
  'Ask one question at a time.',
  'Use only the role context in this document and facts that the candidate provides.',
  'Ask short, neutral follow-up questions about one uncovered answer criterion.',
  'Do not reveal a model answer or add a new scoring criterion.',
  'Do not invent company practices, candidate facts, metrics, or private packet details.',
  'For a case, follow the two-turn plan when the question list supplies one.',
  'For Writing / Pitch, use one draft followed by one skeptical follow-up at a time.',
];

const COACH_INSTRUCTIONS = [
  'Act as the coach after the candidate answers a question.',
  'Assess the answer only against the frozen criteria for that question.',
  'Mark each criterion as covered, partial, missing, or not assessed.',
  'Quote answer evidence when a criterion is covered or partial.',
  'Do not score a skipped or refused answer as missing evidence.',
  'Give direct feedback with one concrete action and a reason.',
  'Ask one open-ended question that lets the candidate close the gap.',
  'Do not invent candidate facts, metrics, names, scope, or a hiring decision.',
  'Do not rewrite an answer with facts that the candidate did not provide.',
];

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

export function createInterviewExport(session: InterviewSession): InterviewExport {
  const questions = session.questions ?? [];
  const mode = session.mode ?? 'interview';
  const probeLimit = practiceProbeLimit(mode, session.settings.maxFollowUpsPerQuestion);
  const interviewerInstructions = [
    ...INTERVIEWER_INSTRUCTIONS,
    probeLimit === 0
      ? 'Do not ask extra follow-up questions between the listed turns.'
      : `Ask no more than ${probeLimit} follow-up question${probeLimit === 1 ? '' : 's'} after each base question.`,
  ];
  let missingCriteriaCount = 0;
  const questionMarkdown = questions.map((question, index) => {
    const anchors = question.rubricAnchors?.length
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
    const criteriaMarkdown = anchors.length > 0
      ? anchors.map((anchor, anchorIndex) => {
          const label = publicText(anchor.label, `Criterion ${anchorIndex + 1}`);
          const coveredWhen = publicText(anchor.coveredWhen, '');
          const partialWhen = publicText(anchor.partialWhen, '');
          if (!coveredWhen || !partialWhen) missingCriteriaCount += 1;
          const evidence = coveredWhen || 'No covered-answer criteria were generated.';
          const partial = partialWhen || 'No partial-answer criteria were generated.';
          return `- **${label}**\n  - Covered: ${evidence}\n  - Partial: ${partial}`;
        }).join('\n')
      : '- No answer criteria were generated for this question. Ask for criteria before you assess an answer.';
    if (anchors.length === 0) missingCriteriaCount += 1;
    if (!question.text.trim()) missingCriteriaCount += 1;
    return [
      `## Question ${index + 1}`,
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
  const questionStatus = questions.length > 0
    ? `${questions.length} question${questions.length === 1 ? '' : 's'} generated.`
    : 'No questions are available. Generate a question list before the interview starts.';
  const missingStatus = missingCriteriaCount > 0
    ? `${missingCriteriaCount} criterion or question ${missingCriteriaCount === 1 ? 'has' : 'have'} incomplete guidance. Do not invent the missing guidance.`
    : 'All listed questions have answer criteria.';
  const markdown = [
    '# Interview Plan',
    '',
    'Use this document to run the interview and coach the candidate in another assistant.',
    'It does not include credentials, packet text, private excerpts, or candidate answers.',
    '',
    '# Role context',
    '',
    ...contextLines,
    '',
    '# Interviewer instructions',
    '',
    ...interviewerInstructions.map((instruction) => `- ${instruction}`),
    '',
    '# Coach instructions',
    '',
    ...COACH_INSTRUCTIONS.map((instruction) => `- ${instruction}`),
    '',
    '# Generation status',
    '',
    questionStatus,
    missingStatus,
    '',
    '# Questions and answer criteria',
    '',
    ...(questionMarkdown.length ? questionMarkdown.flatMap((question) => [question, '']) : [
      'No questions are available. Generate the question list before you begin.',
    ]),
  ].join('\n').trim();
  return {
    filename: exportFilename(session.role),
    markdown,
    questionCount: questions.length,
    missingCriteriaCount,
  };
}
