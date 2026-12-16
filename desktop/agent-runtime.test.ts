import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AgentAdapterError,
  type PracticeQuestion,
  type ResponsesAdapter,
  type ResponsesRequest,
  type SubmittedTurn,
} from '@agent-core';
import { AgentAssetStore, OPERATION_DEADLINES } from './agent-assets';
import { AgentRuntime } from './agent-runtime';
import { createFixtureAgentAdapters, createFixtureResponsesAdapter, FIXTURE_REWRITE_FRAME } from './fixture-responses';
import { createActivityRecorder } from './activity';
import { assertPrepareReply, assertPrepareRequest, assertSubmitTurnReply, COACH_APPROACH_MESSAGE } from './contracts';
import { velocityClaims, velocityExcerpts, velocityQuestion, velocityRole, velocitySpoiler, velocityStage } from './velocity-packet-fixture';

const defaultRoot = path.resolve('agent-assets');
const providerSettings = {
  responsesEndpoint: '',
  responsesDeployment: '',
  decisionEndpoint: '',
  decisionDeployment: 'Decision-1',
  decisionCoverageEnabled: false,
  speechEndpoint: '',
  speechRegion: '',
  speechLocale: 'en-US',
  speechVoice: 'en-US-Harper:MAI-Voice-2-Preview',
  speechCoachVoice: 'en-US-Sage:MAI-Voice-2-Preview',
};

function request(interviewId: string, questionCount = 2) {
  return {
    interviewId,
    publicContext: { company: 'Example', role: 'Product manager' },
    interviewType: 'Behavioral interview',
    brief: '',
    questionCount,
    publicLinks: [],
    privateExcerpts: [],
    providerSettings,
  };
}

function submittedTurn(
  prepared: Awaited<ReturnType<AgentRuntime['prepare']>>,
  questionIndex: number,
  turnId: string,
  answerVersion: string,
): SubmittedTurn {
  const question = prepared.questions[questionIndex];
  return {
    interviewId: prepared.interviewId,
    turnId,
    question: { id: question.id, text: question.text },
    rubric: question.anchors,
    committedAnswer: {
      version: answerVersion,
      text: 'I led a team, made a decision, and shipped the project.',
    },
    evidenceRevision: prepared.evidenceRevision,
    bundleRevision: prepared.bundleRevision,
    rubricVersion: prepared.rubricVersion,
  };
}

function prefetchRequest(
  prepared: Awaited<ReturnType<AgentRuntime['prepare']>>,
  afterQuestionId: string,
  sequence: number,
) {
  return {
    interviewId: prepared.interviewId,
    bundleRevision: prepared.bundleRevision,
    evidenceRevision: prepared.evidenceRevision,
    rubricVersion: prepared.rubricVersion,
    afterQuestionId,
    sequence,
  };
}

function turnForQuestion(
  prepared: Awaited<ReturnType<AgentRuntime['prepare']>>,
  question: NonNullable<Awaited<ReturnType<AgentRuntime['prefetch']>>['question']>,
  turnId: string,
  answerVersion: string,
): SubmittedTurn {
  return {
    interviewId: prepared.interviewId,
    turnId,
    question: { id: question.id, text: question.text },
    rubric: question.anchors,
    committedAnswer: { version: answerVersion, text: 'I led a team and delivered the result.' },
    evidenceRevision: prepared.evidenceRevision,
    bundleRevision: prepared.bundleRevision,
    rubricVersion: prepared.rubricVersion,
  };
}

const PROBE_TEXTS = [
  'Alongside the suggestion to call the branch, what does the product tell the organizer about whether their activity is allowed?',
  'What would you measure to know the message works?',
  'Which signal would show that the organizer trusted the message?',
  'Who reviewed the message before it went live?',
  'How did support teams learn about the new message?',
];

/** Each probe call N returns PROBE_TEXTS[N - 1] on the allowed anchor that anchorIndex(N) picks. */
function scriptedProbes(anchorIndex: (call: number) => number) {
  const fixture = createFixtureResponsesAdapter();
  const requests: ResponsesRequest[] = [];
  const probes = () => requests
    .filter(({ operation }) => operation === 'proposeProbe')
    .map(({ input }) => JSON.parse(input) as {
      followUpPolicy: { followUpsUsed: number };
      answerHistory: { priorTurns: { question: { id: string; text: string }; answer: string }[] };
    });
  const responses: ResponsesAdapter = {
    create: async (input) => {
      requests.push(input);
      if (input.operation !== 'proposeProbe') return fixture.create(input);
      const { allowedAnchorIds } = JSON.parse(input.input) as { allowedAnchorIds: string[] };
      const call = probes().length;
      return {
        outputText: JSON.stringify({
          followUp: { anchorId: allowedAnchorIds[anchorIndex(call)], text: PROBE_TEXTS[call - 1] },
        }),
        providerVersion: 'fixture-responses-v1',
      };
    },
  };
  return {
    responses,
    probes,
    observes: () => requests.filter(({ operation }) => operation === 'observe').length,
  };
}

/**
 * The restore request that resumeSavedAttempt in src/App.tsx sends: the saved
 * questions, the leading answered turns, nextQuestionIndex equal to their count,
 * and no saved Coach observations. structuredClone stands in for IPC.
 */
function savedAttemptRestore(
  prepared: Awaited<ReturnType<AgentRuntime['prepare']>>,
  questions: readonly PracticeQuestion[],
  answeredTurns: readonly SubmittedTurn[],
) {
  return structuredClone({
    ...request(prepared.interviewId, 1),
    maxFollowUpsPerQuestion: 3,
    restore: {
      bundleRevision: prepared.bundleRevision,
      evidenceRevision: prepared.evidenceRevision,
      rubricVersion: prepared.rubricVersion,
      questions,
      answeredTurns,
      nextQuestionIndex: answeredTurns.length,
      roleBrief: prepared.roleBrief,
      sourceCount: prepared.sourceCount,
      sourceStatus: prepared.sourceStatus,
      warnings: prepared.warnings,
    },
  });
}

/** The follow-up question that the app saves after a probe reply for `turn`. */
function savedFollowUp(base: PracticeQuestion, turn: SubmittedTurn, text: string, anchorIndex = 0): PracticeQuestion {
  return {
    ...base,
    id: `followup-${turn.turnId}`,
    text,
    claimIds: [],
    generic: true,
    followUpIntent: null,
    anchors: [base.anchors[anchorIndex]],
  };
}

function followUpTurnFor(
  prepared: Awaited<ReturnType<AgentRuntime['prepare']>>,
  followUp: PracticeQuestion,
  turnId: string,
  answerVersion: string,
): SubmittedTurn {
  return {
    ...submittedTurn(prepared, 0, turnId, answerVersion),
    question: { id: followUp.id, text: followUp.text },
    rubric: followUp.anchors,
  };
}

async function setupRuntime(options: {
  responses?: ResponsesAdapter;
  decisionFor?: ConstructorParameters<typeof AgentRuntime>[3];
} = {}) {
  const root = path.resolve('desktop', `.test-runtime-${randomUUID()}`);
  const store = new AgentAssetStore(defaultRoot, path.join(root, 'profile'));
  await store.initialize();
  const fixture = createFixtureResponsesAdapter();
  const adapters = {
    ...createFixtureAgentAdapters(),
    responses: options.responses ?? fixture,
  };
  return {
    root,
    store,
    fixture,
    runtime: new AgentRuntime(store, adapters, 'fixture', options.decisionFor),
  };
}

function qualityDecision(failures: Record<string, string> = {}) {
  const states: unknown[] = [];
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    const { state, questions } = JSON.parse(String(init?.body)) as {
      state: string;
      questions: Record<string, { criteria: Record<string, string> }>;
    };
    states.push(JSON.parse(state));
    const answers = Object.fromEntries(Object.entries(questions).map(([key, { criteria }]) => {
      const choices = Object.keys(criteria);
      const choice = failures[key] ?? choices[0];
      return [key, {
        type: 'choice', choice, confidence: 0.9,
        probabilities: Object.fromEntries(choices.map((name) => [name, name === choice ? 0.9 : 0.1])),
      }];
    }));
    return Response.json({ model: 'Decision-1', answers, usage: { input: 10, output: 5 } });
  });
  return {
    states,
    fetcher,
    decisionFor: () => ({
      endpoint: 'https://resource.services.ai.azure.com',
      model: 'Decision-1',
      apiKey: 'decision-test-key',
      fetch: fetcher,
    }),
  };
}

function setupResearchRequest(interviewId: string, setupConversationId: string) {
  return {
    ...request(interviewId),
    setupConversationId,
    publicLinks: [{ url: 'https://careers.example.com/role' }],
    privateExcerpts: [{ id: 'packet-1', label: 'Role notes', locator: 'Role notes', text: 'Role notes.' }],
  };
}

async function setupResearchRuntime(
  name: string,
  beforeResearch?: (call: number) => void | Promise<void>,
) {
  const root = path.resolve('desktop', `.test-setup-research-${name}-${randomUUID()}`);
  const store = new AgentAssetStore(defaultRoot, path.join(root, 'profile'));
  await store.initialize();
  const fixture = createFixtureResponsesAdapter();
  let researchCalls = 0;
  const researchInputs: string[] = [];
  const adapters = {
    ...createFixtureAgentAdapters(),
    responses: {
      create: async (input: ResponsesRequest) => {
        if (input.operation === 'research') {
          researchCalls += 1;
          researchInputs.push(input.input);
          await beforeResearch?.(researchCalls);
        }
        return fixture.create(input);
      },
    },
  };
  return {
    root,
    adapters,
    runtime: new AgentRuntime(store, adapters, 'fixture'),
    researchCalls: () => researchCalls,
    researchInputs,
  };
}

