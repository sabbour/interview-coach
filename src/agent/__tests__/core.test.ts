import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { AgentAdapterError, createAgent, loadAgentBundle, questionSetIssue, roleFocusPhrase } from "../index.ts";
import type {
  AgentAdapters,
  AgentBundle,
  AgentOperation,
  CoachingReview,
  ObserveResult,
  PracticeQuestion,
  QuestionPreparationInput,
  ResponsesRequest,
  RoleBrief,
  SourceExcerpt,
  SubmittedTurn,
} from "../index.ts";

const assets = fileURLToPath(new URL("../../../agent-assets", import.meta.url));
const publicUrl = "https://careers.acme.example/backend";
const publicText = "Acme builds event-driven platform services.";
const privateText = "I reduced request latency by 20 percent.";

const researchOutput = {
  roleScope: "Build and operate backend platform services.",
  seniority: "Senior",
  frameworkClaims: [],
  competencies: [{ id: "systems", name: "Platform systems", claimIds: ["claim-public"] }],
  employerClaims: [
    {
      id: "claim-public",
      text: "Acme builds event-driven platform services.",
      sourceId: "public-1",
      quote: "event-driven platform services",
    },
  ],
  suppliedClaims: [
    {
      id: "claim-private",
      text: "Candidate notes report a latency reduction.",
      sourceId: "candidate-notes",
      quote: privateText,
    },
  ],
  generalSuggestions: [
    { id: "general-1", text: "Practice explaining trade-offs.", label: "general" },
  ],
  gaps: [],
  sourceStatus: "grounded",
};

const planOutput: { questions: PracticeQuestion[] } = {
  questions: [
    {
      id: "question-1",
      text: "How would you design an event-driven service?",
      competency: "Platform systems",
      difficulty: "intermediate",
      claimIds: ["claim-public"],
      generic: false,
      followUpIntent: "Ask about reliability ownership.",
      anchors: [
        {
          id: "anchor-1",
          label: "Explains event boundaries",
          coveredWhen: "Names producers, consumers, and message ownership.",
          partialWhen: "Names components without explaining ownership.",
        },
      ],
    },
  ],
};

const probeOutput = {
  followUp: {
    anchorId: "anchor-1",
    text: "Who owns the message after publication?",
  },
};

const observeOutput: ObserveResult = {
  observations: [
    {
      anchorId: "anchor-1",
      rating: "covered",
      quote: "I built a cache.",
      reason: "The answer names a concrete implementation.",
    } as ObserveResult["observations"][number],
  ],
  feedback: {
    strength: "The example names a clear action.",
    improvement: "Explain the reliability trade-off.",
    missedOpportunities: [],
    answerStructure: [],
    rewrite: null,
  },
};

const reviewOutput: CoachingReview = {
  keep: [{ observationIds: ["turn-1:anchor-1"], text: "Keep the concrete implementation detail." }],
  change: [],
  exercise: [],
};

const publicSource: SourceExcerpt = {
  id: "public-1",
  kind: "employer_public",
  title: "Acme careers",
  url: publicUrl,
  locator: publicUrl,
  text: publicText,
  contentHash: "sha256:public-source",
};

function researchInput() {
  return {
    publicContext: { company: "Acme", role: "Backend engineer" },
    evidenceRevision: "draft-v1",
    interviewId: "interview-1",
    requestId: "research-1",
    questionCount: 1,
    interviewType: "private freeform context",
    publicLinks: [{ url: publicUrl }],
    privateExcerpts: [
      { id: "candidate-notes", label: "Candidate notes", locator: "Page 1", text: privateText },
    ],
  };
}

function submittedTurn(bundleRevision: string, overrides: Partial<SubmittedTurn> = {}): SubmittedTurn {
  return {
    interviewId: "interview-1",
    turnId: "turn-1",
    question: { id: "question-1", text: "How would you design an event-driven service?" },
    rubric: planOutput.questions[0].anchors,
    committedAnswer: { version: "answer-v1", text: "I built a cache. It reduced repeated work." },
    evidenceRevision: "sha256:evidence-v1",
    bundleRevision,
    rubricVersion: "sha256:rubric-v1",
    ...overrides,
  };
}

async function harness(options: {
  replies?: Partial<Record<AgentOperation, unknown>>;
  sources?: readonly SourceExcerpt[];
  failure?: AgentOperation;
} = {}) {
  const bundle = await loadAgentBundle(assets);
  const requests: ResponsesRequest[] = [];
  const defaults: Record<AgentOperation, unknown> = {
    research: researchOutput,
    prepare: planOutput,
    proposeProbe: probeOutput,
    observe: observeOutput,
    review: reviewOutput,
  };
  const adapters: AgentAdapters = {
    responses: {
      async create(request) {
        requests.push(request);
        if (options.failure === request.operation) {
          throw new AgentAdapterError("credential_required", false);
        }
        const output = options.replies?.[request.operation] ?? defaults[request.operation];
        return {
          outputText: typeof output === "string" ? output : JSON.stringify(output),
          providerVersion: "fixture-responses-v1",
        };
      },
    },
    researchWithTools: {
      async research(request) {
        const modelRequest: ResponsesRequest = {
          ...request,
          input: JSON.stringify({
            publicContext: request.publicContext,
            ...(request.interviewType ? { interviewType: request.interviewType } : {}),
            publicLinks: request.publicLinks,
            candidateSources: request.privateExcerpts,
            evidenceRevision: request.evidenceRevision,
          }),
          text: { format: { type: "json_schema", name: "research_output", strict: true, schema: request.outputSchema } },
          maxOutputTokens: 4096,
          store: false,
        };
        const reply = await adapters.responses.create(modelRequest);
        return {
          ...reply,
          sources: options.sources ?? [publicSource],
        };
      },
    },
  };
  return { agent: createAgent(adapters, bundle), bundle, requests, adapters };
}

test("loads a frozen, versioned asset bundle with two separate roles", async () => {
  const bundle = await loadAgentBundle(assets);
  assert.equal(Object.keys(bundle.roles).length, 2);
  assert.deepEqual(Object.keys(bundle.roles), ["interviewer", "coach"]);
  assert.equal(Object.isFrozen(bundle), true);
  assert.equal(Object.isFrozen(bundle.roles.interviewer), true);
  assert.equal(Object.isFrozen(bundle.schemas["observe.output"]), true);
  assert.match(bundle.revision, /^[a-f0-9]{64}$/);
  assert.equal(bundle.manifest.operations.observe.roleId, "coach");
  assert.equal(Object.hasOwn(bundle.manifest.operations.research, "tools"), false);
  assert.equal(Object.hasOwn(bundle.manifest.operations.prepare, "tools"), false);
});

