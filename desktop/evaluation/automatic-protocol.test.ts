import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PracticeQuestion } from '@agent-core';
import {
  assertCandidateResponse,
  assertCoachFeedbackJudgment,
  assertCoachGuidanceJudgment,
  assertEvaluationJudgment,
} from './contracts';
import {
  assertQuestionJudgeResponse,
  createCandidateRequest,
  createQuestionJudgeRequest,
  assertResumeIdentity,
  requestProtocolWithTiming,
  type EvaluationRunOptions,
  type ScenarioState,
} from './runner';
import { AutomaticFoundryResponder } from './automatic-protocol';
import { FileCopilotProtocol, writeAtomicJson } from './protocol';

const root = process.cwd();
const schemaDirectory = path.join(root, 'evaluation', 'schemas');
const endpoint = 'https://example.services.ai.azure.com/openai/v1';
const deployment = 'evaluation-test-deployment';
const question = {
  id: 'question-1',
  text: 'How would you validate a product launch?',
  competency: 'Product strategy',
  difficulty: 'intermediate',
  claimIds: [],
  generic: true,
  followUpIntent: null,
  anchors: [{
    id: 'anchor-1',
    label: 'Success criteria',
    coveredWhen: 'Defines measurable success criteria.',
    partialWhen: 'Names one measure.',
  }],
} as unknown as PracticeQuestion;
const searchedExcerpt = 'Structured interviews assess skills and experience.';
const searchedUrl = 'https://careers.microsoft.com/interview-process';
const searchedTitle = 'Microsoft interview guidance';

function requestByPhase() {
  const candidate = createCandidateRequest(question, 'complete');
  const questionJudge = createQuestionJudgeRequest({
    role: 'Principal Product Manager',
    company: 'Microsoft',
    stage: 'Hiring manager',
    level: 'principal',
  }, question, randomUUID());
  const coachGuidance = {
    schemaVersion: 'interview-coach-coach-guidance-judge-request/v1',
    phase: 'coach_guidance',
    requestId: randomUUID(),
    questionId: question.id,
    modelJudgment: true,
    instructions: 'Judge only the supplied Coach guidance.',
    responseContract: {},
    context: { role: 'Principal Product Manager', company: 'Microsoft', stage: 'Hiring manager', level: 'principal' },
    roleBrief: null,
    sources: [],
    question: { id: question.id, text: question.text },
    rubric: question.anchors,
    guidance: 'Explain your decision criteria and trade-offs.',
  };
  const coachFeedback = {
    schemaVersion: 'interview-coach-coach-feedback-judge-request/v1',
    phase: 'coach_feedback',
    requestId: randomUUID(),
    turnId: 'turn-1',
    answerVersion: 'answer-1',
    modelJudgment: true,
    instructions: 'Judge only the supplied Coach feedback.',
    responseContract: {},
    question: { id: question.id, text: question.text },
    answer: 'I used adoption and reliability targets to choose the launch sequence.',
    rubric: question.anchors,
    coachFeedback: { strength: 'Clear criteria.', improvement: 'State the result.' },
    observations: [],
    coachOperationStatus: 'completed',
  };
  const transcript = {
    schemaVersion: 'interview-coach-judge-request/v1',
    phase: 'transcript',
    requestId: randomUUID(),
    modelJudgment: true,
    instructions: 'Judge only the supplied interview transcript.',
    responseContract: {},
    transcript: [],
  };
  return { candidate, questionJudge, coachGuidance, coachFeedback, transcript };
}

function dimension(evidenceRefs: string[] = ['question:question-1']) {
  return {
    score: 8,
    evidenceRefs,
    uncertainty: 'The available evidence is limited.',
    rationale: 'The judgment is supported by the supplied evidence.',
  };
}

