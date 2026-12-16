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
An isolated worker reads each packet and returns its kind and exact quotes.
Setup and research receive those findings. They do not receive the raw file.
The user, target-role packet, and stage-prep packet define the intended round.
Public sources fill gaps. Candidate projects supply story material, not competencies.

Research checks the round format and how the company expects candidates to
answer. It uses up to five searches and starts with official candidate prep.
Public claims cite a source and exact quote. Round-packet claims cite the file
and exact quote. When neither source gives company guidance, research labels
round advice as general and records unanswered questions in `gaps`.

Preparation uses the relevant evaluation signals to define complete and partial
rubric evidence. The ordered anchors freeze one contract for the Answer guide,
Coach observations, feedback, and scorecard. The spoken and visible question
stays the concise model prompt without the anchor labels.
Preparation plans new questions together with `previousQuestions`. The role's
domain can shape context but cannot be the only topic. A diversity check that
uses only the question text and role title compares each new question with the
complete prior history. It rejects a reused opening or a repeated scenario, or
one opener that leads most recent questions. Shared role-domain terms only guide
the repair. The core asks the model to regenerate once with the issue, then
returns `invalid_output`. Follow-up probes also must not reuse the opening of
their base question or earlier probes.
Interview remains one question at a time. Case uses two prepared turns and no
extra probes. Writing / Pitch uses one substantial draft followed by skeptical
VP questions. It keeps candidate choices and results out of the question and
guide. The Coach rates submitted answers against the saved rubric. After each
answer it orders the anchors into an answer structure and writes a 30–60-second
model rewrite built only from that answer, with `[add …]` blanks for unsupported
details. A rewrite outside 80–160 words, or with a clause that does not restate
a cited excerpt, is withheld. Final review adds evidence-backed rewrites across answers. Missed
opportunities name their source by a short label. Frameworks guide
practice; they do not earn points.

## Finishing skills

The desktop loader pins these assets with each agent bundle. The spoken
prompts include Dehedge and Humanizer guidance, with no extra tool call.
Simple English remains a reference for UI and documentation.
Humanizer comes from `blader/humanizer` commit
`a32f24407364c74c812b43c15926d638bee1e072` (skill version `4.0.0`) under MIT;
its original `LICENSE` is included. Only its Markdown skill and license are
vendored. No external skill code is executed.

Manifest format version 4 records the skill paths, license paths, and source
pins. The loader validates the manifest and Humanizer version metadata, then
loads each required skill, license, and support file as a regular asset.
The bundle revision includes the manifest, each skill and license, and all
support files. Older pins retain their original provenance.

The editable folder has a `.defaults.json` file with the SHA-256 of each
shipped default. Updates replace a file when its hash matches a known default.
The app keeps custom edits and extra files. It removes obsolete `tools`
metadata without changing the prompt body. Pinned bundles do not contain the
default hash file.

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
`agent.coach.observe(turn, answerHistory, coachingContext)`. Save Coach
observations, then pass them with their revisions and the coaching context to
`agent.coach.review(...)`.
The coaching context contains the role, round, and a short list of relevant
employer, framework, and round-packet claims, with general advice as a fallback.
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
