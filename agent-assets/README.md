# Interview agent assets

This folder is the editable definition of the two runtime roles. Keep prompts in
the role and skill Markdown files. Keep request and response contracts in the
JSON schemas, and register every asset in `manifest.json`.

The loader supports a narrow frontmatter format: `name`, `description`, and a
simple `tools` list on role files. Skill files use `name` and `description`.
Values are plain single-line text. The Markdown after the closing `---` is the
instruction body sent to the model.

The desktop app chooses this folder, loads and pins one bundle revision, and
passes that snapshot to `createAgent`. It owns copying and restoring edits,
concurrency, deadlines, queues, stale-result handling, persistence, progression,
and speech. It also supplies the Responses adapter, a trusted public discovery
adapter when enabled, and a trusted reader adapter. The reader owns network
transport, DNS and redirect checks, and document extraction.

Discovery receives only public company and role context, approved domains, and
a bounded result count. The core filters returned HTTPS URLs against approved
hosts before calling the reader. Reader content, selected excerpts, and committed
answers do not enter discovery. These host adapters are not model-callable tools.

Research records company interview styles in `employerClaims` and sourced answer
frameworks in `frameworkClaims`. Each claim cites a public excerpt. Preparation
cites the relevant claims on each question and puts the expected evidence in
the rubric anchors. The Coach uses those anchors to assess the submitted answer.
Frameworks guide practice. Their names and the order of their steps do not earn points.

## Electron main integration

Import the entrypoint from `src/agent/index.ts`:

```ts
const bundle = await loadAgentBundle(agentAssetsDirectory);
const agent = createAgent({ responses, reader, discovery }, bundle);

const research = await agent.interviewer.research(researchInput);
const plan = await agent.interviewer.prepare(questionPreparationInput);
```

For each committed answer, give the same immutable `SubmittedTurn` to
`agent.interviewer.proposeProbe(turn, allowedAnchorIds)` and
`agent.coach.observe(turn)`. These calls are independent. The app chooses whether
to start them at the same time. Save Coach observations, then pass only saved
observations and their interview, evidence, bundle, and rubric revisions to
`agent.coach.review(...)`.

The Responses adapter implements `create(request)` and returns JSON text plus a
provider version. Requests include role, skill, prompt, schema, bundle, evidence,
and correlation versions. They do not include model-callable tools. The public
discovery adapter implements `discover({ publicContext, approvedDomains,
maxResults })`. The trusted reader implements `read({ links, maxPages,
maxTotalCharacters })`. Neither adapter receives pasted candidate text or
committed answers.

`agent.prepare`, `agent.assess`, and `agent.review` remain convenience wrappers.
`agent.assess` runs its two role operations sequentially. Use the role-specific
methods when the app needs to run them in parallel and save or discard their
results separately.
