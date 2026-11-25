import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { EvaluationScenario } from './contracts';
import {
  buildConcurrencyLanes,
  createDashboardPreflight,
  createDashboardSnapshot,
  projectScenarioState,
  startEvaluationDashboard,
  type DashboardPreflight,
} from './dashboard';

const root = process.cwd();
const privateContent = 'PRIVATE_PACKET_AND_ANSWER_MUST_NOT_LEAK';

async function loadScenario(id = 'case-01') {
  return JSON.parse(await fs.readFile(
    path.join(root, 'evaluation', 'scenarios', 'v1', `${id}.json`),
    'utf8',
  )) as EvaluationScenario;
}

function fixtureState(scenario: EvaluationScenario) {
  return {
    schemaVersion: 'interview-coach-scenario-state/v1',
    scenario,
    request: { roleBrief: privateContent },
    sources: [{ text: privateContent }],
    pending: {
      kind: 'candidate',
      requestId: randomUUID(),
      request: { question: privateContent, conversation: [{ answer: privateContent }] },
    },
    result: {
      schemaVersion: 'interview-coach-engine-result/v1',
      scenarioId: scenario.id,
      status: 'running',
      questionBudget: 3,
      updatedAt: new Date().toISOString(),
      questions: [
        { id: 'private-q1', text: 'How would you validate a phased migration? api_key=local-dashboard-test-secret', anchors: [{ label: privateContent }] },
        { id: 'private-followup-1', text: 'What rollback signal would you monitor?', anchors: [{ label: privateContent }] },
        { id: 'private-q2', text: 'How would you detect a failed rollout?', anchors: [{ label: privateContent }] },
      ],
      turns: [
        {
          submittedTurn: {
            question: { id: 'private-q1', text: privateContent },
            committedAnswer: { version: 'answer-v1', text: privateContent },
          },
          responsePath: 'complete',
          personaTarget: 'excellent',
          probe: { status: 'completed' },
          coachObservationStatus: 'completed',
          coachFeedbackStatus: 'completed',
          coachOperationStatus: 'completed',
          coachFeedback: {
            strength: 'Clear evidence of the decision. Bearer local-dashboard-test-token',
            improvement: 'Add a measurable outcome.',
          },
          coachFeedbackJudgmentStatus: 'scored',
          coachFeedbackJudgment: { overallScore: 8.5, judgeModelId: null },
        },
        {
          submittedTurn: {
            question: { id: 'private-followup-1', text: privateContent },
            committedAnswer: { version: 'answer-v2', text: privateContent },
          },
          responsePath: 'irrelevant',
          personaTarget: 'off-target',
          probe: { status: 'deadline' },
          coachObservationStatus: 'timeout',
          coachFeedbackStatus: 'timeout',
          coachOperationStatus: 'running',
          coachFeedback: null,
          coachFeedbackJudgmentStatus: 'unavailable',
          coachFeedbackJudgment: null,
        },
      ],
      failures: [{
        category: 'provider',
        code: 'provider_unavailable',
        message: privateContent,
        operation: 'proposeProbe',
      }],
      questionLedger: [
        {
          questionId: 'private-q1',
          type: 'base',
          baseQuestionId: 'private-q1',
          baseIndex: 0,
          completedAnswer: 'I would compare service SLOs, then verify the rollout. Bearer local-dashboard-test-token',
          turnId: 'private-turn-1',
        },
        {
          questionId: 'private-followup-1',
          type: 'followup',
          baseQuestionId: 'private-q1',
          baseIndex: 0,
          completedAnswer: 'I would define a rollback threshold and test it.',
          turnId: 'private-turn-2',
        },
        {
          questionId: 'private-q2',
          type: 'base',
          baseQuestionId: 'private-q2',
          baseIndex: 1,
          completedAnswer: null,
          turnId: null,
        },
      ],
      questionJudgments: [{
        questionId: 'private-q1',
        judgment: {
          recommendations: [{
            rank: 1,
            target: 'system_prompt',
            support: 'supported',
            evidenceRefs: [
              'rubric:anchor-1',
              'source:ghp_abcdefghijklmnopqrstuvwxyzABCDEFGH1234',
            ],
            proposedChange: 'Keep interview questions evidence-based. Bearer local-dashboard-test-token',
          }],
          dimensions: {
            focusSelection: {
              score: 8,
              classification: 'appropriate',
              rationale: privateContent,
            },
            roleRelevance: { score: 8, classification: 'relevant' },
            companyRelevance: { score: null, classification: 'unknown' },
            selectedFocusRelevance: { score: 8, classification: 'relevant' },
            questionGeneration: { score: 7, rationale: privateContent },
          },
          companyEvidence: { status: 'unavailable', provenance: [] },
        },
      }, {
        questionId: 'private-followup-1',
        judgment: {
          recommendations: [{
            rank: 1,
            target: 'task_prompt',
            support: 'uncertain',
            evidenceRefs: ['roleBrief:roleScope', 'context:role'],
            proposedChange: 'Clarify the follow-up constraint.',
          }],
          dimensions: {
            focusSelection: { score: 6.5, classification: 'mixed', rationale: privateContent },
            roleRelevance: { score: 6.5, classification: 'relevant' },
            companyRelevance: { score: null, classification: 'unknown' },
            selectedFocusRelevance: { score: 6.5, classification: 'relevant' },
            questionGeneration: { score: 8, rationale: privateContent },
          },
          companyEvidence: { status: 'unavailable', provenance: [] },
        },
      }],
      coachGuidance: [{
        questionId: 'private-q1',
        askRequestId: randomUUID(),
        operationStatus: 'completed',
        guidanceText: 'Use the rubric to explain your decision. api_key=local-dashboard-test-secret',
        judgmentStatus: 'scored',
        judgment: { overallScore: 8.25, judgeModelId: null },
      }, {
        questionId: 'private-followup-1',
        askRequestId: randomUUID(),
        operationStatus: 'unavailable',
        guidanceText: null,
        judgmentStatus: 'unavailable',
        judgment: null,
      }],
      judgment: {
        phase: 'transcript',
        overallScore: 7.5,
        rationale: privateContent,
        recommendations: [{
          rank: 1,
          target: 'tool',
          support: 'supported',
          evidenceRefs: ['research:source-1'],
          proposedChange: 'Keep company-style evidence separate from engine inputs. api_key=private-key',
        }],
      },
    },
  };
}

