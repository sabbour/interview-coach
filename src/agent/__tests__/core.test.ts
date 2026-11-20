import assert from "node:assert/strict";
import test from "node:test";
import { AgentAdapterError, createAgent } from "../index.ts";
import type {
  AgentAdapters,
  AgentOperation,
  CoachingReview,
  Observation,
  PracticeQuestion,
  PrepareInput,
  PublicDiscoveryInput,
  PublicPage,
  PublicReadInput,
  ResponsesRequest,
} from "../index.ts";

const publicUrl = "https://careers.acme.example/backend";
const publicText = "Acme builds event-driven platform services.";
const privateText = "I reduced request latency by 20 percent.";

const researchOutput = {
  competencies: [
    { id: "competency-1", name: "Platform systems", claimIds: ["claim-1"] },
  ],
  employerClaims: [
    {
      id: "claim-1",
      text: "Acme builds event-driven platform services.",
      sourceId: "public-1",
      quote: "event-driven platform services",
    },
  ],
  suppliedClaims: [
    {
      id: "claim-2",
      text: "The supplied notes report a latency reduction.",
      sourceId: "candidate-notes",
      quote: "I reduced request latency by 20 percent.",
    },
  ],
  generalSuggestions: [
    {
      id: "general-1",
      text: "Practice explaining system trade-offs.",
      label: "general",
    },
  ],
  gaps: [],
};

