import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createAgent,
  loadAgentBundle,
  questionSetIssue,
  roleFocusPhrase,
  type AgentBundle,
  type PracticeQuestion,
  type ResponsesAdapter,
  type RoleBrief,
  type SubmittedTurn,
} from '@agent-core';
import { QUESTIONS } from '../src/data';
import { createFixtureResponsesAdapter } from './fixture-responses';

const ROLES = ['AI Infrastructure Engineer', 'Consumer Growth Product Manager', 'Enterprise Security Engineer'];

const BRIEF: RoleBrief = {
  roleScope: 'Interview practice.',
  seniority: 'Not specified.',
  competencies: [],
  employerClaims: [],
  frameworkClaims: [],
  suppliedClaims: [],
  generalSuggestions: [],
  gaps: [],
  sourceStatus: 'general_only',
};

function opener(text: string) {
  return text.toLowerCase().replace(/[^a-z\s]/g, '').split(/\s+/)
    .filter((word) => !['a', 'an', 'the'].includes(word)).slice(0, 3).join(' ');
}

function countingFixture() {
  const fixture = createFixtureResponsesAdapter();
  const counter = { calls: 0 };
  const responses: ResponsesAdapter = {
    create: async (request) => {
      counter.calls += 1;
      return fixture.create(request);
    },
  };
  return { responses, counter };
}

async function prepare(
  bundle: AgentBundle,
  responses: ResponsesAdapter,
  role: string,
  questionCount: number,
  previousQuestions: readonly PracticeQuestion[] = [],
) {
  const prepared = await createAgent({ responses }, bundle).interviewer.prepare({
    interviewId: `diversity-${role}`,
    requestId: `prepare-${role}-${previousQuestions.length}`,
    evidenceRevision: 'sha256:evidence',
    role,
    interviewType: 'Behavioral interview',
    level: null,
    questionCount,
    brief: BRIEF,
    previousQuestions: previousQuestions.map(({ id, text }) => ({ id, text })),
  });
  expect(prepared.ok, JSON.stringify(prepared)).toBe(true);
  if (!prepared.ok) throw new Error('Fixture preparation failed.');
  return prepared.value.questions;
}

describe('question diversity', () => {
  it('prepares a 20-question fixture batch that mixes role-domain and broad questions without a dominant opening', async () => {
    const bundle = await loadAgentBundle(path.resolve('agent-assets'));
    for (const role of ROLES) {
      const { responses, counter } = countingFixture();
      const questions = await prepare(bundle, responses, role, 20);
      // The guard accepted the first draft, so no correction was needed.
      expect(counter.calls).toBe(1);
      expect(questionSetIssue(questions, { role })).toBeNull();
      const texts = questions.map(({ text }) => text);
      const openerCounts = new Map<string, number>();
      for (const text of texts) openerCounts.set(opener(text), (openerCounts.get(opener(text)) ?? 0) + 1);
      expect(Math.max(...openerCounts.values())).toBeLessThanOrEqual(3);
      const domain = roleFocusPhrase(role);
      const domainQuestions = texts.filter((text) => text.includes(domain));
      expect(domainQuestions.length).toBeGreaterThan(0);
      expect(domainQuestions.length).toBeLessThan(texts.length / 2);
    }
  });

  it.each([ROLES[0], 'Product Manager'])('never repeats a fixture opening or scenario across the full bounded history for %s', async (role) => {
    const bundle = await loadAgentBundle(path.resolve('agent-assets'));
    const { responses, counter } = countingFixture();
    const history: PracticeQuestion[] = [];
    while (history.length < 200) history.push(...await prepare(bundle, responses, role, 20, history));
    // A prefetched singleton is still checked against all 200 earlier questions.
    history.push(...await prepare(bundle, responses, role, 1, history));
    expect(counter.calls).toBe(11);
    expect(history).toHaveLength(201);
    expect(new Set(history.map(({ text }) => text)).size).toBe(201);
    expect(questionSetIssue(history, { role })).toBeNull();
  });

  it('grades the fixture risk prompt on the risk, mitigation rationale, and success measure', async () => {
    const bundle = await loadAgentBundle(path.resolve('agent-assets'));
    const { responses } = countingFixture();
    const questions = await prepare(bundle, responses, ROLES[2], 20);
    const risk = questions.find(({ text }) => text.includes('which risk would you reduce'));
    expect(risk?.text).toMatch(/how would you know it worked\?$/);
    expect(risk?.anchors.map(({ label }) => label)).toEqual(['Name the risk', 'Mitigation and rationale', 'Success measure']);
  });

  it.each([
    ['interview', QUESTIONS[1].id, QUESTIONS[1].text],
    ['writing', 'pitch', 'Write a substantial one-page executive pitch for the decision, its customer value, evidence, trade-offs, and next step.'],
  ] as const)('supplies a full chain of five distinct %s fixture probes', async (mode, id, text) => {
    const bundle = await loadAgentBundle(path.resolve('agent-assets'));
    const { responses, counter } = countingFixture();
    const interviewer = createAgent({ responses }, bundle).interviewer;
    const baseQuestion = { id, text };
    const priorTurns: { question: { id: string; text: string }; answer: string }[] = [];
    let question = baseQuestion;
    for (let followUpsUsed = 0; followUpsUsed < 5; followUpsUsed += 1) {
      const turn: SubmittedTurn = {
        interviewId: 'interview-probes',
        turnId: `turn-${followUpsUsed}`,
        question,
        rubric: [{ id: 'a1', label: 'Decision', coveredWhen: 'decided', partialWhen: 'Name the decision.' }],
        committedAnswer: { version: `answer-${followUpsUsed}`, text: 'I chose the smaller launch and measured churn.' },
        evidenceRevision: 'sha256:evidence',
        bundleRevision: bundle.revision,
        rubricVersion: 'sha256:rubric',
        mode,
      };
      const probe = await interviewer.proposeProbe(
        turn,
        ['a1'],
        { followUpsUsed, maxFollowUpsPerQuestion: 5 },
        { baseQuestion, priorTurns },
      );
      expect(probe.ok, JSON.stringify(probe)).toBe(true);
      if (!probe.ok || !probe.value.followUp) throw new Error(`Probe ${followUpsUsed + 1} was dropped.`);
      priorTurns.push({ question, answer: turn.committedAnswer.text });
      question = { id: `followup-${followUpsUsed + 1}`, text: probe.value.followUp.text };
    }
    // No probe needed a correction or reused an opening from the chain.
    expect(counter.calls).toBe(5);
    const followUps = priorTurns.slice(1).map(({ question: asked }) => asked.text).concat(question.text);
    expect(new Set(followUps.map(opener)).size).toBe(5);
  });

  it('starts each bundled sample question differently', () => {
    const openers = QUESTIONS.map(({ text }) => opener(text));
    expect(new Set(openers).size).toBe(QUESTIONS.length);
    expect(questionSetIssue(QUESTIONS)).toBeNull();
  });
});