test("regenerates invalid spoken questions once", async () => {
  const bundle = await loadAgentBundle(assets);
  let calls = 0;
  const agent = createAgent({
    responses: {
      async create() {
        calls += 1;
        const output = structuredClone(planOutput);
        output.questions[0]!.text = calls === 1
          ? "Suppose you are asked to operationalize a deployment decision."
          : "What would you delay when a launch deadline puts customer refunds at risk?";
        return { outputText: JSON.stringify(output), providerVersion: "fixture-responses-v1" };
      },
    },
  }, bundle);
  const prepared = await agent.interviewer.prepare({
    interviewId: "interview-spoken",
    requestId: "prepare-spoken",
    evidenceRevision: "sha256:evidence",
    role: "Product manager",
    interviewType: "Behavioral",
    level: null,
    questionCount: 1,
    brief: researchOutput,
  });
  assert.equal(prepared.ok, true);
  assert.equal(calls, 2);
});

test("prepare regenerates a question that repeats an earlier opening once, then rejects it", async () => {
  const bundle = await loadAgentBundle(assets);
  const repeat = "Tell me about an AI product you scaled to new customers?";
  for (const [replies, ok] of [
    [[repeat, "How do you decide what to stop doing when priorities collide?"], true],
    [[repeat, repeat], false],
  ] as const) {
    const requests: ResponsesRequest[] = [];
    const agent = createAgent({
      responses: {
        async create(request) {
          requests.push(request);
          const output = structuredClone(planOutput);
          output.questions[0]!.text = replies[requests.length - 1]!;
          return { outputText: JSON.stringify(output), providerVersion: "fixture-responses-v1" };
        },
      },
    }, bundle);
    const prepared = await agent.interviewer.prepare({
      interviewId: "interview-diversity",
      requestId: "prefetch-diversity",
      evidenceRevision: "sha256:evidence",
      role: "Agentic AI Product Manager",
      interviewType: "Product leadership",
      level: null,
      questionCount: 1,
      brief: researchOutput,
      previousQuestions: [{ id: "question-ai", text: "Tell me about an AI product you shipped?" }],
    });
    assert.equal(requests.length, 2);
    assert.doesNotMatch(requests[0]!.instructions, /Correct this issue/);
    assert.match(requests[1]!.instructions, /reuses the opening "tell me about ai" from question "question-ai"/);
    assert.equal(prepared.ok, ok);
    if (!prepared.ok) assert.equal(prepared.error.code, "invalid_output");
  }
});

test("question set checks treat the role's domain as shared context and compare the full history", () => {
  const role = "Data Engineer";
  assert.equal(roleFocusPhrase(role), "Data");
  const shared = [
    "How did you choose the data model for your last warehouse?",
    "Walk me through a data quality incident you owned.",
    "What would you tell a new hire about data contracts?",
    "Describe a time you pushed back on a data request from leadership.",
  ].map((text, index) => ({ id: `q${index + 1}`, text }));
  assert.equal(questionSetIssue(shared, { role }), null);
  assert.equal(questionSetIssue(
    [{ id: "testing", text: "How do you test data pipelines?" }],
    { role, previousQuestions: [{ id: "pipelines", text: "Describe your data pipelines." }] },
  ), null);
  assert.match(
    questionSetIssue([{ id: "again", text: "Walk me through a data migration you planned." }], { role, previousQuestions: shared }) ?? "",
    /reuses the opening "walk me through data" from question "q2"/,
  );
  const history = [
    { id: "billing", text: "How did you migrate the billing warehouse to streaming ingestion?" },
    ...Array.from({ length: 15 }, (_, index) => ({ id: `filler-${index}`, text: `Which number comes after ${index}?` })),
  ];
  assert.match(
    questionSetIssue(
      [{ id: "repeat", text: "Tell me about migrating the billing warehouse to streaming ingestion." }],
      { role, previousQuestions: history },
    ) ?? "",
    /Question "repeat" repeats the scenario of question "billing"/,
  );
});

test("probe drops a follow-up that still reuses the question's opening after one correction", async () => {
  const fixture = await harness({
    replies: {
      proposeProbe: { followUp: { anchorId: "anchor-1", text: "How would you design an event-driven service for retries?" } },
    },
  });
  const result = await fixture.agent.interviewer.proposeProbe(submittedTurn(fixture.bundle.revision), ["anchor-1"]);
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.value.followUp, null);
  const probes = fixture.requests.filter(({ operation }) => operation === "proposeProbe");
  assert.equal(probes.length, 2);
  assert.match(probes[1]!.instructions, /reuses the opening "how would you design"/);
});

test("research and preparation use editable interviewer role and skill instructions", async () => {
  const fixture = await harness();
  const research = await fixture.agent.interviewer.research(researchInput());
  assert.equal(research.ok, true);
  if (!research.ok) return;
  assert.equal(research.value.brief.sourceStatus, "grounded");
  assert.equal(research.value.evidence.sources.length, 2);
  assert.match(research.metadata.evidenceVersion, /^sha256:/);
  assert.equal(
    (JSON.parse(fixture.requests[0]!.input) as { interviewType?: string }).interviewType,
    "private freeform context",
  );

  const prepared = await fixture.agent.interviewer.prepare({
    interviewId: "interview-1",
    requestId: "prepare-1",
    evidenceRevision: research.value.evidence.revision,
    role: "Backend engineer",
    interviewType: "technical",
    level: "senior",
    questionCount: 1,
    brief: research.value.brief,
  });
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  assert.equal(Object.isFrozen(prepared.value.questions[0].anchors), true);
  assert.equal(Object.isFrozen(prepared.value.questions[0].anchors[0]), true);
  assert.match(fixture.requests[1].instructions, /You are the Interviewer/);
  assert.match(fixture.requests[1].instructions, /frozen observable rubric anchors/);
  assert.deepEqual(
    fixture.requests.map((request) => [request.operation, request.roleId, request.skillId]),
    [
      ["research", "interviewer", "research"],
      ["prepare", "interviewer", "prepare"],
    ],
  );
  assert.equal(fixture.requests.every((request) => !Object.hasOwn(request, "tools")), true);
  assert.equal(fixture.requests.every((request) => request.store === false), true);
  assert.equal(fixture.requests.every((request) => request.correlation.bundleRevision === fixture.bundle.revision), true);
  assert.equal(JSON.stringify(fixture.requests[0].text.format.schema).includes("$ref"), false);
  assert.equal(Object.hasOwn(fixture.requests[0].text.format.schema, "definitions"), false);
});

