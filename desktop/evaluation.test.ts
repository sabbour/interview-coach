import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import type { SubmittedTurn } from '@agent-core';
import { AgentAssetStore } from './agent-assets';
import { AgentRuntime } from './agent-runtime';
import { canonicalConnectionEndpoint, connectionSecretTarget } from './connection-keys';
import {
  assertCandidateRequest,
  assertCandidateResponse,
  assertEvaluationJudgment,
  assertQuestionJudgment,
  scenarioSetRevision,
} from './evaluation/contracts';
import {
  appendBaseQuestionToLedger,
  appendFollowUpToLedger,
  baseQuestionToPrefetch,
  compareEvaluationReports,
  createCandidateRequest,
  createQuestionJudgeRequest,
  EVALUATION_ENGINE_SOURCE_PATHS,
  evaluationEngineSourceHash,
  evaluationUrlHash,
  loadScenarioSet,
  mapWithConcurrency,
  nextQuestionFromLedger,
  redactEvaluationData,
  responsePathForLedgerEntry,
  assertResumeIdentity,
  WindowsEvaluationCredentials,
  type EvaluationQuestionLedgerEntry,
  type RunManifest,
  writeComparison,
} from './evaluation/runner';
import { FileCopilotProtocol, writeAtomicJson } from './evaluation/protocol';
import { createFixtureAgentAdapters } from './fixture-responses';
import type { SecretStore } from './secret-store';

const root = process.cwd();
const schemaDirectory = path.join(root, 'evaluation', 'schemas');
const defaultAssets = path.join(root, 'agent-assets');
const providerSettings = {
  responsesEndpoint: '',
  responsesDeployment: '',
  decisionEndpoint: '',
  decisionDeployment: '',
  decisionCoverageEnabled: false,
  speechEndpoint: '',
  speechRegion: '',
  speechLocale: 'en-US',
  speechVoice: '',
  speechCoachVoice: '',
};

class FakeSecretStore implements SecretStore {
  values = new Map<string, string>();

  async get(target: string) {
    return this.values.get(target) ?? null;
  }

  async set(target: string, value: string) {
    this.values.set(target, value);
  }

  async delete(target: string) {
    this.values.delete(target);
  }
}

function fakeJudgment(requestId: string) {
  const dimension = {
    score: 8,
    evidenceRefs: ['question:q1'],
    uncertainty: 'The source evidence is limited.',
    rationale: 'The judgment cites the available evidence.',
  };
  return {
    schemaVersion: 'interview-coach-judge-response/v1',
    phase: 'transcript',
    requestId,
    modelJudgment: true,
    judgeModelId: null,
    overallScore: 8,
    dimensions: {
      followUp: dimension,
      coachingUsefulness: dimension,
      continuity: dimension,
      roleSeniorityCalibration: dimension,
    },
    recommendations: [],
  };
}

function fakeQuestionJudgment(requestId: string) {
  const dimension = {
    score: 8,
    evidenceRefs: ['question:q1'],
    uncertainty: 'The source evidence is limited.',
    rationale: 'The judgment cites the available evidence.',
  };
  return {
    schemaVersion: 'interview-coach-judge-response/v1',
    phase: 'question',
    requestId,
    modelJudgment: true,
    judgeModelId: null,
    overallScore: 8,
    dimensions: {
      focusSelection: { ...dimension, classification: 'appropriate' },
      questionGeneration: dimension,
    },
    recommendations: [],
  };
}

