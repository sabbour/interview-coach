import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AgentAdapterError, type ResponsesAdapter, type ResponsesRequest, type SubmittedTurn } from '@agent-core';
import { AgentAssetStore } from './agent-assets';
import { AgentRuntime } from './agent-runtime';
import { createFixtureAgentAdapters, createFixtureResponsesAdapter } from './fixture-responses';

const defaultRoot = path.resolve('agent-assets');
const reader = { read: async () => [] };
const providerSettings = {
  responsesEndpoint: '',
  responsesDeployment: '',
  decisionEndpoint: '',
  decisionDeployment: 'Decision-1',
  speechEndpoint: '',
  speechRegion: '',
  speechLocale: 'en-US',
  speechVoice: 'en-US-Harper:MAI-Voice-2-Preview',
};

function request(interviewId: string, questionCount = 2) {
  return {
    interviewId,
    publicContext: { company: 'Example', role: 'Product manager' },
    approvedDomains: [],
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

async function setupRuntime(options: {
  responses?: ResponsesAdapter;
} = {}) {
  const root = path.resolve('desktop', `.test-runtime-${randomUUID()}`);
  const store = new AgentAssetStore(defaultRoot, path.join(root, 'profile'));
  await store.initialize();
  const fixture = createFixtureResponsesAdapter();
  const adapters = {
    ...createFixtureAgentAdapters(reader),
    responses: options.responses ?? fixture,
  };
  return {
    root,
    store,
    fixture,
    runtime: new AgentRuntime(store, adapters, 'fixture'),
  };
}

describe('agent runtime acceptance', () => {
  it('sends both finishing skills for all operations and preserves protected output fields', async () => {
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
        approvedDomains: ['example.com'],
      });
      expect(prepared.questions).toHaveLength(2);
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
        'research',
        'prepare',
        'proposeProbe',
        'observe',
        'review',
      ]));
      for (const prompt of prompts) {
        expect(prompt.instructions).toContain('Write short, direct sentences.');
        expect(prompt.instructions).toContain('Keep technical terms the reader needs.');
        expect(prompt.instructions).toContain(
          'Keep exact quotes, source excerpts, citations, IDs, numeric claims, ratings, and scoring decisions unchanged.',
        );
        expect(prompt.instructions).toContain('Return the existing JSON shape.');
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
        approvedDomains: ['example.com'],
      });
      expect(prepared.questions).toHaveLength(2);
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

  it('returns the saved turn at the presentation deadline and ignores a late probe', async () => {
    const fixture = createFixtureResponsesAdapter();
    let releaseProbe!: () => void;
    let signalProbeStarted!: () => void;
    let signalProbeResolved!: () => void;
    const probeGate = new Promise<void>((resolve) => { releaseProbe = resolve; });
    const probeStarted = new Promise<void>((resolve) => { signalProbeStarted = resolve; });
    const probeResolved = new Promise<void>((resolve) => { signalProbeResolved = resolve; });
    let delayFirstProbe = true;
    const responses: ResponsesAdapter = {
      create: async (input) => {
        if (input.operation === 'proposeProbe' && delayFirstProbe) {
          delayFirstProbe = false;
          signalProbeStarted();
          await probeGate;
          const reply = await fixture.create(input);
          signalProbeResolved();
          return reply;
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

      expect(firstReply.status).toBe('deadline');
      expect(firstReply.followUp).toBeNull();
      expect(elapsedMs).toBeGreaterThanOrEqual(2_200);
      expect(elapsedMs).toBeLessThanOrEqual(2_600);

      releaseProbe();
      await probeResolved;
      await new Promise<void>((resolve) => setImmediate(resolve));
      const nextReply = await runtime.submitTurn(
        submittedTurn(prepared, 1, 'next-base-turn', 'next-base-answer'),
      );
      expect(nextReply.status).toBe('completed');
      expect(nextReply.key.turnId).toBe('next-base-turn');
    } finally {
      releaseProbe();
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

      const secondTurn = submittedTurn(prepared, 1, 'late-turn-two', 'late-answer-two');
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
});