const planOutput: { questions: PracticeQuestion[] } = {
  questions: [
    {
      id: "question-1",
      text: "How would you design an event-driven service?",
      competency: "Platform systems",
      difficulty: "intermediate",
      claimIds: ["claim-1"],
      generic: false,
      followUpIntent: "Ask about a reliability trade-off.",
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

const assessmentOutput = {
  observations: [
    {
      anchorId: "anchor-1",
      rating: "covered",
      quote: "I built a cache.",
      reason: "The answer names a concrete implementation.",
    },
  ],
  feedback: {
    strength: "The example names a clear action.",
    improvement: "Explain the reliability trade-off.",
  },
  followUp: null,
};

const reviewOutput: CoachingReview = {
  keep: [
    {
      observationIds: ["answer-1:anchor-1"],
      text: "Keep the clear implementation detail.",
    },
  ],
  change: [],
  exercise: [],
};

const sourcePage = {
  requestedUrl: publicUrl,
  url: publicUrl,
  title: "Acme careers",
  locator: "Platform engineering",
  text: publicText,
};

function prepareInput(): PrepareInput {
  return {
    publicContext: {
      company: "Acme",
      role: "Backend engineer",
    },
    approvedDomains: ["acme.example"],
    evidenceRevision: "draft-v1",
    questionCount: 1,
    interviewType: "private freeform context",
    publicLinks: [{ url: publicUrl }],
    privateExcerpts: [
      {
        id: "candidate-notes",
        label: "Candidate notes",
        locator: "Page 1",
        text: privateText,
      },
    ],
  };
}

function harness(options: {
  replies?: Partial<Record<AgentOperation, unknown>>;
  pages?: readonly PublicPage[];
  failure?: { operation: AgentOperation; error: AgentAdapterError };
  discoveryUrls?: readonly string[];
  discoveryEnabled?: boolean;
} = {}) {
  const requests: ResponsesRequest[] = [];
  const readRequests: PublicReadInput[] = [];
  const discoveryRequests: PublicDiscoveryInput[] = [];
  const defaults: Record<AgentOperation, unknown> = {
    research: researchOutput,
    prepare: planOutput,
    assess: assessmentOutput,
    review: reviewOutput,
  };
  const adapters: AgentAdapters = {
    responses: {
      async create(request) {
        requests.push(request);
        if (options.failure?.operation === request.operation) {
          throw options.failure.error;
        }
        const output =
          options.replies?.[request.operation] ?? defaults[request.operation];
        return {
          outputText:
            typeof output === "string" ? output : JSON.stringify(output),
          providerVersion: "fixture-provider-v1",
        };
      },
    },
    reader: {
      async read(input) {
        readRequests.push(input);
        return options.pages ?? [sourcePage];
      },
    },
    ...(options.discoveryEnabled === false
      ? {}
      : {
          discovery: {
            async discover(input: PublicDiscoveryInput) {
              discoveryRequests.push(input);
              return options.discoveryUrls ?? [];
            },
          },
        }),
  };
  return {
    agent: createAgent(adapters),
    requests,
    readRequests,
    discoveryRequests,
  };
}

test("runs deterministic research, preparation, assessment, and review", async () => {
  const fixture = harness();
  const prepared = await fixture.agent.prepare(prepareInput());
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;

  assert.equal(prepared.value.brief.sourceStatus, "grounded");
  assert.equal(prepared.value.plan.rubricVersion, "rubric-v1");
  assert.equal(Object.isFrozen(prepared.value.plan.questions[0].anchors), true);
  assert.match(prepared.metadata.evidenceVersion, /^sha256:/);
  assert.equal(prepared.metadata.promptVersion, "1.0.0");
  assert.equal(prepared.metadata.schemaVersion, "1.0.0");
  assert.deepEqual(
    fixture.requests.map((request) => request.operation),
    ["research", "prepare"],
  );
  assert.equal(fixture.requests.every((request) => request.store === false), true);
  assert.equal(
    fixture.requests.every((request) => !Object.hasOwn(request, "tools")),
    true,
  );

  const assessed = await fixture.agent.assess({
    evidenceRevision: prepared.metadata.evidenceVersion,
    question: prepared.value.plan.questions[0],
    answer: {
      id: "answer-1",
      questionId: "question-1",
      version: "draft-1",
      text: "I built a cache. It reduced repeated work.",
    },
    followUp: {
      allowed: true,
      baseFollowUps: 0,
      totalFollowUps: 0,
      allowedAnchorIds: ["anchor-1"],
    },
  });
  assert.equal(assessed.ok, true);
  if (!assessed.ok) return;
  assert.deepEqual(assessed.value.observations[0].quoteRange, {
    start: 0,
    end: "I built a cache.".length,
  });
  assert.equal(
    JSON.stringify(fixture.discoveryRequests).includes("I built a cache."),
    false,
  );

  const reviewed = await fixture.agent.review({
    evidenceRevision: prepared.metadata.evidenceVersion,
    observations: assessed.value.observations,
  });
  assert.equal(reviewed.ok, true);
  if (!reviewed.ok) return;
  assert.equal(reviewed.value.keep[0].observationIds[0], "answer-1:anchor-1");
  assert.deepEqual(
    fixture.requests.map((request) => request.operation),
    ["research", "prepare", "assess", "review"],
  );
});

test("returns invalid_output for malformed research output", async () => {
  const fixture = harness({ replies: { research: "{not-json" } });
  const result = await fixture.agent.prepare(prepareInput());
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "invalid_output");
  assert.equal(
    fixture.requests.filter((request) => request.operation === "research").length,
    1,
  );
});

test("returns provider errors instead of a prepared result", async () => {
  const fixture = harness({
    failure: {
      operation: "research",
      error: new AgentAdapterError("credential_required", false),
    },
  });
  const result = await fixture.agent.prepare(prepareInput());
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.code, "credential_required");
    assert.equal(result.error.retryable, false);
  }
  assert.equal(
    fixture.requests.some((request) => request.operation === "prepare"),
    false,
  );
});

test("rejects invented source IDs and quotes", async () => {
  const invalidClaim = {
    ...researchOutput,
    employerClaims: [
      { ...researchOutput.employerClaims[0], sourceId: "made-up-source" },
    ],
  };
  const fixture = harness({ replies: { research: invalidClaim } });
  const result = await fixture.agent.prepare(prepareInput());
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "invalid_output");

  const invalidQuote = {
    ...researchOutput,
    employerClaims: [
      { ...researchOutput.employerClaims[0], quote: "Acme has ten offices." },
    ],
  };
  const second = harness({ replies: { research: invalidQuote } });
  const secondResult = await second.agent.prepare(prepareInput());
  assert.equal(secondResult.ok, false);
  if (!secondResult.ok) assert.equal(secondResult.error.code, "invalid_output");
});