describe('evaluation contracts and protocol', () => {
  it('compiles every versioned JSON schema', async () => {
    const ajv = new Ajv2020({ allErrors: true, strict: false, logger: false });
    const files = await fs.readdir(schemaDirectory);
    const schemas = await Promise.all(files.filter((file) => file.endsWith('.json')).map(async (file) =>
      JSON.parse(await fs.readFile(path.join(schemaDirectory, file), 'utf8')) as Record<string, unknown>));
    for (const schema of schemas) ajv.addSchema(schema);
    for (const schema of schemas) expect(() => ajv.compile(schema)).not.toThrow();
    const requestId = randomUUID();
    expect(ajv.validate('https://interview-coach.local/schemas/candidate-response-v1.json', {
      schemaVersion: 'interview-coach-candidate-response/v1',
      requestId,
      answer: 'A synthetic answer.',
    })).toBe(true);
    expect(ajv.validate('https://interview-coach.local/schemas/judge-response-v1.json', fakeQuestionJudgment(requestId)))
      .toBe(true);
    expect(ajv.validate('https://interview-coach.local/schemas/judge-response-v1.json', fakeJudgment(requestId)))
      .toBe(true);
  });

  it('loads the 18-case v1 matrix and keeps company and level separate from focus', async () => {
    const scenarios = await loadScenarioSet(
      path.join(root, 'evaluation', 'scenarios', 'v1'),
      path.join(schemaDirectory, 'scenario-v1.schema.json'),
    );
    expect(scenarios).toHaveLength(18);
    expect(scenarios.filter(({ level }) => level === 'principal')).toHaveLength(5);
    expect(scenarios.find(({ id }) => id === 'case-12')).toMatchObject({
      company: null,
      mode: 'single',
      questionCount: 1,
    });
    expect(scenarios.some(({ company }) => company === 'Meta')).toBe(true);
    expect(scenarioSetRevision(scenarios)).toMatch(/^[a-f0-9]{64}$/);
    for (const scenario of scenarios) {
      expect(scenario).not.toHaveProperty('candidateBackground');
      expect(scenario).not.toHaveProperty('focus');
      expect(scenario).not.toHaveProperty('topics');
    }
  });

  it('limits candidate requests to prior visible exchanges, current question, stage, and response path', async () => {
    const request = createCandidateRequest({
      id: 'q-1',
      text: 'How did you decide which project to prioritize?',
      competency: 'Product strategy',
      difficulty: 'intermediate',
      claimIds: [],
      generic: true,
      followUpIntent: null,
      anchors: [{ id: 'a-1', label: 'Decision', coveredWhen: 'Explains the choice', partialWhen: 'Gives partial context' }],
    }, 'Hiring manager', 'complete', [{
      question: 'What did you prioritize?',
      answer: 'I chose the platform migration.',
    }]);
    expect(Object.keys(request).sort()).toEqual([
      'conversation', 'instructions', 'question', 'requestId', 'responsePath', 'schemaVersion', 'stage',
    ]);
    expect(JSON.stringify(request)).not.toContain('Product strategy');
    expect(JSON.stringify(request)).not.toContain('a-1');
    expect(JSON.stringify(request)).not.toContain('company');
    expect(request.conversation).toEqual([{
      question: 'What did you prioritize?',
      answer: 'I chose the platform migration.',
    }]);
    expect(() => assertCandidateRequest(request)).not.toThrow();
    expect(() => assertCandidateRequest({ ...request, rubric: [] })).toThrow();
    const schema = JSON.parse(await fs.readFile(path.join(schemaDirectory, 'candidate-request-v1.schema.json'), 'utf8'));
    expect(new Ajv2020({ strict: false, logger: false }).validate(schema, request)).toBe(true);
    const response = {
      schemaVersion: 'interview-coach-candidate-response/v1',
      requestId: request.requestId,
      answer: 'I compared the options and selected one project.',
    };
    expect(() => assertCandidateResponse(response, request.requestId)).not.toThrow();
    expect(() => assertCandidateResponse({ ...response, requestId: randomUUID() }, request.requestId)).toThrow();
  });

  it('validates judge dimensions, model judgment, evidence, and request correlation', () => {
    const requestId = randomUUID();
    const judgment = fakeJudgment(requestId);
    expect(() => assertEvaluationJudgment(judgment, requestId)).not.toThrow();
    expect(() => assertEvaluationJudgment({ ...judgment, requestId: randomUUID() }, requestId)).toThrow();
    expect(() => assertQuestionJudgment(fakeQuestionJudgment(requestId), requestId)).not.toThrow();
    expect(() => assertQuestionJudgment({
      ...judgment,
      phase: 'question',
    }, requestId)).toThrow();
  });

  it('creates an answer-blind question judgment request with only generated focus evidence', async () => {
    const requestId = randomUUID();
    const request = createQuestionJudgeRequest({
      role: 'Senior product manager',
      company: 'Example',
      stage: 'Hiring manager',
      level: 'senior',
      roleBrief: {
        roleScope: 'Lead product strategy',
        seniority: 'senior',
        competencies: [],
        employerClaims: [],
        suppliedClaims: [],
        generalSuggestions: [],
        gaps: [],
        sourceStatus: 'grounded',
      },
      sources: [{
        id: 'source-1',
        title: 'Role page',
        url: 'https://example.com/role',
        urlHash: 'url-hash',
        contentHash: 'content-hash',
        text: 'Lead product strategy.',
      }],
    }, {
      id: 'q-1',
      text: 'How did you decide which project to prioritize?',
      competency: 'Product strategy',
      difficulty: 'intermediate',
      claimIds: [],
      generic: true,
      followUpIntent: null,
      anchors: [{ id: 'focus-1', label: 'Decision', coveredWhen: 'Explains tradeoffs', partialWhen: 'Names one factor' }],
    }, requestId);
    expect(request.phase).toBe('question');
    expect(Object.keys(request).sort()).toEqual([
      'context', 'instructions', 'modelJudgment', 'phase', 'question', 'requestId',
      'responseContract', 'roleBrief', 'rubric', 'schemaVersion', 'sources',
    ]);
    expect(request).not.toHaveProperty('transcript');
    expect(request).not.toHaveProperty('candidate');
    expect(request).not.toHaveProperty('coaching');
    const schema = JSON.parse(await fs.readFile(path.join(schemaDirectory, 'judge-request-v1.schema.json'), 'utf8'));
    expect(new Ajv2020({ strict: false, logger: false }).validate(schema, request)).toBe(true);
  });

  it('keeps follow-up exchanges separate from the base question budget', () => {
    const makeQuestion = (id: string) => ({
      id,
      text: `Question ${id}`,
      competency: 'Product strategy',
      difficulty: 'intermediate' as const,
      claimIds: [],
      generic: true,
      followUpIntent: null,
      anchors: [{ id: `${id}-anchor`, label: 'Decision', coveredWhen: 'Explains it', partialWhen: 'Partly explains it' }],
    });

    const first = makeQuestion('base-1');
    const followUp = makeQuestion('followup-1');
    const second = makeQuestion('base-2');
    const ledger: EvaluationQuestionLedgerEntry[] = [];
    appendBaseQuestionToLedger(ledger, first);
    appendFollowUpToLedger(ledger, followUp, first.id);
    appendBaseQuestionToLedger(ledger, second);
    ledger[0].completedAnswer = 'First answer';
    ledger[1].completedAnswer = 'Follow-up answer';
    const next = nextQuestionFromLedger([first, followUp, second], ledger);
    expect(next?.question.id).toBe(second.id);
    expect(responsePathForLedgerEntry(next!.entry, ['complete', 'irrelevant'])).toBe('irrelevant');
    expect(ledger.filter(({ type }) => type === 'base')).toHaveLength(2);
  });

  it('assigns every follow-up to its base response path without consuming a base slot', () => {
    const makeQuestion = (id: string) => ({
      id,
      text: `Question ${id}`,
      competency: 'Product strategy',
      difficulty: 'intermediate' as const,
      claimIds: [],
      generic: true,
      followUpIntent: null,
      anchors: [{ id: `${id}-anchor`, label: 'Decision', coveredWhen: 'Explains it', partialWhen: 'Partly explains it' }],
    });
    const questions = [makeQuestion('base-1'), makeQuestion('followup-1'), makeQuestion('base-2'), makeQuestion('followup-2')];
    const ledger: EvaluationQuestionLedgerEntry[] = [];
    appendBaseQuestionToLedger(ledger, questions[0]);
    appendFollowUpToLedger(ledger, questions[1], questions[0].id);
    appendBaseQuestionToLedger(ledger, questions[2]);
    appendFollowUpToLedger(ledger, questions[3], questions[2].id);
    expect(ledger.map(({ baseIndex }) => baseIndex)).toEqual([0, 0, 1, 1]);
    expect(ledger.filter(({ type }) => type === 'base')).toHaveLength(2);
    expect(ledger.map((entry) => responsePathForLedgerEntry(entry, ['complete', 'incomplete'])))
      .toEqual(['complete', 'complete', 'incomplete', 'incomplete']);
  });

  it('resumes prefetch when a completed base turn has no next base question saved', () => {
    const ledger: EvaluationQuestionLedgerEntry[] = [{
      questionId: 'base-1',
      type: 'base',
      baseQuestionId: 'base-1',
      baseIndex: 0,
      completedAnswer: 'Saved answer',
      turnId: 'saved-turn',
    }];
    expect(baseQuestionToPrefetch(ledger, 2)).toMatchObject({
      questionId: 'base-1',
      completedAnswer: 'Saved answer',
    });
    expect(baseQuestionToPrefetch(ledger, 1)).toBeNull();
  });

  it('rejects resume when engine or asset source identity changed', () => {
      const saved: RunManifest = {
        schemaVersion: 'interview-coach-run/v1',
        runId: randomUUID(),
        variant: 'baseline',
        startedAt: new Date().toISOString(),
        scenarioRevision: 'a'.repeat(64),
        sourceRoot: 'C:\\assets',
        endpoint: 'https://example.com',
        deployment: 'model-1',
        decisionEnabled: false,
        maxTurns: 2,
        concurrency: 2,
        protocolDirectory: 'C:\\evaluation',
        engineCommit: null,
        engineSourceHash: 'b'.repeat(64),
        assetSourceHash: 'c'.repeat(64),
      };
      const current = {
        scenarioRevision: saved.scenarioRevision,
        variant: saved.variant,
        endpoint: saved.endpoint,
        deployment: saved.deployment,
        decisionEnabled: saved.decisionEnabled,
        decisionEndpoint: saved.decisionEndpoint,
        decisionDeployment: saved.decisionDeployment,
        maxTurns: saved.maxTurns,
        engineSourceHash: saved.engineSourceHash,
        assetSourceHash: saved.assetSourceHash,
      };
      expect(() => assertResumeIdentity(saved, current)).not.toThrow();
      expect(() => assertResumeIdentity(saved, { ...current, engineSourceHash: 'd'.repeat(64) })).toThrow(/Resume options/);
      expect(() => assertResumeIdentity(saved, { ...current, assetSourceHash: 'e'.repeat(64) })).toThrow(/Resume options/);
  });

  it('includes Foundry transport changes in the engine source hash', async () => {
    const directory = path.join(root, 'desktop', `.test-evaluation-source-${randomUUID()}`);
    try {
      for (const relativePath of EVALUATION_ENGINE_SOURCE_PATHS) {
        const target = path.join(directory, relativePath);
        const isDirectory = [
          'desktop/evaluation',
          'evaluation/schemas',
          'src/agent',
        ].includes(relativePath);
        if (isDirectory) {
          await fs.mkdir(target, { recursive: true });
          await fs.writeFile(path.join(target, 'source.ts'), 'initial', 'utf8');
        } else {
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(target, 'initial', 'utf8');
        }
      }
      const initialHash = await evaluationEngineSourceHash(directory);
      await fs.appendFile(path.join(directory, 'desktop', 'foundry.ts'), '\ntransport change', 'utf8');
      expect(await evaluationEngineSourceHash(directory)).not.toBe(initialHash);
      expect(EVALUATION_ENGINE_SOURCE_PATHS).toEqual(expect.arrayContaining([
        'desktop/agent-runtime.ts',
        'desktop/copilot-sdk.ts',
        'desktop/foundry.ts',
        'desktop/foundry-setup-log.ts',
        'desktop/activity.ts',
        'desktop/setup-chat.ts',
      ]));
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it('writes requests atomically and resumes the same request after a response arrives', async () => {
    const directory = path.join(root, 'desktop', `.test-evaluation-protocol-${randomUUID()}`);
    const protocol = new FileCopilotProtocol(directory);
    const requestId = randomUUID();
    const request = { requestId, schemaVersion: 'test/v1', question: 'Visible question' };
    try {
      await expect(protocol.request(requestId, request, 0, (value) => value)).resolves.toEqual({ status: 'pending' });
      const requestFile = path.join(directory, 'copilot', 'requests', `${requestId}.json`);
      expect(JSON.parse(await fs.readFile(requestFile, 'utf8'))).toEqual(request);
      const stateFile = path.join(directory, 'state.json');
      await writeAtomicJson(stateFile, { phase: 'prepare' });
      await writeAtomicJson(stateFile, { phase: 'resume' });
      expect(JSON.parse(await fs.readFile(stateFile, 'utf8'))).toEqual({ phase: 'resume' });
      await writeAtomicJson(path.join(directory, 'copilot', 'responses', `${requestId}.json`), {
        schemaVersion: 'interview-coach-candidate-response/v1',
        requestId,
        answer: 'A synthetic answer.',
      });
      const resumed = await protocol.request(
        requestId,
        request,
        0,
        (value) => {
          assertCandidateResponse(value, requestId);
          return value;
        },
      );
      expect(resumed.status).toBe('responded');
      expect(resumed).toMatchObject({ response: { answer: 'A synthetic answer.' } });

      const redactedRequestId = randomUUID();
      const rawRequest = {
        requestId: redactedRequestId,
        schemaVersion: 'test/v1',
        instructions: 'Use Bearer authentication for the request.',
      };
      const savedRequest = redactEvaluationData(rawRequest);
      const redactedRequestPath = path.join(
        directory, 'copilot', 'requests', `${redactedRequestId}.json`,
      );
      await writeAtomicJson(redactedRequestPath, rawRequest);
      const canonicalize = (value: unknown) => redactEvaluationData(value);
      await expect(protocol.request(
        redactedRequestId,
        savedRequest,
        0,
        (value) => value,
        canonicalize,
      )).resolves.toEqual({ status: 'pending' });
      expect(JSON.parse(await fs.readFile(redactedRequestPath, 'utf8'))).toEqual(savedRequest);
      await expect(protocol.request(
        redactedRequestId,
        savedRequest,
        0,
        (value) => value,
        canonicalize,
      )).resolves.toEqual({ status: 'pending' });

      const timedRequestId = randomUUID();
      await expect(protocol.request(
        timedRequestId,
        { requestId: timedRequestId },
        1,
        (value) => value,
      )).resolves.toEqual({ status: 'timed_out' });
      const invalidRequestId = randomUUID();
      await writeAtomicJson(path.join(directory, 'copilot', 'responses', `${invalidRequestId}.json`), {
        schemaVersion: 'interview-coach-candidate-response/v1',
        requestId: randomUUID(),
        answer: 'Wrong correlation ID.',
      });
      await expect(protocol.request(
        invalidRequestId,
        { requestId: invalidRequestId },
        0,
        (value) => {
          assertCandidateResponse(value, invalidRequestId);
          return value;
        },
      )).rejects.toThrow();
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});

describe('evaluation isolation, credentials, and comparison', () => {
  it('resolves endpoint credentials through a fake secret store', async () => {
    const endpoint = 'https://resource.services.ai.azure.com/openai/v1';
    const store = new FakeSecretStore();
    const canonical = canonicalConnectionEndpoint('foundry', endpoint);
    await store.set(connectionSecretTarget('foundry', canonical), 'synthetic-key-value');
    const credentials = new WindowsEvaluationCredentials('unused', store);
    const resolved = await credentials.resolve(endpoint);
    expect(resolved.foundryKey).toBe('synthetic-key-value');
    expect(JSON.stringify(redactEvaluationData({ key: resolved.foundryKey }, [resolved.foundryKey])))
      .not.toContain('synthetic-key-value');
  });

  it('keeps each scenario asset profile separate', async () => {
    const directory = path.join(root, 'desktop', `.test-evaluation-assets-${randomUUID()}`);
    const first = path.join(directory, 'case-01', 'profile');
    const second = path.join(directory, 'case-02', 'profile');
    try {
      await Promise.all([
        new AgentAssetStore(defaultAssets, first).initialize(),
        new AgentAssetStore(defaultAssets, second).initialize(),
      ]);
      const agentFile = path.join(first, 'agents', 'interviewer.agent.md');
      const originalFirst = await fs.readFile(agentFile, 'utf8');
      const originalSecond = await fs.readFile(path.join(second, 'agents', 'interviewer.agent.md'), 'utf8');
      await fs.writeFile(agentFile, `${originalFirst}\nscenario-local-change\n`, 'utf8');
      expect(await fs.readFile(path.join(second, 'agents', 'interviewer.agent.md'), 'utf8')).toBe(originalSecond);
      expect(await fs.readFile(agentFile, 'utf8')).toContain('scenario-local-change');
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it('limits parallel scenarios and keeps each output isolated', async () => {
    const directory = path.join(root, 'desktop', `.test-evaluation-concurrency-${randomUUID()}`);
    let active = 0;
    let maximum = 0;
    const scenarios = ['case-01', 'case-02', 'case-03'];
    try {
      const results = await mapWithConcurrency(scenarios, 2, async (id) => {
        active += 1;
        maximum = Math.max(maximum, active);
        const outputDirectory = path.join(directory, id);
        await fs.mkdir(outputDirectory, { recursive: true });
        await new Promise((resolve) => setTimeout(resolve, 20));
        await fs.writeFile(path.join(outputDirectory, 'state.json'), id, 'utf8');
        active -= 1;
        return id;
      });
      expect(results).toEqual(scenarios);
      expect(maximum).toBe(2);
      for (const id of scenarios) {
        expect(await fs.readFile(path.join(directory, id, 'state.json'), 'utf8')).toBe(id);
      }
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it('redacts credentials and compares repeated baseline and candidate runs', async () => {
    const secret = 'never-write-this-key';
    const redacted = redactEvaluationData({
      apiKey: secret,
      message: `Failure contained ${secret}.`,
      headers: { authorization: 'Bearer another-secret' },
    }, [secret]);
    expect(JSON.stringify(redacted)).not.toContain(secret);
    expect(JSON.stringify(redacted)).not.toContain('another-secret');
    expect(evaluationUrlHash('https://example.com/a')).toMatch(/^[a-f0-9]{64}$/);

    const result = (
      score: number,
      urlHash: string,
      contentHash = 'content',
      focusScore = 7,
      questionScore = 8,
    ) => ({
      scenarioId: 'case-01',
      status: 'completed',
      company: 'Example',
      role: 'Product manager',
      roleSentToEngine: 'Product manager, senior level',
      level: 'senior',
      stage: 'Hiring manager',
      mode: 'full',
      questionBudget: 2,
      responsePathPlan: ['complete', 'irrelevant'],
      judgment: { overallScore: score },
      questionJudgments: [{
        questionId: 'q-1',
        judgment: {
          dimensions: {
            focusSelection: { score: focusScore },
            questionGeneration: { score: questionScore },
          },
        },
      }],
      sources: [{ urlHash, contentHash }],
      failures: [],
    });
    const report = (runId: string, variant: 'baseline' | 'candidate', scores: unknown[]) => ({
      runId,
      variant,
      scenarioRevision: 'a'.repeat(64),
      configuredEngineModelId: 'model-1',
      engineSourceHash: 'b'.repeat(64),
      engineEndpointHash: 'c'.repeat(64),
      decisionEndpointHash: null,
      decisionDeployment: null,
      decisionEnabled: false,
      maxTurns: 2,
      scenarioResults: scores,
    });
    const comparison = compareEvaluationReports(
      [
        report(randomUUID(), 'baseline', [result(6, 'same', 'content', 5, 6)]) as never,
        report(randomUUID(), 'baseline', [result(8, 'same', 'content', 7, 8)]) as never,
      ],
      [report(randomUUID(), 'candidate', [result(9, 'new', 'content', 9, 10)]) as never],
    );
    expect(comparison.scenarios[0]).toMatchObject({
      baselineScores: { mean: 7, min: 6, max: 8 },
      candidateScores: { mean: 9, min: 9, max: 9 },
      meanScoreDelta: 2,
      baselineFocusSelectionScores: { mean: 6, min: 5, max: 7, values: [5, 7] },
      candidateFocusSelectionScores: { mean: 9, min: 9, max: 9, values: [9] },
      meanFocusSelectionScoreDelta: 3,
      baselineQuestionGenerationScores: { mean: 7, min: 6, max: 8, values: [6, 8] },
      candidateQuestionGenerationScores: { mean: 10, min: 10, max: 10, values: [10] },
      meanQuestionGenerationScoreDelta: 3,
      sourceUrlHashesAdded: ['new'],
      sourceUrlHashesRemoved: ['same'],
    });
    const outputDirectory = path.join(root, 'desktop', `.test-evaluation-comparison-${randomUUID()}`);
    try {
      const reportId = await writeComparison(outputDirectory, comparison);
      const markdown = await fs.readFile(path.join(outputDirectory, 'reports', `${reportId}.md`), 'utf8');
      expect(markdown).toContain('Baseline focus');
      expect(markdown).toContain('Candidate focus');
      expect(markdown).toContain('Baseline question generation');
      expect(markdown).toContain('Candidate question generation');
      expect(markdown).toContain('6.00 [5.00–7.00]');
      expect(markdown).toContain('7.00 [6.00–8.00]');
      expect(markdown).toContain('3.00');
    } finally {
      await fs.rm(outputDirectory, { recursive: true, force: true });
    }
    const contentComparison = compareEvaluationReports(
      [report(randomUUID(), 'baseline', [result(7, 'same', 'old-content')]) as never],
      [report(randomUUID(), 'candidate', [result(7, 'same', 'new-content')]) as never],
    );
    expect(contentComparison.scenarios[0].sourceContentChanges).toEqual([{
      urlHash: 'same',
      baselineContentHashes: ['old-content'],
      candidateContentHashes: ['new-content'],
    }]);
    expect(() => compareEvaluationReports(
      [report(randomUUID(), 'baseline', [result(7, 'same')]) as never],
      [report(randomUUID(), 'candidate', [{ ...result(7, 'same'), questionBudget: 1 }]) as never],
    )).toThrow(/compatible|different scenario/i);
  });
});

describe('production runtime lifecycle test with fake adapters', () => {
  it('prepares, submits, probes, prefetches, coaches, and reviews in one interview', async () => {
    const directory = path.join(root, 'desktop', `.test-evaluation-runtime-${randomUUID()}`);
    const assets = new AgentAssetStore(defaultAssets, path.join(directory, 'profile'));
    await assets.initialize();
    const runtime = new AgentRuntime(assets, createFixtureAgentAdapters(), 'fixture');
    const interviewId = randomUUID();
    let prepared: Awaited<ReturnType<AgentRuntime['prepare']>> | null = null;
    try {
      prepared = await runtime.prepare({
        interviewId,
        publicContext: { company: 'Synthetic company', role: 'Product manager, senior level' },
        interviewType: 'Hiring manager',
        brief: 'Synthetic scenario.',
        questionCount: 2,
        publicLinks: [],
        privateExcerpts: [],
        providerSettings,
      });
      expect(prepared.questions).toHaveLength(1);
      const question = prepared.questions[0];
      const turn: SubmittedTurn = {
        interviewId,
        turnId: randomUUID(),
        question: { id: question.id, text: question.text },
        rubric: question.anchors,
        committedAnswer: { version: randomUUID(), text: 'I made a decision and measured its result.' },
        evidenceRevision: prepared.evidenceRevision,
        bundleRevision: prepared.bundleRevision,
        rubricVersion: prepared.rubricVersion,
      };
      const probe = await runtime.submitTurn(turn);
      expect(probe.status).toBe('completed');
      expect(await runtime.coachCoverage(turn)).not.toBeNull();
      const prefetched = await runtime.prefetch({
        interviewId,
        bundleRevision: prepared.bundleRevision,
        evidenceRevision: prepared.evidenceRevision,
        rubricVersion: prepared.rubricVersion,
        afterQuestionId: question.id,
        sequence: 1,
      });
      expect(prefetched.status).toBe('completed');
      expect(prefetched.question).not.toBeNull();
      const review = await runtime.review({
        interviewId,
        bundleRevision: prepared.bundleRevision,
        evidenceRevision: prepared.evidenceRevision,
        rubricVersion: prepared.rubricVersion,
      });
      expect(review).not.toBeNull();
    } finally {
      runtime.closeInterview(interviewId);
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});