function fakeResponse(phase: string, request: Record<string, unknown>) {
  const requestId = String(request.requestId);
  if (phase === 'candidate') {
    return {
      schemaVersion: 'interview-coach-candidate-response/v1',
      requestId,
      answer: 'I would define success measures, test the risks, and monitor adoption.',
    };
  }
  if (phase === 'question_judge') {
    const requestQuestion = request.question && typeof request.question === 'object'
      && !Array.isArray(request.question)
      ? request.question as Record<string, unknown>
      : {};
    const questionRef = `question:${String(requestQuestion.id ?? 'question-1')}`;
    if (request.schemaVersion === 'interview-coach-judge-request/v1') {
      return {
        schemaVersion: 'interview-coach-judge-response/v1',
        phase: 'question',
        requestId,
        modelJudgment: true,
        judgeModelId: 'untrusted-model-name',
        overallScore: 8,
        dimensions: {
          focusSelection: { ...dimension([questionRef]), classification: 'appropriate' },
          questionGeneration: dimension([questionRef]),
        },
        recommendations: [],
      };
    }
    return {
      schemaVersion: 'interview-coach-judge-response/v2',
      phase: 'question',
      requestId,
      modelJudgment: true,
      judgeModelId: 'untrusted-model-name',
      overallScore: 8,
      dimensions: {
        focusSelection: { ...dimension([questionRef]), classification: 'appropriate' },
        roleRelevance: { ...dimension(['context:role']), classification: 'relevant' },
        companyRelevance: { ...dimension(['research:research-1']), classification: 'relevant' },
        selectedFocusRelevance: { ...dimension([questionRef]), classification: 'relevant' },
        questionGeneration: dimension([questionRef]),
      },
      companyEvidence: {
        status: 'available',
        researchStatus: 'completed',
        provenance: [{
          basis: 'researched',
          sourceType: 'official_company',
          scope: 'role_and_stage',
          sourceId: 'research-1',
          title: searchedTitle,
          url: searchedUrl,
          evidence: searchedExcerpt,
          claimId: null,
        }],
      },
      recommendations: [],
    };
  }
  if (phase === 'coach_guidance') {
    return {
      schemaVersion: 'interview-coach-coach-guidance-judge-response/v1',
      phase,
      requestId,
      questionId: request.questionId,
      modelJudgment: true,
      judgeModelId: 'untrusted-model-name',
      overallScore: 8,
      dimensions: {
        relevance: dimension(),
        practicalUsefulness: dimension(),
        grounding: dimension(),
        noInventedExperienceOrScriptedAnswer: dimension(),
      },
    };
  }
  if (phase === 'coach_feedback') {
    return {
      schemaVersion: 'interview-coach-coach-feedback-judge-response/v1',
      phase,
      requestId,
      turnId: request.turnId,
      answerVersion: request.answerVersion,
      modelJudgment: true,
      judgeModelId: 'untrusted-model-name',
      overallScore: 8,
      dimensions: {
        strengths: dimension(),
        gaps: dimension(),
        actionability: dimension(),
        calibration: dimension(),
      },
    };
  }
  return {
    schemaVersion: 'interview-coach-judge-response/v1',
    phase: 'transcript',
    requestId,
    modelJudgment: true,
    judgeModelId: 'untrusted-model-name',
    overallScore: 8,
    dimensions: {
      followUp: dimension(),
      coachingUsefulness: dimension(),
      continuity: dimension(),
      roleSeniorityCalibration: dimension(),
    },
    recommendations: [],
  };
}

function phaseAndRequest(value: unknown) {
  const parsedValue = JSON.parse(String(value)) as Record<string, unknown>;
  const parsed = parsedValue.request && typeof parsedValue.request === 'object'
    && !Array.isArray(parsedValue.request)
    ? parsedValue.request as Record<string, unknown>
    : parsedValue;
  if (parsed.schemaVersion === 'interview-coach-candidate-request/v2') return ['candidate', parsed] as const;
  if (['interview-coach-judge-request/v1', 'interview-coach-judge-request/v2']
    .includes(String(parsed.schemaVersion)) && parsed.phase === 'question') {
    return ['question_judge', parsed] as const;
  }
  if (parsed.schemaVersion === 'interview-coach-coach-guidance-judge-request/v1') return ['coach_guidance', parsed] as const;
  if (parsed.schemaVersion === 'interview-coach-coach-feedback-judge-request/v1') return ['coach_feedback', parsed] as const;
  return ['final_judge', parsed] as const;
}