test("preparation accepts a legacy saved brief without framework claims", async () => {
  const fixture = await harness();
  const research = await fixture.agent.interviewer.research(researchInput());
  assert.ok(research.ok);
  const legacyBrief = { ...research.value.brief };
  delete legacyBrief.frameworkClaims;
  assert.equal(Object.hasOwn(legacyBrief, "frameworkClaims"), false);

  const prepared = await fixture.agent.interviewer.prepare({
    interviewId: "interview-1",
    requestId: "legacy-prepare",
    evidenceRevision: research.value.evidence.revision,
    role: "Backend engineer",
    interviewType: "behavioral",
    level: null,
    questionCount: 1,
    brief: legacyBrief,
  });
  assert.ok(prepared.ok);
  assert.equal(Object.hasOwn(JSON.parse(fixture.requests[1].input).brief, "frameworkClaims"), false);
});

test("preparation bounds large briefs with and without previous questions", async () => {
  const suppliedClaims: RoleBrief["suppliedClaims"][number][] = Array.from({ length: 60 }, (_, index) => ({
    id: `packet-${index}`,
    text: `Synthetic finding ${index}. `.padEnd(300, "x"),
    sourceId: "packet-source",
    quote: `Excerpt "${index}"\n`.padEnd(600, "q"),
    packetKind: "candidate_experience",
    packetField: "project",
  }));
  const [guidance, role, cited] = suppliedClaims.slice(-3);
  Object.assign(guidance, { packetKind: "stage_prep", packetField: "answer_method" });
  Object.assign(role, { packetKind: "target_role", packetField: "responsibility" });
  Object.assign(cited, { packetKind: "stage_prep", packetField: "focus_area" });
  suppliedClaims[0].quote = cited.quote;
  const brief = {
    ...researchOutput,
    suppliedClaims,
    competencies: [{ ...researchOutput.competencies[0], claimIds: [cited.id] }],
  };
  const original = structuredClone(brief);
  const question = { ...planOutput.questions[0], claimIds: [cited.id] };
  const fixture = await harness({ replies: { prepare: { questions: [question] } } });
  const input: QuestionPreparationInput = {
    interviewId: "interview-1",
    requestId: "prepare-large",
    evidenceRevision: "sha256:evidence",
    role: "Backend engineer",
    interviewType: "technical",
    level: "Senior",
    questionCount: 1,
    brief,
  };

  assert.ok(JSON.stringify(brief).length > 60_000);
  assert.ok((await fixture.agent.interviewer.prepare(input)).ok);
  assert.equal(fixture.requests.length, 1);
  const setupRequest = fixture.requests[0].input;
  assert.ok(setupRequest.length <= 60_000);
  const setupBrief: RoleBrief = JSON.parse(setupRequest).brief;
  assert.equal(setupBrief.suppliedClaims.length, 59);
  assert.ok(!setupBrief.suppliedClaims.some(({ id }) => id === suppliedClaims[0].id));
  assert.deepEqual(setupBrief.competencies, brief.competencies);
  assert.deepEqual(setupBrief.suppliedClaims.slice(-3), [guidance, role, cited]);
  assert.ok(setupBrief.suppliedClaims.some(({ quote }) => quote.length < 600));
  for (const { id, quote } of setupBrief.suppliedClaims) {
    assert.ok(quote && suppliedClaims.find((claim) => claim.id === id)?.quote.startsWith(quote));
  }

  const prefetch = {
    ...input,
    requestId: "prefetch-large",
    brief: { ...brief, suppliedClaims: suppliedClaims.slice(3) },
    previousQuestions: Array.from({ length: 40 }, (_, index) => ({
      id: `past-${index}`,
      text: `Past question ${index}? `.padEnd(1_100, "h"),
    })),
  };
  assert.ok(JSON.stringify(prefetch.brief).length < 60_000);
  assert.ok((await fixture.agent.interviewer.prepare(prefetch)).ok);
  assert.equal(fixture.requests.length, 2);
  const prefetchRequest = fixture.requests[1].input;
  assert.ok(prefetchRequest.length <= 60_000);
  const sent = JSON.parse(prefetchRequest) as QuestionPreparationInput;
  assert.deepEqual(sent.previousQuestions, prefetch.previousQuestions);
  assert.deepEqual(sent.brief.competencies, brief.competencies);
  assert.deepEqual(sent.brief.suppliedClaims.slice(-3).map(({ id }) => id), [guidance.id, role.id, cited.id]);
  const omitted = prefetch.brief.suppliedClaims.find(({ id }) => !sent.brief.suppliedClaims.some((claim) => claim.id === id));
  assert.ok(omitted);
  question.claimIds = [omitted.id];
  const rejected = await fixture.agent.interviewer.prepare({ ...prefetch, requestId: "prefetch-omitted" });
  assert.equal(fixture.requests.length, 3);
  assert.ok(!rejected.ok);
  assert.equal(rejected.error.code, "invalid_output");
  assert.deepEqual(brief, original);
});

