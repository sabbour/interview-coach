# Interview agent assets

This folder defines the two runtime roles. Keep prompts in role and skill
Markdown files, contracts in JSON schemas, and register each asset in
`manifest.json`.

The loader supports `name` and `description` frontmatter fields. Values are
single-line text. Markdown after the closing `---` is sent as model instructions.

The desktop app loads and pins one bundle revision. It owns persistence,
deadlines, queues, stale-result handling, interview progression, and speech.
The Copilot SDK provides web search and fetch tools. Uploaded packet excerpts
are materialized in a session-scoped directory that the model can read.

Research records employer claims and sourced answer frameworks. Each claim
cites a public source excerpt. Preparation cites relevant claims on each
question and defines observable rubric anchors. The Coach uses those anchors
to assess submitted answers. Frameworks guide practice; they do not earn points.

## Electron main integration

Import the entrypoint from `src/agent/index.ts`:

```ts
const bundle = await loadAgentBundle(agentAssetsDirectory);
const agent = createAgent({ responses, researchWithTools }, bundle);

const research = await agent.interviewer.research(researchInput);
const plan = await agent.interviewer.prepare(questionPreparationInput);
```

For each committed answer, give the same immutable `SubmittedTurn` to
`agent.interviewer.proposeProbe(turn, allowedAnchorIds)` and
`agent.coach.observe(turn)`. Save Coach observations, then pass only saved
observations and their interview, evidence, bundle, and rubric revisions to
`agent.coach.review(...)`.

The Responses adapter implements `create(request)` and returns JSON text plus a
provider version. The research adapter implements `research(request)` and
returns the model output, provider version, sourced excerpts, and warnings.
Neither adapter receives committed answers.

`agent.prepare`, `agent.assess`, and `agent.review` remain convenience wrappers.
`agent.assess` runs its two role operations sequentially. Use role-specific
methods to run them independently and save or discard their results separately.
