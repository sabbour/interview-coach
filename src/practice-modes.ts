import type { PracticeMode } from './agent/types';
import { QUESTIONS, type Question } from './data';

export const CASE_SECONDS = 300;

export function practiceModeLabel(mode: PracticeMode) {
  return mode === 'writing' ? 'Writing / Pitch' : mode === 'case' ? 'Case' : 'Interview';
}

export function practiceQuestionCount(mode: PracticeMode) {
  return mode === 'case' ? 2 : 1;
}

export function practiceProbeLimit(mode: PracticeMode, configured: number) {
  return mode === 'case' ? 0 : configured;
}

export function advanceCaseTimer(remaining: number | undefined, elapsedSeconds = 1) {
  return Math.max(0, (remaining ?? CASE_SECONDS) - Math.max(0, elapsedSeconds));
}

export function canSubmitCaseAnswer(mode: PracticeMode, remaining: number | undefined) {
  return mode !== 'case' || (remaining ?? 0) > 0;
}

export function sampleQuestionsForMode(mode: PracticeMode): Question[] {
  if (mode === 'case') {
    const pointSets = [
      [
        { id: 'case-clarifying', label: 'Clarifying questions', keywords: ['scope', 'constraint', 'customer'], tip: 'Ask two or three focused questions before solving.' },
        { id: 'case-assumptions', label: 'Assumptions to test', keywords: ['assume', 'validate'], tip: 'Name an assumption that changes the case.' },
      ],
      [
        { id: 'case-math', label: 'Math and constraint check', keywords: ['margin', 'cost', '%'], tip: 'Show the relevant calculation.' },
        { id: 'case-tradeoff', label: 'Trade-off', keywords: ['trade-off', 'risk'], tip: 'State what is gained and lost.' },
        { id: 'case-thresholds', label: 'Success and kill thresholds', keywords: ['success', 'kill', 'threshold'], tip: 'Set explicit success and stop conditions.' },
      ],
    ];
    return pointSets.map((points, index) => ({
      id: index === 0 ? 'sample-case-clarify' : 'sample-case-solve',
      text: index === 0
        ? 'A product is losing repeat purchases. What two or three clarifying questions would you ask?'
        : 'With a 30-day retention constraint, a 5% margin, and a 2x acquisition cost, do the math and state the trade-off, success threshold, and kill threshold.',
      points,
      feedback: '',
      rubricAnchors: points.map((point) => ({
        id: point.id,
        label: point.label,
        coveredWhen: point.keywords.join(' | '),
        partialWhen: point.tip,
      })),
    }));
  }
  if (mode === 'writing') {
    return [{
      ...structuredClone(QUESTIONS[0]),
      id: 'sample-writing-pitch',
      text: 'Write a substantial one-page executive pitch for the decision, its customer value, evidence, trade-offs, and next step.',
      feedback: '',
      audio: undefined,
      feedbackAudio: undefined,
    }];
  }
  return structuredClone(QUESTIONS);
}
