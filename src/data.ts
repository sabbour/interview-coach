import type { PracticeQuestion } from '../desktop/contracts';

export type AnswerPoint = {
  id: string;
  label: string;
  keywords: string[];
  tip: string;
};

export type Question = {
  id: string;
  text: string;
  points: AnswerPoint[];
  feedback: string;
  audio?: string;
  feedbackAudio?: string;
  rubricAnchors?: readonly {
    id: string;
    label: string;
    coveredWhen: string;
    partialWhen: string;
  }[];
  agentQuestion?: PracticeQuestion;
  drillOf?: DrillOrigin;
};

/** The question and anchor a drill practices, kept apart from the drill's own fixed-length ID. */
export type DrillOrigin = { interviewId: string; questionId: string; anchorId: string };

export const QUESTIONS: Question[] = [
  {
    id: 'project-led',
    text: 'Tell me about a project you led?',
    points: [
      {
        id: 'context',
        label: 'Set the context',
        keywords: ['team', 'company', 'product', 'customer', 'project', 'problem', 'goal'],
        tip: 'Name the team, customer, and problem in one short opening.',
      },
      {
        id: 'role',
        label: 'Explain your role',
        keywords: ['I led', 'I owned', 'I decided', 'my role', 'responsible'],
        tip: 'Use specific verbs for the decisions and work that belonged to you.',
      },
      {
        id: 'outcome',
        label: 'Explain the result',
        keywords: ['increased', 'decreased', 'reduced', 'result', 'percent', '%', 'shipped', 'improved'],
        tip: 'Say what changed. Add a number when you have one.',
      },
    ],
    feedback: 'Your structure is easy to follow. Make the result more specific so the interviewer can see the effect of your work.',
    audio: '/audio/question-project.wav',
    feedbackAudio: '/audio/feedback-result.wav',
  },
  {
    id: 'trade-off',
    text: 'Tell me about a difficult trade-off?',
    points: [
      {
        id: 'constraint',
        label: 'Name the constraint',
        keywords: ['time', 'scope', 'budget', 'risk', 'deadline', 'capacity', 'constraint'],
        tip: 'State the limit that made the decision difficult.',
      },
      {
        id: 'options',
        label: 'Compare the options',
        keywords: ['option', 'alternative', 'instead', 'choice', 'either'],
        tip: 'Name one alternative and compare it with the path you selected.',
      },
      {
        id: 'decision',
        label: 'Explain why you chose',
        keywords: ['because', 'decided', 'chose', 'prioritized', 'impact', 'trade-off'],
        tip: 'Connect the final decision to the goal, customer, or risk.',
      },
    ],
    feedback: 'Name the rejected option before the final decision. That contrast makes your judgment clear.',
    audio: '/audio/question-tradeoff.wav',
    feedbackAudio: '/audio/feedback-choice.wav',
  },
  {
    id: 'feedback',
    text: 'How did you handle conflicting feedback?',
    points: [
      {
        id: 'voices',
        label: 'Identify the feedback',
        keywords: ['design', 'engineering', 'sales', 'customer', 'stakeholder', 'feedback', 'team'],
        tip: 'Name the people and the concern behind each view.',
      },
      {
        id: 'method',
        label: 'Describe how you resolved it',
        keywords: ['listened', 'research', 'data', 'asked', 'meeting', 'facilitated', 'aligned'],
        tip: 'Describe the action you used to test or resolve the disagreement.',
      },
      {
        id: 'agreement',
        label: 'Show the shared outcome',
        keywords: ['agreed', 'alignment', 'decision', 'result', 'outcome', 'shipped', 'resolved'],
        tip: 'Close with the decision and the result for the people involved.',
      },
    ],
    feedback: 'Show how you created shared understanding, then end with the decision that moved the work forward.',
    audio: '/audio/question-feedback.wav',
    feedbackAudio: '/audio/feedback-alignment.wav',
  },
];

export function scoreAnswer(answer: string, question: Question): string[] {
  const value = answer.toLocaleLowerCase();
  return question.points
    .filter((point) => point.keywords.some((keyword) => value.includes(keyword.toLocaleLowerCase())))
    .map((point) => point.id);
}

export type SetupParse = {
  role: string;
  interviewType: string;
  problem: 'link' | 'role' | 'type' | null;
};

export function parseSetup(value: string): SetupParse {
  const clean = value.trim();
  if (/https?:\/\/\S+/i.test(clean)) {
    return { role: '', interviewType: '', problem: 'link' };
  }

  const typeMatch = clean.match(/\b(behavioral|technical|system design|leadership)\b/i);
  const interviewType = typeMatch
    ? `${typeMatch[1][0].toUpperCase()}${typeMatch[1].slice(1).toLowerCase()} interview`
    : '';
  const roleMatch = clean
    .replace(typeMatch?.[0] ?? '', '')
    .replace(/\b(interview|role|for|a|an|the)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const knownRole = roleMatch.match(
    /\b(product manager|platform engineer|software engineer|engineering manager|product designer|designer|data scientist)\b/i,
  )?.[0];

  return {
    role: knownRole ?? roleMatch,
    interviewType,
    problem: !roleMatch || roleMatch.length < 2 ? 'role' : !interviewType ? 'type' : null,
  };
}
