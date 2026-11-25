import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import type { SubmittedTurn } from '@agent-core';
import { createActivityRecorder } from './activity';
import { AgentAssetStore, OPERATION_DEADLINES } from './agent-assets';
import { AgentRuntime } from './agent-runtime';
import { canonicalConnectionEndpoint, connectionSecretTarget } from './connection-keys';
import {
  assertCandidateRequest,
  assertCandidateResponse,
  assertCoachFeedbackJudgeRequest,
  assertCoachFeedbackJudgment,
  assertCoachGuidanceJudgeRequest,
  assertCoachGuidanceJudgment,
  assertEvaluationJudgment,
  assertQuestionJudgeRequest,
  assertQuestionJudgment,
  personaTargetForResponsePath,
  scenarioSetRevision,
  type EvaluationScenario,
} from './evaluation/contracts';
import {
  appendBaseQuestionToLedger,
  appendFollowUpToLedger,
  assertQuestionJudgeResponse,
  baseQuestionToPrefetch,
  compareEvaluationReports,
  canRetryFailedPrepare,
  createCandidateRequest,
  createCoachFeedbackJudgeRequest,
  createCoachGuidanceAskRequest,
  createCoachGuidanceJudgeRequest,
  createQuestionJudgeRequest,
  EVALUATION_ENGINE_SOURCE_PATHS,
  evaluationEngineSourceHash,
  evaluationUrlHash,
  decisionTraceFromActivities,
  loadScenarioSet,
  makePrepareRequest,
  mapWithConcurrency,
  nextQuestionFromLedger,
  redactEvaluationData,
  responsePathForLedgerEntry,
  selectEvaluationScenarios,
  assertResumeIdentity,
  WindowsEvaluationCredentials,
  type EvaluationQuestionLedgerEntry,
  type EvaluationTurn,
  type ScenarioState,
  type RunManifest,
  requestCoachFeedbackJudgment,
  requestCoachGuidance,
  requestCoachGuidanceJudgment,
  loadScenarioState,
  transcriptJudgeRequest,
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

function fakeExpandedQuestionJudgment(
  requestId: string,
  companyEvidence: 'available' | 'unavailable' = 'unavailable',
) {
  const dimension = {
    score: 8,
    evidenceRefs: ['context:role'],
    uncertainty: 'The available role evidence is limited.',
    rationale: 'The score is supported by the supplied role.',
    classification: 'relevant',
  };
  const availableCompanyEvidence = companyEvidence === 'available';
  return {
    schemaVersion: 'interview-coach-judge-response/v2',
    phase: 'question',
    requestId,
    modelJudgment: true,
    judgeModelId: null,
    overallScore: 8,
    dimensions: {
      focusSelection: {
        score: 8,
        evidenceRefs: ['rubric:focus-1'],
        uncertainty: 'The rubric is concise.',
        rationale: 'The selected focus is appropriate.',
        classification: 'appropriate',
      },
      roleRelevance: dimension,
      companyRelevance: availableCompanyEvidence ? {
        score: 7,
        evidenceRefs: ['research:style-source'],
        uncertainty: 'The source describes one interview format.',
        rationale: 'The question aligns with the documented interview format.',
        classification: 'relevant',
      } : {
        score: null,
        evidenceRefs: [],
        uncertainty: 'No usable company interview-style source was found.',
        rationale: 'Company relevance is unknown without usable evidence.',
        classification: 'unknown',
      },
      selectedFocusRelevance: {
        ...dimension,
        evidenceRefs: ['question:q-1', 'rubric:focus-1', 'context:role'],
      },
      questionGeneration: {
        score: 8,
        evidenceRefs: ['question:q-1', 'rubric:focus-1'],
        uncertainty: 'The question has one main interpretation.',
        rationale: 'The question is clear and answerable.',
      },
    },
    companyEvidence: availableCompanyEvidence ? {
      status: 'available',
      researchStatus: 'completed',
      provenance: [{
        basis: 'researched',
        sourceType: 'official_company',
        scope: 'role_and_stage',
        sourceId: 'style-source',
        title: 'Interview guidance',
        url: 'https://example.com/interview-guidance',
        evidence: 'Candidates discuss product decisions in a structured interview.',
        claimId: null,
      }],
    } : { status: 'unavailable', researchStatus: 'completed', provenance: [] },
    recommendations: [],
  };
}

function fakeCoachFeedbackJudgment(requestId: string, turnId: string, answerVersion: string) {
  const dimension = {
    score: 8,
    evidenceRefs: ['answer:answer-v1', 'feedback:strength'],
    uncertainty: 'The available evidence is concise.',
    rationale: 'The Coach feedback is evaluated against the actual answer.',
  };
  return {
    schemaVersion: 'interview-coach-coach-feedback-judge-response/v1',
    phase: 'coach_feedback',
    requestId,
    turnId,
    answerVersion,
    modelJudgment: true,
    judgeModelId: null,
    overallScore: 8,
    dimensions: {
      strengths: dimension,
      gaps: dimension,
      actionability: dimension,
      calibration: dimension,
    },
  };
}

function fakeCoachGuidanceJudgment(requestId: string, questionId: string) {
  const dimension = {
    score: 8,
    evidenceRefs: ['question:guidance-question', 'rubric:guidance-anchor'],
    uncertainty: 'The available role evidence is limited.',
    rationale: 'The advice is relevant and practical.',
  };
  return {
    schemaVersion: 'interview-coach-coach-guidance-judge-response/v1',
    phase: 'coach_guidance',
    requestId,
    questionId,
    modelJudgment: true,
    judgeModelId: null,
    overallScore: 8,
    dimensions: {
      relevance: dimension,
      practicalUsefulness: dimension,
      grounding: dimension,
      noInventedExperienceOrScriptedAnswer: dimension,
    },
  };
}

async function makeCoachFeedbackResumeState(runDirectory: string) {
  const scenario = JSON.parse(await fs.readFile(
    path.join(root, 'evaluation', 'scenarios', 'v1', 'case-01.json'),
    'utf8',
  )) as EvaluationScenario;
  const interviewId = randomUUID();
  const question = {
    id: 'resume-question',
    text: 'How did you decide what to ship?',
    competency: 'Product strategy',
    difficulty: 'intermediate' as const,
    claimIds: [],
    generic: true,
    followUpIntent: null,
    anchors: [{
      id: 'resume-anchor',
      label: 'Decision',
      coveredWhen: 'Explains the options and choice.',
      partialWhen: 'Names one factor.',
    }],
  };
  const turn: EvaluationTurn = {
    submittedTurn: {
      interviewId,
      turnId: 'resume-turn',
      question: { id: question.id, text: question.text },
      rubric: question.anchors,
      committedAnswer: { version: 'resume-answer-v2', text: 'The exact saved answer.' },
      evidenceRevision: 'resume-evidence',
      bundleRevision: 'resume-bundle',
      rubricVersion: 'resume-rubric',
    },
    responsePath: 'complete',
    personaTarget: 'excellent',
    probe: null,
    coveredAnchorIds: [],
    coachObservationStatus: 'completed',
    coachObservations: [],
    coachFeedbackStatus: 'completed',
    coachOperationStatus: 'completed',
    coachFeedback: { strength: null, improvement: null },
    coachFeedbackJudgmentStatus: 'pending',
    coachFeedbackJudgment: null,
  };
  const requestId = randomUUID();
  const request = createCoachFeedbackJudgeRequest(turn, requestId);
  const questionJudgment = fakeQuestionJudgment(randomUUID());
  const coachGuidanceJudgment = fakeCoachGuidanceJudgment(randomUUID(), question.id);
  const ledger: EvaluationQuestionLedgerEntry[] = [{
    questionId: question.id,
    type: 'base',
    baseQuestionId: question.id,
    baseIndex: 0,
    completedAnswer: turn.submittedTurn.committedAnswer.text,
    turnId: turn.submittedTurn.turnId,
    personaTarget: 'excellent',
  }];
  const state = {
    schemaVersion: 'interview-coach-scenario-state/v1',
    scenario,
    result: {
      schemaVersion: 'interview-coach-engine-result/v1',
      scenarioId: scenario.id,
      backend: 'foundry',
      status: 'awaiting_copilot',
      questions: [question],
      turns: [turn],
      failures: [],
      questionLedger: ledger,
      questionJudgments: [{
        questionId: question.id,
        baseQuestionId: question.id,
        type: 'base',
        judgment: questionJudgment,
      }],
      coachGuidance: [{
        questionId: question.id,
        askRequestId: randomUUID(),
        operationStatus: 'completed',
        guidanceText: 'Use the rubric to explain your approach.',
        judgmentStatus: 'scored',
        judgment: coachGuidanceJudgment,
      }],
      coachFeedbackCoverage: { eligible: 1, scored: 0, pending: 1, unavailable: 0 },
      coachGuidanceCoverage: { eligible: 1, scored: 1, pending: 0, unavailable: 0 },
      pendingRequestId: requestId,
      updatedAt: new Date().toISOString(),
    },
    interviewId,
    questions: [question],
    questionLedger: ledger,
    pending: {
      kind: 'coach_feedback',
      requestId,
      request,
      turnId: turn.submittedTurn.turnId,
      answerVersion: turn.submittedTurn.committedAnswer.version,
    },
    maxTurns: 1,
    request: {},
    rubricVersion: 'resume-rubric',
    sources: [],
    warnings: [],
  } as unknown as ScenarioState;
  return { scenario, state, turn, request, requestId };
}

async function makeCoachGuidanceState(runDirectory: string, withPendingJudgment = false) {
  const scenario = JSON.parse(await fs.readFile(
    path.join(root, 'evaluation', 'scenarios', 'v1', 'case-01.json'),
    'utf8',
  )) as EvaluationScenario;
  const interviewId = randomUUID();
  const question = {
    id: 'guidance-question',
    text: 'How did you decide which project to prioritize?',
    competency: 'Product strategy',
    difficulty: 'intermediate' as const,
    claimIds: [],
    generic: true,
    followUpIntent: null,
    anchors: [{
      id: 'guidance-anchor',
      label: 'Decision rationale',
      coveredWhen: 'Explains criteria and trade-offs.',
      partialWhen: 'Names one factor.',
    }],
  };
  const ledger: EvaluationQuestionLedgerEntry[] = [{
    questionId: question.id,
    type: 'base',
    baseQuestionId: question.id,
    baseIndex: 0,
    completedAnswer: null,
    turnId: null,
    personaTarget: 'excellent',
  }];
  const requestId = randomUUID();
  const guidanceText = 'Describe your decision criteria, trade-offs, and outcome.';
  const state = {
    schemaVersion: 'interview-coach-scenario-state/v1',
    scenario,
    result: {
      schemaVersion: 'interview-coach-engine-result/v1',
      scenarioId: scenario.id,
      backend: 'foundry',
      status: withPendingJudgment ? 'awaiting_copilot' : 'running',
      bundleRevision: 'guidance-bundle',
      evidenceRevision: 'guidance-evidence',
      roleSentToEngine: 'Synthetic product manager',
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
        id: 'public-source',
        title: 'Public role details',
        url: 'https://example.com/role',
        urlHash: 'url-hash',
        contentHash: 'content-hash',
        text: 'The role leads product strategy and roadmap decisions.',
      }],
      questions: [question],
      turns: [],
      failures: [],
      questionLedger: ledger,
      questionJudgments: [{
        questionId: question.id,
        baseQuestionId: question.id,
        type: 'base',
        judgment: fakeQuestionJudgment(randomUUID()),
      }],
      coachGuidance: withPendingJudgment ? [{
        questionId: question.id,
        askRequestId: randomUUID(),
        operationStatus: 'completed',
        guidanceText,
        judgmentStatus: 'pending',
        judgment: null,
      }] : [],
      coachFeedbackCoverage: { eligible: 0, scored: 0, pending: 0, unavailable: 0 },
      coachGuidanceCoverage: withPendingJudgment
        ? { eligible: 1, scored: 0, pending: 1, unavailable: 0 }
        : { eligible: 0, scored: 0, pending: 0, unavailable: 0 },
      pendingRequestId: withPendingJudgment ? requestId : null,
      updatedAt: new Date().toISOString(),
    },
    interviewId,
    questions: [question],
    questionLedger: ledger,
    pending: withPendingJudgment ? {
      kind: 'coach_guidance',
      requestId,
      request: null as unknown,
      questionId: question.id,
    } : null,
    maxTurns: 1,
    request: {},
    rubricVersion: 'guidance-rubric',
    sources: [],
    warnings: [],
  } as unknown as ScenarioState;
  if (withPendingJudgment) {
    const guidanceRecord = state.result.coachGuidance[0];
    state.pending!.request = createCoachGuidanceJudgeRequest(
      state,
      question,
      guidanceRecord.guidanceText!,
      requestId,
    );
  }
  return { scenario, state, question, requestId, guidanceText };
}