test("preparation accepts a question based on a public framework, separate from employer claims", async () => {
  const quote = "Describe the action you took and what changed.";
  const claim = { id: "action-result", text: "Explain the action and its result.", sourceId: "public-1", quote };
  const anchor = { id: "action-result", label: "Action and result",
    coveredWhen: "Describes a personal action and its result.", partialWhen: "Describes an action without a result." };
  const question = { ...planOutput.questions[0], text: "Tell me about a service change you led?", anchors: [anchor], claimIds: [claim.id] };
  const fixture = await harness({
    sources: [{ ...publicSource, text: quote }],
    replies: {
      research: { ...researchOutput, competencies: [], suppliedClaims: [], employerClaims: [], frameworkClaims: [claim] },
      prepare: { questions: [question] },
      observe: { observations: [{ anchorId: anchor.id, rating: "partial", quote: "I added a cache.", reason: "Action is clear. Result is missing." }],
        feedback: { strength: "You named your change.", improvement: "Describe the effect of the cache.", missedOpportunities: [], answerStructure: [], rewrite: null } },
      review: { keep: [], change: [], exercise: [{ observationIds: ["turn-1:action-result"], text: "Practice explaining the effect of the cache." }] },
    },
  });
  const research = await fixture.agent.interviewer.research(researchInput());
  assert.ok(research.ok);
  assert.deepEqual(research.value.brief.frameworkClaims, [claim]);
  assert.deepEqual(research.value.brief.employerClaims, []);
  const prepared = await fixture.agent.interviewer.prepare({
    interviewId: "interview-1", requestId: "prepare-1", role: "Backend engineer", level: null,
    interviewType: "behavioral", questionCount: 1, evidenceRevision: research.value.evidence.revision,
    brief: research.value.brief,
  });
  assert.ok(prepared.ok);
  assert.deepEqual(prepared.value.questions[0].claimIds, [claim.id]);
  assert.deepEqual(JSON.parse(fixture.requests[1].input).brief.frameworkClaims, [claim]);
  const turn = submittedTurn(fixture.bundle.revision, { question: { id: question.id, text: question.text },
    committedAnswer: { version: "answer-v1", text: "I added a cache." }, rubric: prepared.value.questions[0].anchors,
    rubricVersion: prepared.value.rubricVersion, evidenceRevision: research.value.evidence.revision });
  const observation = await fixture.agent.coach.observe(turn);
  assert.ok(observation.ok);
  assert.equal(observation.value.observations[0].rating, "partial");
  assert.deepEqual(JSON.parse(fixture.requests[2].input).turn.rubric, [anchor]);
  const review = await fixture.agent.coach.review({ interviewId: turn.interviewId, requestId: "review", bundleRevision: turn.bundleRevision,
    evidenceRevision: turn.evidenceRevision, rubricVersion: turn.rubricVersion, observations: observation.value.observations });
  assert.ok(review.ok);
  assert.deepEqual(review.value.exercise[0].observationIds, [observation.value.observations[0].id]);
});

test("research rejects answer frameworks attributed to a candidate or an unsupported public quote", async () => {
  for (const [sourceId, quote] of [["candidate-notes", privateText], ["public-1", "Use the STAR method."]]) {
    const fixture = await harness({ replies: {
      research: { ...researchOutput, frameworkClaims: [{ id: "framework", text: "Use STAR.", sourceId, quote }] },
    } });
    const result = await fixture.agent.interviewer.research(researchInput());
    assert.ok(!result.ok);
    assert.equal(result.error.code, "invalid_output");
  }
});

test("role and skill edits change the emitted model instructions", async () => {
  const fixture = await harness();
  const editedRole = {
    ...fixture.bundle.roles.interviewer,
    instructions: "Edited interviewer role.",
    roleVersion: "role-edit-v2",
  };
  const editedSkill = {
    ...fixture.bundle.skills.prepare,
    instructions: "Edited preparation skill.",
    skillVersion: "skill-edit-v2",
  };
  const editedBundle = {
    ...fixture.bundle,
    roles: { ...fixture.bundle.roles, interviewer: editedRole },
    skills: { ...fixture.bundle.skills, prepare: editedSkill },
    promptVersions: { ...fixture.bundle.promptVersions, prepare: "prompt-edit-v2" },
  } as AgentBundle;
  const editedAgent = createAgent(
    {
      responses: {
        async create(request) {
          fixture.requests.push(request);
          return { outputText: JSON.stringify(planOutput), providerVersion: "fixture-v1" };
        },
      },
    },
    editedBundle,
  );
  const result = await editedAgent.interviewer.prepare({
    interviewId: "interview-1",
    requestId: "prepare-edit",
    evidenceRevision: "evidence-1",
    role: "Backend engineer",
    interviewType: null,
    level: null,
    questionCount: 1,
    brief: {
      roleScope: "Build services.",
      seniority: "Senior",
      competencies: [{ id: "systems", name: "Platform systems", claimIds: ["claim-public"] }],
      employerClaims: [{ id: "claim-public", text: "Build services.", sourceId: "public-1", quote: "services" }],
      suppliedClaims: [],
      generalSuggestions: [],
      gaps: [],
      sourceStatus: "grounded",
    },
  });
  assert.equal(result.ok, true);
  assert.match(fixture.requests.at(-1)!.instructions, /Edited interviewer role/);
  assert.match(fixture.requests.at(-1)!.instructions, /Edited preparation skill/);
});

test("rejects insecure public links before calling the research adapter", async () => {
  const fixture = await harness();
  const result = await fixture.agent.interviewer.research({
    ...researchInput(),
    publicLinks: [{ url: "http://careers.acme.example/private" }],
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "invalid_input");
  assert.equal(fixture.requests.length, 0);
});

test("research accepts only unique HTTPS source excerpts", async () => {
  const fixture = await harness({
    sources: [
      publicSource,
      { ...publicSource, id: "insecure", url: "http://example.net/page" },
      { ...publicSource, id: "public-1" },
    ],
    replies: {
      research: {
        ...researchOutput,
        competencies: [],
        employerClaims: [],
        suppliedClaims: [],
        sourceStatus: "general_only",
      },
    },
  });
  const result = await fixture.agent.interviewer.research(researchInput());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.value.evidence.sources.map(({ id }) => id), ["public-1", "candidate-notes"]);
  }
});

test("Coach observes a committed turn independently of any Interviewer result", async () => {
  const fixture = await harness();
  const turn = submittedTurn(fixture.bundle.revision);
  const result = await fixture.agent.coach.observe(turn);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.observations[0].quote, "I built a cache.");
  assert.deepEqual(result.value.observations[0].quoteRange, { start: 0, end: 16 });
  assert.equal(result.value.observations[0].provenance.operation, "observe");
  assert.equal(result.value.observations[0].provenance.roleId, "coach");
  assert.deepEqual(fixture.requests.map((request) => request.operation), ["observe"]);
  assert.equal(fixture.requests[0].roleId, "coach");
  assert.equal(fixture.requests[0].skillId, "observe");
});