function phaseName(request: Record<string, unknown>) {
  if (request.schemaVersion === 'interview-coach-candidate-request/v2') return 'candidate';
  if (request.schemaVersion === 'interview-coach-judge-request/v2') return 'question_judge';
  if (request.schemaVersion === 'interview-coach-coach-guidance-judge-request/v1') return 'coach_guidance';
  if (request.schemaVersion === 'interview-coach-coach-feedback-judge-request/v1') return 'coach_feedback';
  return 'final_judge';
}

function makeFetcher(requestBodies: Record<string, unknown>[], overrides: {
  modelOutputs?: unknown[];
  searchSources?: Record<string, unknown>[];
  plannerOutputs?: unknown[];
} = {}): typeof globalThis.fetch {
  const modelOutputs = [...(overrides.modelOutputs ?? [])];
  const plannerOutputs = [...(overrides.plannerOutputs ?? [])];
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requestBodies.push(body);
    if (String(body.instructions).includes('planning independent public research')) {
      const planned = plannerOutputs.length ? plannerOutputs.shift() : {
        queries: [
          'Microsoft principal product manager hiring manager official interview guidance',
          'Microsoft product manager interview stage guidance',
        ],
      };
      return new Response(JSON.stringify({
        status: 'completed',
        output_text: JSON.stringify(planned),
      }), { status: 200 });
    }
    if (Array.isArray(body.tools)) {
      return new Response(JSON.stringify({
        status: 'completed',
        output: [{
          type: 'web_search_call',
          action: {
            sources: overrides.searchSources ?? [{
              title: searchedTitle,
              url: searchedUrl,
              snippet: searchedExcerpt,
            }],
          },
        }],
      }), { status: 200 });
    }
    const [phase, request] = phaseAndRequest(body.input);
    const output = modelOutputs.length ? modelOutputs.shift() : fakeResponse(phase, request);
    return new Response(JSON.stringify({
      status: 'completed',
      output_text: typeof output === 'string' ? output : JSON.stringify(output),
    }), { status: 200 });
  }) as typeof globalThis.fetch;
}

function validateFor(phase: string, request: Record<string, unknown>) {
  const requestId = String(request.requestId);
  if (phase === 'candidate') {
    return (value: unknown) => {
      assertCandidateResponse(value, requestId);
      return value;
    };
  }
  if (phase === 'question_judge') {
    return (value: unknown) => assertQuestionJudgeResponse(value, request, requestId);
  }
  if (phase === 'coach_guidance') {
    return (value: unknown) => {
      assertCoachGuidanceJudgment(value, requestId, String(request.questionId));
      return value;
    };
  }
  if (phase === 'coach_feedback') {
    return (value: unknown) => {
      assertCoachFeedbackJudgment(
        value,
        requestId,
        String(request.turnId),
        String(request.answerVersion),
      );
      return value;
    };
  }
  return (value: unknown) => {
    assertEvaluationJudgment(value, requestId);
    return value;
  };
}

function makeResponder(
  fetch: typeof globalThis.fetch,
  maxPasses = 128,
  readBrowserPage?: import('../web-fetch').BrowserPageReader,
) {
  return new AutomaticFoundryResponder({
    endpoint,
    deployment,
    apiKey: 'test-credential-not-used-on-network',
    schemaDirectory,
    maxPasses,
    fetch,
    readBrowserPage,
  });
}

const temporaryDirectories: string[] = [];

async function temporaryDirectory() {
  const directory = path.join(root, 'desktop', `.test-auto-protocol-${randomUUID()}`);
  await fs.mkdir(directory, { recursive: true });
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    fs.rm(directory, { recursive: true, force: true })));
});

