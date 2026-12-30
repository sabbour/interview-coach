import type { InterviewSession } from './attempts';
import type { Question } from './data';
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

function criteriaFor(question: Question) {
  return question.rubricAnchors?.length ? question.rubricAnchors : question.points.map((point) => ({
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
  const questions = session.questions;
  let missingCriteriaCount = 0;
  const questionMarkdown = questions.map((question, index) => {
    const anchors = criteriaFor(question);
    const criteriaMarkdown = anchors.length > 0
      ? anchors.map(({ label, coveredWhen, partialWhen }, anchorIndex) => {
          if (!coveredWhen || !partialWhen) missingCriteriaCount += 1;
          return `- **${label || `Criterion ${anchorIndex + 1}`}**\n  - Covered: ${coveredWhen || 'No covered-answer criteria are available.'}\n  - Partial: ${partialWhen || 'No partial-answer criteria are available.'}`;
        }).join('\n')
      : '- No answer criteria are available for this question. Ask for criteria before you assess an answer.';
    if (anchors.length === 0) missingCriteriaCount += 1;
    return [`## Question ${index + 1}`, question.text, '### What to look for', criteriaMarkdown].join('\n\n');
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
  const markdown = [
    'Act as the interviewer and coach for this role. Follow these rules.',
    '# Interviewer instructions',
    interviewerInstructions.map((instruction) => `- ${instruction}`).join('\n'),
    '# Coach instructions',
    COACH_INSTRUCTIONS.map((instruction) => `- ${instruction}`).join('\n'),
    '# Role context',
    contextLines.join('\n'),
    '# Reusable prompt for more questions',
    'If the candidate asks for more questions, generate 8 to 12 additional questions for this role. Keep them separate from the frozen plan. For each question, provide three observable answer criteria: what is covered and what is partial.',
    'Consult sources in this order: (1) the role and job description included or explicitly supplied by the candidate; (2) the company’s public role materials and other public sources; and (3) a packet or private material only when the candidate explicitly supplies it for this task. Cite public sources by link when you use them. Do not retrieve, guess, quote, or embed private material. Do not copy private excerpts into a saved plan.',
    '# Questions and answer criteria',
    ...questionMarkdown,
    ...(questions.length ? [] : ['This plan has no questions.']),
    '# Data boundaries',
    'This export contains the displayed questions and criteria. It does not include source files, packet excerpts, connection settings, or answer transcripts as separate fields.',
  ].join('\n\n');
  return { filename: exportFilename(session.role), markdown, questionCount: questions.length, missingCriteriaCount };
}
