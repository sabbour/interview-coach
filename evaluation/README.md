# Interview Coach evaluation

The runner uses the production Foundry adapter, agent runtime, assets, search, and tools. It runs each scenario in a separate runtime and output folder.

The v1 matrix has 18 synthetic cases, including five principal-level roles. The scenarios have no candidate backgrounds or preset focus topics. The engine receives role, company, stage, and seniority in the role text.

## Configure

1. Copy `evaluation.config.example.json` to `evaluation.config.json`.
2. Set the Foundry endpoint and deployment.
3. Save the Foundry key in Windows Credential Manager through the app's Connections page.
4. Run `npm run evaluation:preflight`.

The runner looks up the key by the configured endpoint. Do not put keys in the config file or command line.

Decision stays disabled unless `decision.enabled` is `true`. Add its endpoint, deployment, and saved key to enable it.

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

The production runtime receives `level: null`. The runner includes a stated level in the role text and records that input gap.

The runner pauses when it needs a candidate answer or judge result. Read the matching request in `evaluation\copilot\requests`. Write a response to `evaluation\copilot\responses\<requestId>.json`.

Candidate response format:

```json
{
  "schemaVersion": "interview-coach-candidate-response/v1",
  "requestId": "UUID from the request",
  "answer": "Synthetic answer based on the visible question."
}
```

The candidate request contains the current question, prior visible question-and-answer exchanges, stage, response path, and instructions. It contains no role brief, company, rubric, future question, candidate profile, or focus topic.

Resume the run with its ID:

```powershell
npm run evaluation:run -- --variant baseline --resume RUN_ID --concurrency 3
```

Repeat until the report status is `completed` or `completed_with_failures`. A wait timeout can be set with `--wait-timeout-ms`.

Each generated base question and follow-up is judged immediately, before the candidate can answer it. That request contains only role, company, stage, level, role brief, public sources, the generated question, and its engine-generated rubric. It cannot see candidate answers or coaching.

After the interview, a separate transcript judge scores follow-up decisions, coaching usefulness, continuity, and seniority calibration. It can reference the earlier answer-blind question judgments, but does not rescore focus choice or question generation.

Judge requests include `phase: "question"` or `phase: "transcript"`. Return the same phase and request ID in the judge response. Question-phase results are saved per question in the scenario result.

## Compare

Compare one run per variant:

```powershell
npm run evaluation:compare -- --baseline BASELINE_RUN_ID --candidate CANDIDATE_RUN_ID
```

Give comma-separated IDs to compare repeated runs. The comparison reports score ranges, per-case changes, failures, and source changes separately.
It separates focus selection, question generation, and transcript scores.

## Reports

Each run writes `evaluation\results\<runId>\report.json` and `report.md`. The runner also writes copies to `evaluation\reports\<runId>.json` and `<runId>.md`.

Reports include the scenario revision, engine commit and source hash, asset source hash, configured model, hashed endpoint identity, judge models, sanitized source URLs and hashes, the question ledger, coach observations, tool calls, timings, failures, and model judgments. Resume requires the same scenario, engine source, assets, model, and question budget. Comparison rejects incompatible scenario, model, endpoint, engine-source, role, level, budget, or response-path plans. Comparison records each asset hash and does not require the hashes to match. Usage is `null` when the provider does not return it.

Use synthetic data only. The runner does not read interview packets or user conversations.

## Tests

```powershell
npm run evaluation:test
npm run evaluation:build
```