test("Coach validates missed opportunity grounding", async () => {
  const anchor = planOutput.questions[0].anchors[0];
  const fixture = await harness({
    replies: {
      observe: {
        observations: [{
          anchorId: anchor.id,
          rating: "partial",
          quote: "I built a cache.",
          reason: "The action is clear, but the outcome is absent.",
        }],
        feedback: {
          strength: "You named the action.",
          improvement: "Explain the outcome.",
          missedOpportunities: [{
            anchorId: anchor.id,
            text: "Name the reliability result expected for this round.",
            claimId: "stage-reliability",
          }],
          answerStructure: [],
          rewrite: null,
        },
      },
    },
  });
  const turn = submittedTurn(fixture.bundle.revision);
  const context = {
    role: "Backend engineer",
    interviewType: "system design",
    employerClaims: [],
    frameworkClaims: [],
    stagePrepClaims: [{
      id: "stage-reliability",
      text: "Explain the reliability result.",
      sourceId: "packet-1",
      quote: "Strong answers name the reliability result.",
    }],
    generalSuggestions: [],
  };
  const accepted = await fixture.agent.coach.observe(turn, undefined, context);
  assert.ok(accepted.ok);
  assert.equal(accepted.value.feedback.missedOpportunities![0].claimId, "stage-reliability");

  const invalid = await harness({
    replies: {
      observe: {
        observations: [{
          anchorId: anchor.id,
          rating: "partial",
          quote: "I built a cache.",
          reason: "The outcome is absent.",
        }],
        feedback: {
          strength: null,
          improvement: "Explain the outcome.",
          missedOpportunities: [{
            anchorId: anchor.id,
            text: "Use the source packet signal.",
            claimId: "not-supplied",
          }],
          answerStructure: [],
          rewrite: null,
        },
      },
    },
  });
  const rejected = await invalid.agent.coach.observe(
    submittedTurn(invalid.bundle.revision),
    undefined,
    context,
  );
  assert.ok(!rejected.ok);
  assert.equal(rejected.error.code, "invalid_output");

  const invalidAnchor = await harness({
    replies: {
      observe: {
        observations: [{
          anchorId: anchor.id,
          rating: "covered",
          quote: "I built a cache.",
          reason: "The answer covers this anchor.",
        }],
        feedback: {
          strength: "You covered the anchor.",
          improvement: null,
          missedOpportunities: [{
            anchorId: anchor.id,
            text: "Add more detail even though the anchor is covered.",
            claimId: "stage-reliability",
          }],
          answerStructure: [],
          rewrite: null,
        },
      },
    },
  });
  const rejectedAnchor = await invalidAnchor.agent.coach.observe(
    submittedTurn(invalidAnchor.bundle.revision),
    undefined,
    context,
  );
  assert.ok(!rejectedAnchor.ok);
  assert.equal(rejectedAnchor.error.code, "invalid_output");
});

test("Coach keeps grounded answer structure and per-question rewrites", async () => {
  const anchor = planOutput.questions[0].anchors[0];
  const observation = {
    anchorId: anchor.id,
    rating: "partial",
    quote: "I built a cache.",
    reason: "The action is clear, but the outcome is absent.",
  };
  const observeWith = async (feedback: Record<string, unknown>, answer?: string) => {
    const fixture = await harness({
      replies: {
        observe: {
          observations: [observation],
          feedback: { strength: null, improvement: "Explain the outcome.", missedOpportunities: [], ...feedback },
        },
      },
    });
    const result = await fixture.agent.coach.observe(submittedTurn(fixture.bundle.revision, answer
      ? { committedAnswer: { version: "answer-v1", text: answer } }
      : {}));
    assert.ok(result.ok);
    return result.value.feedback;
  };
  const groundedText = [
    "I built a cache because [add the problem you saw and who it affected].",
    "The situation was [add the context and why it mattered to the team].",
    "My task was [add the goal you owned and the constraint you faced].",
    "First, I [add the first action you took and why you chose it].",
    "It reduced repeated work by [add the measured change and how you checked it].",
    "The result was [add the outcome you saw].",
    "Next time I would [add what you would change and why].",
  ].join(" ");
  const evidenceQuotes = ["I built a cache.", "It reduced repeated work."];

  const grounded = await observeWith({
    answerStructure: [
      { anchorId: anchor.id, text: "Open with the cache you built, then say what it changed." },
      { anchorId: "not-in-rubric", text: "Talk about something else." },
    ],
    rewrite: { text: groundedText, evidenceQuotes },
  });
  assert.deepEqual(grounded.answerStructure, [
    { anchorId: anchor.id, text: "Open with the cache you built, then say what it changed." },
  ]);
  assert.deepEqual(grounded.rewrite, {
    text: groundedText,
    evidenceSpans: [
      { start: 0, end: 16, quote: "I built a cache." },
      { start: 17, end: 42, quote: "It reduced repeated work." },
    ],
  });

  const framingOnly = groundedText.split(/(?<=\.) /).filter((_, index) => index !== 0 && index !== 4);
  const adversarial: [string, { text: string; evidenceQuotes: string[] }, string?][] = [
    ["new name", { text: groundedText.replace("I built a cache", "I built a cache for Contoso"), evidenceQuotes }],
    ["new number", { text: groundedText.replace("repeated work by", "repeated work by 40%"), evidenceQuotes }],
    ["new outcome", { text: groundedText.replace("repeated work by", "repeated work and cut latency by"), evidenceQuotes }],
    ["negation", { text: groundedText.replace("It reduced", "It never reduced"), evidenceQuotes }],
    ["uncited answer fact", {
      text: groundedText.replace("The result was", "Dana led the launch. The result was"), evidenceQuotes,
    }, "I built a cache. It reduced repeated work. Dana led the launch."],
    ["name in a blank", { text: groundedText.replace("[add the outcome you saw]", "[add how Contoso used it]"), evidenceQuotes }],
    ["number in a blank", { text: groundedText.replace("[add the outcome you saw]", "[add the 3 outcomes you saw]"), evidenceQuotes }],
    ["other bracket", { text: groundedText.replace("[add the outcome you saw]", "[with the team]"), evidenceQuotes }],
    ["invented quote", { text: groundedText, evidenceQuotes: ["I built a distributed cache."] }],
    ["hiring verdict", { text: groundedText.replace("Next time", "You should hire me. Next time"), evidenceQuotes }],
    ["blanks only", { text: [...framingOnly, ...framingOnly].join(" "), evidenceQuotes }],
    ["under 30 seconds", {
      text: "I built a cache because [add the problem you saw]. It reduced repeated work by [add the measured change].",
      evidenceQuotes,
    }],
    ["over 60 seconds", { text: `${groundedText} ${groundedText}`, evidenceQuotes }],
  ];
  for (const [label, rewrite, answer] of adversarial) {
    const dropped = await observeWith({ answerStructure: [], rewrite }, answer);
    assert.equal(dropped.rewrite, null, label);
    assert.equal(dropped.improvement, "Explain the outcome.");
  }
});
test("Interviewer probe and Coach observation accept the same independent submitted turn", async () => {
  const fixture = await harness();
  const turn = submittedTurn(fixture.bundle.revision);
  const [probe, observed] = await Promise.all([
    fixture.agent.interviewer.proposeProbe(turn, ["anchor-1"]),
    fixture.agent.coach.observe(turn),
  ]);
  assert.equal(probe.ok, true);
  assert.equal(observed.ok, true);
  assert.deepEqual(
    fixture.requests.map((request) => [request.operation, request.roleId, request.skillId]).sort(),
    [
      ["observe", "coach", "observe"],
      ["proposeProbe", "interviewer", "probe"],
    ],
  );
  const requestInputs = new Map(
    fixture.requests.map((request) => [request.operation, JSON.parse(request.input)]),
  );
  assert.deepEqual(requestInputs.get("proposeProbe").turn, requestInputs.get("observe").turn);
});

