# Interview Coach evaluation

The runner uses the production Foundry adapter, agent runtime, assets, search, and tools. It runs each scenario in a separate runtime and output folder. `npm run evaluation:run` runs in Electron so Setup, research, and automatic judging can read public pages in an isolated browser. Candidate answers and each judgment phase are served automatically by the configured Foundry deployment; the file protocol remains available as an explicit compatibility fallback.

The default v1 matrix has 18 synthetic cases, including five principal-level roles. The separate `focused-v1` set has two full principal Product Manager hiring-manager scenarios: Microsoft and Google. Both sets have no candidate backgrounds or preset focus topics. Company and stage fields identify the scenario only; company interview style remains judge/source evidence, not an asserted scenario fact.

## Configure

1. Copy `evaluation.config.example.json` to `evaluation.config.json`.
2. Set the Foundry endpoint and deployment.
3. Save the Foundry key in Windows Credential Manager through the app's Connections page.
4. Run `npm run evaluation:preflight`.

The runner looks up the key by the configured endpoint. Do not put keys in the config file or command line.

Decision stays disabled unless `decision.enabled` is `true`. Add its endpoint, deployment, and saved key to enable it.

Automatic protocol service is the default. Set `"protocolMode": "manual"` in the config or pass `--manual-protocol` to use the external request/response files instead. `--manual-protocol` overrides the config. `maxProtocolPasses` (default `128`, maximum `256`) bounds automatic requests per scenario and can be overridden with `--max-passes`. Credentials remain in Windows Credential Manager and are never written to config, protocol files, or reports.

When resuming a saved run, the CLI uses that run's saved endpoint, deployment, Decision settings, scenario set, variant, asset source, and question budget when you do not override them. It still resolves the saved Windows credential by endpoint; the credential itself is not stored in the run manifest.

## Run

Run the baseline:

```powershell
npm run evaluation:run -- --variant baseline --concurrency 3
```

Run the candidate asset bundle:

```powershell
npm run evaluation:run -- --variant candidate --source-root path\to\candidate-assets --concurrency 3
```

The runner uses 3 concurrent scenarios by default. Each scenario keeps its own runtime, assets, state, and output. Turns stay in order inside each scenario. `--max-turns` limits base questions; each base question can also produce one separate follow-up exchange.

Use `--scenario-ids case-02,case-13` to run a subset of the existing case IDs. The runner still validates the full 18-case corpus, leaves scenario files unchanged, and stores the selected IDs and subset revision for resume and comparison. Resume reuses the saved selection unless another filter is supplied.

Select the focused two-case set with `--scenario-set focused-v1`, or set `"scenarioSet": "focused-v1"` in `evaluation.config.json`. The CLI option overrides the config value. The default remains `v1`; the existing 18-case corpus is unchanged. The focused set contains exactly `case-01` (Microsoft) and `case-02` (Google), each with three base questions and complete, vague, and irrelevant response paths. The selected set identity and scenario revision are saved in the run manifest and report; dashboard, comparison, and resume validate that identity.

```powershell
npm run evaluation:run -- --scenario-set focused-v1 --variant baseline
```

The run starts a local dashboard on `http://127.0.0.1:4178` while scenarios are active. Its overview shows averages and scored-item counts for interviewer focus selection, role relevance, company relevance, selected-focus relevance, question quality, Coach guidance, Coach feedback, and the transcript. Scores come only from saved judgments, use a 0–10 scale, and show `n` as the number of saved scores; missing scores display as not scored. Independent question judges are answer-blind, Coach guidance has a separate judge, each answer's Coach feedback has its own judge, and a final judge scores the transcript.

The answer-blind question judge keeps the existing overall `focusSelection` and `questionGeneration` scores and adds role, company, and selected-focus relevance scores. The v2 judge receives no interviewer role brief or research source excerpts; it conducts its own bounded research for company interview style. Search official company interview/careers guidance first (up to two sources), professional blogs or hiring guidance next (up to two), and community reports last (up to two, marked anecdotal). Record source type, role/stage scope, title, URL, exact excerpt, and independent-research provenance. If research finds no usable role/stage evidence, company relevance is `unknown` with a null score. Judge research never enters engine or interviewer inputs. Existing v1 pending requests and judgments remain resumable; old focus scores map to role and selected-focus relevance, while company relevance remains unknown.