describe('agent runtime acceptance', () => {
  it('prepares a two-turn Case and blocks all extra probes', async () => {
    const { root, runtime } = await setupRuntime();
    try {
      const prepared = await runtime.prepare({ ...request('case-flow', 1), mode: 'case' });
      expect(prepared.questions).toHaveLength(2);
      expect(prepared.questions[0].anchors.map(({ id }) => id)).toEqual([
        'case-clarifying', 'case-assumptions',
      ]);
      expect(prepared.questions[1].anchors.map(({ id }) => id)).toEqual([
        'case-math', 'case-tradeoff', 'case-thresholds',
      ]);
      const turn = { ...submittedTurn(prepared, 0, 'case-turn', 'case-answer'), mode: 'case' as const };
      await expect(runtime.submitTurn(turn)).resolves.toMatchObject({
        status: 'completed',
        followUp: null,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('labels Writing / Pitch probes as skeptical VP follow-ups', async () => {
    const { root, runtime } = await setupRuntime();
    try {
      const prepared = await runtime.prepare({ ...request('writing-flow', 1), mode: 'writing' });
      const turn = { ...submittedTurn(prepared, 0, 'writing-turn', 'writing-answer'), mode: 'writing' as const };
      const reply = await runtime.submitTurn(turn);
      expect(reply.followUp?.text).toContain('skeptical VP');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['interview', 'case', 'writing'] as const)(
    'asks the %s model question and its drill verbatim with unchanged anchors',
    async (mode) => {
      const { root, runtime, fixture } = await setupRuntime();
      const create = vi.spyOn(fixture, 'create');
      try {
        const prepared = await runtime.prepare({ ...request(`verbatim-${mode}`, 1), mode });
        const call = create.mock.calls.findIndex(([input]) => input.operation === 'prepare');
        const planned = JSON.parse((await create.mock.results[call].value).outputText).questions;
        expect(prepared.questions.map(({ text, anchors }) => ({ text, anchors })))
          .toEqual(planned.map(({ text, anchors }: PracticeQuestion) => ({ text, anchors })));

        const drill = { ...prepared.questions[0], id: `drill-${mode}`, anchors: [prepared.questions[0].anchors[0]] };
        const drilled = await runtime.prepare({ ...request(`verbatim-${mode}-drill`, 1), mode, drill: { question: drill } });
        expect(drilled.questions).toEqual([drill]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it('regenerates once when Decision flags a question spoiler', async () => {
    const { states, decisionFor } = qualityDecision({ answer_spoiler: 'spoils_answer' });
    const fixture = createFixtureResponsesAdapter();
    const prepare = vi.fn<ResponsesAdapter['create']>(async (input) => {
      const reply = await fixture.create(input);
      if (input.operation !== 'prepare' || input.instructions.includes('answer_spoiler: spoils_answer')) return reply;
      const output = JSON.parse(reply.outputText);
      output.questions[0].anchors[0].label = 'The launch raised adoption by 25%';
      return { ...reply, outputText: JSON.stringify(output) };
    });
    const { runtime, root } = await setupRuntime({ responses: { create: prepare }, decisionFor });
    try {
      const prepared = await runtime.prepare(request('decision-spoiler', 1));
      expect(prepare).toHaveBeenCalledTimes(2);
      expect(prepare.mock.calls[1][0].instructions).toContain('answer_spoiler: spoils_answer');
      expect(prepared.questions[0].anchors[0].label).not.toContain('25%');
      expect(states).toMatchObject([{
        role: 'Product manager',
        interviewType: 'Behavioral interview',
        questions: [{ anchorLabels: expect.arrayContaining(['The launch raised adoption by 25%']) }],
      }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('regenerates a misaligned Suggested approach once and does not check other asides', async () => {
    const { states, decisionFor } = qualityDecision({ company_method: 'misaligned' });
    const fixture = createFixtureResponsesAdapter();
    const responses = vi.fn<ResponsesAdapter['create']>(async (input) => {
      if (input.schemaVersion !== 'coach-aside-v1') return fixture.create(input);
      return {
        providerVersion: 'fixture',
        outputText: JSON.stringify({
          text: input.instructions.includes('company_method: misaligned')
            ? 'Start with the decision you owned.'
            : 'Focus on what the entire team did.',
        }),
      };
    });
    const { runtime, root } = await setupRuntime({ responses: { create: responses }, decisionFor });
    try {
      const prepared = await runtime.prepare(request('decision-aside', 1));
      const turn = submittedTurn(prepared, 0, 'unused', 'unused');
      const aside = { ...turn, requestId: 'approach', message: COACH_APPROACH_MESSAGE };
      await expect(runtime.askCoach(aside)).resolves.toMatchObject({ text: 'Start with the decision you owned.' });
      expect(responses.mock.calls.filter(([input]) => input.schemaVersion === 'coach-aside-v1')).toHaveLength(2);
      expect(states).toHaveLength(2);
      expect(states[1]).toMatchObject({
        question: turn.question.text,
        coachText: 'Focus on what the entire team did.',
        employerClaims: [], frameworkClaims: [], stagePrepClaims: [],
      });
      await runtime.askCoach({ ...aside, requestId: 'chat', message: 'How much context should I give?' });
      expect(states).toHaveLength(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps the valid question on Decision timeout without asking the Interviewer again', async () => {
    const { fetcher, decisionFor } = qualityDecision();
    fetcher.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'));
    const responses = vi.fn(createFixtureResponsesAdapter().create);
    const { runtime, root } = await setupRuntime({ responses: { create: responses }, decisionFor });
    try {
      const activities = createActivityRecorder({ kind: 'prepare', interviewId: 'decision-timeout' });
      const prepared = await runtime.prepare(request('decision-timeout', 1), activities);
      expect(prepared.questions).toHaveLength(1);
      expect(responses).toHaveBeenCalledTimes(1);
      expect(activities.snapshot()).toContainEqual(expect.objectContaining({
        name: 'decision-api', status: 'failed',
        meta: expect.objectContaining({ decisionErrorCode: 'timeout' }),
      }));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not spend another correction when the spoken question used the retry', async () => {
    const { fetcher, decisionFor } = qualityDecision({ stage_realism: 'contrived' });
    const fixture = createFixtureResponsesAdapter();
    const responses = vi.fn<ResponsesAdapter['create']>(async (input) => {
      const reply = await fixture.create(input);
      if (input.instructions.includes('Correct this issue:')) return reply;
      const output = JSON.parse(reply.outputText);
      output.questions[0].text = 'A question without punctuation';
      return { ...reply, outputText: JSON.stringify(output) };
    });
    const { runtime, root } = await setupRuntime({ responses: { create: responses }, decisionFor });
    try {
      await expect(runtime.prepare(request('shared-correction', 1))).resolves.toMatchObject({
        questions: [expect.objectContaining({ text: expect.stringMatching(/[.?]$/) })],
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(responses).toHaveBeenCalledTimes(2);
      expect(responses.mock.calls[1][0].instructions).not.toContain('stage_realism: contrived');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('checks a probe and observe feedback but leaves final review alone', async () => {
    const { states, decisionFor } = qualityDecision({
      single_focus: 'overloaded',
      actionable_coaching: 'generic_or_scripted',
    });
    const responses = vi.fn(createFixtureResponsesAdapter().create);
    const { runtime, root } = await setupRuntime({ responses: { create: responses }, decisionFor });
    try {
      const prepared = await runtime.prepare(request('probe-observe-gate', 1));
      const turn = submittedTurn(prepared, 0, 'observed', 'answer-version');
      const submitted = await runtime.submitTurn(turn);
      expect(submitted).toMatchObject({ status: 'completed', followUp: expect.objectContaining({ text: expect.any(String) }) });
      await expect(runtime.coachFeedback(turn)).resolves.toMatchObject({ status: 'ready' });
      const operations = responses.mock.calls.map(([input]) => input);
      expect(operations.filter(({ operation }) => operation === 'proposeProbe')).toHaveLength(2);
      expect(operations.filter(({ operation }) => operation === 'observe')).toHaveLength(2);
      expect(states.slice(1)).toEqual(expect.arrayContaining([
        expect.objectContaining({ questions: [expect.objectContaining({ text: submitted.followUp?.text })] }),
        expect.objectContaining({ question: turn.question.text, coachText: expect.any(String) }),
      ]));
      expect(states).toHaveLength(3);
      await expect(runtime.review(turn)).resolves.not.toBeNull();
      expect(states).toHaveLength(3);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('prewarms setup research, reuses it for prepare, and invalidates by fingerprint or clear', async () => {
    const root = path.resolve('desktop', `.test-setup-research-cache-${randomUUID()}`);
    const store = new AgentAssetStore(defaultRoot, path.join(root, 'profile'));
    await store.initialize();
    const fixture = createFixtureResponsesAdapter();
    let researchCalls = 0;
    const responses: ResponsesAdapter = {
      create: async (input: ResponsesRequest) => {
        if (input.operation === 'research') researchCalls += 1;
        return fixture.create(input);
      },
    };
    const adapters = { ...createFixtureAgentAdapters(), responses };
    const runtime = new AgentRuntime(store, adapters, 'fixture');
    const preparedRequest = {
      ...request('interview-reuse'),
      setupConversationId: 'setup-research',
      publicLinks: [{ url: 'https://careers.example.com/role' }],
      privateExcerpts: [
        { id: 'packet-1', label: 'Role notes', locator: 'Role notes', text: 'Platform Engineer role notes. ' },
        { id: 'packet-1-part-2', label: 'Role notes', locator: 'Role notes', text: 'Second packet chunk.' },
      ],
    };

    try {
      await runtime.prewarmSetupResearch(preparedRequest, adapters);
      expect(researchCalls).toBe(1);
      const startActivities = createActivityRecorder({ kind: 'prepare', interviewId: 'interview-reuse' });
      const started = await runtime.prepare({
        ...preparedRequest,
        publicContext: { ...preparedRequest.publicContext, role: 'Product  Manager' },
        publicLinks: [{ url: 'https://careers.example.com/role#apply' }],
      }, startActivities);
      expect(researchCalls).toBe(1);
      expect(started.questions).toHaveLength(1);
      expect(startActivities.snapshot().map(({ name }) => name)).not.toContain('interviewer/research');

      const changedRole = {
        ...preparedRequest,
        publicContext: { ...preparedRequest.publicContext, role: 'Platform engineer' },
      };
      await runtime.prewarmSetupResearch(changedRole, adapters);
      expect(researchCalls).toBe(2);

      const prompt = path.join(store.localRoot, 'skills', 'research', 'SKILL.md');
      await writeFile(prompt, `${await readFile(prompt, 'utf8')}\nAsk about this team.\n`);
      await runtime.prewarmSetupResearch(changedRole, adapters);
      expect(researchCalls).toBe(3);

      runtime.clearSetupResearch('setup-research');
      await runtime.prewarmSetupResearch(changedRole, adapters);
      expect(researchCalls).toBe(4);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('lets setup research continue beyond the former 150-second deadline', async () => {
    let startResearch!: () => void;
    let releaseResearch!: () => void;
    const started = new Promise<void>((resolve) => { startResearch = resolve; });
    const gate = new Promise<void>((resolve) => { releaseResearch = resolve; });
    const harness = await setupResearchRuntime('long-budget', async () => {
      startResearch();
      await gate;
    });
    vi.useFakeTimers();
    let outcome: 'resolved' | unknown;
    const research = harness.runtime.prewarmSetupResearch(
      setupResearchRequest('start-long-budget', 'setup-long-budget'),
      harness.adapters,
    ).then(() => { outcome = 'resolved'; }, (error) => { outcome = error; });
    try {
      await started;
      expect(OPERATION_DEADLINES.research).toBe(600_000);
      await vi.advanceTimersByTimeAsync(150_001);
      expect(outcome).toBeUndefined();
      releaseResearch();
      await research;
      expect(outcome).toBe('resolved');
    } finally {
      releaseResearch();
      await research;
      vi.useRealTimers();
      await rm(harness.root, { recursive: true, force: true });
    }
  });

  it('runs fresh setup research at Start practice when a research input changes', async () => {
    const harness = await setupResearchRuntime('change');
    const base = {
      ...setupResearchRequest('start-base', 'setup-change'),
      providerSettings: {
        ...providerSettings,
        responsesEndpoint: 'https://one.services.ai.azure.com',
        responsesDeployment: 'model-a',
      },
    };
    const changes: Record<string, Partial<typeof base>> = {
      company: { publicContext: { ...base.publicContext, company: 'Other Co' } },
      role: { publicContext: { ...base.publicContext, role: 'Platform engineer' } },
      interviewType: { interviewType: 'Technical interview' },
      links: { publicLinks: [{ url: 'https://careers.example.com/other-role' }] },
      excerpts: { privateExcerpts: [{ ...base.privateExcerpts[0], text: 'Updated role notes.' }] },
      endpoint: { providerSettings: { ...base.providerSettings, responsesEndpoint: 'https://two.services.ai.azure.com' } },
      deployment: { providerSettings: { ...base.providerSettings, responsesDeployment: 'model-b' } },
    };
    try {
      for (const [field, change] of Object.entries(changes)) {
        const setupConversationId = `setup-change-${field}`;
        await harness.runtime.prewarmSetupResearch({ ...base, setupConversationId }, harness.adapters);
        const before = harness.researchCalls();
        await harness.runtime.prepare({ ...base, ...change, interviewId: `start-${field}`, setupConversationId });
        expect(harness.researchCalls(), field).toBe(before + 1);
      }
    } finally {
      await rm(harness.root, { recursive: true, force: true });
    }
  }, 60_000);

  it('shares in-flight setup research with a concurrent Start practice', async () => {
    let releaseResearch!: () => void;
    const researchGate = new Promise<void>((resolve) => { releaseResearch = resolve; });
    const harness = await setupResearchRuntime('concurrent', () => researchGate);
    const startRequest = setupResearchRequest('start-concurrent', 'setup-concurrent');
    const prewarmActivities = createActivityRecorder({ kind: 'prefetch', interviewId: 'setup-concurrent', sequence: 1 });
    const startActivities = createActivityRecorder({ kind: 'prepare', interviewId: 'start-concurrent' });
    let prewarm: Promise<void> | undefined;
    try {
      prewarm = harness.runtime.prewarmSetupResearch(startRequest, harness.adapters, prewarmActivities);
      await vi.waitFor(
        () => expect(harness.researchCalls()).toBe(1),
        { timeout: 30_000 },
      );
      let started = false;
      const start = harness.runtime.prepare(startRequest, startActivities).then((reply) => {
        started = true;
        return reply;
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(started).toBe(false);
      expect(harness.researchCalls()).toBe(1);
      await vi.waitFor(() => expect(startActivities.snapshot()).toContainEqual(expect.objectContaining({
        name: 'interviewer/research', status: 'running',
      })), { timeout: 30_000 });
      expect(started).toBe(false);
      releaseResearch();
      await prewarm;
      expect((await start).questions).toHaveLength(1);
      expect(harness.researchCalls()).toBe(1);
      expect(startActivities.snapshot()).toContainEqual(expect.objectContaining({
        name: 'interviewer/research', status: 'completed',
      }));
    } finally {
      releaseResearch();
      await prewarm?.catch(() => {});
      await rm(harness.root, { recursive: true, force: true });
    }
  }, 60_000);

  it('researches packet links and explored pages and reruns when an explored page changes', async () => {
    const harness = await setupResearchRuntime('explored');
    const explored = {
      id: 'explored-1',
      kind: 'employer_public' as const,
      title: 'PM-T Interview Prep',
      locator: 'https://atoz.amazon.work/pmt-prep',
      url: 'https://atoz.amazon.work/pmt-prep',
      text: 'Prepare two stories for each leadership principle.',
      contentHash: 'a'.repeat(64),
    };
    const base = {
      ...setupResearchRequest('start-explored', 'setup-explored'),
      privateExcerpts: [{
        id: 'packet-1', label: 'Invite', locator: 'Invite', text: 'Job: https://amazon.jobs/en/jobs/123 today.',
      }],
      exploredSources: [explored],
    };
    try {
      await harness.runtime.prewarmSetupResearch(base, harness.adapters);
      expect(JSON.parse(harness.researchInputs[0]).publicLinks).toEqual([
        'https://careers.example.com/role',
        'https://atoz.amazon.work/pmt-prep',
        'https://amazon.jobs/en/jobs/123',
      ]);
      await harness.runtime.prewarmSetupResearch(base, harness.adapters);
      expect(harness.researchCalls()).toBe(1);

      await harness.runtime.prepare({
        ...base,
        exploredSources: [{ ...explored, text: 'Updated prep.', contentHash: 'b'.repeat(64) }],
      });
      expect(harness.researchCalls()).toBe(2);
    } finally {
      await rm(harness.root, { recursive: true, force: true });
    }
  }, 60_000);

  it('retries setup research at Start practice after the setup prewarm fails', async () => {
    const harness = await setupResearchRuntime('retry', (call) => {
      if (call === 1) throw new AgentAdapterError('provider_unavailable', 'Research is unavailable.', false);
    });
    const startRequest = setupResearchRequest('start-retry', 'setup-retry');
    try {
      await expect(harness.runtime.prewarmSetupResearch(startRequest, harness.adapters)).rejects.toThrow();
      expect(harness.researchCalls()).toBe(1);

      const startActivities = createActivityRecorder({ kind: 'prepare', interviewId: 'start-retry' });
      const started = await harness.runtime.prepare(startRequest, startActivities);
      expect(started.questions).toHaveLength(1);
      expect(harness.researchCalls()).toBe(2);
      expect(startActivities.snapshot().map(({ name }) => name)).toContain('interviewer/research');
    } finally {
      await rm(harness.root, { recursive: true, force: true });
    }
  });

  it('routes each later operation through its current activity recorder', async () => {
    const root = path.resolve('desktop', `.test-operation-activities-${randomUUID()}`);
    const store = new AgentAssetStore(defaultRoot, path.join(root, 'profile'));
    await store.initialize();
    const baseAdapters = createFixtureAgentAdapters();
    const runtime = new AgentRuntime(store, (_request, activities) => ({
      adapters: {
        ...baseAdapters,
        responses: {
          create: async (input) => {
            const details = JSON.parse(input.input) as { previousQuestions?: unknown[] };
            if (input.operation !== 'prepare' || details.previousQuestions?.length) {
              activities?.start('tool', 'decider').complete();
            }
            return baseAdapters.responses.create(input);
          },
        },
      },
      backend: 'fixture',
    }), 'fixture');
    try {
      const prepareActivities = createActivityRecorder({ kind: 'prepare', interviewId: 'activity-routing' });
      const prepared = await runtime.prepare(request('activity-routing'), prepareActivities);
      expect(prepareActivities.snapshot().some(({ name }) => name === 'decider')).toBe(false);

      const turnActivities = createActivityRecorder({
        kind: 'turn',
        interviewId: prepared.interviewId,
        turnId: 'activity-turn',
      });
      await runtime.submitTurn(
        submittedTurn(prepared, 0, 'activity-turn', 'activity-answer'),
        turnActivities,
      );
      expect(turnActivities.snapshot().some(({ name }) => name === 'decider')).toBe(true);

      const prefetchActivities = createActivityRecorder({
        kind: 'prefetch',
        interviewId: prepared.interviewId,
        sequence: 1,
      });
      const prefetched = await runtime.prefetch(
        prefetchRequest(prepared, prepared.questions[0].id, 1),
        prefetchActivities,
      );
      expect(prefetched.status).toBe('completed');
      expect(prefetchActivities.snapshot().some(({ name }) => name === 'decider')).toBe(true);

      const reviewActivities = createActivityRecorder({ kind: 'review', interviewId: prepared.interviewId });
      await runtime.review({
        interviewId: prepared.interviewId,
        bundleRevision: prepared.bundleRevision,
        evidenceRevision: prepared.evidenceRevision,
        rubricVersion: prepared.rubricVersion,
      }, reviewActivities);
      expect(reviewActivities.snapshot().some(({ name }) => name === 'decider')).toBe(true);

      const askActivities = createActivityRecorder({
        kind: 'askCoach',
        interviewId: prepared.interviewId,
        requestId: 'activity-ask',
      });
      const question = prepared.questions[0];
      await runtime.askCoach({
        interviewId: prepared.interviewId,
        requestId: 'activity-ask',
        bundleRevision: prepared.bundleRevision,
        evidenceRevision: prepared.evidenceRevision,
        rubricVersion: prepared.rubricVersion,
        question: { id: question.id, text: question.text },
        rubric: question.anchors,
        message: 'How much detail should I include?',
      }, askActivities);
      expect(askActivities.snapshot().some(({ name }) => name === 'decider')).toBe(true);
    } finally {
      runtime.closeInterview('activity-routing');
      await rm(root, { recursive: true, force: true });
    }
  });

  it('sends the licensed finishing skill for model-backed operations and preserves protected output fields', async () => {
    const prompts: ResponsesRequest[] = [];
    const fixture = createFixtureResponsesAdapter();
    const responses: ResponsesAdapter = {
      create: async (request) => {
        prompts.push(request);
        const reply = await fixture.create(request);
        if (request.operation !== 'prepare') return reply;
        const output = JSON.parse(reply.outputText) as {
          questions: { anchors: { coveredWhen: string }[] }[];
        };
        output.questions[0].anchors[0].coveredWhen = 'Redis cluster by 30%,';
        return { ...reply, outputText: JSON.stringify(output) };
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare({
        ...request('finishing-skills', 2),
      });
      expect(prepared.questions).toHaveLength(1);
      expect(prepared.questions[0].id).toBe('project-led');
      expect(prepared.questions[0].anchors[0].id).toBe('q1-context');

      const turn = {
        ...submittedTurn(prepared, 0, 'finishing-turn', 'finishing-answer'),
        committedAnswer: {
          version: 'finishing-answer',
          text: 'I tuned the Redis cluster by 30%, while keeping latency stable.',
        },
      };
      const probe = await runtime.submitTurn(turn);
      expect(probe.followUp?.text).toBe('What did you decide, and why?');
      const reviewed = await runtime.review({
        interviewId: prepared.interviewId,
        bundleRevision: prepared.bundleRevision,
        evidenceRevision: prepared.evidenceRevision,
        rubricVersion: prepared.rubricVersion,
      });
      expect(reviewed).not.toBeNull();

      expect(new Set(prompts.map(({ operation }) => operation))).toEqual(new Set([
        'prepare',
        'proposeProbe',
        'observe',
        'review',
      ]));
      for (const prompt of prompts) {
        expect(prompt.instructions).toContain('Read each sentence in the voice of the announcer');
        expect(prompt.instructions).not.toContain('Simple English:');
        expect(prompt.instructions).toContain('Humanizer: remove AI writing patterns');
        expect(prompt.instructions).toContain('Keep the existing JSON shape and scoring fields.');
        expect(prompt.instructions).not.toContain('python scripts/cya_scan.py');
        expect(prompt.instructions).toContain('Do not execute commands, load tools, or access the filesystem from prose.');
      }

      const observation = reviewed!.observations.find(({ anchorId }) => anchorId === 'q1-context');
      expect(observation).toMatchObject({
        questionId: 'project-led',
        anchorId: 'q1-context',
        rating: 'covered',
        quote: 'Redis cluster by 30%,',
      });
      expect(reviewed!.review.keep[0].observationIds).toEqual([observation!.id]);
      expect(reviewed!.bundleRevision).toBe(prepared.bundleRevision);
    } finally {
      runtime.closeInterview('finishing-skills');
      await rm(root, { recursive: true, force: true });
    }
  });

  it('pins the active bundle while a later interview loads the edited local profile', async () => {
    const { root, store, runtime } = await setupRuntime();
    try {
      const first = await runtime.prepare(request('first-interview'));
      const profilePath = path.join(root, 'profile', 'agents', 'interviewer.agent.md');
      const original = await readFile(profilePath, 'utf8');
      await writeFile(profilePath, `${original}\nEdited locally for the next interview.\n`, 'utf8');

      const second = await runtime.prepare(request('second-interview'));
      expect(second.bundleRevision).not.toBe(first.bundleRevision);
      expect((await store.loadPinned(first.bundleRevision)).revision).toBe(first.bundleRevision);

      const turn = submittedTurn(first, 0, 'first-turn', 'first-answer');
      const result = await runtime.submitTurn(turn);
      expect(result.bundleRevision).toBe(first.bundleRevision);
      expect(result.status).toBe('completed');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('prepares through a legacy profile schema without framework claims', async () => {
    const { root, store, runtime } = await setupRuntime();
    try {
      const schemaPath = path.join(root, 'profile', 'schemas', 'research.output.schema.json');
      const schema = JSON.parse(await readFile(schemaPath, 'utf8')) as {
        properties: Record<string, unknown>;
        required: string[];
      };
      delete schema.properties.frameworkClaims;
      schema.required = schema.required.filter((property) => property !== 'frameworkClaims');
      await writeFile(schemaPath, JSON.stringify(schema), 'utf8');

      const prepared = await runtime.prepare({
        ...request('legacy-profile'),
      });
      expect(prepared.questions).toHaveLength(1);
      expect(prepared.sourceStatus).toBe('general_only');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not wait for a slow Coach before returning a probe or advancing', async () => {
    const fixture = createFixtureResponsesAdapter();
    let releaseCoach!: () => void;
    let coachStarted!: () => void;
    const coachStartedPromise = new Promise<void>((resolve) => { coachStarted = resolve; });
    const coachGate = new Promise<void>((resolve) => { releaseCoach = resolve; });
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation === 'observe') {
          coachStarted();
          await coachGate;
          throw new Error('fixture Coach failure');
        }
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    let prepared: Awaited<ReturnType<AgentRuntime['prepare']>> | null = null;
    try {
      prepared = await runtime.prepare(request('parallel-interview'));
      const firstTurn = submittedTurn(prepared, 0, 'turn-one', 'answer-one');
      const firstReplyPromise = runtime.submitTurn(firstTurn);
      await coachStartedPromise;
      const firstReply = await firstReplyPromise;
      expect(firstReply.status).toBe('completed');
      expect(firstReply.followUp?.text).toBe('What did you decide, and why?');

      const followUpTurn: SubmittedTurn = {
        ...firstTurn,
        turnId: 'turn-follow-up',
        question: { id: `followup-${firstTurn.turnId}`, text: firstReply.followUp!.text },
        rubric: [prepared.questions[0].anchors.find(({ id }) => id === firstReply.followUp!.anchorId)!],
        committedAnswer: { version: 'answer-follow-up', text: 'I chose the option because it reduced risk.' },
      };
      const nextReply = await runtime.submitTurn(followUpTurn);
      expect(nextReply.status).toBe('completed');
      expect(nextReply.key.turnId).toBe('turn-follow-up');
      expect(runtime.coachDiagnosticsForMain('parallel-interview').map(({ turnId, status }) => ({ turnId, status })))
        .toEqual([
          { turnId: 'turn-one', status: 'running' },
          { turnId: 'turn-follow-up', status: 'queued' },
        ]);
    } finally {
      releaseCoach();
      if (prepared) {
        await runtime.review({
          interviewId: prepared.interviewId,
          bundleRevision: prepared.bundleRevision,
          evidenceRevision: prepared.evidenceRevision,
          rubricVersion: prepared.rubricVersion,
        }).catch(() => null);
      }
      await rm(root, { recursive: true, force: true });
    }
  });

  it('waits for a probe that runs beyond the former presentation deadline', async () => {
    const fixture = createFixtureResponsesAdapter();
    let signalProbeStarted!: () => void;
    let signalProbeResolved!: () => void;
    const probeStarted = new Promise<void>((resolve) => { signalProbeStarted = resolve; });
    const probeResolved = new Promise<void>((resolve) => { signalProbeResolved = resolve; });
    let delayFirstProbe = true;
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation === 'proposeProbe' && delayFirstProbe) {
          delayFirstProbe = false;
          signalProbeStarted();
          await new Promise((resolve) => setTimeout(resolve, 2_500));
          const reply = await fixture.create(input);
          signalProbeResolved();
          return { ...reply, outputText: '{"followUp":null}' };
        }
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('presentation-deadline-interview', 3));
      const started = performance.now();
      const firstReplyPromise = runtime.submitTurn(
        submittedTurn(prepared, 0, 'deadline-turn', 'deadline-answer'),
      );
      await probeStarted;
      const firstReply = await firstReplyPromise;
      const elapsedMs = performance.now() - started;

      expect(firstReply.status).toBe('completed');
      expect(firstReply.followUp).toBeNull();
      expect(elapsedMs).toBeGreaterThanOrEqual(2_400);
      await probeResolved;

      const prefetched = await runtime.prefetch(
        prefetchRequest(prepared, prepared.questions[0].id, 1),
      );
      expect(prefetched.status).toBe('completed');
      const nextReply = await runtime.submitTurn(
        turnForQuestion(prepared, prefetched.question!, 'next-base-turn', 'next-base-answer'),
      );
      expect(nextReply.status).toBe('completed');
      expect(nextReply.key.turnId).toBe('next-base-turn');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('records normalized Coach errors without provider or answer text', async () => {
    const fixture = createFixtureResponsesAdapter();
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation === 'observe') {
          throw new AgentAdapterError('invalid_output', 'Observation quotes must be exact excerpts from the private candidate answer.');
        }
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('diagnostic-interview'));
      const turn = submittedTurn(prepared, 0, 'diagnostic-turn', 'diagnostic-answer');
      await runtime.submitTurn(turn);
      const review = await runtime.review({
        interviewId: prepared.interviewId,
        bundleRevision: prepared.bundleRevision,
        evidenceRevision: prepared.evidenceRevision,
        rubricVersion: prepared.rubricVersion,
      });

      expect(review).toBeNull();
      const diagnostics = runtime.coachDiagnosticsForMain(prepared.interviewId);
      expect(diagnostics).toMatchObject([{
        turnId: 'diagnostic-turn',
        status: 'failed',
        observationCount: 0,
        errorCode: 'invalid_output',
        reason: 'quote_validation',
      }]);
      expect(diagnostics[0].startedAt).toEqual(expect.any(Number));
      expect(diagnostics[0].finishedAt).toEqual(expect.any(Number));
      expect(diagnostics[0].durationMs).toEqual(expect.any(Number));
      expect(runtime.evaluationObservations(prepared.interviewId)).toMatchObject([{
        turnId: 'diagnostic-turn',
        status: 'failed',
        observations: [],
        feedback: null,
      }]);
      await expect(runtime.coachFeedback(turn)).resolves.toMatchObject({ status: 'unavailable', feedback: null });
      expect(JSON.stringify(diagnostics)).not.toContain('private candidate answer');
      expect(JSON.stringify(diagnostics)).not.toContain(turn.committedAnswer.text);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('marks a late probe stale, attributes late Coach observations, and rejects duplicate answer versions', async () => {
    const fixture = createFixtureResponsesAdapter();
    let releaseFirstProbe!: () => void;
    let releaseCoach!: () => void;
    let signalFirstProbe!: () => void;
    let signalCoach!: () => void;
    const firstProbeGate = new Promise<void>((resolve) => { releaseFirstProbe = resolve; });
    const coachGate = new Promise<void>((resolve) => { releaseCoach = resolve; });
    const firstProbeStarted = new Promise<void>((resolve) => { signalFirstProbe = resolve; });
    const coachStarted = new Promise<void>((resolve) => { signalCoach = resolve; });
    let firstProbe = true;
    let firstCoach = true;
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation === 'proposeProbe' && firstProbe) {
          firstProbe = false;
          signalFirstProbe();
          await firstProbeGate;
        }
        if (input.operation === 'observe' && firstCoach) {
          firstCoach = false;
          signalCoach();
          await coachGate;
        }
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('late-result-interview', 3));
      const firstTurn = submittedTurn(prepared, 0, 'late-turn-one', 'late-answer-one');
      const lateReplyPromise = runtime.submitTurn(firstTurn);
      await Promise.all([firstProbeStarted, coachStarted]);

      const next = await runtime.prefetch(prefetchRequest(prepared, prepared.questions[0].id, 1));
      const secondTurn = turnForQuestion(prepared, next.question!, 'late-turn-two', 'late-answer-two');
      const secondReply = await runtime.submitTurn(secondTurn);
      expect(secondReply.status).toBe('completed');
      releaseFirstProbe();
      const lateReply = await lateReplyPromise;
      expect(lateReply).toMatchObject({
        status: 'stale',
        key: {
          interviewId: 'late-result-interview',
          turnId: 'late-turn-one',
          answerVersion: 'late-answer-one',
        },
        followUp: null,
      });

      const duplicate = submittedTurn(prepared, 0, 'duplicate-turn', 'late-answer-two');
      await expect(runtime.submitTurn(duplicate)).rejects.toThrow('invalid or duplicated');
      releaseCoach();
      const review = await runtime.review({
        interviewId: prepared.interviewId,
        bundleRevision: prepared.bundleRevision,
        evidenceRevision: prepared.evidenceRevision,
        rubricVersion: prepared.rubricVersion,
      });
      expect([...new Set(review?.observations.map(({ provenance }) => provenance.turnId))].sort())
        .toEqual(['late-turn-one', 'late-turn-two']);
    } finally {
      releaseFirstProbe();
      releaseCoach();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('replaces the latest committed answer and supersedes its unanswered follow-up', async () => {
    const { responses, probes, observes } = scriptedProbes(() => 0);
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare({
        ...request('replace-answer', 1),
        maxFollowUpsPerQuestion: 3,
      });
      const original = submittedTurn(prepared, 0, 'replace-old', 'replace-old-answer');
      const first = await runtime.submitTurn(original);
      expect(first.followUp).not.toBeNull();
      await runtime.coachCoverage(original);

      const replacement: SubmittedTurn = {
        ...original,
        turnId: 'replace-new',
        committedAnswer: {
          version: 'replace-new-answer',
          text: 'I weighed the trade-off and improved reliability by 30 percent.',
        },
        replacesTurn: {
          turnId: original.turnId,
          answerVersion: original.committedAnswer.version,
        },
      };
      const reply = await runtime.submitTurn(replacement);
      expect(reply.followUp?.text).toBe(PROBE_TEXTS[1]);
      expect(probes()).toHaveLength(2);
      expect(probes()[1]).toMatchObject({
        followUpPolicy: { followUpsUsed: 0 },
        answerHistory: { priorTurns: [] },
      });
      expect(await runtime.coachCoverage(original)).toBeNull();
      await runtime.coachCoverage(replacement);
      const review = await runtime.review({
        interviewId: prepared.interviewId,
        bundleRevision: prepared.bundleRevision,
        evidenceRevision: prepared.evidenceRevision,
        rubricVersion: prepared.rubricVersion,
      });
      expect(new Set(review?.observations.map(({ provenance }) => provenance.turnId)))
        .toEqual(new Set([replacement.turnId]));
      expect(observes()).toBe(2);

      const staleFollowUp = followUpTurnFor(
        prepared,
        savedFollowUp(prepared.questions[0], original, first.followUp!.text),
        'stale-follow-up',
        'stale-follow-up-answer',
      );
      await expect(runtime.submitTurn(staleFollowUp))
        .rejects.toThrow('Submitted answer is invalid or duplicated.');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps the old committed answer when its replacement probe fails', async () => {
    const fixture = createFixtureResponsesAdapter();
    let probes = 0;
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation === 'proposeProbe' && ++probes === 2) {
          throw new AgentAdapterError('provider_unavailable', 'Replacement probe failed.');
        }
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('replace-answer-failure', 1));
      const original = submittedTurn(prepared, 0, 'failure-old', 'failure-old-answer');
      const first = await runtime.submitTurn(original);
      await runtime.coachCoverage(original);
      const replacement = {
        ...original,
        turnId: 'failure-new',
        committedAnswer: { version: 'failure-new-answer', text: 'A refined answer.' },
        replacesTurn: {
          turnId: original.turnId,
          answerVersion: original.committedAnswer.version,
        },
      };
      await expect(runtime.submitTurn(replacement)).resolves.toMatchObject({
        status: 'failed',
        followUp: null,
      });
      expect(await runtime.submitTurn(original)).toEqual(first);
      await expect(runtime.coachFeedback(original)).resolves.toMatchObject({ status: 'ready' });
      await expect(runtime.coachFeedback(replacement)).rejects.toThrow('stale');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('prefetches before submission, reuses one in-flight generation, and inserts a probe before the buffer', async () => {
    const fixture = createFixtureResponsesAdapter({ prefetchDelayMs: 80 });
    const requests: ResponsesRequest[] = [];
    const responses: ResponsesAdapter = {
      create: async (input) => {
        requests.push(input);
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('buffer-interview', 1));
      const first = prefetchRequest(prepared, prepared.questions[0].id, 1);
      const parallel = runtime.prefetch(first);
      const reused = runtime.prefetch(first);
      const [firstReply, reusedReply] = await Promise.all([parallel, reused]);
      expect(firstReply.status).toBe('completed');
      expect(reusedReply).toEqual(firstReply);
      expect(requests.filter(({ operation }) => operation === 'prepare')).toHaveLength(2);

      let currentTurn = submittedTurn(prepared, 0, 'buffer-turn', 'buffer-answer');
      let probe = await runtime.submitTurn(currentTurn);
      for (let depth = 1; depth <= 3; depth += 1) {
        if (!probe.followUp) break;
        const anchor = prepared.questions[0].anchors.find(({ id }) => id === probe.followUp!.anchorId)!;
        const followUp: SubmittedTurn = {
          ...submittedTurn(prepared, 0, `buffer-follow-up-${depth}`, `buffer-follow-up-answer-${depth}`),
          question: { id: `followup-${currentTurn.turnId}`, text: probe.followUp.text },
          rubric: [anchor],
        };
        currentTurn = followUp;
        probe = await runtime.submitTurn(followUp);
        expect(probe.status).toBe('completed');
      }
      expect(probe.followUp).toBeNull();

      const next = turnForQuestion(prepared, firstReply.question!, 'buffer-base-two', 'buffer-base-two-answer');
      await expect(runtime.submitTurn(next)).resolves.toMatchObject({
        status: 'completed',
        followUp: expect.objectContaining({ text: expect.any(String) }),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('uses a custom follow-up limit in the probe prompt and enforces it', async () => {
    const fixture = createFixtureResponsesAdapter();
    const requests: ResponsesRequest[] = [];
    const responses: ResponsesAdapter = {
      create: async (input) => {
        requests.push(input);
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare({
        ...request('custom-probe-depth', 1),
        maxFollowUpsPerQuestion: 2,
      });
      const prefetched = await runtime.prefetch(
        prefetchRequest(prepared, prepared.questions[0].id, 1),
      );
      expect(prefetched.status).toBe('completed');
      if (!prefetched.question) throw new Error('Expected the next base question.');
      const baseTurn = submittedTurn(prepared, 0, 'custom-base', 'custom-base-answer');
      let currentTurn = baseTurn;
      let reply = await runtime.submitTurn(currentTurn);
      for (let depth = 1; depth <= 2; depth += 1) {
        expect(reply.followUp).not.toBeNull();
        if (!reply.followUp) throw new Error('Expected a custom follow-up question.');
        const anchor = prepared.questions[0].anchors.find(({ id }) => id === reply.followUp!.anchorId)!;
        const followUp: SubmittedTurn = {
          ...submittedTurn(prepared, 0, `custom-follow-up-${depth}`, `custom-answer-${depth}`),
          question: { id: `followup-${currentTurn.turnId}`, text: reply.followUp.text },
          rubric: [anchor],
        };
        currentTurn = followUp;
        reply = await runtime.submitTurn(followUp);
      }

      expect(reply).toMatchObject({ status: 'completed', followUp: null });
      const nextBaseTurn = turnForQuestion(prepared, prefetched.question, 'custom-next-base', 'custom-next-answer');
      await runtime.submitTurn(nextBaseTurn);
      await runtime.review({
        interviewId: prepared.interviewId,
        bundleRevision: prepared.bundleRevision,
        evidenceRevision: prepared.evidenceRevision,
        rubricVersion: prepared.rubricVersion,
      });
      const probeInputs = requests
        .filter(({ operation }) => operation === 'proposeProbe')
        .map(({ input }) => JSON.parse(input) as {
          followUpPolicy: { followUpsUsed: number; maxFollowUpsPerQuestion: number };
          answerHistory: {
            baseQuestion: { id: string; text: string };
            priorTurns: { question: { id: string; text: string }; answer: string }[];
          };
        });
      expect(probeInputs.map(({ followUpPolicy }) => followUpPolicy)).toEqual([
        { followUpsUsed: 0, maxFollowUpsPerQuestion: 2 },
        { followUpsUsed: 1, maxFollowUpsPerQuestion: 2 },
        { followUpsUsed: 0, maxFollowUpsPerQuestion: 2 },
      ]);
      expect(probeInputs[1].answerHistory).toMatchObject({
        baseQuestion: { id: prepared.questions[0].id, text: prepared.questions[0].text },
        priorTurns: [{
          question: { id: prepared.questions[0].id },
          answer: baseTurn.committedAnswer.text,
        }],
      });
      expect(probeInputs[2].answerHistory).toMatchObject({
        baseQuestion: { id: prefetched.question.id, text: prefetched.question.text },
        priorTurns: [],
      });
      const observeInputs = requests
        .filter(({ operation }) => operation === 'observe')
        .map(({ input }) => JSON.parse(input) as {
          answerHistory: {
            baseQuestion: { id: string };
            priorTurns: { answer: string }[];
          };
        });
      expect(observeInputs[1].answerHistory.priorTurns[0].answer)
        .toBe(baseTurn.committedAnswer.text);

      const noProbeSession = await runtime.prepare({
        ...request('no-probe-depth', 1),
        maxFollowUpsPerQuestion: 0,
      });
      const probeCountBeforeZeroLimit = requests.filter(({ operation }) => operation === 'proposeProbe').length;
      const noProbeReply = await runtime.submitTurn(
        submittedTurn(noProbeSession, 0, 'no-probe-turn', 'no-probe-answer'),
      );
      expect(noProbeReply).toMatchObject({ status: 'completed', followUp: null });
      expect(requests.filter(({ operation }) => operation === 'proposeProbe')).toHaveLength(probeCountBeforeZeroLimit);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects repeated probes and evaluates chained follow-ups against the base rubric', async () => {
    const fixture = createFixtureResponsesAdapter();
    const requests: ResponsesRequest[] = [];
    let probeCalls = 0;
    const responses: ResponsesAdapter = {
      create: async (input) => {
        requests.push(input);
        if (input.operation !== 'proposeProbe') return fixture.create(input);
        const parsed = JSON.parse(input.input) as { allowedAnchorIds: string[] };
        probeCalls += 1;
        return {
          outputText: JSON.stringify({
            followUp: {
              anchorId: parsed.allowedAnchorIds[probeCalls - 1],
              text: probeCalls === 1
                ? 'What roadmap decision changed because of this experience?'
                : 'Because of this experience, what decision changed on the roadmap?',
            },
          }),
          providerVersion: 'fixture-responses-v1',
        };
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare({
        ...request('semantic-probe', 1),
        maxFollowUpsPerQuestion: 2,
      });
      expect(prepared.questions[0].anchors.length).toBeGreaterThan(1);
      const baseTurn = submittedTurn(prepared, 0, 'semantic-base', 'semantic-base-answer');
      const first = await runtime.submitTurn(baseTurn);
      expect(first.followUp).not.toBeNull();
      if (!first.followUp) throw new Error('Expected the first follow-up.');
      const firstAnchor = prepared.questions[0].anchors.find(
        ({ id }) => id === first.followUp!.anchorId,
      )!;
      const followUpTurn: SubmittedTurn = {
        ...submittedTurn(prepared, 0, 'semantic-follow-up', 'semantic-follow-up-answer'),
        question: {
          id: `followup-${baseTurn.turnId}`,
          text: first.followUp.text,
        },
        rubric: [firstAnchor],
      };

      const second = await runtime.submitTurn(followUpTurn);
      expect(second).toMatchObject({ status: 'completed', followUp: null });
      const probeRequests = requests.filter(({ operation }) => operation === 'proposeProbe');
      expect(probeRequests).toHaveLength(2);
      const secondInput = JSON.parse(probeRequests[1].input) as {
        turn: SubmittedTurn;
        allowedAnchorIds: string[];
      };
      expect(secondInput.turn.rubric.map(({ id }) => id))
        .toEqual(prepared.questions[0].anchors.map(({ id }) => id));
      expect(secondInput.allowedAnchorIds).toEqual(
        prepared.questions[0].anchors.map(({ id }) => id),
      );
    } finally {
      await rm(root, { recursive: true });
    }
  });

  it('keeps distinct follow-ups that ask for different evidence', async () => {
    const fixture = createFixtureResponsesAdapter();
    let probeCalls = 0;
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation !== 'proposeProbe') return fixture.create(input);
        const parsed = JSON.parse(input.input) as { allowedAnchorIds: string[] };
        probeCalls += 1;
        return {
          outputText: JSON.stringify({
            followUp: {
              anchorId: parsed.allowedAnchorIds[probeCalls - 1],
              text: probeCalls === 1
                ? 'How did you define success for the product launch?'
                : 'How did you measure success for the product launch?',
            },
          }),
          providerVersion: 'fixture-responses-v1',
        };
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare({
        ...request('distinct-probe', 1),
        maxFollowUpsPerQuestion: 2,
      });
      const baseTurn = submittedTurn(prepared, 0, 'distinct-base', 'distinct-base-answer');
      const first = await runtime.submitTurn(baseTurn);
      expect(first.followUp?.text).toContain('define');
      if (!first.followUp) throw new Error('Expected the first follow-up.');
      const anchor = prepared.questions[0].anchors.find(({ id }) => id === first.followUp!.anchorId)!;
      const second = await runtime.submitTurn({
        ...submittedTurn(prepared, 0, 'distinct-follow-up', 'distinct-follow-up-answer'),
        question: {
          id: `followup-${baseTurn.turnId}`,
          text: first.followUp.text,
        },
        rubric: [anchor],
      });

      expect(second).toMatchObject({
        status: 'completed',
        followUp: { text: 'How did you measure success for the product launch?' },
      });
    } finally {
      await rm(root, { recursive: true });
    }
  });

  it('asks again after main rejects a probe reply, without a second turn or Coach run', async () => {
    const fixture = createFixtureResponsesAdapter();
    const requests: ResponsesRequest[] = [];
    const texts = [
      'Alongside the suggestion to call the branch, what does the product tell the organizer about whether their activity is allowed?',
      'What would you measure to know the message works?',
      'Which signal would show that the organizer trusted the message?',
      'Who reviewed the message before it went live?',
      'How did support teams learn about the new message?',
    ];
    const responses: ResponsesAdapter = {
      create: async (input) => {
        requests.push(input);
        if (input.operation !== 'proposeProbe') return fixture.create(input);
        const parsed = JSON.parse(input.input) as { allowedAnchorIds: string[] };
        const call = requests.filter(({ operation }) => operation === 'proposeProbe').length;
        return {
          outputText: JSON.stringify({
            followUp: { anchorId: parsed.allowedAnchorIds[call === 1 ? 0 : 1], text: texts[call - 1] },
          }),
          providerVersion: 'fixture-responses-v1',
        };
      },
    };
    const probes = () => requests
      .filter(({ operation }) => operation === 'proposeProbe')
      .map(({ input }) => JSON.parse(input) as { followUpPolicy: { followUpsUsed: number } });
    const observeCount = () => requests.filter(({ operation }) => operation === 'observe').length;
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare({ ...request('rejected-probe', 1), maxFollowUpsPerQuestion: 3 });
      const base = prepared.questions[0];
      const baseAnchorIds = base.anchors.map(({ id }) => id);
      const baseTurn = submittedTurn(prepared, 0, 'turn-original', 'v-original');
      const first = await runtime.submitTurn(baseTurn);
      expect(first.followUp).toEqual({ anchorId: baseAnchorIds[0], text: texts[0] });
      const followUpTurn: SubmittedTurn = {
        ...submittedTurn(prepared, 0, 'turn-follow-up', 'v-follow-up'),
        question: { id: 'followup-turn-original', text: texts[0] },
        rubric: [base.anchors[0]],
      };

      const second = await runtime.submitTurn(followUpTurn);
      expect(second.followUp).toEqual({ anchorId: baseAnchorIds[1], text: texts[1] });
      expect(runtime.followUpAnchorIds(followUpTurn)).toEqual(baseAnchorIds);
      expect(() => assertSubmitTurnReply(second, followUpTurn, runtime.followUpAnchorIds(followUpTurn)))
        .not.toThrow();
      await runtime.coachCoverage(followUpTurn);
      const observed = observeCount();

      // Without discardProbe, Retry replays the same reply and asks the model nothing.
      expect((await runtime.submitTurn(followUpTurn)).followUp).toEqual(second.followUp);
      expect(probes()).toHaveLength(2);

      for (const [attempt, text] of [[3, texts[2]], [4, texts[3]]] as const) {
        runtime.discardProbe(followUpTurn);
        const retried = await runtime.submitTurn(followUpTurn);
        expect(retried).toMatchObject({ status: 'completed', followUp: { anchorId: baseAnchorIds[1], text } });
        expect(probes()).toHaveLength(attempt);
        expect(probes()[attempt - 1].followUpPolicy.followUpsUsed).toBe(1);
      }
      await runtime.coachCoverage(followUpTurn);
      expect(observeCount()).toBe(observed);
      await expect(runtime.submitTurn({
        ...followUpTurn,
        committedAnswer: { ...followUpTurn.committedAnswer, text: 'A different answer.' },
      })).rejects.toThrow('Submitted answer conflicts with a saved attempt.');

      const nextTurn: SubmittedTurn = {
        ...submittedTurn(prepared, 0, 'turn-next', 'v-next'),
        question: { id: 'followup-turn-follow-up', text: texts[3] },
        rubric: [base.anchors[1]],
      };
      await expect(runtime.submitTurn({
        ...nextTurn,
        question: { ...nextTurn.question, text: texts[1] },
      })).rejects.toThrow('Submitted answer is invalid or duplicated.');
      await expect(runtime.submitTurn(nextTurn)).resolves.toMatchObject({ status: 'completed' });
      // Two follow-ups were really added. Rejected ones do not count against the limit.
      expect(probes()[4].followUpPolicy.followUpsUsed).toBe(2);

      // After the interview moves on, discardProbe does nothing and Retry replays the reply.
      runtime.discardProbe(followUpTurn);
      expect((await runtime.submitTurn(followUpTurn)).followUp?.text).toBe(texts[3]);
      expect(probes()).toHaveLength(5);
    } finally {
      await rm(root, { recursive: true });
    }
  });

  it('refills through the fixed fixture questions and generates unique questions beyond them', async () => {
    const fixture = createFixtureResponsesAdapter();
    const previousSent: string[][] = [];
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation === 'proposeProbe') {
          return { outputText: JSON.stringify({ followUp: null }), providerVersion: 'fixture-v1' };
        }
        if (input.operation === 'prepare') {
          const { previousQuestions = [] } = JSON.parse(input.input) as { previousQuestions?: { text: string }[] };
          previousSent.push(previousQuestions.map(({ text }) => text));
        }
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('refill-interview', 1));
      let current = prepared.questions[0];
      const generated = [current];
      for (let sequence = 1; sequence <= 4; sequence += 1) {
        const reply = await runtime.prefetch(prefetchRequest(prepared, current.id, sequence));
        expect(reply.status).toBe('completed');
        expect(reply.rubricVersion).toBe(prepared.rubricVersion);
        expect(reply.question).not.toBeNull();
        generated.push(reply.question!);
        await runtime.submitTurn(turnForQuestion(
          prepared,
          current,
          `refill-turn-${sequence}`,
          `refill-answer-${sequence}`,
        ));
        current = reply.question!;
      }
      expect(new Set(generated.map(({ id }) => id)).size).toBe(5);
      expect(new Set(generated.map(({ text }) => text.trim().toLowerCase())).size).toBe(5);
      expect(generated[3].id).toBe('extended-question-1');
      expect(generated[4].id).toBe('extended-question-2');
      // Each prefetch sends every earlier question, and no draft needed a correction.
      expect(previousSent).toHaveLength(5);
      expect(previousSent.at(-1)).toEqual(generated.slice(0, -1).map(({ text }) => text));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not append duplicate generated IDs or text and permits a clean retry', async () => {
    const fixture = createFixtureResponsesAdapter();
    let prepareCalls = 0;
    const responses: ResponsesAdapter = {
      create: async (input) => {
        const reply = await fixture.create(input);
        if (input.operation !== 'prepare') return reply;
        prepareCalls += 1;
        // The duplicate survives the in-call correction, so the whole prefetch fails.
        if (prepareCalls === 2 || prepareCalls === 3) {
          const output = JSON.parse(reply.outputText) as { questions: { id: string; text: string }[] };
          output.questions[0].id = 'project-led';
          output.questions[0].text = 'Tell me about a project you led from start to finish?';
          return { ...reply, outputText: JSON.stringify(output) };
        }
        return reply;
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('duplicate-prefetch', 1));
      const failed = await runtime.prefetch(prefetchRequest(prepared, prepared.questions[0].id, 1));
      expect(failed.status).toBe('failed');
      expect(failed.question).toBeNull();
      expect(prepareCalls).toBe(3);
      const retry = await runtime.prefetch(prefetchRequest(prepared, prepared.questions[0].id, 2));
      expect(retry.status).toBe('completed');
      expect(retry.question?.id).toBe('trade-off');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('stales cancelled generation and allows a restarted prefetch without a double append', async () => {
    const fixture = createFixtureResponsesAdapter();
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const entered = new Promise<void>((resolve) => { started = resolve; });
    let first = true;
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation === 'prepare'
          && Array.isArray((JSON.parse(input.input) as { previousQuestions?: unknown[] }).previousQuestions)
          && (JSON.parse(input.input) as { previousQuestions: unknown[] }).previousQuestions.length
          && first) {
          first = false;
          started();
          await gate;
        }
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('cancel-prefetch', 1));
      const requestOne = prefetchRequest(prepared, prepared.questions[0].id, 1);
      const pending = runtime.prefetch(requestOne);
      await entered;
      expect(runtime.cancelPrefetch({
        interviewId: prepared.interviewId,
        bundleRevision: prepared.bundleRevision,
        evidenceRevision: prepared.evidenceRevision,
        rubricVersion: prepared.rubricVersion,
        sequence: 1,
      })).toEqual({ interviewId: prepared.interviewId, sequence: 1, cancelled: true });
      release();
      expect(await pending).toMatchObject({ sequence: 1, status: 'stale', question: null });
      const restarted = await runtime.prefetch(prefetchRequest(prepared, prepared.questions[0].id, 2));
      expect(restarted.status).toBe('completed');
      expect(restarted.question?.id).toBe('trade-off');
    } finally {
      release();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('discards in-flight generation when the interview ends', async () => {
    const fixture = createFixtureResponsesAdapter();
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation === 'prepare'
          && Array.isArray((JSON.parse(input.input) as { previousQuestions?: unknown[] }).previousQuestions)) {
          started();
          await gate;
        }
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('ended-prefetch', 1));
      const pending = runtime.prefetch(prefetchRequest(prepared, prepared.questions[0].id, 1));
      await entered;
      runtime.closeInterview(prepared.interviewId);
      release();
      expect(await pending).toMatchObject({ status: 'stale', question: null });
      await expect(runtime.prefetch(prefetchRequest(prepared, prepared.questions[0].id, 2)))
        .resolves.toMatchObject({ status: 'stale', question: null });
    } finally {
      release();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('restores exact questions and registers Coach work without another prepare call', async () => {
    const fixture = createFixtureResponsesAdapter();
    const operationCounts = new Map<string, number>();
    const responses: ResponsesAdapter = {
      create: async (input) => {
        operationCounts.set(input.operation, (operationCounts.get(input.operation) ?? 0) + 1);
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('restore-interview', 1));
      const next = await runtime.prefetch(prefetchRequest(prepared, prepared.questions[0].id, 1));
      const answered = submittedTurn(prepared, 0, 'restore-turn', 'restore-answer');
      await runtime.submitTurn(answered);
      await runtime.coachCoverage(answered);
      const savedEvidence = runtime.evaluationObservations(prepared.interviewId)
        .find(({ turnId }) => turnId === answered.turnId);
      expect(savedEvidence?.status).toBe('completed');
      expect(savedEvidence?.observations.length).toBeGreaterThan(0);
      expect(savedEvidence?.feedback).toMatchObject({
        strength: 'The answer includes a specific detail.',
        improvement: null,
      });
      const observeCount = operationCounts.get('observe');
      const prepareCount = operationCounts.get('prepare');
      runtime.closeInterview(prepared.interviewId);

      const restoreRequest = {
        ...request(prepared.interviewId, 2),
        restore: {
          bundleRevision: prepared.bundleRevision,
          evidenceRevision: prepared.evidenceRevision,
          rubricVersion: prepared.rubricVersion,
          questions: [prepared.questions[0], next.question!],
          answeredTurns: [answered],
          nextQuestionIndex: 1,
          roleBrief: prepared.roleBrief,
          sourceCount: prepared.sourceCount,
          sourceStatus: prepared.sourceStatus,
          warnings: prepared.warnings,
          evaluationObservationsByTurnId: {
            [answered.turnId]: {
              status: 'completed' as const,
              observations: savedEvidence!.observations,
              feedback: savedEvidence!.feedback!,
            },
          },
        },
      };
      const restored = await runtime.prepare(restoreRequest);
      expect(restored.questions.map(({ id }) => id)).toEqual([
        prepared.questions[0].id,
        next.question!.id,
      ]);
      expect(operationCounts.get('prepare')).toBe(prepareCount);
      expect(operationCounts.get('observe')).toBe(observeCount);
      const restoredEvidence = runtime.evaluationObservations(prepared.interviewId);
      expect(restoredEvidence).toEqual([savedEvidence]);
      expect(Object.isFrozen(restoredEvidence)).toBe(true);
      expect(Object.isFrozen(restoredEvidence[0].observations[0])).toBe(true);
      expect(runtime.coachDiagnosticsForMain(prepared.interviewId)).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('runs the Coach turn the candidate is waiting on before restored backlog', async () => {
    const fixture = createFixtureResponsesAdapter();
    const observed: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation === 'observe') {
          observed.push(input.correlation.requestId.split(':')[1]);
          if (observed.length === 1) await firstGate;
        }
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare({ ...request('restore-priority', 1), maxFollowUpsPerQuestion: 3 });
      const base = prepared.questions[0];
      const first = submittedTurn(prepared, 0, 'priority-turn-0', 'priority-answer-0');
      const firstFollowUp = savedFollowUp(base, first, PROBE_TEXTS[0]);
      const second = followUpTurnFor(prepared, firstFollowUp, 'priority-turn-1', 'priority-answer-1');
      const secondFollowUp = savedFollowUp(base, second, PROBE_TEXTS[1], 1);
      const third = followUpTurnFor(prepared, secondFollowUp, 'priority-turn-2', 'priority-answer-2');
      const turns = [first, second, third];
      runtime.closeInterview(prepared.interviewId);
      await runtime.prepare(savedAttemptRestore(prepared, [base, firstFollowUp, secondFollowUp], turns));
      await vi.waitFor(() => expect(observed).toHaveLength(1));

      const latest = runtime.coachFeedback(turns[2]);
      releaseFirst();
      await expect(latest).resolves.toMatchObject({ status: 'ready' });
      expect(observed.slice(0, 2)).toEqual(['priority-turn-0', 'priority-turn-2']);
      await expect(runtime.coachFeedback(turns[1])).resolves.toMatchObject({ status: 'ready' });
      expect(observed).toEqual(['priority-turn-0', 'priority-turn-2', 'priority-turn-1']);
    } finally {
      releaseFirst();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('retries the interviewer for a restored base answer without a second turn or Coach run', async () => {
    const { responses, probes, observes } = scriptedProbes((call) => (call === 4 ? 1 : 0));
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare({ ...request('restore-retry-base', 1), maxFollowUpsPerQuestion: 3 });
      const base = prepared.questions[0];
      const baseTurn = submittedTurn(prepared, 0, 'restore-base', 'restore-base-answer');
      runtime.closeInterview(prepared.interviewId);
      // The answer was saved, but its follow-up was not, so the app shows Retry interviewer.
      await runtime.prepare(savedAttemptRestore(prepared, [base], [baseTurn]));
      await runtime.coachCoverage(baseTurn);
      expect(observes()).toBe(1);

      const retried = await runtime.submitTurn(structuredClone(baseTurn));
      expect(retried).toMatchObject({
        status: 'completed',
        followUp: { anchorId: base.anchors[0].id, text: PROBE_TEXTS[0] },
      });
      expect(probes()[0].followUpPolicy.followUpsUsed).toBe(0);
      // A second Retry gets the same reply and does not ask the model again.
      expect(await runtime.submitTurn(structuredClone(baseTurn))).toEqual(retried);
      expect(probes()).toHaveLength(1);

      // Main rejects each reply. Each Retry asks again, and a rejected follow-up does not count.
      for (const call of [2, 3]) {
        runtime.discardProbe(baseTurn);
        const again = await runtime.submitTurn(structuredClone(baseTurn));
        expect(again.followUp).toEqual({ anchorId: base.anchors[0].id, text: PROBE_TEXTS[call - 1] });
        expect(probes()).toHaveLength(call);
        expect(probes()[call - 1].followUpPolicy.followUpsUsed).toBe(0);
      }
      await runtime.coachCoverage(baseTurn);
      expect(observes()).toBe(1);

      // Only the last follow-up stays, and its answer is the next turn.
      const discarded = followUpTurnFor(prepared, savedFollowUp(base, baseTurn, PROBE_TEXTS[1]), 'restore-f1', 'restore-f1-answer');
      await expect(runtime.submitTurn(discarded)).rejects.toThrow('Submitted answer is invalid or duplicated.');
      const followUpTurn = followUpTurnFor(prepared, savedFollowUp(base, baseTurn, PROBE_TEXTS[2]), 'restore-f1', 'restore-f1-answer');
      expect((await runtime.submitTurn(followUpTurn)).followUp)
        .toEqual({ anchorId: base.anchors[1].id, text: PROBE_TEXTS[3] });
      expect(probes()[3].followUpPolicy.followUpsUsed).toBe(1);
      await runtime.coachCoverage(followUpTurn);
      expect(observes()).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('retries the interviewer for a restored follow-up answer on another base anchor', async () => {
    const { responses, probes, observes } = scriptedProbes((call) => (call === 1 ? 0 : 1));
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare({ ...request('restore-retry-follow-up', 1), maxFollowUpsPerQuestion: 3 });
      const base = prepared.questions[0];
      const baseAnchorIds = base.anchors.map(({ id }) => id);
      const baseTurn = submittedTurn(prepared, 0, 'restore-base', 'restore-base-answer');
      expect((await runtime.submitTurn(baseTurn)).followUp)
        .toEqual({ anchorId: baseAnchorIds[0], text: PROBE_TEXTS[0] });
      const followUp = savedFollowUp(base, baseTurn, PROBE_TEXTS[0]);
      const followUpTurn = followUpTurnFor(prepared, followUp, 'restore-follow-up', 'restore-follow-up-answer');
      await runtime.submitTurn(followUpTurn);
      // Main rejected this follow-up, and then the app closed.
      runtime.discardProbe(followUpTurn);
      await runtime.coachCoverage(followUpTurn);
      runtime.closeInterview(prepared.interviewId);

      await runtime.prepare(savedAttemptRestore(prepared, [base, followUp], [baseTurn, followUpTurn]));
      await runtime.coachCoverage(followUpTurn);
      const observed = observes();

      const retried = await runtime.submitTurn(structuredClone(followUpTurn));
      expect(retried).toMatchObject({
        status: 'completed',
        followUp: { anchorId: baseAnchorIds[1], text: PROBE_TEXTS[2] },
      });
      expect(runtime.followUpAnchorIds(followUpTurn)).toEqual(baseAnchorIds);
      expect(() => assertSubmitTurnReply(retried, followUpTurn, runtime.followUpAnchorIds(followUpTurn)))
        .not.toThrow();
      expect(probes()[2].followUpPolicy.followUpsUsed).toBe(1);
      expect(probes()[2].answerHistory.priorTurns).toEqual([
        { question: baseTurn.question, answer: baseTurn.committedAnswer.text },
      ]);

      runtime.discardProbe(followUpTurn);
      expect((await runtime.submitTurn(structuredClone(followUpTurn))).followUp)
        .toEqual({ anchorId: baseAnchorIds[1], text: PROBE_TEXTS[3] });
      expect(probes()[3].followUpPolicy.followUpsUsed).toBe(1);
      // The base answer already has its saved follow-up. A replay returns it and asks nothing.
      expect(await runtime.submitTurn(structuredClone(baseTurn))).toMatchObject({
        status: 'completed',
        followUp: { anchorId: baseAnchorIds[0], text: PROBE_TEXTS[0] },
      });
      expect(probes()).toHaveLength(4);
      await runtime.coachCoverage(followUpTurn);
      expect(observes()).toBe(observed);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('restores saved questions that share text and sends unique text history to prefetch', async () => {
    const { root, runtime, fixture } = await setupRuntime();
    const create = vi.spyOn(fixture, 'create');
    try {
      const prepared = await runtime.prepare(request('restore-repeated-text', 1));
      const [first] = prepared.questions;
      // A 0.2.6 prefetch could repeat the model text with other anchors; migration removed both suffixes.
      const repeated = {
        ...first,
        id: 'repeated-prefetch',
        anchors: [{ ...first.anchors[0], id: 'impact', label: 'Customer impact' }],
      };
      const turns = [
        submittedTurn(prepared, 0, 'repeated-first', 'repeated-first-answer'),
        {
          ...submittedTurn(prepared, 0, 'repeated-second', 'repeated-second-answer'),
          question: { id: repeated.id, text: repeated.text },
          rubric: repeated.anchors,
        },
      ];
      runtime.closeInterview(prepared.interviewId);
      const restore = savedAttemptRestore(prepared, [first, repeated], turns);
      assertPrepareRequest(restore);
      const restored = await runtime.prepare(restore);
      assertPrepareReply(restored, restore);
      expect(restored.questions).toEqual([first, repeated]);

      await expect(runtime.prefetch(prefetchRequest(prepared, repeated.id, 1)))
        .resolves.toMatchObject({ status: 'completed' });
      const prefetch = create.mock.calls.filter(([input]) => input.operation === 'prepare').at(-1)![0];
      expect(JSON.parse(prefetch.input).previousQuestions.map(({ text }: { text: string }) => text))
        .toEqual([first.text]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects stale and changed answers after a restore', async () => {
    const { responses, probes } = scriptedProbes(() => 0);
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare({ ...request('restore-stale', 1), maxFollowUpsPerQuestion: 3 });
      const next = await runtime.prefetch(prefetchRequest(prepared, prepared.questions[0].id, 1));
      const firstTurn = submittedTurn(prepared, 0, 'restore-first', 'restore-first-answer');
      const secondTurn = turnForQuestion(prepared, next.question!, 'restore-second', 'restore-second-answer');
      runtime.closeInterview(prepared.interviewId);
      // Both base answers were saved, and neither has a saved follow-up.
      await runtime.prepare(savedAttemptRestore(prepared, [prepared.questions[0], next.question!], [firstTurn, secondTurn]));

      runtime.discardProbe(firstTurn);
      await expect(runtime.submitTurn(firstTurn)).rejects.toThrow('Submitted answer is stale.');
      await expect(runtime.submitTurn({
        ...secondTurn,
        committedAnswer: { ...secondTurn.committedAnswer, text: 'A different answer.' },
      })).rejects.toThrow('Submitted answer conflicts with a saved attempt.');
      await expect(runtime.submitTurn({
        ...secondTurn,
        turnId: 'restore-second-again',
        committedAnswer: { version: 'restore-second-again-answer', text: 'A new answer.' },
      })).rejects.toThrow('Submitted answer is invalid or duplicated.');
      expect(probes()).toHaveLength(0);

      await expect(runtime.submitTurn(secondTurn)).resolves.toMatchObject({
        status: 'completed',
        followUp: { anchorId: next.question!.anchors[0].id, text: PROBE_TEXTS[0] },
      });
      expect(probes()).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('continues a restored interview from its saved follow-up', async () => {
    const { responses, probes, observes } = scriptedProbes(() => 1);
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare({ ...request('restore-progress', 1), maxFollowUpsPerQuestion: 3 });
      const base = prepared.questions[0];
      const baseTurn = submittedTurn(prepared, 0, 'restore-base', 'restore-base-answer');
      const followUp = savedFollowUp(base, baseTurn, 'Which decision did you make first?');
      runtime.closeInterview(prepared.interviewId);
      await runtime.prepare(savedAttemptRestore(prepared, [base, followUp], [baseTurn]));
      await runtime.coachCoverage(baseTurn);
      expect(observes()).toBe(1);

      // A late retry of the base answer returns the saved follow-up and does not add another.
      expect(await runtime.submitTurn(structuredClone(baseTurn))).toMatchObject({
        status: 'completed',
        followUp: { anchorId: base.anchors[0].id, text: followUp.text },
      });
      expect(probes()).toHaveLength(0);

      const followUpTurn = followUpTurnFor(prepared, followUp, 'restore-follow-up', 'restore-follow-up-answer');
      expect((await runtime.submitTurn(followUpTurn)).followUp)
        .toEqual({ anchorId: base.anchors[1].id, text: PROBE_TEXTS[0] });
      expect(probes()).toHaveLength(1);
      expect(probes()[0].followUpPolicy.followUpsUsed).toBe(1);
      expect(probes()[0].answerHistory.priorTurns).toEqual([
        { question: baseTurn.question, answer: baseTurn.committedAnswer.text },
      ]);
      await runtime.coachCoverage(followUpTurn);
      expect(observes()).toBe(2);

      const secondFollowUp = savedFollowUp(base, followUpTurn, PROBE_TEXTS[0], 1);
      const secondTurn = followUpTurnFor(prepared, secondFollowUp, 'restore-second-follow-up', 'restore-second-answer');
      await expect(runtime.submitTurn(secondTurn)).resolves.toMatchObject({ status: 'completed' });
      expect(probes()[1].followUpPolicy.followUpsUsed).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('coalesces duplicate submit transport retries and rejects conflicting payloads', async () => {
    const fixture = createFixtureResponsesAdapter({ probeDelayMs: 80 });
    let probes = 0;
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation === 'proposeProbe') probes += 1;
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('retry-interview', 1));
      const turn = submittedTurn(prepared, 0, 'retry-turn', 'retry-answer');
      const [first, second] = await Promise.all([
        runtime.submitTurn(turn),
        runtime.submitTurn(turn),
      ]);
      expect(second).toEqual(first);
      expect(probes).toBe(1);
      await expect(runtime.submitTurn({
        ...turn,
        committedAnswer: { ...turn.committedAnswer, text: 'A conflicting answer.' },
      })).rejects.toThrow('conflicts');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('accepts and restores an answer after a skipped question without observing the skip', async () => {
    const { responses, probes, observes } = scriptedProbes(() => 0);
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('skip-before-answer', 1));
      const skipped = prepared.questions[0];
      const next = await runtime.prefetch(prefetchRequest(prepared, skipped.id, 1));
      const turn = turnForQuestion(prepared, next.question!, 'after-skip', 'after-skip-answer');
      const skip = {
        interviewId: prepared.interviewId,
        bundleRevision: prepared.bundleRevision,
        evidenceRevision: prepared.evidenceRevision,
        rubricVersion: prepared.rubricVersion,
        questionId: skipped.id,
      };
      expect(() => runtime.skipQuestion({ ...skip, questionId: turn.question.id })).toThrow('current unanswered');
      expect(() => runtime.skipQuestion({ ...skip, evidenceRevision: 'other-evidence' })).toThrow('stale');
      runtime.skipQuestion(skip);
      runtime.skipQuestion(skip);
      const first = await runtime.submitTurn(turn);
      expect(first.status).toBe('completed');
      await expect(runtime.coachFeedback(turn)).resolves.toMatchObject({ status: 'ready' });
      expect(observes()).toBe(1);
      expect(probes()).toHaveLength(1);

      runtime.closeInterview(prepared.interviewId);
      const restored = savedAttemptRestore(prepared, [skipped, next.question!], [turn]);
      restored.restore.nextQuestionIndex = 2;
      await runtime.prepare(restored);
      await expect(runtime.submitTurn(turn)).resolves.toMatchObject({ status: 'completed' });
      await expect(runtime.coachFeedback(turn)).resolves.toMatchObject({ status: 'ready' });
      expect(observes()).toBe(2);
      expect(runtime.evaluationObservations(prepared.interviewId).map(({ turnId }) => turnId))
        .toEqual([turn.turnId]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('runs a fresh probe after a transient failure while keeping one accepted turn and Coach observation', async () => {
    const fixture = createFixtureResponsesAdapter();
    let probes = 0;
    let observations = 0;
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation === 'proposeProbe' && ++probes === 1) {
          throw new AgentAdapterError('provider_unavailable', 'Transient probe failure.');
        }
        if (input.operation === 'observe') observations += 1;
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('failed-probe-retry', 1));
      const turn = submittedTurn(prepared, 0, 'probe-retry', 'probe-retry-answer');
      await expect(runtime.submitTurn(turn)).resolves.toMatchObject({ status: 'failed', followUp: null });
      await expect(runtime.coachFeedback(turn)).resolves.toMatchObject({ status: 'ready' });

      const [retry, duplicate] = await Promise.all([runtime.submitTurn(turn), runtime.submitTurn(turn)]);
      expect(retry).toMatchObject({ status: 'completed' });
      expect(duplicate).toEqual(retry);
      expect(probes).toBe(2);
      expect(observations).toBe(1);
      expect(runtime.evaluationObservations(prepared.interviewId).map(({ turnId }) => turnId))
        .toEqual([turn.turnId]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('gives a submit retry the cached probe with its own activity trace', async () => {
    const { root, runtime } = await setupRuntime();
    try {
      const prepared = await runtime.prepare(request('retry-trace', 1));
      const turn = submittedTurn(prepared, 0, 'retry-trace-turn', 'retry-trace-answer');
      const target = { kind: 'turn' as const, interviewId: prepared.interviewId, turnId: turn.turnId };
      const firstActivities = createActivityRecorder(target);
      const first = await runtime.submitTurn(turn, firstActivities);
      const retryActivities = createActivityRecorder(target);
      const retry = await runtime.submitTurn(turn, retryActivities);

      expect(first.activities?.length).toBeGreaterThan(0);
      expect(retry.activities).toEqual(retryActivities.snapshot());
      expect(retry.activities).not.toEqual(first.activities);
      const { activities: _first, ...firstProbe } = first;
      const { activities: _retry, ...retryProbe } = retry;
      expect(retryProbe).toEqual(firstProbe);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('returns Coach feedback only for the committed answer', async () => {
    const { root, runtime } = await setupRuntime();
    try {
      const prepared = await runtime.prepare(request('coach-feedback', 1));
      const turn = submittedTurn(prepared, 0, 'feedback-turn', 'feedback-answer');
      await expect(runtime.coachFeedback(turn)).rejects.toThrow('stale');
      await runtime.submitTurn(turn);

      await expect(runtime.coachFeedback(turn)).resolves.toEqual({
        key: {
          interviewId: prepared.interviewId,
          turnId: turn.turnId,
          answerVersion: turn.committedAnswer.version,
          questionId: turn.question.id,
        },
        bundleRevision: prepared.bundleRevision,
        evidenceRevision: prepared.evidenceRevision,
        rubricVersion: prepared.rubricVersion,
        status: 'ready',
        feedback: {
          strength: 'The answer includes a specific detail.',
          improvement: null,
          missedOpportunities: [],
          answerStructure: turn.rubric.map(({ id }, index) => ({
            anchorId: id,
            text: `${index === 0 ? 'Open with' : 'Then keep'} the detail you already gave for this part.`,
          })),
          rewrite: {
            text: `${turn.committedAnswer.text} ${FIXTURE_REWRITE_FRAME}`,
            evidenceSpans: [{
              start: 0,
              end: turn.committedAnswer.text.length,
              quote: turn.committedAnswer.text,
            }],
          },
        },
        observations: expect.any(Array),
      });
      await expect(runtime.coachFeedback({
        ...turn,
        committedAnswer: { ...turn.committedAnswer, version: 'other-answer' },
      })).rejects.toThrow('stale');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('binds Coach coverage fallback to the accepted turn identity', async () => {
    const fixture = createFixtureResponsesAdapter();
    let releaseCoach!: () => void;
    const coachGate = new Promise<void>((resolve) => { releaseCoach = resolve; });
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation === 'observe') await coachGate;
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('coverage-fallback', 1));
      const turn = submittedTurn(prepared, 0, 'coverage-turn', 'coverage-answer');
      const activities = createActivityRecorder({
        kind: 'turn',
        interviewId: prepared.interviewId,
        turnId: turn.turnId,
      });
      const accepted = await runtime.submitTurn(turn, activities);
      expect(accepted.status).toBe('completed');
      expect(() => runtime.validateCoverageTurn(turn)).not.toThrow();
      let coverageResolved = false;
      const coverage = runtime.coachCoverage(turn).then((result) => {
        coverageResolved = true;
        return result;
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(coverageResolved).toBe(false);
      releaseCoach();
      await expect(coverage).resolves.toEqual(expect.arrayContaining([
        prepared.questions[0].anchors[0].id,
        prepared.questions[0].anchors[1].id,
        prepared.questions[0].anchors[2].id,
      ]));
      expect(activities.snapshot()).toEqual(expect.arrayContaining([
        expect.objectContaining({
          name: 'coach/observe',
          status: 'completed',
          target: { kind: 'turn', interviewId: prepared.interviewId, turnId: turn.turnId },
        }),
      ]));
      expect(() => runtime.validateCoverageTurn({
        ...turn,
        committedAnswer: { ...turn.committedAnswer, version: 'wrong-version' },
      })).toThrow('committed turn');
    } finally {
      releaseCoach();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('answers an explicit Coach aside from only the current question and guide', async () => {
    const requests: ResponsesRequest[] = [];
    const fixture = createFixtureResponsesAdapter();
    const responses: ResponsesAdapter = {
      create: async (input) => {
        requests.push(input);
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('coach-aside', 1));
      const question = prepared.questions[0];
      const aside = {
        interviewId: prepared.interviewId,
        requestId: 'aside-request',
        bundleRevision: prepared.bundleRevision,
        evidenceRevision: prepared.evidenceRevision,
        rubricVersion: prepared.rubricVersion,
        question: { id: question.id, text: question.text },
        rubric: question.anchors,
        message: 'How much context should I give?',
        history: Array.from({ length: 6 }, (_, index) => ({
          role: index % 2 === 0 ? 'user' as const : 'coach' as const,
          text: `History turn ${index + 1}`,
        })),
      };
      const reply = await runtime.askCoach(aside);
      expect(reply.text).toContain('short sentence');
      const modelInput = requests
        .map(({ input }) => input)
        .find((text) => text.includes('How much context should I give?'));
      expect(modelInput).toContain(question.text);
      expect(modelInput).toContain(question.anchors[0].coveredWhen);
      expect(modelInput).not.toContain('committedAnswer');
      expect(modelInput).not.toContain('privateExcerpts');
      const asideRequest = requests.find(({ input }) => input.includes('How much context should I give?'));
      expect(JSON.parse(asideRequest?.input ?? '{}')).toMatchObject({
        message: 'How much context should I give?',
        history: aside.history,
      });
      expect(asideRequest?.input).not.toContain('privateExcerpts');
      expect(asideRequest?.instructions).toContain(
        'Use concise Markdown. Put bullets on separate lines.',
      );
      expect(asideRequest?.maxOutputTokens).toBe(900);
      runtime.closeInterview(prepared.interviewId);
      await expect(runtime.askCoach(aside)).rejects.toThrow('stale');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('uses the researched round method and retries a question that gives away the candidate’s choice', async () => {
    const root = path.resolve('desktop', `.test-runtime-${randomUUID()}`);
    const fixture = createFixtureResponsesAdapter();
    const requests: ResponsesRequest[] = [];
    const signal = 'Show the options you weighed with your partners.';
    const method = 'Start with the decision, explain the options, and close with the result.';
    const employerClaims = [{ id: 'signal', sourceId: 'guide', text: signal, quote: signal }];
    const frameworkClaims = [{ id: 'method', sourceId: 'guide', text: method, quote: method }];
    const stagePrepClaims = velocityClaims.filter(({ packetKind }) => packetKind === 'stage_prep');
    const suggested = [
      'Use the decision, options, and result structure. Choose the AKS agent runtime story.',
      '- Start with the decision you owned.',
      '- Name the options you weighed with your partners.',
      '- Close with the measured result.',
      'Likely probe: What would have changed your choice?',
      'Trap: Don’t let “we” hide your role.',
    ].join('\n');
    let firstQuestionAttempts = 0;
    const runtime = new AgentRuntime(new AgentAssetStore(defaultRoot, path.join(root, 'profile')), {
      researchWithTools: {
        async research() {
          return {
            providerVersion: 'fixture',
            sources: [{
              id: 'guide', kind: 'employer_public', title: 'Velocity Labs guide',
              locator: 'https://velocity.example/manager-round',
              url: 'https://velocity.example/manager-round',
              text: `${signal}\n${method}`, contentHash: '',
            }],
            outputText: JSON.stringify({
              roleScope: 'Modernize the deployment platform.', seniority: 'Principal', stage: velocityStage,
              competencies: [], employerClaims, frameworkClaims, suppliedClaims: velocityClaims,
              generalSuggestions: [], gaps: [], sourceStatus: 'grounded',
            }),
          };
        },
      },
      responses: {
        async create(input) {
          requests.push(input);
          if (input.schemaVersion === 'coach-aside-v1') {
            return { providerVersion: 'fixture', outputText: JSON.stringify({ text: suggested }) };
          }
          const reply = await fixture.create(input);
          if (input.operation === 'observe') {
            const output = JSON.parse(reply.outputText);
            output.observations[0] = { ...output.observations[0], rating: 'missing', quote: null };
            output.feedback.missedOpportunities = [{
              anchorId: output.observations[0].anchorId,
              text: 'Name the options you weighed with your partners.',
              claimId: 'signal',
            }];
            return { ...reply, outputText: JSON.stringify(output) };
          }
          if (input.operation !== 'prepare' || JSON.parse(input.input).previousQuestions?.length) return reply;
          firstQuestionAttempts += 1;
          const output = JSON.parse(reply.outputText);
          output.questions[0].text = firstQuestionAttempts === 1 ? velocitySpoiler : velocityQuestion;
          return { ...reply, outputText: JSON.stringify(output) };
        },
      },
    }, 'fixture');
    try {
      const prepared = await runtime.prepare({
        ...request('velocity', 1),
        publicContext: { company: 'Velocity Labs', role: velocityRole },
        interviewType: '',
        privateExcerpts: velocityExcerpts,
      });
      const question = prepared.questions[0];
      expect(question.text).toBe(velocityQuestion);
      await expect(runtime.prefetch(prefetchRequest(prepared, question.id, 1)))
        .resolves.toMatchObject({ status: 'completed' });
      const prepares = requests.filter(({ operation }) => operation === 'prepare');
      expect(prepares).toHaveLength(3);
      expect(prepares[1].instructions).toContain("Remove the candidate's specific choices or results");
      for (const { input } of prepares) {
        expect(JSON.parse(input)).toMatchObject({ level: 'Principal', interviewType: velocityStage });
      }

      const turn = submittedTurn(prepared, 0, 'velocity-turn', 'velocity-answer');
      const ids = {
        interviewId: turn.interviewId, bundleRevision: turn.bundleRevision,
        evidenceRevision: turn.evidenceRevision, rubricVersion: turn.rubricVersion,
      };
      await runtime.submitTurn(turn);
      await expect(runtime.coachFeedback(turn)).resolves.toMatchObject({
        status: 'ready',
        feedback: {
          missedOpportunities: [{
            text: 'Name the options you weighed with your partners.',
            claimId: 'signal',
            source: 'velocity.example/manager-round',
          }],
        },
      });
      expect(await runtime.review(ids)).not.toBeNull();
      await expect(runtime.askCoach({
        ...ids, requestId: 'velocity-aside', question: turn.question, rubric: turn.rubric,
        message: 'What approach should I use?', history: [],
      })).resolves.toMatchObject({ text: suggested });
      const aside = requests.find(({ schemaVersion }) => schemaVersion === 'coach-aside-v1')!;
      expect(aside.instructions).toContain('Apply the method for this company and round');
      expect(JSON.parse(aside.input).roleBrief).toMatchObject({
        employerClaims, frameworkClaims, suppliedClaims: velocityClaims, generalSuggestions: [],
      });
      const coachingRequests = requests.filter(({ operation, schemaVersion }) =>
        operation === 'observe' || (operation === 'review' && schemaVersion !== 'coach-aside-v1'));
      expect(coachingRequests.map(({ operation }) => operation)).toEqual(['observe', 'review']);
      for (const { input } of coachingRequests) {
        expect(JSON.parse(input).coachingContext).toEqual({
          role: velocityRole, company: 'Velocity Labs', interviewType: velocityStage,
          employerClaims, frameworkClaims, stagePrepClaims: [stagePrepClaims[4], ...stagePrepClaims.slice(0, 4)],
          generalSuggestions: [],
        });
      }

      expect(prepared.sourceLabels).toMatchObject({ guide: 'velocity.example/manager-round' });
      runtime.closeInterview('velocity');
      const restored = await runtime.prepare(structuredClone({
        ...request('velocity', 2),
        publicContext: { company: 'Velocity Labs', role: velocityRole },
        interviewType: '',
        privateExcerpts: velocityExcerpts,
        restore: {
          bundleRevision: prepared.bundleRevision,
          evidenceRevision: prepared.evidenceRevision,
          rubricVersion: prepared.rubricVersion,
          questions: [question],
          answeredTurns: [],
          nextQuestionIndex: 0,
          roleBrief: prepared.roleBrief,
          sourceLabels: prepared.sourceLabels,
          sourceCount: prepared.sourceCount,
          sourceStatus: prepared.sourceStatus,
          warnings: prepared.warnings,
        },
      }));
      expect(restored.sourceLabels).toEqual(prepared.sourceLabels);
      const restoredTurn = submittedTurn(restored, 0, 'velocity-restored-turn', 'velocity-restored-answer');
      await runtime.submitTurn(restoredTurn);
      await expect(runtime.coachFeedback(restoredTurn)).resolves.toMatchObject({
        status: 'ready',
        feedback: {
          missedOpportunities: [{ claimId: 'signal', source: 'velocity.example/manager-round' }],
        },
      });
    } finally {
      runtime.closeInterview('velocity');
      await rm(root, { recursive: true, force: true });
    }
  });

  it('regenerates Coach guidance that uses abstract framing', async () => {
    const fixture = createFixtureResponsesAdapter();
    const supplied = 'My take: lead with your deployment decision, then explain what evidence would change it. Treat the pilot deadline as a decision about scope, not as a reason to lower the evidence bar for refunds.';
    let coachCalls = 0;
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation === 'review' && input.schemaVersion === 'coach-aside-v1') {
          coachCalls += 1;
          return {
            providerVersion: 'fixture-responses-v1',
            outputText: JSON.stringify({
              text: coachCalls === 1
                ? supplied
                : 'Name the work you will delay and why. Then explain what change would make you bring it back.',
            }),
          };
        }
        return fixture.create(input);
      },
    };
    const { root, runtime } = await setupRuntime({ responses });
    try {
      const prepared = await runtime.prepare(request('coach-style', 1));
      const question = prepared.questions[0];
      const reply = await runtime.askCoach({
        interviewId: prepared.interviewId,
        requestId: 'coach-style-request',
        bundleRevision: prepared.bundleRevision,
        evidenceRevision: prepared.evidenceRevision,
        rubricVersion: prepared.rubricVersion,
        question: { id: question.id, text: question.text },
        rubric: question.anchors,
        message: 'How should I explain the scope change?',
        history: [],
      });
      expect(reply.text).toBe('Name the work you will delay and why. Then explain what change would make you bring it back.');
      expect(coachCalls).toBe(2);
      runtime.closeInterview(prepared.interviewId);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