test("rejects invented quotes, missing anchors, and malformed model output", async () => {
  const badQuote = await harness({
    replies: {
      observe: {
        observations: [
          { anchorId: "anchor-1", rating: "covered", quote: "I launched a spacecraft.", reason: "Evidence." },
        ],
        feedback: { strength: null, improvement: null, missedOpportunities: [], answerStructure: [], rewrite: null },
      },
    },
  });
  const quoteResult = await badQuote.agent.coach.observe(submittedTurn(badQuote.bundle.revision));
  assert.equal(quoteResult.ok, false);
  if (!quoteResult.ok) assert.equal(quoteResult.error.code, "invalid_output");

  const missingAnchor = await harness({
    replies: {
      observe: {
        observations: [],
        feedback: { strength: null, improvement: null, missedOpportunities: [], answerStructure: [], rewrite: null },
      },
    },
  });
  const missingResult = await missingAnchor.agent.coach.observe(submittedTurn(missingAnchor.bundle.revision));
  assert.equal(missingResult.ok, false);
  if (!missingResult.ok) assert.equal(missingResult.error.code, "invalid_output");

  const malformed = await harness({ replies: { prepare: "{not-json" } });
  const malformedResult = await malformed.agent.interviewer.prepare({
    interviewId: "interview-1",
    requestId: "bad-json",
    evidenceRevision: "evidence-1",
    role: "Backend engineer",
    interviewType: null,
    level: null,
    questionCount: 1,
    brief: {
      roleScope: "Build services.",
      seniority: "Senior",
      competencies: [{ id: "systems", name: "Platform systems", claimIds: ["claim-public"] }],
      employerClaims: [{ id: "claim-public", text: "Build services.", sourceId: "public-1", quote: "services" }],
      suppliedClaims: [],
      generalSuggestions: [],
      gaps: [],
      sourceStatus: "grounded",
    },
  });
  assert.equal(malformedResult.ok, false);
  if (!malformedResult.ok) assert.equal(malformedResult.error.code, "invalid_output");
});

test("rejects unknown evidence references and quotes during research", async () => {
  const invalidSource = await harness({
    replies: {
      research: {
        ...researchOutput,
        employerClaims: [{ ...researchOutput.employerClaims[0], sourceId: "not-a-source" }],
      },
    },
  });
  const missingSource = await invalidSource.agent.interviewer.research(researchInput());
  assert.equal(missingSource.ok, false);
  if (!missingSource.ok) assert.equal(missingSource.error.code, "invalid_output");

  const invalidQuote = await harness({
    replies: {
      research: {
        ...researchOutput,
        employerClaims: [{ ...researchOutput.employerClaims[0], quote: "Acme has ten offices." }],
      },
    },
  });
  const inventedQuote = await invalidQuote.agent.interviewer.research(researchInput());
  assert.equal(inventedQuote.ok, false);
  if (!inventedQuote.ok) assert.equal(inventedQuote.error.code, "invalid_output");
});

test("maps provider failures to explicit errors instead of fabricated success", async () => {
  const fixture = await harness({ failure: "research" });
  const result = await fixture.agent.interviewer.research(researchInput());
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.code, "credential_required");
    assert.equal(result.error.retryable, false);
  }
});

test("rejects follow-up proposals outside the caller's allowed rubric anchors", async () => {
  const fixture = await harness({
    replies: {
      proposeProbe: { followUp: { anchorId: "invented-anchor", text: "Tell me more?" } },
    },
  });
  const result = await fixture.agent.interviewer.proposeProbe(
    submittedTurn(fixture.bundle.revision),
    ["anchor-1"],
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "invalid_output");
});

test("moves on without a model call when the configured probe limit is reached", async () => {
  const fixture = await harness();
  const requestCount = fixture.requests.length;
  const result = await fixture.agent.interviewer.proposeProbe(
    submittedTurn(fixture.bundle.revision),
    ["anchor-1"],
    { followUpsUsed: 2, maxFollowUpsPerQuestion: 2 },
  );
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.value.followUp, null);
  assert.equal(fixture.requests.length, requestCount);
});

test("passes prior same-story answers to probe and observe", async () => {
  const fixture = await harness();
  const turn = submittedTurn(fixture.bundle.revision, {
    question: { id: "followup-turn-1", text: "What did you decide next?" },
    committedAnswer: {
      version: "answer-followup",
      text: "I built a cache. It reduced repeated work.",
    },
  });
  const answerHistory = {
    baseQuestion: { id: "question-1", text: "Tell me about a product decision." },
    priorTurns: [{
      question: { id: "question-1", text: "Tell me about a product decision." },
      answer: "I led the reporting product roadmap.",
    }],
  };

  const probe = await fixture.agent.interviewer.proposeProbe(
    turn,
    ["anchor-1"],
    { followUpsUsed: 1, maxFollowUpsPerQuestion: 2 },
    answerHistory,
  );
  const observed = await fixture.agent.coach.observe(turn, answerHistory);

  assert.equal(probe.ok, true);
  assert.equal(observed.ok, true, JSON.stringify(observed));
  const probeInput = JSON.parse(fixture.requests.find(({ operation }) => operation === "proposeProbe")!.input);
  const observeInput = JSON.parse(fixture.requests.find(({ operation }) => operation === "observe")!.input);
  assert.deepEqual(probeInput.answerHistory, answerHistory);
  assert.deepEqual(observeInput.answerHistory, answerHistory);
});