The scenario matrix distinguishes base questions from probe follow-ups and shows each question's answer state and separate judgment states. It shows saved question- and transcript-judge recommendations with rank, target, support, proposed change, and validated evidence references; pending, empty, unscored, and unavailable states are explicit. Proposed changes are bounded and credential-pattern redacted, and unsafe evidence references are withheld. Reports retain the explicit question-score dimensions and failure records. Dashboard failure causes use the saved operation and an allowlisted failure code to provide a specific safe explanation; raw exception messages, provider response bodies, and credentials are never displayed. Question, synthetic-answer, guidance, and feedback snippets are bounded and credential-pattern redacted. The API never returns raw Copilot protocol requests or response objects, persona targets, role briefs, rubrics, source content, or raw scenario state; it exposes only validated evidence reference IDs. Change the port with `--dashboard-port PORT`.

Decision configuration is reported separately from actual per-turn behavior. Dashboard question details and report evidence show whether the Coach invoked Decision, used a cached result, did not call it, failed, or found it unavailable, with safe operation, timing, and error-code fields only. Run-level counts summarize each status; endpoint, key, and request body are never included.

To keep a dashboard open independently of an evaluation run, use:

```powershell
npm run evaluation:dashboard
```

The dashboard binds to `127.0.0.1`. It shows the configured synthetic scenario matrix when no run exists and does not invent progress. To inspect one saved run, use `node build\evaluation\main.mjs dashboard --run RUN_ID`; its scenario set is read from the saved manifest. Use `--scenario-set focused-v1` to choose the focused catalog when no run is selected. Add `--live-run` to skip checking stored credential status when serving an active run; readiness is inferred only while the selected run is running or waiting for Copilot input. The command does not read credential values, start an evaluation, or resume one.

The production runtime receives `level: null`. The runner includes a stated level in the role text and records that input gap.

By default, the CLI calls Foundry for candidate answers, answer-blind question judgments, Coach-guidance judgments, Coach-feedback judgments, and transcript judgments. Each call uses a fresh, stateless request and is validated before its response file is written. Requests and responses are still saved under `evaluation\copilot` for audit and resume. A pending manual request from an earlier run can be consumed on resume; automatic mode fills any missing response and continues through the remaining phases.

To use the external file protocol, run with `--manual-protocol`. Read the matching request in `evaluation\copilot\requests` and write the response to `evaluation\copilot\responses\<requestId>.json`.

Candidate response format:

```json
{
  "schemaVersion": "interview-coach-candidate-response/v1",
  "requestId": "UUID from the request",
  "answer": "Synthetic answer based on the visible question."
}
```

The candidate request contains only the current question, response path, and behavior instructions. It has no prepared candidate background, profile, question history, prior answers, role brief, company, rubric, future question, or focus topic. The response path maps to an evaluation-only persona target: complete is excellent, incomplete or vague is adequate, and irrelevant is off-target. Judges never receive that target, response path, or candidate instructions.

Resume a run with its ID:

```powershell
npm run evaluation:run -- --variant baseline --resume RUN_ID --concurrency 3
```

Automatic mode resumes and continues until the selected scenarios complete or fail, including several pending protocol requests. In manual mode, repeat the command until the report status is `completed` or `completed_with_failures`. Manual file-protocol polling can be bounded with `--wait-timeout-ms`.
For a `focused-v1` run, include `--scenario-set focused-v1` when resuming unless it is already selected in config.

Each generated base question and follow-up is judged immediately, before the candidate can answer it. The v2 question request includes role, company, stage, level, selected focus, generated question, and engine-generated rubric, but not the interviewer role brief or research sources. It cannot see candidate answers or coaching. Independently researched company-style evidence stays in judge provenance, separate from engine inputs.