const blockedPreflight: DashboardPreflight = createDashboardPreflight({
  endpointConfigured: false,
  deploymentConfigured: false,
  credentialAvailable: null,
});

describe('evaluation dashboard projection', () => {
  it('projects bounded ordered outputs and allowlisted judgments from scenario state', async () => {
    const scenario = await loadScenario();
    const projected = projectScenarioState(scenario, fixtureState(scenario));

    expect(projected).toMatchObject({
      id: 'case-01',
      status: 'running',
      currentActivity: 'Waiting for candidate input',
      completedTurns: 1,
      failedTurns: 1,
      progress: { completed: 1, total: 3 },
      focusChecks: [{
        answerStatus: 'answered',
        status: 'scored',
        score: 8,
        classification: 'appropriate',
      }, {
        answerStatus: 'answered',
        status: 'scored',
        score: 6.5,
        classification: 'mixed',
      }, {
        answerStatus: 'waiting',
        status: 'not_scored',
        score: null,
        classification: null,
      }],
      questionOutputs: [
        {
          position: 1,
          type: 'base',
          questionSnippet: 'How would you validate a phased migration? [redacted]',
          answerSnippet: 'I would compare service SLOs, then verify the rollout. [redacted]',
          answerStatus: 'answered',
          focusStatus: 'scored',
          focusScore: 8,
          focusClassification: 'appropriate',
          roleRelevanceStatus: 'scored',
          roleRelevanceScore: 8,
          roleRelevanceClassification: 'relevant',
          companyRelevanceStatus: 'unknown',
          companyRelevanceScore: null,
          companyRelevanceClassification: 'unknown',
          selectedFocusRelevanceStatus: 'scored',
          selectedFocusRelevanceScore: 8,
          selectedFocusRelevanceClassification: 'relevant',
          questionStatus: 'scored',
          questionScore: 7,
          coachFeedbackStatus: 'scored',
          coachFeedbackScore: 8.5,
          coachFeedbackStrengthSnippet: 'Clear evidence of the decision. [redacted]',
          coachFeedbackImprovementSnippet: 'Add a measurable outcome.',
          coachGuidanceStatus: 'scored',
          coachGuidanceScore: 8.25,
          coachGuidanceSnippet: 'Use the rubric to explain your decision. [redacted]',
          recommendationsStatus: 'available',
          recommendations: [{
            rank: 1,
            target: 'system_prompt',
            support: 'supported',
            evidenceRefs: ['rubric:anchor-1'],
            evidenceRefsWithheld: 1,
            proposedChange: 'Keep interview questions evidence-based. [redacted]',
          }],
        },
        {
          position: 2,
          type: 'followup',
          questionSnippet: 'What rollback signal would you monitor?',
          answerSnippet: 'I would define a rollback threshold and test it.',
          answerStatus: 'answered',
          focusStatus: 'scored',
          focusScore: 6.5,
          questionStatus: 'scored',
          questionScore: 8,
          coachFeedbackStatus: 'unavailable',
          coachFeedbackScore: null,
          coachFeedbackStrengthSnippet: null,
          coachFeedbackImprovementSnippet: null,
          coachGuidanceStatus: 'unavailable',
          coachGuidanceScore: null,
          coachGuidanceSnippet: null,
          recommendationsStatus: 'available',
          recommendations: [{
            rank: 1,
            target: 'task_prompt',
            support: 'uncertain',
            evidenceRefs: ['roleBrief:roleScope', 'context:role'],
            evidenceRefsWithheld: 0,
            proposedChange: 'Clarify the follow-up constraint.',
          }],
        },
        {
          position: 3,
          type: 'base',
          questionSnippet: 'How would you detect a failed rollout?',
          answerSnippet: null,
          answerStatus: 'waiting',
          focusStatus: 'not_scored',
          questionStatus: 'not_scored',
          coachGuidanceStatus: 'not_started',
          coachGuidanceScore: null,
          coachGuidanceSnippet: null,
        },
      ],
      transcriptJudgment: { status: 'scored', score: 7.5 },
      transcriptRecommendationsStatus: 'available',
      transcriptRecommendations: [{
        rank: 1,
        target: 'tool',
        support: 'supported',
        evidenceRefs: ['research:source-1'],
        evidenceRefsWithheld: 0,
        proposedChange: 'Keep company-style evidence separate from engine inputs. [redacted]',
      }],
      failureCauses: [{
        operation: 'Follow-up probe',
        cause: 'The provider did not complete the request.',
        count: 1,
      }],
    });
    expect(JSON.stringify(projected)).not.toContain(privateContent);
    expect(JSON.stringify(projected)).not.toContain('private-q1');
    expect(JSON.stringify(projected)).not.toContain('local-dashboard-test-secret');
    expect(JSON.stringify(projected)).not.toContain('local-dashboard-test-token');
    expect(JSON.stringify(projected)).not.toContain('ghp_abcdefghijklmnopqrstuvwxyzABCDEFGH1234');
    expect(JSON.stringify(projected)).not.toContain('private-key');
    expect(JSON.stringify(projected)).not.toContain('private-q1');
  });

  it('projects Decision call and cache evidence per question and at scenario/run level', async () => {
    const scenario = await loadScenario();
    const state = fixtureState(scenario);
    const startedAt = '2026-11-24T12:00:00.000Z';
    const endedAt = '2026-11-24T12:00:00.025Z';
    (state.result.turns[0] as unknown as Record<string, unknown>).decisionTrace = {
      status: 'called',
      startedAt,
      endedAt,
      durationMs: 25,
      source: 'decision-api',
      operation: 'classify',
      errorCode: null,
    };
    (state.result.turns[1] as unknown as Record<string, unknown>).decisionTrace = {
      status: 'cached',
      startedAt,
      endedAt,
      durationMs: 0,
      source: 'cache',
      operation: 'classify',
      errorCode: 'api_key=local-dashboard-test-secret',
    };

    const projected = projectScenarioState(scenario, state);
    expect(projected.questionOutputs.map(({ decisionTrace }) => decisionTrace.status))
      .toEqual(['called', 'cached', 'not_called']);
    expect(projected.questionOutputs[0].decisionTrace).toEqual({
      status: 'called',
      startedAt,
      endedAt,
      durationMs: 25,
      source: 'decision-api',
      operation: 'classify',
      errorCode: null,
    });
    expect(projected.questionOutputs[1].decisionTrace.errorCode).toBeNull();
    expect(projected.decisionTraceCounts).toEqual({
      called: 1,
      cached: 1,
      not_called: 0,
      failed: 0,
      unavailable: 0,
    });

    const snapshot = createDashboardSnapshot({
      scenarios: [scenario],
      states: new Map([[scenario.id, state]]),
      preflight: blockedPreflight,
      run: {
        id: randomUUID(),
        variant: 'baseline',
        startedAt,
        concurrency: 1,
        maxTurns: 3,
        decisionEnabled: true,
      },
    });
    expect(snapshot.run?.decisionEnabled).toBe(true);
    expect(snapshot.metrics.decisionTraceCounts).toEqual(projected.decisionTraceCounts);
    expect(JSON.stringify(snapshot)).not.toContain('local-dashboard-test-secret');
  });

  it('reports disabled Decision configuration separately from per-turn not-called status', async () => {
    const scenario = await loadScenario();
    const state = fixtureState(scenario);
    for (const turn of state.result.turns) {
      (turn as unknown as Record<string, unknown>).decisionTrace = {
        status: 'not_called',
        startedAt: null,
        endedAt: null,
        durationMs: null,
        source: null,
        operation: null,
        errorCode: null,
      };
    }

    const snapshot = createDashboardSnapshot({
      scenarios: [scenario],
      states: new Map([[scenario.id, state]]),
      preflight: blockedPreflight,
      run: {
        id: randomUUID(),
        variant: 'baseline',
        startedAt: new Date().toISOString(),
        concurrency: 1,
        maxTurns: 3,
        decisionEnabled: false,
      },
    });

    expect(snapshot.run?.decisionEnabled).toBe(false);
    expect(snapshot.metrics.decisionTraceCounts.not_called).toBe(2);
    expect(snapshot.scenarios[0].questionOutputs[0].decisionTrace.status).toBe('not_called');
  });

  it('uses an indeterminate progress total when a run does not provide a question budget', async () => {
    const scenario = await loadScenario();
    const state = fixtureState(scenario);
    (state.result as unknown as Record<string, unknown>).questionBudget = undefined;

    expect(projectScenarioState(scenario, state).progress).toEqual({
      completed: 1,
      total: null,
    });
  });

  it('groups failures by safe operation and cause without projecting error messages', async () => {
    const scenario = await loadScenario();
    const state = fixtureState(scenario);
    state.result.failures = [
      {
        category: 'provider',
        code: 'provider_unavailable',
        message: 'Bearer private-provider-token api_key=private-provider-key',
        operation: 'coach_feedback',
      },
      {
        category: 'provider',
        code: 'provider_unavailable',
        message: 'A different private provider body.',
        operation: 'coach_feedback',
      },
      {
        category: 'provider',
        code: 'unrecognized-code-with-secret',
        message: privateContent,
        operation: 'unrecognized-operation',
      },
    ];

    const projected = projectScenarioState(scenario, state);
    expect(projected.failureCauses).toEqual([
      {
        operation: 'Coach feedback scoring',
        cause: 'The provider did not complete the request.',
        count: 2,
      },
      {
        operation: 'Evaluation',
        cause: 'The failure code is not recognized; raw error details are withheld.',
        count: 1,
      },
    ]);
    expect(JSON.stringify(projected.failureCauses)).not.toContain('private-provider-token');
    expect(JSON.stringify(projected.failureCauses)).not.toContain('private-provider-key');
    expect(JSON.stringify(projected.failureCauses)).not.toContain(privateContent);
    expect(JSON.stringify(projected.failureCauses)).not.toContain('unrecognized-code-with-secret');
  });

  it('aggregates only persisted 0–10 scores and preserves zero as a real score', async () => {
    const scenario = await loadScenario();
    const state = fixtureState(scenario);
    const snapshot = createDashboardSnapshot({
      scenarios: [scenario],
      states: new Map([[scenario.id, state]]),
      preflight: blockedPreflight,
    });

    expect(snapshot.metrics.scores).toEqual({
      interviewerFocusSelection: { average: 7.25, count: 2 },
      questionQuality: { average: 7.5, count: 2 },
      roleRelevance: { average: 7.25, count: 2 },
      companyRelevance: { average: null, count: 0 },
      selectedFocusRelevance: { average: 7.25, count: 2 },
      coachGuidance: { average: 8.25, count: 1 },
      coachFeedback: { average: 8.5, count: 1 },
      transcript: { average: 7.5, count: 1 },
    });

    const unscored = fixtureState(scenario);
    unscored.result.questionJudgments = [];
    unscored.result.coachGuidance = [];
    unscored.result.turns = [];
    (unscored.result as unknown as Record<string, unknown>).judgment = null;
    const unscoredSnapshot = createDashboardSnapshot({
      scenarios: [scenario],
      states: new Map([[scenario.id, unscored]]),
      preflight: blockedPreflight,
    });
    expect(unscoredSnapshot.metrics.scores).toEqual({
      interviewerFocusSelection: { average: null, count: 0 },
      questionQuality: { average: null, count: 0 },
      roleRelevance: { average: null, count: 0 },
      companyRelevance: { average: null, count: 0 },
      selectedFocusRelevance: { average: null, count: 0 },
      coachGuidance: { average: null, count: 0 },
      coachFeedback: { average: null, count: 0 },
      transcript: { average: null, count: 0 },
    });

    const zero = fixtureState(scenario);
    zero.result.questionJudgments = [zero.result.questionJudgments[0]];
    zero.result.questionJudgments[0].judgment.dimensions.focusSelection.score = 0;
    zero.result.questionJudgments[0].judgment.dimensions.roleRelevance.score = 0;
    zero.result.questionJudgments[0].judgment.dimensions.selectedFocusRelevance.score = 0;
    zero.result.questionJudgments[0].judgment.dimensions.questionGeneration.score = 0;
    (zero.result.coachGuidance as Record<string, unknown>[])[0].judgment = { overallScore: 0 };
    (zero.result.turns[0] as unknown as Record<string, unknown>).coachFeedbackJudgment = { overallScore: 0 };
    (zero.result.judgment as unknown as Record<string, unknown>).overallScore = 0;
    const zeroSnapshot = createDashboardSnapshot({
      scenarios: [scenario],
      states: new Map([[scenario.id, zero]]),
      preflight: blockedPreflight,
    });
    expect(zeroSnapshot.metrics.scores).toEqual({
      interviewerFocusSelection: { average: 0, count: 1 },
      questionQuality: { average: 0, count: 1 },
      roleRelevance: { average: 0, count: 1 },
      companyRelevance: { average: null, count: 0 },
      selectedFocusRelevance: { average: 0, count: 1 },
      coachGuidance: { average: 0, count: 1 },
      coachFeedback: { average: 0, count: 1 },
      transcript: { average: 0, count: 1 },
    });
  });

  it('maps legacy focus scores to role and selected-focus relevance while keeping company unknown', async () => {
    const scenario = await loadScenario();
    const state = fixtureState(scenario);
    const result = state.result as unknown as Record<string, unknown>;
    const judgments = result.questionJudgments as Record<string, unknown>[];
    for (const entry of judgments) {
      const judgment = entry.judgment as Record<string, unknown>;
      const dimensions = judgment.dimensions as Record<string, unknown>;
      delete dimensions.roleRelevance;
      delete dimensions.companyRelevance;
      delete dimensions.selectedFocusRelevance;
      delete judgment.companyEvidence;
    }

    const projected = projectScenarioState(scenario, state);
    expect(projected.questionOutputs[0]).toMatchObject({
      roleRelevanceStatus: 'scored',
      roleRelevanceScore: 8,
      companyRelevanceStatus: 'unknown',
      companyRelevanceScore: null,
      selectedFocusRelevanceStatus: 'scored',
      selectedFocusRelevanceScore: 8,
    });

    const snapshot = createDashboardSnapshot({
      scenarios: [scenario],
      states: new Map([[scenario.id, state]]),
      preflight: blockedPreflight,
    });
    expect(snapshot.metrics.scores).toMatchObject({
      roleRelevance: { average: 7.25, count: 2 },
      companyRelevance: { average: null, count: 0 },
      selectedFocusRelevance: { average: 7.25, count: 2 },
    });
  });

  it('distinguishes a pending probe-question judgment from an unscored question', async () => {
    const scenario = await loadScenario();
    const state = fixtureState(scenario);
    (state as unknown as { pending: unknown }).pending = {
      kind: 'question_judge',
      requestId: randomUUID(),
      request: { question: { id: 'private-q2' } },
    };
    const stateResult = state.result as unknown as Record<string, unknown>;
    stateResult.questionJudgments = (stateResult.questionJudgments as Record<string, unknown>[])
      .filter(({ questionId }) => questionId !== 'private-q2');

    const output = projectScenarioState(scenario, state).questionOutputs[2];
    expect(output).toMatchObject({
      type: 'base',
      answerStatus: 'not_started',
      focusStatus: 'pending',
      questionStatus: 'pending',
      recommendationsStatus: 'pending',
      recommendations: [],
    });

    const followup = projectScenarioState(scenario, fixtureState(scenario)).questionOutputs[1];
    expect(followup).toMatchObject({
      type: 'followup',
      answerStatus: 'answered',
      focusStatus: 'scored',
      questionStatus: 'scored',
      recommendationsStatus: 'available',
      recommendations: [{
        target: 'task_prompt',
        support: 'uncertain',
        rank: 1,
        proposedChange: 'Clarify the follow-up constraint.',
        evidenceRefs: ['roleBrief:roleScope', 'context:role'],
      }],
    });
  });

  it('distinguishes no recommendation from missing or unsafe recommendation data', async () => {
    const scenario = await loadScenario();
    const state = fixtureState(scenario);
    const judgments = state.result.questionJudgments as unknown as Record<string, unknown>[];
    (judgments[0].judgment as Record<string, unknown>).recommendations = [];
    (judgments[1].judgment as Record<string, unknown>).recommendations = [{
      rank: 1,
      target: 'private-target',
      support: 'supported',
      evidenceRefs: [],
      proposedChange: 'This invalid target must not be surfaced.',
    }];

    const outputs = projectScenarioState(scenario, state).questionOutputs;
    expect(outputs[0]).toMatchObject({
      recommendationsStatus: 'none',
      recommendations: [],
    });
    expect(outputs[1]).toMatchObject({
      recommendationsStatus: 'unavailable',
      recommendations: [],
    });
    expect(outputs[2]).toMatchObject({
      recommendationsStatus: 'not_scored',
      recommendations: [],
    });
  });

  it('bounds displayed question and answer snippets', async () => {
    const scenario = await loadScenario();
    const state = fixtureState(scenario);
    state.result.questions[0].text = 'Q'.repeat(500);
    state.result.questionLedger[0].completedAnswer = 'Z'.repeat(500);

    const output = projectScenarioState(scenario, state).questionOutputs[0];
    expect(output.questionSnippet).toHaveLength(320);
    expect(output.answerSnippet).toHaveLength(320);
    expect(output.questionSnippet?.endsWith('…')).toBe(true);
    expect(output.answerSnippet?.endsWith('…')).toBe(true);
  });

  it('bounds and redacts the actual pre-answer Coach guidance snippet', async () => {
    const scenario = await loadScenario();
    const state = fixtureState(scenario);
    const guidance = (state.result.coachGuidance as Record<string, unknown>[])[0];
    guidance.guidanceText = `G${'x'.repeat(500)} Bearer local-dashboard-test-token`;
    const output = projectScenarioState(scenario, state).questionOutputs[0];
    expect(output.coachGuidanceSnippet).toHaveLength(320);
    expect(output.coachGuidanceSnippet?.endsWith('…')).toBe(true);
    expect(output.coachGuidanceSnippet).not.toContain('local-dashboard-test-token');
  });

  it('projects pending Coach feedback without exposing persona targets or private request fields', async () => {
    const scenario = await loadScenario();
    const state = fixtureState(scenario);
    state.pending.kind = 'coach_feedback';
    const firstTurn = state.result.turns[0] as unknown as Record<string, unknown>;
    firstTurn.coachFeedbackJudgmentStatus = 'pending';
    firstTurn.coachFeedbackJudgment = null;
    const output = projectScenarioState(scenario, state).questionOutputs[0];
    expect(output.coachFeedbackStatus).toBe('pending');
    expect(output.coachFeedbackScore).toBeNull();
    expect(output.coachFeedbackStrengthSnippet).toContain('[redacted]');
    expect(JSON.stringify(output)).not.toContain('personaTarget');
    expect(JSON.stringify(output)).not.toContain('responsePath');
    expect(JSON.stringify(output)).not.toContain(privateContent);
  });

  it('projects pending pre-answer guidance scoring without exposing candidate or persona fields', async () => {
    const scenario = await loadScenario();
    const state = fixtureState(scenario);
    state.pending.kind = 'coach_guidance';
    const guidance = (state.result.coachGuidance as Record<string, unknown>[])[0];
    guidance.judgmentStatus = 'pending';
    guidance.judgment = null;
    const output = projectScenarioState(scenario, state).questionOutputs[0];
    expect(output.coachGuidanceStatus).toBe('pending');
    expect(output.coachGuidanceScore).toBeNull();
    expect(output.coachGuidanceSnippet).toContain('[redacted]');
    expect(JSON.stringify(output)).not.toContain('personaTarget');
    expect(JSON.stringify(output)).not.toContain('responsePath');
    expect(JSON.stringify(output)).not.toContain(privateContent);
    expect(JSON.stringify(output)).not.toContain('local-dashboard-test-secret');
  });

  it('assigns concurrency lanes only to scenarios actively running', async () => {
    const catalog = await Promise.all(['case-01', 'case-02', 'case-03'].map(loadScenario));
    const states = new Map([
      [catalog[0].id, fixtureState(catalog[0])],
      [catalog[1].id, {
        ...fixtureState(catalog[1]),
        result: { ...fixtureState(catalog[1]).result, status: 'awaiting_copilot' },
      }],
    ]);
    const snapshot = createDashboardSnapshot({
      scenarios: catalog,
      states,
      preflight: blockedPreflight,
      run: {
        id: randomUUID(),
        variant: 'baseline',
        startedAt: new Date().toISOString(),
        concurrency: 3,
        maxTurns: 3,
      },
    });

    expect(snapshot.metrics.activeConcurrency).toBe(1);
    expect(snapshot.lanes).toHaveLength(3);
    expect(snapshot.lanes.map(({ occupied }) => occupied)).toEqual([true, false, false]);
    expect(snapshot.scenarios[1].status).toBe('waiting');
  });

  it('derives phase, checkpoint, and run durations from persisted timestamps', async () => {
    const scenario = await loadScenario();
    const now = Date.parse('2026-11-25T01:00:00.000Z');
    const state = fixtureState(scenario);
    const result = state.result as Record<string, unknown>;
    result.updatedAt = new Date(now - 90_000).toISOString();
    result.activities = [{ status: 'running', startedAt: now - 35_000 }];

    const snapshot = createDashboardSnapshot({
      scenarios: [scenario],
      states: new Map([[scenario.id, state]]),
      preflight: blockedPreflight,
      generatedAt: new Date(now).toISOString(),
      run: {
        id: randomUUID(),
        variant: 'baseline',
        startedAt: new Date(now - 300_000).toISOString(),
        concurrency: 1,
        maxTurns: 3,
        processActive: true,
        runnerProcessActive: true,
      },
    });

    expect(snapshot.run?.elapsedSeconds).toBe(300);
    expect(snapshot.scenarios[0]).toMatchObject({
      activePhaseStartedAt: new Date(now - 35_000).toISOString(),
      elapsedSeconds: 35,
      lastCheckpointAgeSeconds: 90,
      waitingReason: null,
      stalled: true,
    });
    expect(snapshot.lanes[0].scenario).toMatchObject({
      id: scenario.id,
      activePhaseStartedAt: new Date(now - 35_000).toISOString(),
      elapsedSeconds: 35,
    });
  });

  it('prefers the active protocol call timestamp when it is available', async () => {
    const scenario = await loadScenario();
    const now = Date.parse('2026-11-25T01:00:00.000Z');
    const state = fixtureState(scenario);
    const result = state.result as Record<string, unknown>;
    result.updatedAt = new Date(now - 90_000).toISOString();
    result.activities = [{ status: 'running', startedAt: now - 35_000 }];
    result.activeProtocol = {
      phase: 'coach_guidance',
      startedAt: new Date(now - 20_000).toISOString(),
      status: 'running',
    };
    result.protocolMode = 'automatic';
    result.activePhase = 'coach_guidance';

    const projected = projectScenarioState(scenario, state, false, null, {
      now,
      processActive: true,
    });

    expect(projected.activePhaseStartedAt).toBe(new Date(now - 20_000).toISOString());
    expect(projected.elapsedSeconds).toBe(20);
    expect(projected.activePhase).toBe('Coach guidance scoring');
    expect(projected.currentActivity).toBe('Coach guidance scoring');
    expect(projected.stalled).toBe(false);
  });

  it('uses the waiting checkpoint as phase start and does not flag inactive runs as stalled', async () => {
    const scenario = await loadScenario();
    const now = Date.parse('2026-11-25T01:00:00.000Z');
    const state = fixtureState(scenario);
    state.pending.kind = 'coach_feedback';
    const result = state.result as Record<string, unknown>;
    result.status = 'awaiting_copilot';
    result.updatedAt = new Date(now - 75_000).toISOString();

    const makeSnapshot = (runnerProcessActive: boolean) => createDashboardSnapshot({
      scenarios: [scenario],
      states: new Map([[scenario.id, state]]),
      preflight: blockedPreflight,
      generatedAt: new Date(now).toISOString(),
      run: {
        id: randomUUID(),
        variant: 'baseline',
        startedAt: new Date(now - 300_000).toISOString(),
        concurrency: 1,
        maxTurns: 3,
        processActive: true,
        runnerProcessActive,
      },
    });
    const inactiveSnapshot = makeSnapshot(false);
    const activeSnapshot = makeSnapshot(true);

    expect(inactiveSnapshot.scenarios[0]).toMatchObject({
      status: 'waiting',
      activePhaseStartedAt: new Date(now - 75_000).toISOString(),
      elapsedSeconds: 75,
      lastCheckpointAgeSeconds: 75,
      waitingReason: 'Waiting for Coach feedback score',
      stalled: false,
    });
    expect(activeSnapshot.scenarios[0]).toMatchObject({
      waitingReason: 'Waiting for Coach feedback score',
      stalled: true,
    });
  });

  it('uses live state over stale reports and marks inactive runs as interrupted', async () => {
    const scenario = await loadScenario();
    const run = {
      id: randomUUID(),
      variant: 'baseline' as const,
      startedAt: new Date().toISOString(),
      concurrency: 3,
      maxTurns: 3,
      reportStatus: 'awaiting_copilot' as const,
    };

    const active = createDashboardSnapshot({
      scenarios: [scenario],
      states: new Map([[scenario.id, fixtureState(scenario)]]),
      preflight: blockedPreflight,
      run: { ...run, processActive: true },
    });
    const inactive = createDashboardSnapshot({
      scenarios: [scenario],
      states: new Map([[scenario.id, fixtureState(scenario)]]),
      preflight: blockedPreflight,
      run: { ...run, processActive: false },
    });

    expect(active.run?.status).toBe('running');
    expect(inactive.run?.status).toBe('interrupted');
  });

  it('serves a safe snapshot API and labels catalog-only state without fabricating progress', async () => {
    const directory = path.join(root, 'desktop', `.test-evaluation-dashboard-${randomUUID()}`);
    const scenarioDirectory = path.join(directory, 'scenarios');
    const workspace = path.join(directory, 'workspace');
    const runId = randomUUID();
    const dashboard = await startEvaluationDashboard({
      workspace,
      scenarioDirectory,
      staticDirectory: path.join(root, 'evaluation', 'dashboard'),
      preflight: blockedPreflight,
      port: 0,
    });
    let liveDashboard: Awaited<ReturnType<typeof startEvaluationDashboard>> | null = null;
    try {
      await fs.cp(path.join(root, 'evaluation', 'scenarios', 'v1'), scenarioDirectory, { recursive: true });
      const runDirectory = path.join(workspace, 'results', runId);
      await fs.mkdir(path.join(runDirectory, 'scenarios', 'case-01'), { recursive: true });
      await fs.writeFile(path.join(runDirectory, 'run.json'), JSON.stringify({
        schemaVersion: 'interview-coach-run/v1',
        runId,
        variant: 'candidate',
        startedAt: new Date().toISOString(),
        concurrency: 2,
        maxTurns: 3,
        endpoint: 'https://private-endpoint.example',
        deployment: 'private-deployment-name',
        protocolDirectory: privateContent,
      }), 'utf8');
      await fs.writeFile(
        path.join(runDirectory, 'scenarios', 'case-01', 'state.json'),
        JSON.stringify(fixtureState(await loadScenario())),
        'utf8',
      );

      const [page, response] = await Promise.all([
        fetch(dashboard.url),
        fetch(new URL('/api/snapshot', dashboard.url)),
      ]);
      const body = await response.text();
      const snapshot = JSON.parse(body);

      expect(page.status).toBe(200);
      const pageText = await page.text();
      expect(pageText).toContain('Evaluation runner');
      expect(pageText).toContain('Independent, answer-blind question judges');
      expect(pageText).toContain('per-answer Coach feedback judge');
      expect(response.status).toBe(200);
      expect(response.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(snapshot).toMatchObject({
        phase: 'interrupted',
        mode: 'run',
        metrics: {
          activeConcurrency: 1,
          concurrencyLimit: 2,
          scores: {
            interviewerFocusSelection: { average: 7.25, count: 2 },
            questionQuality: { average: 7.5, count: 2 },
            coachGuidance: { average: 8.25, count: 1 },
            coachFeedback: { average: 8.5, count: 1 },
            transcript: { average: 7.5, count: 1 },
          },
        },
        progress: { completed: 1, total: expect.any(Number) },
        preflight: { ready: false },
      });
      expect(snapshot.scenarios).toHaveLength(18);
      expect(snapshot.scenarios[0]).toMatchObject({
        id: 'case-01',
        status: 'running',
        completedTurns: 1,
        failedTurns: 1,
        progress: { completed: 1, total: 3 },
      });
      expect(body).not.toContain(privateContent);
      expect(body).not.toContain('private-endpoint.example');
      expect(body).not.toContain('private-deployment-name');
      expect(body).not.toContain('local-dashboard-test-secret');
      for (const privateField of ['"request":', '"sources":', '"roleBrief":', '"rationale":', '"rubric":']) {
        expect(body).not.toContain(privateField);
      }

      liveDashboard = await startEvaluationDashboard({
        workspace,
        scenarioDirectory,
        staticDirectory: path.join(root, 'evaluation', 'dashboard'),
        preflight: blockedPreflight,
        port: 0,
        liveRun: true,
      });
      const liveSnapshot = await fetch(new URL('/api/snapshot', liveDashboard.url)).then((result) => result.json());
      expect(liveSnapshot).toMatchObject({
        phase: 'running',
        preflight: { ready: true, blockers: [] },
      });

      const catalog = createDashboardSnapshot({
        scenarios: await Promise.all(['case-01', 'case-02'].map(loadScenario)),
        preflight: blockedPreflight,
      });
      expect(catalog).toMatchObject({
        mode: 'catalog',
        phase: 'blocked',
        message: expect.stringContaining('no progress is simulated'),
        metrics: { activeConcurrency: 0, concurrencyLimit: 3 },
        progress: null,
      });
      expect(catalog.scenarios.every(({ status }) => status === 'pending')).toBe(true);
      expect(catalog.lanes.every(({ occupied }) => !occupied)).toBe(true);
      expect(catalog.preflight.blockers.join(' ')).toContain('Foundry endpoint is missing');
      expect(catalog.preflight.blockers.join(' ')).toContain('Foundry deployment is missing');
    } finally {
      await liveDashboard?.close();
      await dashboard.close();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it('uses the saved scenario-set identity for dashboard catalogs', async () => {
    const directory = path.join(root, 'desktop', `.test-focused-dashboard-${randomUUID()}`);
    const workspace = path.join(directory, 'workspace');
    const runId = randomUUID();
    const dashboard = await startEvaluationDashboard({
      workspace,
      scenarioDirectory: path.join(root, 'evaluation', 'scenarios', 'v1'),
      scenarioDirectories: {
        v1: path.join(root, 'evaluation', 'scenarios', 'v1'),
        'focused-v1': path.join(root, 'evaluation', 'scenarios', 'focused-v1'),
      },
      scenarioSet: 'v1',
      staticDirectory: path.join(root, 'evaluation', 'dashboard'),
      preflight: blockedPreflight,
      port: 0,
      runId,
    });
    try {
      const runDirectory = path.join(workspace, 'results', runId);
      await fs.mkdir(runDirectory, { recursive: true });
      await fs.writeFile(path.join(runDirectory, 'run.json'), JSON.stringify({
        schemaVersion: 'interview-coach-run/v1',
        runId,
        variant: 'baseline',
        startedAt: new Date().toISOString(),
        scenarioSet: 'focused-v1',
        scenarioIds: ['case-01', 'case-02'],
        concurrency: 2,
        maxTurns: 3,
      }), 'utf8');

      const response = await fetch(new URL('/api/snapshot', dashboard.url));
      const snapshot = await response.json();
      expect(snapshot.run.scenarioSet).toBe('focused-v1');
      expect(snapshot.scenarios).toHaveLength(2);
      expect(snapshot.scenarios.map((scenario: { company: string }) => scenario.company))
        .toEqual(['Microsoft', 'Google']);
    } finally {
      await dashboard.close();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});