test("keeps private excerpts out of the public reader boundary", async () => {
  const fixture = harness();
  const result = await fixture.agent.prepare(prepareInput());
  assert.equal(result.ok, true);
  assert.deepEqual(fixture.readRequests, [
    {
      links: [{ url: publicUrl }],
      maxPages: 6,
      maxTotalCharacters: 24_000 - privateText.length,
    },
  ]);
  assert.equal(JSON.stringify(fixture.readRequests).includes(privateText), false);
  assert.deepEqual(fixture.discoveryRequests, [
    {
      publicContext: {
        company: "Acme",
        role: "Backend engineer",
      },
      approvedDomains: ["acme.example"],
      maxResults: 5,
    },
  ]);
  assert.equal(
    JSON.stringify(fixture.discoveryRequests).includes(privateText),
    false,
  );
  assert.equal(
    JSON.stringify(fixture.discoveryRequests).includes("private freeform"),
    false,
  );

  const invalid = harness();
  const invalidResult = await invalid.agent.prepare({
    ...prepareInput(),
    publicLinks: [{ url: "https://unapproved.example/private" }],
  });
  assert.equal(invalidResult.ok, false);
  if (!invalidResult.ok) assert.equal(invalidResult.error.code, "invalid_input");
  assert.equal(invalid.readRequests.length, 0);
  assert.equal(invalid.discoveryRequests.length, 0);
});

test("filters and bounds discovery candidates before the trusted reader", async () => {
  const jobsUrl = "https://jobs.acme.example/role";
  const docsUrl = "https://docs.acme.example/engineering";
  const fixture = harness({
    discoveryUrls: [
      publicUrl,
      jobsUrl,
      "https://outside.example/role",
      "http://careers.acme.example/insecure",
      docsUrl,
      "https://careers.acme.example/extra",
    ],
  });
  const result = await fixture.agent.prepare(prepareInput());
  assert.equal(result.ok, true);
  assert.deepEqual(fixture.discoveryRequests[0]?.maxResults, 5);
  assert.deepEqual(fixture.readRequests[0]?.links, [
    { url: publicUrl },
    { url: jobsUrl },
    { url: docsUrl },
  ]);
  assert.equal(
    JSON.stringify(fixture.readRequests[0]?.links).includes("outside.example"),
    false,
  );
  assert.equal(
    JSON.stringify(fixture.readRequests[0]?.links).includes("http:"),
    false,
  );
  if (result.ok) assert.equal(result.warnings[0]?.code, "source_unavailable");
});

test("keeps direct-link research available without a discovery adapter", async () => {
  const fixture = harness({ discoveryEnabled: false });
  const result = await fixture.agent.prepare(prepareInput());
  assert.equal(result.ok, true);
  assert.equal(fixture.discoveryRequests.length, 0);
  assert.deepEqual(fixture.readRequests[0]?.links, [{ url: publicUrl }]);
});

test("rejects reader pages outside approved hosts", async () => {
  const privateOnlyResearch = {
    ...researchOutput,
    competencies: [
      { id: "competency-1", name: "Platform systems", claimIds: ["claim-2"] },
    ],
    employerClaims: [],
  };
  const fixture = harness({
    replies: {
      research: privateOnlyResearch,
      prepare: {
        questions: [
          {
            ...planOutput.questions[0],
            claimIds: [],
            generic: true,
          },
        ],
      },
    },
    pages: [
      {
        ...sourcePage,
        url: "https://outside.example/backend",
      },
    ],
  });
  const result = await fixture.agent.prepare(prepareInput());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.evidence.sources.some((source) => source.url), false);
  assert.equal(result.value.sourceStatus, "grounded");
  assert.equal(result.warnings[0]?.code, "source_unavailable");
});

