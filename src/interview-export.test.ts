import { describe, expect, it } from 'vitest';
import { createSession, DEFAULT_SETTINGS, type Packet } from './attempts';
import type { Question } from './data';
import { createInterviewExport } from './interview-export';

function exportSession() {
  const questions: Question[] = [
    {
      id: 'q-1',
      text: 'Tell me about a decision you owned.',
      points: [],
      feedback: '',
      rubricAnchors: [
        {
          id: 'decision',
          label: 'Decision',
          coveredWhen: 'names the final decision',
          partialWhen: 'names a related action',
        },
      ],
    },
    {
      id: 'q-2',
      text: 'How did you measure the result?',
      points: [],
      feedback: '',
    },
  ];
  const privatePacket = {
    name: 'private.md',
    text: 'PRIVATE PACKET EXCERPT',
    file: new File([], 'private.md'),
  } satisfies Packet;
  const session = createSession(
    'PRIVATE SETUP BRIEF',
    'Senior Product Manager',
    'Leadership interview',
    [privatePacket],
    DEFAULT_SETTINGS,
    questions,
  );
  session.company = 'Example Company';
  session.roleBrief = {
    roleScope: 'Lead a product area',
    seniority: 'Senior',
    stage: 'Hiring manager',
    competencies: [{ id: 'judgment', name: 'Judgment', claimIds: [] }],
    employerClaims: [{ id: 'private-claim', text: 'Private claim', sourceId: 'packet', quote: 'PRIVATE CLAIM' }],
    suppliedClaims: [],
    generalSuggestions: [],
    gaps: ['PRIVATE GAP'],
    sourceStatus: 'grounded',
  };
  session.answers['q-1'] = { answer: 'PRIVATE CANDIDATE ANSWER', covered: [] };
  session.providerSettings = { endpoint: 'https://secret.example', apiKey: 'secret', deployment: 'model' } as never;
  return session;
}

describe('interview Markdown export', () => {
  it('uses the frozen question and rubric data and reports missing criteria', () => {
    const result = createInterviewExport(exportSession());

    expect(result).toMatchObject({
      filename: 'senior-product-manager.md',
      questionCount: 2,
      missingCriteriaCount: 1,
    });
    expect(result.markdown).toContain('## Question 1');
    expect(result.markdown).toContain('- **Decision**\n  - Covered: names the final decision');
    expect(result.markdown).toContain('  - Partial: names a related action');
    expect(result.markdown).toContain('No answer criteria were generated for this question.');
  });

  it('includes standalone instructions and public role context without private content', () => {
    const { markdown } = createInterviewExport(exportSession());

    expect(markdown).toContain('# Interviewer instructions');
    expect(markdown).toContain('# Coach instructions');
    expect(markdown).toContain('Ask one question at a time.');
    expect(markdown).toContain('Do not invent company practices');
    expect(markdown).toContain('Role:** Senior Product Manager');
    expect(markdown).toContain('Focus areas:** Judgment');
    expect(markdown).not.toContain('PRIVATE SETUP BRIEF');
    expect(markdown).not.toContain('PRIVATE PACKET EXCERPT');
    expect(markdown).not.toContain('PRIVATE CANDIDATE ANSWER');
    expect(markdown).not.toContain('PRIVATE CLAIM');
    expect(markdown).not.toContain('PRIVATE GAP');
    expect(markdown).not.toContain('secret.example');
    expect(markdown).not.toContain('apiKey');
  });

  it('does not claim success when no questions or criteria exist', () => {
    const session = exportSession();
    session.questions = [];
    const result = createInterviewExport(session);

    expect(result.questionCount).toBe(0);
    expect(result.markdown).toContain('No questions are available.');
    expect(result.markdown).toContain('Generate the question list before you begin.');
  });

  it('names each partial criterion gap without inventing guidance', () => {
    const session = exportSession();
    session.questions[0].rubricAnchors = [{
      id: 'decision',
      label: 'Decision',
      coveredWhen: 'names the final decision',
      partialWhen: '',
    }];
    const result = createInterviewExport(session);

    expect(result.missingCriteriaCount).toBe(2);
    expect(result.markdown).toContain('Partial: No partial-answer criteria were generated.');
  });
});
