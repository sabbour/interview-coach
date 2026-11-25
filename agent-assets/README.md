# Interview agent assets

This folder defines the two runtime roles. Keep prompts in role and skill
Markdown files, contracts in JSON schemas, and register each asset in
`manifest.json`.

The loader supports `name` and `description` frontmatter fields. Values are
single-line text. Markdown after the closing `---` is sent as model instructions.

The desktop app loads and pins one bundle revision. It owns persistence,
deadlines, queues, stale-result handling, interview progression, and speech.
The desktop runtime uses the configured Foundry Responses web-search
capability. The desktop app owns `web_fetch`, which reads only HTTPS pages
selected from public search results or explicit public links. It identifies
itself as `InterviewCoachResearch/0.1.0`, blocks
non-public DNS/IP destinations, revalidates redirects, and bounds response
time and size. It reads HTML, plain text, and PDF responses. PDF text comes
from the same parser as uploaded packets, with page, character, size, and time
limits. Other file types fail with `unsupported_content_type`, and compressed
responses fail with `unsupported_content_encoding`. Successful reads retain
title, requested/final URLs, and search
query provenance. HTTP 403 responses are respected without retries or bypasses.
Uploaded packet excerpts are materialized in a session-scoped directory that
the model can read.

Research records employer claims and sourced answer frameworks. Each claim
cites a public source excerpt. Preparation cites relevant claims on each
question and defines observable rubric anchors. The Coach uses those anchors
to assess submitted answers. Frameworks guide practice; they do not earn points.

Interviewer research uses at most five searches. It searches official company
careers guidance first, then professional guidance, then community reports.
Weak or failed searches trigger a changed query while attempts remain. Public
claims retain their source ID, title, URL, and exact quote; community claims
are marked anecdotal. Unanswered company or stage details are recorded as
questions in `gaps`.

## Finishing skills

The desktop loader pins Dehedge, Simple English, and Humanizer with each agent
bundle. Humanizer is vendored from `blader/humanizer` commit
`a32f24407364c74c812b43c15926d638bee1e072` (skill version `4.0.0`) under MIT;
its original `LICENSE` is included. Only its Markdown skill and license are
vendored. No external skill code is executed.

Manifest format version 4 records the skill paths, license paths, and source
pins. The loader validates the manifest and Humanizer version metadata, then
loads each required skill, license, and support file as a regular asset before
adding the instructions to Coach and Interviewer skills.
It migrates an unmodified stock version-3 manifest and fills missing files
without replacing unrelated profile edits. The bundle revision includes the
manifest, each skill and license, and all support files.

Humanizer is a lower-priority prose-only style pass. It cannot change system,
safety, logic, or output-contract instructions. Technical identifiers, facts,
claims, code, quotes, citations, IDs, numeric claims, ratings, and scoring
decisions remain unchanged.

## Electron main integration

Import the entrypoint from `src/agent/index.ts`:

```ts
const bundle = await loadAgentBundle(agentAssetsDirectory);
const agent = createAgent({ responses, researchWithTools }, bundle);

const research = await agent.interviewer.research(researchInput);
const plan = await agent.interviewer.prepare(questionPreparationInput);
```

For each committed answer, give the same immutable `SubmittedTurn` to
`agent.interviewer.proposeProbe(turn, allowedAnchorIds, followUpPolicy)` and
`agent.coach.observe(turn)`. Save Coach observations, then pass only saved
observations and their interview, evidence, bundle, and rubric revisions to
`agent.coach.review(...)`.
The runtime also supplies the base question and earlier answers from that
question's follow-up chain as `answerHistory` to probing and observation. Keep
that context scoped to the same story; separate examples remain separate
unless the candidate connects them.

The desktop runtime uses a default limit of three follow-up questions per base
question. It passes the configured limit and the number already asked in
`probePolicy`, enforces the limit, and moves to the next base question when the
limit is reached. Keep the prompt, skill, tool schema, and runtime policy in sync.
A follow-up can use any anchor of its base question, also when it answers an
earlier follow-up. The desktop IPC check compares the anchor with the base
question's anchors, not only with the anchor of the current follow-up.

The Responses adapter implements `create(request)` and returns JSON text plus a
provider version. The research adapter implements `research(request)` and
returns the model output, provider version, sourced excerpts, and warnings.
It receives the requested `interviewType` so search can target the correct
stage. Neither adapter receives committed answers.

`agent.prepare`, `agent.assess`, and `agent.review` remain convenience wrappers.
`agent.assess` runs its two role operations sequentially. Use role-specific
methods to run them independently and save or discard their results separately.
