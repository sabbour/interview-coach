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
      agentQuestion: {
        id: 'q-1',
        text: 'Tell me about a decision you owned.',
        competency: 'Judgment',
        difficulty: 'intermediate',
        claimIds: [],
        generic: true,
        followUpIntent: 'Explore decision quality.',
        anchors: [{
          id: 'decision',
          label: 'Decision',
          coveredWhen: 'names the final decision',
          partialWhen: 'names a related action',
        }],
      },
    },
    {
      id: 'q-2',
      text: 'How did you measure the result?',
      points: [],
      feedback: '',
      agentQuestion: {
        id: 'q-2',
        text: 'How did you measure the result?',
        competency: 'Measurement',
        difficulty: 'intermediate',
        claimIds: [],
        generic: true,
        followUpIntent: 'Explore evidence of impact.',
        anchors: [],
      },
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
    expect(result.markdown).toContain('No answer criteria are available for this question.');
  });

  it('includes standalone instructions and public role context without private content', () => {
    const { markdown } = createInterviewExport(exportSession());

    expect(markdown.startsWith('Act as the interviewer and coach for this role. Follow these rules.')).toBe(true);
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

  it('leaves an empty plan empty', () => {
    const session = exportSession();
    session.questions = [];
    const result = createInterviewExport(session);

    expect(result.questionCount).toBe(0);
    expect(result.markdown).not.toMatch(/^## Question \d+/m);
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
    expect(result.markdown).toContain('Partial: No partial-answer criteria are available.');
  });

  it('places operative instructions before limits and includes safe source guidance', () => {
    const { markdown } = createInterviewExport(exportSession());

    const operative = markdown.indexOf('Act as the interviewer and coach for this role. Follow these rules.');
    const role = markdown.indexOf('# Role context');
    const generationPrompt = markdown.indexOf('# Reusable prompt for more questions');
    const limits = markdown.indexOf('# Data boundaries');
    expect(operative).toBe(0);
    expect(generationPrompt).toBeGreaterThan(role);
    expect(limits).toBeGreaterThan(generationPrompt);
    expect(markdown).toContain('role and job description');
    expect(markdown).toContain('company’s public role materials and other public sources');
    expect(markdown).toContain('packet or private material only when the candidate explicitly supplies it');
    expect(markdown).toContain('Do not retrieve, guess, quote, or embed private material.');
  });

  it('preserves the displayed order even when two questions have the same wording', () => {
    const session = exportSession();
    session.questions.push({ ...session.questions[0], id: 'q-3' });
    const { markdown } = createInterviewExport(session);
    expect([...markdown.matchAll(/^## Question \d+\n\n(.+)$/gm)].map((match) => match[1]))
      .toEqual(session.questions.map(({ text }) => text));
  });

  it.each(['public-role-posting', 'private-claim'])('exports the visible question and criteria grounded in %s', (sourceId) => {
    const session = exportSession();
    session.questions[0] = {
      ...session.questions[0],
      text: 'PRIVATE QUESTION FROM PACKET',
      rubricAnchors: [{
        id: 'private-criterion',
        label: 'PRIVATE CRITERION',
        coveredWhen: 'PRIVATE EVIDENCE',
        partialWhen: 'PRIVATE PARTIAL',
      }],
      agentQuestion: {
        id: 'private-question',
        text: 'PRIVATE QUESTION FROM PACKET',
        competency: 'Private',
        difficulty: 'intermediate',
        claimIds: [sourceId],
        generic: false,
        followUpIntent: null,
        anchors: [{
          id: 'private-criterion',
          label: 'PRIVATE CRITERION',
          coveredWhen: 'PRIVATE EVIDENCE',
          partialWhen: 'PRIVATE PARTIAL',
        }],
      },
    };

    const { markdown, questionCount } = createInterviewExport(session);
    expect(questionCount).toBe(2);
    expect(markdown).toContain('## Question 1\n\nPRIVATE QUESTION FROM PACKET');
    expect(markdown).toContain('- **PRIVATE CRITERION**\n  - Covered: PRIVATE EVIDENCE\n  - Partial: PRIVATE PARTIAL');
    expect(markdown).not.toContain('PRIVATE PACKET EXCERPT');
    expect(markdown).not.toContain('PRIVATE CANDIDATE ANSWER');
  });
});