describe('automatic Foundry evaluation protocol', () => {
  it('uses separate stateless requests for each phase and validates all phase contracts', async () => {
    const requests = requestByPhase();
    const requestBodies: Record<string, unknown>[] = [];
    const fetchPage = vi.fn(async (url: URL) => ({
      kind: 'page' as const,
      redirects: 0,
      url: url.href,
      title: searchedTitle,
      contentType: 'text/html',
      text: searchedExcerpt,
      truncated: false,
    }));
    const responder = makeResponder(makeFetcher(requestBodies), 128, fetchPage);

    for (const request of Object.values(requests)) {
      const phase = phaseName(request);
      const response = await responder.respond<unknown>(request, validateFor(phase, request));
      if (phase !== 'candidate') {
        expect(response).toMatchObject({ judgeModelId: deployment });
      }
    }

    const modelCalls = requestBodies.filter((body) =>
      !Array.isArray(body.tools)
      && !String(body.instructions).includes('planning independent public research'));
    expect(modelCalls).toHaveLength(5);
    for (const [index, body] of modelCalls.entries()) {
      expect(body.model).toBe(deployment);
      expect(body.store).toBe(false);
      expect(body.previous_response_id).toBeUndefined();
      if (index === 4) {
        expect(body).not.toHaveProperty('text');
        continue;
      }
      const schema = ((body.text as Record<string, unknown>).format as Record<string, unknown>)
        .schema as Record<string, unknown>;
      expect(schema.type).toBe('object');
      expect(schema.additionalProperties).toBe(false);
      expect(schema).not.toHaveProperty('oneOf');
    }
    expect(modelCalls[0].input).toBe(JSON.stringify(requests.candidate));
    expect(String(modelCalls[0].input)).not.toContain('roleBrief');
    expect(String(modelCalls[0].input)).not.toContain('internal');
    expect(modelCalls.slice(2).map(({ input }) => input)).toEqual([
      JSON.stringify(requests.coachGuidance),
      JSON.stringify(requests.coachFeedback),
      JSON.stringify(requests.transcript),
    ]);
    const questionInput = JSON.parse(String(modelCalls[1].input)) as Record<string, unknown>;
    expect(questionInput.request).toEqual(requests.questionJudge);
    expect(questionInput.independentPublicResearch).toMatchObject([{
      sourceId: 'research-1',
      title: searchedTitle,
      url: searchedUrl,
      text: searchedExcerpt,
    }]);
    expect(questionInput.researchAttempts).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'completed', sourceCount: 1 }),
      expect.objectContaining({ status: 'empty', sourceCount: 0 }),
    ]));
    expect(questionInput.researchAttempted).toBe(true);
    expect(JSON.stringify(requests.questionJudge)).not.toMatch(/responsePath|personaTarget|candidate request/i);
    expect(requestBodies.filter((body) => Array.isArray(body.tools))).toHaveLength(2);
    expect(fetchPage).toHaveBeenCalledWith(
      new URL(searchedUrl),
      expect.objectContaining({ maxLength: 12_000 }),
    );
  });

  it('resumes a retained question-judge v1 request without a v2 response', async () => {
    const current = createQuestionJudgeRequest({
      role: 'Principal Product Manager',
      company: null,
      stage: 'Hiring manager',
      level: 'principal',
    }, question, randomUUID());
    const request = {
      schemaVersion: 'interview-coach-judge-request/v1',
      requestId: current.requestId,
      phase: 'question',
      modelJudgment: true,
      instructions: current.instructions,
      responseContract: current.responseContract,
      context: current.context,
      roleBrief: null,
      sources: [],
      question: current.question,
      rubric: current.rubric,
    };
    const requestBodies: Record<string, unknown>[] = [];
    const responder = makeResponder(makeFetcher(requestBodies));

    await expect(responder.respond(
      request,
      (value) => assertQuestionJudgeResponse(value, request, request.requestId),
    )).resolves.toMatchObject({
      schemaVersion: 'interview-coach-judge-response/v1',
      phase: 'question',
    });
    expect(requestBodies.filter((body) => Array.isArray(body.tools))).toHaveLength(0);
  });

  it('reuses fetched company research for later questions with the same context', async () => {
    const requests = requestByPhase();
    const requestBodies: Record<string, unknown>[] = [];
    const fetchPage = vi.fn(async (url: URL) => ({
      kind: 'page' as const,
      redirects: 0,
      url: url.href,
      title: searchedTitle,
      contentType: 'text/html',
      text: searchedExcerpt,
      truncated: false,
    }));
    const responder = makeResponder(makeFetcher(requestBodies), 128, fetchPage);
    const second = {
      ...requests.questionJudge,
      requestId: randomUUID(),
      responseContract: {
        ...(requests.questionJudge.responseContract as Record<string, unknown>),
        requestId: randomUUID(),
      },
      question: {
        id: 'question-2',
        text: 'How would you test a launch decision?',
      },
    };
    (second.responseContract as { requestId: string }).requestId = second.requestId;

    await responder.respond(
      requests.questionJudge,
      (value) => assertQuestionJudgeResponse(
        value,
        requests.questionJudge,
        requests.questionJudge.requestId,
      ),
    );
    const searchCallCount = requestBodies.filter((body) => Array.isArray(body.tools)).length;
    const fetchCallCount = fetchPage.mock.calls.length;
    await responder.respond(
      second,
      (value) => assertQuestionJudgeResponse(value, second, second.requestId),
    );

    expect(requestBodies.filter((body) => Array.isArray(body.tools))).toHaveLength(searchCallCount);
    expect(fetchPage).toHaveBeenCalledTimes(fetchCallCount);
  });

  it('uses deterministic public queries when research planning returns no queries', async () => {
    const requestBodies: Record<string, unknown>[] = [];
    const fetchPage = vi.fn(async (url: URL) => ({
      kind: 'page' as const,
      redirects: 0,
      url: url.href,
      title: searchedTitle,
      contentType: 'text/html',
      text: searchedExcerpt,
      truncated: false,
    }));
    const responder = makeResponder(makeFetcher(requestBodies, {
      plannerOutputs: [{ queries: [] }, { queries: [] }],
    }), 128, fetchPage);
    const request = createQuestionJudgeRequest({
      role: 'Principal Product Manager',
      company: 'Microsoft',
      stage: 'Hiring manager',
      level: 'principal',
    }, question, randomUUID());

    await expect(responder.respond(
      request,
      (value) => assertQuestionJudgeResponse(value, request, request.requestId),
    )).resolves.toBeDefined();
    expect(requestBodies.filter((body) => Array.isArray(body.tools)).length).toBeGreaterThan(0);
    expect(fetchPage).toHaveBeenCalled();
  });

  it('retries research after a temporary empty result', async () => {
    const requestBodies: Record<string, unknown>[] = [];
    let recovered = false;
    const fetchPage = vi.fn(async (url: URL) => {
      if (!recovered) {
        throw new (await import('../web-fetch')).PublicFetchError('http_429');
      }
      return {
        kind: 'page' as const,
        redirects: 0,
        url: url.href,
        title: searchedTitle,
        contentType: 'text/html',
        text: searchedExcerpt,
        truncated: false,
      };
    });
    const responder = makeResponder(makeFetcher(requestBodies), 128, fetchPage);
    const first = createQuestionJudgeRequest({
      role: 'Principal Product Manager',
      company: 'Microsoft',
      stage: 'Hiring manager',
      level: 'principal',
    }, question, randomUUID());

    await responder.respond(
      first,
      (value) => assertQuestionJudgeResponse(value, first, first.requestId),
    );
    const failedSearches = requestBodies.filter((body) => Array.isArray(body.tools)).length;
    recovered = true;
    const second = {
      ...first,
      requestId: randomUUID(),
      responseContract: { ...first.responseContract, requestId: '' },
    };
    second.responseContract.requestId = second.requestId;
    await responder.respond(
      second,
      (value) => assertQuestionJudgeResponse(value, second, second.requestId),
    );

    expect(requestBodies.filter((body) => Array.isArray(body.tools)).length)
      .toBeGreaterThan(failedSearches);
  });

  it('repairs malformed model output once without writing an invalid file', async () => {
    const directory = await temporaryDirectory();
    const candidate = createCandidateRequest(question, 'vague');
    const bodies: Record<string, unknown>[] = [];
    const responder = makeResponder(makeFetcher(bodies, {
      modelOutputs: ['{"schemaVersion":', fakeResponse('candidate', candidate)],
    }));
    const protocol = new FileCopilotProtocol(directory, responder as never);
    const validate = validateFor('candidate', candidate);

    await expect(protocol.request<unknown>(candidate.requestId, candidate, 0, validate)).resolves.toMatchObject({
      status: 'responded',
      response: { schemaVersion: 'interview-coach-candidate-response/v1' },
    });

    expect(bodies.filter((body) => !Array.isArray(body.tools))).toHaveLength(2);
    expect(bodies[1].instructions).toContain('failed contract validation');
    const saved = await fs.readFile(
      path.join(directory, 'copilot', 'responses', `${candidate.requestId}.json`),
      'utf8',
    );
    expect(JSON.parse(saved)).toMatchObject({ requestId: candidate.requestId });
  });

  it('fetches URL-only search results and records an access denial', async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetch = makeFetcher(bodies, {
      searchSources: [{ title: 'Restricted guide', url: 'https://example.com/guide' }],
    });
    const fetchPage = vi.fn(async () => {
      throw new (await import('../web-fetch')).PublicFetchError('http_403');
    });
    const responder = makeResponder(fetch, 128, fetchPage);
    const request = createQuestionJudgeRequest({
      role: 'Principal Product Manager',
      company: 'Microsoft',
      stage: 'Hiring manager',
      level: 'principal',
    }, question, randomUUID());

    const response = await responder.respond(request, (value) => {
      assertQuestionJudgeResponse(value, request, request.requestId);
      return value;
    }) as Record<string, unknown>;
    const companyEvidence = response.companyEvidence as Record<string, unknown>;
    expect(companyEvidence).toMatchObject({ status: 'unavailable', provenance: [] });
    expect(companyEvidence.researchAttempts).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'failed', errorCode: 'http_403' }),
    ]));
    expect(fetchPage).toHaveBeenCalledWith(
      new URL('https://example.com/guide'),
      expect.objectContaining({ maxLength: 12_000 }),
    );
    expect(fetchPage).toHaveBeenCalledOnce();
  });

  it('records protocol start, finish, elapsed time, and active phase without an operator response', async () => {
    const directory = await temporaryDirectory();
    const candidate = createCandidateRequest(question, 'complete');
    const requestBodies: Record<string, unknown>[] = [];
    const protocol = new FileCopilotProtocol(
      directory,
      makeResponder(makeFetcher(requestBodies)),
    );
    const state = {
      scenario: { id: 'case-01' },
      result: {
        turns: [],
        coachGuidance: [],
        coachFeedbackCoverage: { eligible: 0, scored: 0, pending: 0, unavailable: 0 },
        coachGuidanceCoverage: { eligible: 0, scored: 0, pending: 0, unavailable: 0 },
        timings: [],
        protocolOperations: [],
        status: 'running',
      },
    } as unknown as ScenarioState;
    const options = {
      waitTimeoutMs: 0,
      secretValues: [],
    } as unknown as EvaluationRunOptions;

    const response = await requestProtocolWithTiming<unknown>(
      state,
      options,
      directory,
      protocol,
      'candidate',
      candidate.requestId,
      candidate,
      validateFor('candidate', candidate),
    );

    expect(response.status).toBe('responded');
    expect(state.result.activeProtocol).toBeNull();
    expect(state.result.activePhase).toBeNull();
    expect(state.result.protocolOperations[0]).toMatchObject({
      phase: 'candidate',
      requestId: candidate.requestId,
      status: 'completed',
    });
    expect(Date.parse(state.result.protocolOperations[0].endedAt!))
      .toBeGreaterThanOrEqual(Date.parse(state.result.protocolOperations[0].startedAt));
    expect(state.result.protocolOperations[0].elapsedMs).toBeGreaterThanOrEqual(0);
    expect(requestBodies.some((body) => !Array.isArray(body.tools))).toBe(true);
    const persisted = JSON.parse(await fs.readFile(
      path.join(directory, 'scenarios', 'case-01', 'state.json'),
      'utf8',
    )) as { result: Record<string, unknown> };
    expect(persisted.result.activeProtocol).toBeNull();
  });

  it('consumes an existing manual response on resume before calling Foundry', async () => {
    const directory = await temporaryDirectory();
    const candidate = createCandidateRequest(question, 'complete');
    const responsePath = path.join(directory, 'copilot', 'responses', `${candidate.requestId}.json`);
    const manualResponse = {
      schemaVersion: 'interview-coach-candidate-response/v1',
      requestId: candidate.requestId,
      answer: 'A response already saved by the manual protocol.',
    };
    await writeAtomicJson(responsePath, manualResponse);
    const responder = { respond: vi.fn() };
    const protocol = new FileCopilotProtocol(directory, responder);

    await expect(protocol.request<unknown>(
      candidate.requestId,
      candidate,
      0,
      validateFor('candidate', candidate),
    )).resolves.toEqual({ status: 'responded', response: manualResponse });
    expect(responder.respond).not.toHaveBeenCalled();
  });

  it('fails after one repair instead of fabricating a valid response', async () => {
    const candidate = createCandidateRequest(question, 'complete');
    const bodies: Record<string, unknown>[] = [];
    const responder = makeResponder(makeFetcher(bodies, {
      modelOutputs: ['not json', 'still not json'],
    }));

    await expect(responder.respond<unknown>(candidate, validateFor('candidate', candidate)))
      .rejects.toThrow('failed the response contract after one repair attempt');
    expect(bodies.filter((body) => !Array.isArray(body.tools))).toHaveLength(2);
  });

  it('allows only an explicitly verified pending-protocol resume to adopt the new CLI source hash', () => {
    const saved = {
      schemaVersion: 'interview-coach-run/v1' as const,
      runId: randomUUID(),
      variant: 'baseline' as const,
      startedAt: new Date().toISOString(),
      scenarioSet: 'focused-v1' as const,
      scenarioRevision: 'scenario-revision',
      sourceRoot: 'agent-assets',
      endpoint,
      deployment,
      decisionEnabled: true,
      decisionEndpoint: endpoint,
      decisionDeployment: 'decision-deployment',
      maxTurns: 3,
      concurrency: 2,
      protocolDirectory: 'evaluation',
      engineCommit: null,
      engineSourceHash: 'a'.repeat(64),
      assetSourceHash: 'b'.repeat(64),
    };
    const current = { ...saved, engineSourceHash: 'c'.repeat(64) };

    expect(() => assertResumeIdentity(saved, current)).toThrow(/Resume options/);
    expect(() => assertResumeIdentity(saved, current, { allowPendingProtocolResume: true })).not.toThrow();
    expect(() => assertResumeIdentity(saved, { ...current, assetSourceHash: 'd'.repeat(64) }, {
      allowPendingProtocolResume: true,
    })).toThrow(/Resume options/);
  });

  it('stops automatic processing at the configured safe pass limit', async () => {
    const candidate = createCandidateRequest(question, 'complete');
    const bodies: Record<string, unknown>[] = [];
    const responder = makeResponder(makeFetcher(bodies), 1);
    const validate = validateFor('candidate', candidate);

    await responder.respond<unknown>(candidate, validate);
    await expect(responder.respond<unknown>(candidate, validate))
      .rejects.toThrow('safe pass limit');
    expect(bodies.filter((body) => !Array.isArray(body.tools))).toHaveLength(1);
  });
});