test("adapts probe and observe inputs to legacy pinned schemas", async () => {
  const fixture = await harness({
    replies: {
      observe: {
        ...observeOutput,
        feedback: {
          strength: observeOutput.feedback.strength,
          improvement: observeOutput.feedback.improvement,
        },
      },
    },
  });
  const legacyBundle = structuredClone(fixture.bundle) as AgentBundle;
  for (const operation of ["proposeProbe", "observe"] as const) {
    const inputPath = legacyBundle.manifest.operations[operation].inputSchema;
    const schema = legacyBundle.schemas[inputPath] as Record<string, unknown>;
    const properties = schema.properties as Record<string, unknown>;
    delete properties.followUpPolicy;
    delete properties.answerHistory;
    const submittedTurnSchema = (schema.definitions as Record<string, any>).submittedTurn;
    delete submittedTurnSchema.properties.mode;
    schema.required = (schema.required as string[])
      .filter((field) => field !== "followUpPolicy" && field !== "answerHistory");
  }
  const observeOutputPath = legacyBundle.manifest.operations.observe.outputSchema;
  const observeSchema = legacyBundle.schemas[observeOutputPath] as Record<string, unknown>;
  const feedbackSchema = ((observeSchema.properties as Record<string, any>).feedback
    .properties) as Record<string, unknown>;
  delete feedbackSchema.missedOpportunities;
  delete feedbackSchema.answerStructure;
  delete feedbackSchema.rewrite;
  (observeSchema.properties as Record<string, any>).feedback.required = ["strength", "improvement"];
  const legacyAgent = createAgent(fixture.adapters, legacyBundle);
  const turn = { ...submittedTurn(legacyBundle.revision), mode: "writing" as const };

  const probe = await legacyAgent.interviewer.proposeProbe(turn, ["anchor-1"], {
    followUpsUsed: 0,
    maxFollowUpsPerQuestion: 3,
  });
  const observed = await legacyAgent.coach.observe(turn);

  assert.equal(probe.ok, true);
  assert.equal(observed.ok, true);
  if (observed.ok) {
    assert.deepEqual(observed.value.feedback.missedOpportunities, []);
    assert.deepEqual(observed.value.feedback.answerStructure, []);
    assert.equal(observed.value.feedback.rewrite, null);
  }
  const requestInputs = fixture.requests
    .filter(({ operation }) => operation === "proposeProbe" || operation === "observe")
    .map(({ input }) => JSON.parse(input) as Record<string, unknown>);
  assert.equal(requestInputs.length, 2);
  for (const input of requestInputs) {
    assert.equal(Object.hasOwn(input, "followUpPolicy"), false);
    assert.equal(Object.hasOwn(input, "answerHistory"), false);
    assert.equal(Object.hasOwn(input.turn as Record<string, unknown>, "mode"), false);
  }
});

test("rejects answer history beyond the configured maximum chain depth", async () => {
  const fixture = await harness();
  const priorTurns = Array.from({ length: 6 }, (_, index) => ({
    question: { id: `question-${index}`, text: `Question ${index}` },
    answer: `Answer ${index}`,
  }));
  const result = await fixture.agent.coach.observe(submittedTurn(fixture.bundle.revision), {
    baseQuestion: { id: "question-1", text: "Describe a decision." },
    priorTurns,
  });

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "invalid_input");
  assert.equal(fixture.requests.length, 0);
});

test("review rejects stale or mixed observations before making a model request", async () => {
  const fixture = await harness();
  const observed = await fixture.agent.coach.observe(submittedTurn(fixture.bundle.revision));
  assert.equal(observed.ok, true);
  if (!observed.ok) return;
  const before = fixture.requests.length;
  const result = await fixture.agent.coach.review({
    interviewId: "interview-1",
    requestId: "review-stale",
    bundleRevision: fixture.bundle.revision,
    evidenceRevision: "different-evidence",
    rubricVersion: "sha256:rubric-v1",
    observations: observed.value.observations,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "invalid_input");
  assert.equal(fixture.requests.length, before);
});

test("review cites only saved observations and rejects hiring judgments", async () => {
  const fixture = await harness();
  const observed = await fixture.agent.coach.observe(submittedTurn(fixture.bundle.revision));
  assert.equal(observed.ok, true);
  if (!observed.ok) return;
  const provenance = observed.value.observations[0].provenance;
  const good = await fixture.agent.coach.review({
    interviewId: provenance.interviewId,
    requestId: "review-1",
    bundleRevision: fixture.bundle.revision,
    evidenceRevision: provenance.evidenceRevision,
    rubricVersion: provenance.rubricVersion,
    observations: observed.value.observations,
  });
  assert.equal(good.ok, true);
  assert.deepEqual(fixture.requests.slice(-1).map((request) => [request.roleId, request.skillId]), [
    ["coach", "review"],
  ]);

  const bad = await harness({
    replies: {
      review: {
        keep: [{ observationIds: ["turn-1:anchor-1"], text: "I would hire this candidate." }],
        change: [],
        exercise: [],
      },
    },
  });
  const badObserved = await bad.agent.coach.observe(submittedTurn(bad.bundle.revision));
  assert.equal(badObserved.ok, true);
  if (!badObserved.ok) return;
  const badProvenance = badObserved.value.observations[0].provenance;
  const badReview = await bad.agent.coach.review({
    interviewId: badProvenance.interviewId,
    requestId: "review-bad",
    bundleRevision: bad.bundle.revision,
    evidenceRevision: badProvenance.evidenceRevision,
    rubricVersion: badProvenance.rubricVersion,
    observations: badObserved.value.observations,
  });
  assert.equal(badReview.ok, false);
  if (!badReview.ok) assert.equal(badReview.error.code, "invalid_output");
});

test("review allows a saved observation in multiple points and rejects unknown IDs", async () => {
  const repeatedId = "turn-1:anchor-1";
  const repeated = await harness({
    replies: {
      review: {
        keep: [{ observationIds: [repeatedId], text: "Keep the concrete example." }],
        change: [{ observationIds: [repeatedId], text: "Add the reliability trade-off." }],
        exercise: [],
      },
    },
  });

  test("review rewrites require same-answer observations and exact nonempty evidence spans", async () => {
    for (const rewrite of [
      {
        questionId: "question-1",
        answerId: "turn-1",
        observationIds: ["turn-1:anchor-1"],
        text: "I built a cache.",
        evidenceSpans: [],
      },
      {
        questionId: "question-1",
        answerId: "turn-1",
        observationIds: ["turn-1:anchor-1"],
        text: "I built a cache.",
        evidenceSpans: [{ start: 0, end: 16, quote: "I built a cache." }],
      },
    ]) {
      const invalid = await harness({
        replies: { review: { keep: [], change: [], exercise: [], rewrites: [rewrite] } },
      });
      const turn = submittedTurn(invalid.bundle.revision);
      const observed = await invalid.agent.coach.observe(turn);
      assert.equal(observed.ok, true);
      if (!observed.ok) continue;
      const other = submittedTurn(invalid.bundle.revision, {
        turnId: "other-turn",
        committedAnswer: { version: "other-v1", text: "A different answer." },
      });
      const result = await invalid.agent.coach.review({
        interviewId: turn.interviewId,
        requestId: "review-rewrite",
        bundleRevision: invalid.bundle.revision,
        evidenceRevision: turn.evidenceRevision,
        rubricVersion: turn.rubricVersion,
        observations: observed.value.observations.map((observation) => ({
          ...observation,
          ...(rewrite.evidenceSpans.length ? {
            answerId: other.turnId,
            provenance: { ...observation.provenance, turnId: other.turnId, answerVersion: other.committedAnswer.version },
          } : {}),
        })),
        committedAnswers: [turn, other],
      });
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.error.code, "invalid_output");
    }
  });
  const observed = await repeated.agent.coach.observe(submittedTurn(repeated.bundle.revision));
  assert.equal(observed.ok, true);
  if (!observed.ok) return;
  const provenance = observed.value.observations[0].provenance;
  const accepted = await repeated.agent.coach.review({
    interviewId: provenance.interviewId,
    requestId: "review-repeated",
    bundleRevision: repeated.bundle.revision,
    evidenceRevision: provenance.evidenceRevision,
    rubricVersion: provenance.rubricVersion,
    observations: observed.value.observations,
  });
  assert.equal(accepted.ok, true);

  const unknown = await harness({
    replies: {
      review: {
        keep: [{ observationIds: ["not-saved"], text: "Keep the example." }],
        change: [],
        exercise: [],
      },
    },
  });
  const unknownObserved = await unknown.agent.coach.observe(submittedTurn(unknown.bundle.revision));
  assert.equal(unknownObserved.ok, true);
  if (!unknownObserved.ok) return;
  const unknownProvenance = unknownObserved.value.observations[0].provenance;
  const rejected = await unknown.agent.coach.review({
    interviewId: unknownProvenance.interviewId,
    requestId: "review-unknown",
    bundleRevision: unknown.bundle.revision,
    evidenceRevision: unknownProvenance.evidenceRevision,
    rubricVersion: unknownProvenance.rubricVersion,
    observations: unknownObserved.value.observations,
  });
  assert.equal(rejected.ok, false);
  if (!rejected.ok) assert.equal(rejected.error.code, "invalid_output");
});