describe('evaluation contracts and protocol', () => {
  it('records not-called, failed, and unavailable Decision traces with safe timing fields', () => {
    expect(decisionTraceFromActivities([])).toEqual({
      status: 'not_called',
      startedAt: null,
      endedAt: null,
      durationMs: null,
      source: null,
      operation: null,
      errorCode: null,
    });

    const recorder = createActivityRecorder({
      kind: 'turn',
      interviewId: 'interview-1',
      turnId: 'turn-1',
    });
    const startedAt = new Date(Date.now() - 3).toISOString();
    const endedAt = new Date().toISOString();
    const failed = recorder.start('tool', 'decision-api').fail('provider_unavailable', {
      decisionStatus: 'failed',
      decisionSource: 'decision-api',
      decisionOperation: 'classify',
      decisionStartedAt: startedAt,
      decisionEndedAt: endedAt,
      decisionDurationMs: 3,
      decisionErrorCode: 'provider_unavailable',
    });
    expect(decisionTraceFromActivities([failed])).toEqual({
      status: 'failed',
      startedAt,
      endedAt,
      durationMs: 3,
      source: 'decision-api',
      operation: 'classify',
      errorCode: 'provider_unavailable',
    });

    const unavailable = recorder.start('tool', 'decision-api').fail('invalid_request', {
      decisionStatus: 'unavailable',
      decisionOperation: 'classify',
      decisionStartedAt: startedAt,
      decisionEndedAt: endedAt,
      decisionDurationMs: 3,
      decisionErrorCode: 'invalid_request',
    });
    expect(decisionTraceFromActivities([unavailable])).toMatchObject({
      status: 'unavailable',
      source: null,
      operation: 'classify',
      errorCode: 'invalid_request',
      durationMs: 3,
    });
  });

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
    expect(ajv.validate('https://interview-coach.local/schemas/candidate-request-v2.json', {
      schemaVersion: 'interview-coach-candidate-request/v2',
      requestId,
      question: 'A generated question.',
      responsePath: 'complete',
      instructions: 'Answer the current question only.',
    })).toBe(true);
    expect(ajv.validate('https://interview-coach.local/schemas/judge-response-v1.json', fakeQuestionJudgment(requestId)))
      .toBe(true);
    expect(ajv.validate('https://interview-coach.local/schemas/judge-response-v1.json', fakeJudgment(requestId)))
      .toBe(true);
    expect(ajv.validate(
      'https://interview-coach.local/schemas/coach-feedback-judge-response-v1.json',
      fakeCoachFeedbackJudgment(requestId, 'turn-1', 'answer-v1'),
    )).toBe(true);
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
    const filteredScenarios = selectEvaluationScenarios(scenarios, ['case-02', 'case-06']);
    expect(filteredScenarios.map(({ id }) => id)).toEqual(['case-02', 'case-06']);
    expect(scenarioSetRevision(filteredScenarios)).not.toBe(scenarioSetRevision(scenarios));
    expect(() => selectEvaluationScenarios(scenarios, ['case-02', 'case-02'])).toThrow(/unique/i);
    expect(() => selectEvaluationScenarios(scenarios, ['case-99'])).toThrow(/unknown/i);
    for (const scenario of scenarios) {
      expect(scenario).not.toHaveProperty('candidateBackground');
      expect(scenario).not.toHaveProperty('focus');
      expect(scenario).not.toHaveProperty('topics');
    }
  });

  it('loads the focused-v1 Microsoft and Google principal hiring-manager cases', async () => {
    const scenarios = await loadScenarioSet(
      path.join(root, 'evaluation', 'scenarios', 'focused-v1'),
      path.join(schemaDirectory, 'scenario-v1.schema.json'),
      'focused-v1',
    );
    expect(scenarios.map(({ id }) => id)).toEqual(['case-01', 'case-02']);
    expect(scenarios).toMatchObject([
      {
        company: 'Microsoft',
        role: 'Product manager',
        level: 'principal',
        stage: 'Hiring manager',
        mode: 'full',
        questionCount: 3,
        responsePaths: ['complete', 'vague', 'irrelevant'],
      },
      {
        company: 'Google',
        role: 'Product manager',
        level: 'principal',
        stage: 'Hiring manager',
        mode: 'full',
        questionCount: 3,
        responsePaths: ['complete', 'vague', 'irrelevant'],
      },
    ]);
    expect(scenarioSetRevision(scenarios, 'focused-v1')).toMatch(/^[a-f0-9]{64}$/);
    expect(scenarioSetRevision(scenarios, 'focused-v1')).not.toBe(scenarioSetRevision(scenarios));
    for (const scenario of scenarios) {
      expect(scenario.questionCount).toBeLessThanOrEqual(3);
      expect(scenario).not.toHaveProperty('candidateBackground');
      expect(scenario).not.toHaveProperty('focus');
      expect(scenario).not.toHaveProperty('topics');
    }
    await expect(loadScenarioSet(
      path.join(root, 'evaluation', 'scenarios', 'v1'),
      path.join(schemaDirectory, 'scenario-v1.schema.json'),
      'focused-v1',
    )).rejects.toThrow(/focused-v1/);
  });

  it('creates behavior-only candidate requests with no prepared background or prior interview history', async () => {
    const request = createCandidateRequest({
      id: 'q-1',
      text: 'How did you decide which project to prioritize?',
      competency: 'Product strategy',
      difficulty: 'intermediate',
      claimIds: [],
      generic: true,
      followUpIntent: null,
      anchors: [{ id: 'a-1', label: 'Decision', coveredWhen: 'Explains the choice', partialWhen: 'Gives partial context' }],
    }, 'complete');
    expect(Object.keys(request).sort()).toEqual([
      'instructions', 'question', 'requestId', 'responsePath', 'schemaVersion',
    ]);
    expect(JSON.stringify(request)).not.toContain('Product strategy');
    expect(JSON.stringify(request)).not.toContain('a-1');
    expect(JSON.stringify(request)).not.toContain('company');
    expect(request.instructions).toContain('Use only the current question');
    expect(request.instructions).toContain('prepared candidate background');
    expect(request).not.toHaveProperty('conversation');
    expect(request).not.toHaveProperty('stage');
    expect(() => assertCandidateRequest(request)).not.toThrow();
    expect(() => assertCandidateRequest({ ...request, rubric: [] })).toThrow();
    const schema = JSON.parse(await fs.readFile(path.join(schemaDirectory, 'candidate-request-v2.schema.json'), 'utf8'));
    expect(new Ajv2020({ strict: false, logger: false }).validate(schema, request)).toBe(true);
    const response = {
      schemaVersion: 'interview-coach-candidate-response/v1',
      requestId: request.requestId,
      answer: 'I compared the options and selected one project.',
    };
    expect(() => assertCandidateResponse(response, request.requestId)).not.toThrow();
    expect(() => assertCandidateResponse({ ...response, requestId: randomUUID() }, request.requestId)).toThrow();
    expect({
      complete: personaTargetForResponsePath('complete'),
      incomplete: personaTargetForResponsePath('incomplete'),
      vague: personaTargetForResponsePath('vague'),
      irrelevant: personaTargetForResponsePath('irrelevant'),
    }).toEqual({
      complete: 'excellent',
      incomplete: 'adequate',
      vague: 'adequate',
      irrelevant: 'off-target',
    });
  });

  it('validates judge dimensions, model judgment, evidence, and request correlation', () => {
    const requestId = randomUUID();
    const judgment = fakeJudgment(requestId);
    expect(() => assertEvaluationJudgment(judgment, requestId)).not.toThrow();
    expect(() => assertEvaluationJudgment({ ...judgment, requestId: randomUUID() }, requestId)).toThrow();
    expect(() => assertQuestionJudgment(fakeQuestionJudgment(requestId), requestId)).not.toThrow();
    const expandedJudgment = fakeExpandedQuestionJudgment(requestId);
    expect(() => assertQuestionJudgment(expandedJudgment, requestId)).not.toThrow();
    expect(() => assertQuestionJudgment({
      ...expandedJudgment,
      companyEvidence: {
        status: 'unavailable',
        researchStatus: 'completed',
        provenance: [],
      },
      dimensions: {
        ...expandedJudgment.dimensions,
        companyRelevance: {
          ...expandedJudgment.dimensions.companyRelevance,
          score: 3,
          classification: 'unknown',
        },
      },
    }, requestId)).toThrow(/company relevance/i);
    expect(() => assertQuestionJudgment({
      ...judgment,
      phase: 'question',
    }, requestId)).toThrow();
  });

  it('creates an answer-blind v2 request and requires sourced company evidence for company scores', async () => {
    const requestId = randomUUID();
    const question = {
      id: 'q-1',
      text: 'How did you decide which project to prioritize?',
      competency: 'Product strategy',
      difficulty: 'intermediate' as const,
      claimIds: [],
      generic: true,
      followUpIntent: null,
      anchors: [{ id: 'focus-1', label: 'Decision', coveredWhen: 'Explains tradeoffs', partialWhen: 'Names one factor' }],
    };
    const request = createQuestionJudgeRequest({
      role: 'Senior product manager',
      company: 'Example',
      stage: 'Hiring manager',
      level: 'senior',
    }, question, requestId);
    expect(request.phase).toBe('question');
    expect(Object.keys(request).sort()).toEqual([
      'companyEvidenceStatus', 'context', 'instructions', 'modelJudgment', 'phase',
      'question', 'requestId', 'responseContract', 'roleBrief', 'rubric', 'schemaVersion',
      'selectedFocus', 'sources',
    ]);
    expect(request.selectedFocus).toEqual({
      competency: 'Product strategy',
      claimIds: [],
      generic: true,
    });
    expect(request.companyEvidenceStatus).toBe('research_required');
    expect(request.roleBrief).toBeNull();
    expect(request.sources).toEqual([]);
    expect(JSON.stringify(request)).not.toContain('Lead product strategy');
    expect(JSON.stringify(request)).not.toContain('Role page');
    expect(request.instructions).toContain('Never infer company relevance from the company name.');
    expect(request.instructions).toContain('independent public research');
    expect(request.instructions).toContain('companyEvidence.provenance');
    expect(request.instructions).toContain('role brief and its research sources are intentionally omitted');
    expect(request.instructions).toContain('Do not suggest topics');
    expect(request).not.toHaveProperty('transcript');
    expect(request).not.toHaveProperty('candidate');
    expect(request).not.toHaveProperty('coaching');
    expect(request).not.toHaveProperty('personaTarget');
    expect(request).not.toHaveProperty('responsePath');
    const schema = JSON.parse(await fs.readFile(path.join(schemaDirectory, 'judge-request-v2.schema.json'), 'utf8'));
    const requestValidator = new Ajv2020({ strict: false, logger: false }).compile(schema);
    if (!requestValidator(request)) throw new Error(JSON.stringify(requestValidator.errors));
    expect(() => assertQuestionJudgeRequest(request)).not.toThrow();
    expect(() => assertQuestionJudgeRequest({
      ...request,
      roleBrief: { roleScope: 'interviewer evidence must not reach the judge' },
    })).toThrow();
    expect(() => assertQuestionJudgeRequest({
      ...request,
      sources: [{
        id: 'interviewer-source',
        title: 'Source title',
        url: 'https://example.test/source',
        urlHash: 'url-hash',
        contentHash: 'content-hash',
        text: 'interviewer evidence must not reach the judge',
      }],
    })).toThrow();
    expect(() => assertQuestionJudgeRequest({
      ...request,
      selectedFocus: { ...request.selectedFocus, claimIds: ['interviewer-claim'] },
    })).toThrow();
    const noCompanyRequest = createQuestionJudgeRequest({
      role: 'Senior product manager',
      company: null,
      stage: 'Hiring manager',
      level: null,
    }, question, randomUUID());
    expect(noCompanyRequest.companyEvidenceStatus).toBe('unavailable');
    expect(() => assertQuestionJudgeRequest(noCompanyRequest)).not.toThrow();

    const responseSchema = JSON.parse(await fs.readFile(
      path.join(schemaDirectory, 'judge-response-v2.schema.json'),
      'utf8',
    ));
    const unknownCompanyJudgment = fakeExpandedQuestionJudgment(requestId);
    unknownCompanyJudgment.dimensions.roleRelevance.evidenceRefs = [
      'context:role',
    ];
    unknownCompanyJudgment.dimensions.selectedFocusRelevance.evidenceRefs = [
      'question:q-1', 'rubric:focus-1', 'context:role',
    ];
    unknownCompanyJudgment.dimensions.questionGeneration.evidenceRefs = [
      'question:q-1', 'rubric:focus-1',
    ];
    const responseValidator = new Ajv2020({ strict: false, logger: false }).compile(responseSchema);
    if (!responseValidator(unknownCompanyJudgment)) {
      throw new Error(JSON.stringify(responseValidator.errors));
    }
    expect(() => assertQuestionJudgeResponse(
      unknownCompanyJudgment,
      request,
      requestId,
    )).not.toThrow();
    expect(() => assertQuestionJudgeResponse({
      ...unknownCompanyJudgment,
      dimensions: {
        ...unknownCompanyJudgment.dimensions,
        companyRelevance: {
          ...unknownCompanyJudgment.dimensions.companyRelevance,
          score: 5,
          evidenceRefs: ['company:Example'],
          classification: 'relevant',
        },
      },
    }, request, requestId)).toThrow(/company relevance/i);

    const researchedCompanyJudgment = fakeExpandedQuestionJudgment(requestId, 'available');
    researchedCompanyJudgment.dimensions.roleRelevance.evidenceRefs = [
      'context:role',
    ];
    researchedCompanyJudgment.dimensions.selectedFocusRelevance.evidenceRefs = [
      'question:q-1', 'rubric:focus-1', 'context:role',
    ];
    researchedCompanyJudgment.dimensions.questionGeneration.evidenceRefs = [
      'question:q-1', 'rubric:focus-1',
    ];
    expect(new Ajv2020({ strict: false, logger: false }).validate(
      responseSchema,
      researchedCompanyJudgment,
    )).toBe(true);
    expect(() => assertQuestionJudgeResponse(
      researchedCompanyJudgment,
      request,
      requestId,
    )).not.toThrow();
    const candidateRequest = createCandidateRequest({
      id: 'q-1',
      text: 'How did you decide which project to prioritize?',
      competency: 'Product strategy',
      difficulty: 'intermediate',
      claimIds: [],
      generic: true,
      followUpIntent: null,
      anchors: [{
        id: 'focus-1',
        label: 'Decision',
        coveredWhen: 'Explains tradeoffs',
        partialWhen: 'Names one factor',
      }],
    }, 'complete');
    expect(candidateRequest).not.toHaveProperty('companyEvidence');
    expect(candidateRequest).not.toHaveProperty('sources');
    expect(JSON.stringify(candidateRequest)).not.toContain('style-source');
    expect(JSON.stringify(candidateRequest)).not.toContain('Interview guidance');
  });

  it('creates a pre-answer guidance judge request grounded in the question rubric and evidence only', async () => {
    const directory = path.join(root, 'desktop', `.test-coach-guidance-contract-${randomUUID()}`);
    const { state, question } = await makeCoachGuidanceState(directory);
    const guidance = 'Use the rubric to explain your criteria and trade-offs.';
    const requestId = randomUUID();
    const askRequest = createCoachGuidanceAskRequest(state, question, randomUUID());
    const request = createCoachGuidanceJudgeRequest(state, question, guidance, requestId);
    expect(askRequest.message).toBe(
      'How should I answer this question? Give an approach, not a scripted answer.',
    );
    expect(askRequest.history).toBeUndefined();
    expect(request).toMatchObject({
      schemaVersion: 'interview-coach-coach-guidance-judge-request/v1',
      phase: 'coach_guidance',
      requestId,
      questionId: question.id,
      question: { id: question.id, text: question.text },
      rubric: question.anchors,
      guidance,
    });
    expect(request.instructions).toContain('practical usefulness');
    expect(request.instructions).toContain('invented candidate experience');
    expect(request.instructions).toContain('scripted answer');
    expect(Object.keys(request).sort()).toEqual([
      'context', 'guidance', 'instructions', 'modelJudgment', 'phase',
      'question', 'questionId', 'requestId', 'responseContract', 'roleBrief',
      'rubric', 'schemaVersion', 'sources',
    ]);
    expect(JSON.stringify(request)).not.toContain('personaTarget');
    expect(JSON.stringify(request)).not.toContain('responsePath');
    expect(JSON.stringify(request)).not.toContain('committedAnswer');
    expect(JSON.stringify(request)).not.toContain('Answer the visible question directly and completely');
    expect(JSON.stringify(request)).not.toContain('Use only the current question');
    expect(request.sources[0].text).toContain('product strategy');
    expect(request.rubric[0].coveredWhen).toContain('trade-offs');
    expect(() => assertCoachGuidanceJudgeRequest(request)).not.toThrow();

    const requestSchema = JSON.parse(await fs.readFile(
      path.join(schemaDirectory, 'coach-guidance-judge-request-v1.schema.json'),
      'utf8',
    ));
    expect(new Ajv2020({ strict: false, logger: false }).validate(requestSchema, request)).toBe(true);
    const emptyGuidanceRequest = createCoachGuidanceJudgeRequest(
      state,
      question,
      '',
      randomUUID(),
    );
    expect(() => assertCoachGuidanceJudgeRequest(emptyGuidanceRequest)).not.toThrow();
    expect(new Ajv2020({ strict: false, logger: false }).validate(requestSchema, emptyGuidanceRequest)).toBe(true);
    const response = fakeCoachGuidanceJudgment(requestId, question.id);
    expect(() => assertCoachGuidanceJudgment(response, requestId, question.id)).not.toThrow();
    expect(() => assertCoachGuidanceJudgment(response, requestId, 'different-question')).toThrow();
    const responseSchema = JSON.parse(await fs.readFile(
      path.join(schemaDirectory, 'coach-guidance-judge-response-v1.schema.json'),
      'utf8',
    ));
    expect(new Ajv2020({ strict: false, logger: false }).validate(responseSchema, response)).toBe(true);
    expect(() => assertCoachGuidanceJudgeRequest({ ...request, answer: 'Not allowed.' })).toThrow();
    expect(() => assertCoachGuidanceJudgeRequest({ ...request, guidance: 'x'.repeat(4001) })).toThrow();

    const candidateRequest = createCandidateRequest(question, 'complete');
    expect(JSON.stringify(candidateRequest)).not.toContain(guidance);
    expect(candidateRequest).not.toHaveProperty('guidance');
  });

  it('judges the actual Coach feedback against the exact committed answer and guide', async () => {
    const requestId = randomUUID();
    const interviewId = randomUUID();
    const observation = {
      id: 'turn-actual-1:tradeoff',
      answerId: 'turn-actual-1',
      questionId: 'q-actual',
      anchorId: 'tradeoff',
      rating: 'covered' as const,
      quote: 'This is',
      quoteRange: { start: 0, end: 7 },
      reason: 'The answer states a decision.',
      provenance: {
        operation: 'observe' as const,
        interviewId,
        requestId: randomUUID(),
        turnId: 'turn-actual-1',
        answerVersion: 'answer-actual-v3',
        evidenceRevision: 'evidence-v1',
        bundleRevision: 'bundle-v1',
        rubricVersion: 'rubric-v1',
        roleId: 'coach' as const,
        roleVersion: 'coach-v1',
        skillId: 'observe' as const,
        skillVersion: 'observe-v1',
        promptVersion: 'prompt-v1',
        schemaVersion: 'observe-v1',
      },
    };
    const turn: EvaluationTurn = {
      submittedTurn: {
        interviewId,
        turnId: 'turn-actual-1',
        question: { id: 'q-actual', text: 'How did you decide what to ship?' },
        rubric: [{
          id: 'tradeoff',
          label: 'Tradeoff',
          coveredWhen: 'Explains the options and decision.',
          partialWhen: 'Names one option.',
        }],
        committedAnswer: {
          version: 'answer-actual-v3',
          text: 'This is the committed answer, not the requested response path.',
        },
        evidenceRevision: 'evidence-v1',
        bundleRevision: 'bundle-v1',
        rubricVersion: 'rubric-v1',
      },
      responsePath: 'irrelevant',
      personaTarget: 'off-target',
      probe: null,
      coveredAnchorIds: [],
      coachObservationStatus: 'completed',
      coachObservations: [observation],
      coachFeedbackStatus: 'completed',
      coachOperationStatus: 'completed',
      coachFeedback: {
        strength: 'The answer describes a clear decision.',
        improvement: 'Add the measurable result.',
      },
      coachFeedbackJudgmentStatus: 'pending',
      coachFeedbackJudgment: null,
    };
    const request = createCoachFeedbackJudgeRequest(turn, requestId);
    expect(request).toMatchObject({
      requestId,
      turnId: 'turn-actual-1',
      answerVersion: 'answer-actual-v3',
      question: turn.submittedTurn.question,
      answer: turn.submittedTurn.committedAnswer.text,
      rubric: turn.submittedTurn.rubric,
      coachFeedback: turn.coachFeedback,
      observations: [observation],
      coachOperationStatus: 'completed',
    });
    expect(request).not.toHaveProperty('responsePath');
    expect(request).not.toHaveProperty('personaTarget');
    expect(request).not.toHaveProperty('candidateInstructions');
    expect(request.instructions).not.toContain('off-target');
    expect(() => assertCoachFeedbackJudgeRequest(request)).not.toThrow();
    const schema = JSON.parse(await fs.readFile(
      path.join(schemaDirectory, 'coach-feedback-judge-request-v1.schema.json'),
      'utf8',
    ));
    expect(new Ajv2020({ strict: false, logger: false }).validate(schema, request)).toBe(true);

    const judgment = fakeCoachFeedbackJudgment(requestId, 'turn-actual-1', 'answer-actual-v3');
    expect(() => assertCoachFeedbackJudgment(
      judgment, requestId, 'turn-actual-1', 'answer-actual-v3',
    )).not.toThrow();
    expect(() => assertCoachFeedbackJudgment(
      judgment, requestId, 'turn-actual-1', 'answer-requested-v1',
    )).toThrow();
  });

  it('keeps persona targets and candidate instructions out of transcript judge payloads', async () => {
    const directory = path.join(root, 'desktop', `.test-transcript-judge-${randomUUID()}`);
    const { state, turn } = await makeCoachFeedbackResumeState(directory);
    state.result.roleSentToEngine = 'Synthetic engineering role';
    state.result.roleBrief = null;
    state.result.sources = [];
    state.result.questionJudgments = [];
    state.result.review = null;
    state.result.coachDiagnostics = [];
    state.result.activities = [];
    const request = transcriptJudgeRequest(state, randomUUID());
    expect(request.transcript[0]).not.toHaveProperty('responsePath');
    expect(JSON.stringify(request)).not.toContain('personaTarget');
    expect(JSON.stringify(request)).not.toContain('off-target');
    expect(JSON.stringify(request)).not.toContain('candidate generation instructions');
    expect(JSON.stringify(request)).not.toContain('Use only the current question.');
    expect(JSON.stringify(request)).toContain(turn.submittedTurn.committedAnswer.text);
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
    appendBaseQuestionToLedger(ledger, questions[0], ['complete', 'irrelevant']);
    appendFollowUpToLedger(ledger, questions[1], questions[0].id, ['complete', 'irrelevant']);
    appendBaseQuestionToLedger(ledger, questions[2], ['complete', 'irrelevant']);
    appendFollowUpToLedger(ledger, questions[3], questions[2].id, ['complete', 'irrelevant']);
    expect(ledger.map(({ baseIndex }) => baseIndex)).toEqual([0, 0, 1, 1]);
    expect(ledger.filter(({ type }) => type === 'base')).toHaveLength(2);
    expect(ledger.map((entry) => responsePathForLedgerEntry(entry, ['complete', 'irrelevant'])))
      .toEqual(['complete', 'complete', 'irrelevant', 'irrelevant']);
    expect(ledger.map(({ personaTarget }) => personaTarget))
      .toEqual(['excellent', 'excellent', 'off-target', 'off-target']);
  });

  it('keeps chained follow-ups in generation order', () => {
    const makeQuestion = (id: string) => ({
      id,
      text: `Question ${id}`,
      competency: 'Product strategy',
      difficulty: 'intermediate' as const,
      claimIds: [],
      generic: true,
      followUpIntent: null,
      anchors: [],
    });
    const ledger: EvaluationQuestionLedgerEntry[] = [];
    appendBaseQuestionToLedger(ledger, makeQuestion('base-1'));
    appendFollowUpToLedger(ledger, makeQuestion('followup-1'), 'base-1');
    appendFollowUpToLedger(ledger, makeQuestion('followup-2'), 'base-1');
    appendBaseQuestionToLedger(ledger, makeQuestion('base-2'));

    expect(ledger.map(({ questionId }) => questionId)).toEqual([
      'base-1',
      'followup-1',
      'followup-2',
      'base-2',
    ]);
  });

  it('retries only empty prepare-stage provider failures when resuming', () => {
    const state = {
      result: {
        status: 'failed',
        turns: [],
        questions: [],
        questionLedger: [],
        failures: [{
          category: 'provider',
          code: 'rate_limited',
          operation: 'prepare',
        }],
      },
      questions: [],
      questionLedger: [],
      pending: null,
    } as unknown as ScenarioState;

    expect(canRetryFailedPrepare(state)).toBe(true);

    state.result.failures[0].category = 'contract';
    expect(canRetryFailedPrepare(state)).toBe(false);
    state.result.failures[0].category = 'provider';
    state.result.failures[0].operation = 'candidate';
    expect(canRetryFailedPrepare(state)).toBe(false);
    state.result.failures[0].operation = 'prepare';
    state.result.turns.push({} as EvaluationTurn);
    expect(canRetryFailedPrepare(state)).toBe(false);
  });

  it('resumes prefetch when a completed base turn has no next base question saved', () => {
    const ledger: EvaluationQuestionLedgerEntry[] = [{
      questionId: 'base-1',
      type: 'base',
      baseQuestionId: 'base-1',
      baseIndex: 0,
      completedAnswer: 'Saved answer',
      turnId: 'saved-turn',
      personaTarget: 'excellent',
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
        scenarioSet: 'v1',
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
        scenarioSet: saved.scenarioSet,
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
      expect(() => assertResumeIdentity(saved, { ...current, scenarioSet: 'focused-v1' })).toThrow(/Resume options/);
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

describe('resumable per-turn Coach feedback protocol', () => {
 it('migrates older v1 checkpoints with unavailable guidance and feedback fields', async () => {
   const directory = path.join(root, 'desktop', `.test-legacy-state-${randomUUID()}`);
   try {
     const { state, scenario } = await makeCoachFeedbackResumeState(directory);
     const legacy = structuredClone(state) as unknown as Record<string, unknown>;
     const result = legacy.result as Record<string, unknown>;
     delete result.coachGuidance;
     delete result.coachFeedbackCoverage;
     delete result.coachGuidanceCoverage;
     delete result.activePhase;
     delete result.activeProtocol;
     delete result.protocolOperations;
     delete result.protocolMode;
     delete result.setupFailures;
     legacy.pending = null;
     result.pendingRequestId = null;
     for (const turn of result.turns as Record<string, unknown>[]) {
       delete turn.personaTarget;
       delete turn.coachFeedbackStatus;
       delete turn.coachOperationStatus;
       delete turn.coachFeedback;
       delete turn.coachFeedbackJudgmentStatus;
       delete turn.coachFeedbackJudgment;
     }
     for (const ledger of [
       legacy.questionLedger as Record<string, unknown>[],
       result.questionLedger as Record<string, unknown>[],
     ]) {
       for (const entry of ledger) delete entry.personaTarget;
     }
     const pendingQuestion = {
       ...(legacy.questions as Record<string, unknown>[])[0],
       id: 'pending-question',
       text: 'What would you ship next?',
     };
     (legacy.questions as Record<string, unknown>[]).push(pendingQuestion);
     (result.questions as Record<string, unknown>[]).push(pendingQuestion);
     const pendingLedger = {
       ...(legacy.questionLedger as Record<string, unknown>[])[0],
       questionId: pendingQuestion.id,
       baseQuestionId: pendingQuestion.id,
       baseIndex: 1,
       completedAnswer: null,
       turnId: null,
     };
     const legacyLedger = legacy.questionLedger as Record<string, unknown>[];
     const resultLedger = result.questionLedger as Record<string, unknown>[];
     legacyLedger.push(pendingLedger);
     if (resultLedger !== legacyLedger) resultLedger.push(pendingLedger);
     await writeAtomicJson(path.join(directory, 'scenarios', scenario.id, 'state.json'), legacy);

     const migrated = await loadScenarioState(directory, scenario);
     expect(migrated?.result.coachGuidance[0]).toMatchObject({
       questionId: 'resume-question',
       operationStatus: 'unavailable',
       judgmentStatus: 'unavailable',
     });
     expect(migrated?.result.coachGuidance).toHaveLength(1);
     expect(migrated?.result.turns[0]).toMatchObject({
       personaTarget: 'excellent',
       coachFeedbackStatus: 'unavailable',
       coachFeedbackJudgmentStatus: 'unavailable',
     });
   } finally {
     await fs.rm(directory, { recursive: true, force: true });
   }
 });

 it('saves turn evidence before publication and resumes the same request after response', async () => {
   const directory = path.join(root, 'desktop', `.test-coach-feedback-resume-${randomUUID()}`);
   try {
     const { scenario, state, request, requestId } = await makeCoachFeedbackResumeState(directory);
     const protocol = new FileCopilotProtocol(directory);
     const options = { waitTimeoutMs: 0, secretValues: [] } as never;
     const interruptedProtocol = {
       request: async () => {
         const persisted = await loadScenarioState(directory, scenario);
         expect(persisted?.pending).toMatchObject({
           kind: 'coach_feedback',
           requestId,
           request,
           turnId: 'resume-turn',
           answerVersion: 'resume-answer-v2',
         });
         throw new Error('Simulated interruption before protocol publication.');
       },
     } as unknown as FileCopilotProtocol;
     await expect(requestCoachFeedbackJudgment(state, options, directory, interruptedProtocol))
       .resolves.toBe(false);
     expect(await fs.stat(path.join(
       directory, 'copilot', 'requests', `${requestId}.json`,
     )).catch(() => null)).toBeNull();

     const pending = await loadScenarioState(directory, scenario);
     expect(pending?.pending?.requestId).toBe(requestId);
     await expect(requestCoachFeedbackJudgment(pending!, options, directory, protocol))
       .resolves.toBe(false);
     const published = JSON.parse(await fs.readFile(
       path.join(directory, 'copilot', 'requests', `${requestId}.json`),
       'utf8',
     ));
     expect(published).toEqual(request);

     await writeAtomicJson(path.join(protocol.responseDirectory, `${requestId}.json`), (
       fakeCoachFeedbackJudgment(requestId, 'resume-turn', 'resume-answer-v2')
     ));
     const resumed = await loadScenarioState(directory, scenario);
     await expect(requestCoachFeedbackJudgment(resumed!, options, directory, protocol))
       .resolves.toBe(true);
     const scored = await loadScenarioState(directory, scenario);
     expect(scored?.pending).toBeNull();
     expect(scored?.result.pendingRequestId).toBeNull();
     expect(scored?.result.turns[0]).toMatchObject({
       coachFeedbackJudgmentStatus: 'scored',
       coachFeedbackJudgment: {
         requestId,
         turnId: 'resume-turn',
         answerVersion: 'resume-answer-v2',
       },
     });
     expect(scored?.result.coachFeedbackCoverage).toEqual({
       eligible: 1,
       scored: 1,
       pending: 0,
       unavailable: 0,
     });
   } finally {
     await fs.rm(directory, { recursive: true, force: true });
   }
 });

 it('keeps malformed responses pending and accepts a corrected correlated response', async () => {
   const directory = path.join(root, 'desktop', `.test-coach-feedback-malformed-${randomUUID()}`);
   try {
     const { scenario, state, requestId } = await makeCoachFeedbackResumeState(directory);
     const protocol = new FileCopilotProtocol(directory);
     const options = { waitTimeoutMs: 0, secretValues: [] } as never;
     await expect(requestCoachFeedbackJudgment(state, options, directory, protocol)).resolves.toBe(false);
     await writeAtomicJson(path.join(protocol.responseDirectory, `${requestId}.json`), (
       fakeCoachFeedbackJudgment(requestId, 'wrong-turn', 'resume-answer-v2')
     ));
     await expect(requestCoachFeedbackJudgment(state, options, directory, protocol)).resolves.toBe(false);
     expect(state.pending?.requestId).toBe(requestId);
     expect(state.result.failures).toContainEqual(expect.objectContaining({
       operation: 'coach_feedback',
       code: 'protocol_invalid',
     }));

     await writeAtomicJson(path.join(protocol.responseDirectory, `${requestId}.json`), (
       fakeCoachFeedbackJudgment(requestId, 'resume-turn', 'resume-answer-v2')
     ));
     await expect(requestCoachFeedbackJudgment(state, options, directory, protocol)).resolves.toBe(true);
     expect(state.pending).toBeNull();
   } finally {
     await fs.rm(directory, { recursive: true, force: true });
   }
 });

 it('retains the request ID and payload when the judge times out', async () => {
   const directory = path.join(root, 'desktop', `.test-coach-feedback-timeout-${randomUUID()}`);
   try {
     const { scenario, state, request, requestId } = await makeCoachFeedbackResumeState(directory);
     const protocol = new FileCopilotProtocol(directory);
     const options = { waitTimeoutMs: 1, secretValues: [] } as never;
     await expect(requestCoachFeedbackJudgment(state, options, directory, protocol)).resolves.toBe(false);
     const saved = await loadScenarioState(directory, scenario);
     expect(saved?.pending).toMatchObject({ requestId, request });
     expect(saved?.result.failures).toContainEqual(expect.objectContaining({
       operation: 'coach_feedback',
       code: 'deadline',
     }));
     await expect(requestCoachFeedbackJudgment(saved!, { waitTimeoutMs: 0, secretValues: [] } as never, directory, protocol))
       .resolves.toBe(false);
     expect((await loadScenarioState(directory, scenario))?.pending?.requestId).toBe(requestId);
   } finally {
     await fs.rm(directory, { recursive: true, force: true });
   }
 });
});

describe('pre-answer Coach guidance evaluation', () => {
  it('captures the actual askCoach reply before requesting its isolated judgment', async () => {
    const directory = path.join(root, 'desktop', `.test-coach-guidance-capture-${randomUUID()}`);
    const { state, question } = await makeCoachGuidanceState(directory);
    const actualText = 'Start with the decision criteria, explain the trade-offs, and give the outcome.';
    const calls: string[] = [];
    let capturedAsk: unknown;
    let capturedJudge: unknown;
    const runtime = {
      askCoach: async (request: unknown) => {
        calls.push('askCoach');
        capturedAsk = request;
        const ask = request as { interviewId: string; requestId: string; question: { id: string }; bundleRevision: string; evidenceRevision: string; rubricVersion: string };
        return {
          key: {
            interviewId: ask.interviewId,
            requestId: ask.requestId,
            questionId: ask.question.id,
          },
          bundleRevision: ask.bundleRevision,
          evidenceRevision: ask.evidenceRevision,
          rubricVersion: ask.rubricVersion,
          text: actualText,
        };
      },
    };
    const protocol = {
      request: async (_requestId: string, request: unknown) => {
        calls.push('judge');
        capturedJudge = request;
        return { status: 'pending' as const };
      },
    } as unknown as FileCopilotProtocol;
    try {
      await expect(requestCoachGuidance(
        state,
        question,
        runtime as never,
        { waitTimeoutMs: 0, secretValues: [] } as never,
        directory,
        protocol,
      )).resolves.toBe(false);
      expect(calls).toEqual(['askCoach', 'judge']);
      expect(capturedAsk).toMatchObject({
        message: 'How should I answer this question? Give an approach, not a scripted answer.',
        question: { id: question.id, text: question.text },
        rubric: question.anchors,
      });
      expect(capturedAsk).not.toHaveProperty('history');
      expect(capturedJudge).toMatchObject({
        phase: 'coach_guidance',
        questionId: question.id,
        guidance: actualText,
      });
      expect(JSON.stringify(capturedJudge)).not.toContain('personaTarget');
      expect(JSON.stringify(capturedJudge)).not.toContain('responsePath');
      expect(JSON.stringify(capturedJudge)).not.toContain('committedAnswer');
      expect(JSON.stringify(capturedJudge)).not.toContain('PRIVATE_SYNTHETIC_ANSWER');
      expect(state.result.turns).toHaveLength(0);
      expect(state.result.coachGuidance[0]).toMatchObject({
        questionId: question.id,
        operationStatus: 'completed',
        guidanceText: actualText,
        judgmentStatus: 'pending',
      });
      const candidate = createCandidateRequest(question, 'complete');
      expect(JSON.stringify(candidate)).not.toContain(actualText);
      expect(candidate).not.toHaveProperty('guidance');
      expect((await loadScenarioState(directory, state.scenario))?.pending).toMatchObject({
        kind: 'coach_guidance',
        questionId: question.id,
        requestId: (capturedJudge as { requestId: string }).requestId,
      });
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it('retains and judges a completed empty reply without fabricating guidance', async () => {
    const directory = path.join(root, 'desktop', `.test-coach-guidance-empty-${randomUUID()}`);
    const { state, question } = await makeCoachGuidanceState(directory);
    let judgeRequest: unknown;
    const runtime = {
      askCoach: async (request: unknown) => {
        const ask = request as { interviewId: string; requestId: string; question: { id: string }; bundleRevision: string; evidenceRevision: string; rubricVersion: string };
        return {
          key: { interviewId: ask.interviewId, requestId: ask.requestId, questionId: ask.question.id },
          bundleRevision: ask.bundleRevision,
          evidenceRevision: ask.evidenceRevision,
          rubricVersion: ask.rubricVersion,
          text: '',
        };
      },
    };
    const protocol = {
      request: async (_requestId: string, request: unknown) => {
        judgeRequest = request;
        return { status: 'pending' as const };
      },
    } as unknown as FileCopilotProtocol;
    try {
      await expect(requestCoachGuidance(
        state,
        question,
        runtime,
        { waitTimeoutMs: 0, secretValues: [] } as never,
        directory,
        protocol,
      )).resolves.toBe(false);
      expect(state.result.coachGuidance[0]).toMatchObject({
        operationStatus: 'completed',
        guidanceText: '',
        judgmentStatus: 'pending',
      });
      expect((judgeRequest as { guidance: string }).guidance).toBe('');
      expect(() => assertCoachGuidanceJudgeRequest(judgeRequest)).not.toThrow();
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    ['deadline', 'deadline'],
    ['provider_unavailable', 'provider_unavailable'],
  ])('records %s as unavailable and allows candidate generation to proceed', async (errorCode) => {
    const directory = path.join(root, 'desktop', `.test-coach-guidance-failure-${randomUUID()}`);
    const { state, question } = await makeCoachGuidanceState(directory);
    const runtime = {
      askCoach: async () => {
        throw Object.assign(new Error('Provider failed.'), { code: errorCode });
      },
    };
    const protocol = {
      request: async () => {
        throw new Error('Unavailable guidance must not be sent to a judge.');
      },
    } as unknown as FileCopilotProtocol;
    try {
      await expect(requestCoachGuidance(
        state,
        question,
        runtime,
        { waitTimeoutMs: 0, secretValues: [] } as never,
        directory,
        protocol,
      )).resolves.toBe(true);
      expect(state.result.coachGuidance[0]).toMatchObject({
        operationStatus: 'unavailable',
        guidanceText: null,
        judgmentStatus: 'unavailable',
        judgment: null,
      });
      expect(state.pending).toBeNull();
      expect(state.result.failures).toContainEqual(expect.objectContaining({
        code: errorCode,
        operation: 'coach_guidance',
      }));
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it('times out a hung askCoach operation and records unavailable guidance', async () => {
    const directory = path.join(root, 'desktop', `.test-coach-guidance-timeout-${randomUUID()}`);
    const { state, question } = await makeCoachGuidanceState(directory);
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const runtime = {
      askCoach: async () => {
        markStarted();
        return new Promise(() => {});
      },
    };
    const protocol = {
      request: async () => {
        throw new Error('Timed-out guidance must not be sent to a judge.');
      },
    } as unknown as FileCopilotProtocol;
    vi.useFakeTimers();
    try {
      const request = requestCoachGuidance(
        state,
        question,
        runtime as never,
        { waitTimeoutMs: 0, secretValues: [] } as never,
        directory,
        protocol,
      );
      await started;
      await vi.advanceTimersByTimeAsync(OPERATION_DEADLINES.review);
      await expect(request).resolves.toBe(true);
      expect(state.result.coachGuidance[0]).toMatchObject({
        operationStatus: 'unavailable',
        guidanceText: null,
        judgmentStatus: 'unavailable',
      });
      expect(state.result.failures).toContainEqual(expect.objectContaining({
        code: 'deadline',
        operation: 'coach_guidance',
      }));
    } finally {
      vi.useRealTimers();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it('resumes and repeats the same questionId-bound Copilot judge request', async () => {
    const directory = path.join(root, 'desktop', `.test-coach-guidance-resume-${randomUUID()}`);
    try {
      const { scenario, state, requestId } = await makeCoachGuidanceState(directory, true);
      const protocol = new FileCopilotProtocol(directory);
      const options = { waitTimeoutMs: 0, secretValues: [] } as never;
      const interrupted = {
        request: async () => {
          expect((await loadScenarioState(directory, scenario))?.pending).toMatchObject({
            kind: 'coach_guidance',
            requestId,
            questionId: 'guidance-question',
          });
          throw new Error('Interrupted before protocol publication.');
        },
      } as unknown as FileCopilotProtocol;
      await expect(requestCoachGuidanceJudgment(state, options, directory, interrupted)).resolves.toBe(false);
      const saved = await loadScenarioState(directory, scenario);
      expect(saved?.pending?.requestId).toBe(requestId);
      await expect(requestCoachGuidanceJudgment(saved!, options, directory, protocol)).resolves.toBe(false);
      const requestPath = path.join(directory, 'copilot', 'requests', `${requestId}.json`);
      const firstRequest = await fs.readFile(requestPath, 'utf8');
      await expect(requestCoachGuidanceJudgment(saved!, options, directory, protocol)).resolves.toBe(false);
      expect(await fs.readFile(requestPath, 'utf8')).toBe(firstRequest);

      await writeAtomicJson(path.join(protocol.responseDirectory, `${requestId}.json`), (
        fakeCoachGuidanceJudgment(requestId, 'guidance-question')
      ));
      const resumed = await loadScenarioState(directory, scenario);
      await expect(requestCoachGuidanceJudgment(resumed!, options, directory, protocol)).resolves.toBe(true);
      const scored = await loadScenarioState(directory, scenario);
      expect(scored?.pending).toBeNull();
      expect(scored?.result.coachGuidance[0]).toMatchObject({
        questionId: 'guidance-question',
        judgmentStatus: 'scored',
        judgment: { requestId, questionId: 'guidance-question', overallScore: 8 },
      });
      expect(scored?.result.coachGuidanceCoverage).toEqual({
        eligible: 1,
        scored: 1,
        pending: 0,
        unavailable: 0,
      });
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

  it('maps a missing scenario company to valid engine input', async () => {
    const scenario = JSON.parse(await fs.readFile(
      path.join(root, 'evaluation', 'scenarios', 'v1', 'case-12.json'),
      'utf8',
    )) as EvaluationScenario;
    const request = makePrepareRequest(
      scenario,
      randomUUID(),
      'https://resource.services.ai.azure.com/openai/v1',
      'deployment',
      '',
      '',
      false,
      3,
    );
    expect(request.publicContext.company).toBe('Not specified');
    expect(request.maxFollowUpsPerQuestion).toBe(2);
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
    const report = (
      runId: string,
      variant: 'baseline' | 'candidate',
      scores: unknown[],
      scenarioSet: 'v1' | 'focused-v1' = 'v1',
    ) => ({
      runId,
      variant,
      scenarioSet,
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
      baselineRoleRelevanceScores: { mean: 6, min: 5, max: 7, count: 2, values: [5, 7] },
      candidateRoleRelevanceScores: { mean: 9, min: 9, max: 9, count: 1, values: [9] },
      meanRoleRelevanceScoreDelta: 3,
      baselineCompanyRelevanceScores: null,
      candidateCompanyRelevanceScores: null,
      meanCompanyRelevanceScoreDelta: null,
      baselineSelectedFocusRelevanceScores: { mean: 6, min: 5, max: 7, count: 2, values: [5, 7] },
      candidateSelectedFocusRelevanceScores: { mean: 9, min: 9, max: 9, count: 1, values: [9] },
      meanSelectedFocusRelevanceScoreDelta: 3,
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
      expect(markdown).toContain('Baseline role relevance');
      expect(markdown).toContain('Baseline company relevance');
      expect(markdown).toContain('Baseline selected-focus relevance');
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
    expect(() => compareEvaluationReports(
      [report(randomUUID(), 'baseline', [result(7, 'same', 'content')]) as never],
      [report(randomUUID(), 'candidate', [result(7, 'same', 'content')], 'focused-v1') as never],
    )).toThrow(/compatible evaluation identity/i);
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