test("rejects invented answer quotes", async () => {
  const fixture = harness({
    replies: {
      assess: {
        ...assessmentOutput,
        observations: [
          {
            ...assessmentOutput.observations[0],
            quote: "I launched a spacecraft.",
          },
        ],
      },
    },
  });
  const result = await fixture.agent.assess({
    evidenceRevision: "evidence-v1",
    question: planOutput.questions[0],
    answer: {
      id: "answer-1",
      questionId: "question-1",
      version: "draft-1",
      text: "I built a cache.",
    },
    followUp: {
      allowed: true,
      baseFollowUps: 0,
      totalFollowUps: 0,
      allowedAnchorIds: ["anchor-1"],
    },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "invalid_output");
});

test("rejects follow-ups that the caller did not allow", async () => {
  const fixture = harness({
    replies: {
      assess: {
        observations: [
          {
            anchorId: "anchor-1",
            rating: "missing",
            quote: null,
            reason: "The answer does not describe the event boundary.",
          },
        ],
        feedback: { strength: null, improvement: "Name the message owner." },
        followUp: {
          anchorId: "anchor-1",
          text: "Who owns the message after publication?",
        },
      },
    },
  });
  const result = await fixture.agent.assess({
    evidenceRevision: "evidence-v1",
    question: planOutput.questions[0],
    answer: {
      id: "answer-1",
      questionId: "question-1",
      version: "draft-1",
      text: "The service publishes an event.",
    },
    followUp: {
      allowed: false,
      baseFollowUps: 0,
      totalFollowUps: 0,
      allowedAnchorIds: [],
    },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "invalid_output");
});

test("accepts a bounded follow-up linked to an allowed missing anchor", async () => {
  const fixture = harness({
    replies: {
      assess: {
        observations: [
          {
            anchorId: "anchor-1",
            rating: "missing",
            quote: null,
            reason: "The answer does not name message ownership.",
          },
        ],
        feedback: { strength: null, improvement: "Name the message owner." },
        followUp: {
          anchorId: "anchor-1",
          text: "Who owns the message after publication?",
        },
      },
    },
  });
  const result = await fixture.agent.assess({
    evidenceRevision: "evidence-v1",
    question: planOutput.questions[0],
    answer: {
      id: "answer-1",
      questionId: "question-1",
      version: "draft-1",
      text: "The service publishes an event.",
    },
    followUp: {
      allowed: true,
      baseFollowUps: 0,
      totalFollowUps: 0,
      allowedAnchorIds: ["anchor-1"],
    },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.value.followUp, {
    anchorId: "anchor-1",
    text: "Who owns the message after publication?",
  });
});

test("rejects hiring judgments from final review", async () => {
  const observation: Observation = {
    id: "answer-1:anchor-1",
    answerId: "answer-1",
    questionId: "question-1",
    anchorId: "anchor-1",
    rating: "covered",
    quote: "I built a cache.",
    quoteRange: { start: 0, end: 16 },
    reason: "The answer names a concrete implementation.",
  };
  const fixture = harness({
    replies: {
      review: {
        keep: [
          {
            observationIds: [observation.id],
            text: "I would hire this candidate.",
          },
        ],
        change: [],
        exercise: [],
      },
    },
  });
  const result = await fixture.agent.review({
    evidenceRevision: "evidence-v1",
    observations: [observation],
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "invalid_output");
});

test("labels source-free preparation as general practice", async () => {
  const fixture = harness({
    replies: {
      prepare: {
        questions: [
          {
            ...planOutput.questions[0],
            claimIds: [],
            generic: true,
          },
        ],
      },
    },
  });
  const result = await fixture.agent.prepare({
    publicContext: { company: "Acme", role: "Backend engineer" },
    approvedDomains: ["acme.example"],
    evidenceRevision: "draft-v1",
    questionCount: 1,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.sourceStatus, "missing_sources");
  assert.equal(result.value.brief.sourceStatus, "missing_sources");
  assert.equal(result.value.plan.questions[0].generic, true);
  assert.deepEqual(
    fixture.requests.map((request) => request.operation),
    ["prepare"],
  );
});