test("compatibility APIs route through separate role operations", async () => {
  const fixture = await harness();
  const prepared = await fixture.agent.prepare(researchInput());
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  assert.equal(prepared.value.operationMetadata.research.operation, "research");
  assert.equal(prepared.value.operationMetadata.prepare.operation, "prepare");
  const question = prepared.value.plan.questions[0];
  const assessment = await fixture.agent.assess({
    evidenceRevision: prepared.value.evidence.revision,
    question,
    answer: { id: "turn-1", questionId: question.id, version: "answer-v1", text: "I built a cache." },
    followUp: {
      allowed: true,
      baseFollowUps: 0,
      totalFollowUps: 0,
      allowedAnchorIds: ["anchor-1"],
    },
    interviewId: "interview-1",
    rubricVersion: prepared.value.plan.rubricVersion,
  });
  assert.equal(assessment.ok, true);
  if (!assessment.ok) return;
  assert.equal(assessment.value.operationMetadata.proposeProbe.operation, "proposeProbe");
  assert.equal(assessment.value.operationMetadata.observe.operation, "observe");
  const reviewed = await fixture.agent.review({
    evidenceRevision: prepared.value.evidence.revision,
    observations: assessment.value.observations,
  });
  assert.equal(reviewed.ok, true);
  assert.deepEqual(
    fixture.requests.map((request) => request.operation),
    ["research", "prepare", "proposeProbe", "observe", "review"],
  );
});

test("research canonicalizes whitespace, smart punctuation, and ellipsis quotes back to exact source spans", async () => {
  const pageText = "Engineers own distributed\n  consensus — including “zero-downtime” leader election and failover.";
  const candidateNote = "Led multi-region raft\nupgrades   across 40 clusters.";
  const fixture = await harness({
    sources: [{ ...publicSource, text: pageText }],
    replies: {
      research: {
        ...researchOutput,
        competencies: [{ id: "comp-1", name: "Distributed consensus", claimIds: ["emp-1", "sup-1"] }],
        employerClaims: [{
          id: "emp-1",
          text: "Owns leader election and failover.",
          sourceId: "public-1",
          quote: "...distributed consensus - including \"zero-downtime\" leader election...",
        }],
        suppliedClaims: [{
          id: "sup-1",
          text: "Led multi-region raft upgrades.",
          sourceId: "candidate-notes",
          quote: "led multi-region raft upgrades across 40 clusters.",
        }],
      },
    },
  });

  const baseInput = researchInput();
  const result = await fixture.agent.interviewer.research({
    ...baseInput,
    privateExcerpts: [{ id: "candidate-notes", label: "Resume", locator: "p.1", text: candidateNote }],
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(
    result.value.brief.employerClaims[0]?.quote,
    "distributed\n  consensus — including “zero-downtime” leader election",
  );
  assert.equal(pageText.includes(result.value.brief.employerClaims[0]!.quote), true);
  assert.equal(result.value.brief.suppliedClaims[0]?.quote, candidateNote);

  const spliced = await harness({
    sources: [{ ...publicSource, text: pageText }],
    replies: {
      research: {
        ...researchOutput,
        employerClaims: [{
          id: "claim-public",
          text: "Spliced quote.",
          sourceId: "public-1",
          quote: "Engineers own ... failover.",
        }],
      },
    },
  });
  const splicedResult = await spliced.agent.interviewer.research(baseInput);
  assert.equal(splicedResult.ok, false);
  if (!splicedResult.ok) assert.equal(splicedResult.error.code, "invalid_output");
});