After that answer-blind question judgment and before candidate generation, the runner asks the Coach, “How should I answer this question? Give an approach, not a scripted answer.” A separate `coach_guidance` judge scores the actual reply for relevance, practical usefulness, grounding in the supplied rubric and evidence, and avoiding invented candidate experience or a scripted answer. Its request is tied to `questionId` and includes no response path, persona target, candidate instructions, or candidate answers. The candidate request remains unchanged and never receives guidance. Coach timeouts or provider failures are recorded as unavailable and do not block candidate generation; completed empty guidance is preserved and judged as returned.

After each committed answer, a separate judge scores the actual Coach feedback for strengths, gaps, actionability, calibration, and overall quality. Its request includes the exact question, answer, rubric, Coach feedback, observations, and Coach operation status. A completed result with empty feedback is still judged; a Coach timeout or provider failure is recorded as unavailable. The phase is keyed to the turn ID and answer version and resumes with the same request ID and payload.

After the interview, a separate transcript judge scores follow-up decisions, holistic coaching usefulness, continuity, and seniority calibration. Coaching usefulness remains a distinct transcript-level measure. The judge can reference the earlier answer-blind question judgments, but does not rescore focus choice or question generation.

Question and transcript judge requests include `phase: "question"` or `phase: "transcript"`. Return the same phase and request ID in the judge response. Question-phase results are saved per question in the scenario result. Coach guidance requests use `phase: "coach_guidance"` and require the same request ID and question ID in the response. Coach feedback requests use `phase: "coach_feedback"` and require the same request ID, turn ID, and answer version in the response.

## Compare

Compare one run per variant:

```powershell
npm run evaluation:compare -- --baseline BASELINE_RUN_ID --candidate CANDIDATE_RUN_ID
```

Give comma-separated IDs to compare repeated runs. The comparison reports score ranges for overall focus selection, role relevance, company relevance, selected-focus relevance, and question quality, plus per-case changes, failures, and source changes. Legacy v1 question judgments retain their original focus and question-generation scores; their focus score is also used for role and selected-focus relevance, and company relevance is unknown.

## Reports

Each run writes `evaluation\results\<runId>\report.json` and `report.md`. The runner also writes copies to `evaluation\reports\<runId>.json` and `<runId>.md`.

Reports include the scenario-set identity, scenario revision and filter, engine commit and source hash, asset source hash, configured model, hashed endpoint identity, judge models, sanitized source URLs and hashes, question-judge company research provenance, the question ledger and persona targets, actual pre-answer Coach guidance and per-question judgments/coverage, actual Coach feedback and per-turn judgments/coverage, coach observations, tool calls, timings, failures, and model judgments. Resume requires the same scenario set and selected scenarios, engine source, assets, model, and question budget. Comparison rejects incompatible scenario-set, scenario, model, endpoint, engine-source, role, level, budget, or response-path plans. Comparison records each asset hash and does not require the hashes to match. Usage is `null` when the provider does not return it.

Use synthetic data only. The runner does not read interview packets or user conversations.

## Programmatic Tool Calling benchmark

Set `INTERVIEW_COACH_FOUNDRY_ENDPOINT` and `INTERVIEW_COACH_FOUNDRY_DEPLOYMENT` to the same deployment for all runs. The benchmark reads its saved key from Windows Credential Manager.

1. Run `npm run desktop:copilot-runtime`.
2. Run `npm run evaluation:ptc`.
3. Read `evaluation/reports/ptc-benchmark.json`.

The benchmark runs the same Setup and research case twice per setting. It forces the same public search, browser open, browser snapshot, and unapproved URL read in both settings. With PTC on, one program per phase calls those tools in order. With PTC off, separate Foundry requests call the tools directly.

The browser uses one fixed synthetic page for all runs. The tool handlers, URL guard, SDK, Foundry model, and public search run normally. The benchmark excludes browser rendering time and does not measure how often the model chooses PTC on its own.

A run counts only if both phases succeed, the exact tools run, and the URL guard blocks the unapproved read. The report includes wall time, Foundry requests, token usage, program calls, and child calls.

## Tests

```powershell
npm run evaluation:test
npm run evaluation:build
```
