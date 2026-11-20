# Desktop app

## Run and package

Install dependencies with `npm ci`. Start the development app with `npm run desktop:dev`.

Run the fixture-backed Electron check with `npm run desktop:smoke`. It needs no API keys or microphone.

Run `npm run desktop:slow-probe-smoke` to verify that a five-second fixture probe does not delay Send-to-Next. It also checks that the next base question can be submitted.
The packaged slow-probe check writes `release/send-to-next-smoke.json`.

Create the unpacked Windows app with `npm run desktop:package`. This ARM64 build creates `release\win-arm64-unpacked\Interview Coach.exe`.

Run the packaged check in PowerShell:

```powershell
& '.\release\win-arm64-unpacked\Interview Coach.exe' --smoke
& '.\release\win-arm64-unpacked\Interview Coach.exe' --smoke --slow-probe
```

## Cloud connections

The app uses API keys for Foundry Responses, Decision SystemOne, and MAI Voice 2.

Settings stores keys in Windows Credential Manager for the current Windows user. It stores each key under its service and validated endpoint. Preferences store endpoint, deployment, region, locale, and voice values.

The API key field masks a draft key. **Save** stores the draft and clears the field. **Cancel** clears the draft. **Remove** deletes the key for the current endpoint.

**Test** sends a synthetic request. It uses the draft key when the field contains one. Otherwise, it uses the saved key for the exact endpoint. A test does not save a draft key.

Changing an endpoint does not change the key for the old endpoint. The new endpoint shows **Key not saved** until you save a key for it. Each interview keeps the keys captured when it starts.

Set `INTERVIEW_COACH_FOUNDRY_ENDPOINT`, `INTERVIEW_COACH_FOUNDRY_DEPLOYMENT`, and `INTERVIEW_COACH_FOUNDRY_API_KEY` to run `npm run desktop:foundry-smoke`.

The validated Foundry endpoint is `https://asabbour-demo-resource.cognitiveservices.azure.com/`. The validated GPT deployment and model alias are both `gpt-6.2-sol`.

Set `INTERVIEW_COACH_FOUNDRY_API_KEY` and `INTERVIEW_COACH_DECISION_API_KEY` to run the standalone shadow gate with `npm run desktop:decision-shadow`. Set `INTERVIEW_COACH_DECISION_ENDPOINT` or `INTERVIEW_COACH_SYSTEMONE_ENDPOINT` to use a separate Decision endpoint. `INTERVIEW_COACH_DECISION_DEPLOYMENT` defaults to `Decision-1`.

The shadow gate compares eight synthetic cases against the configured GPT deployment and Decision-1. It writes `release/decision-shadow-report.json`. The report contains case IDs, labels, aggregate metrics, and choice-only disagreements. Ambiguous cases score as `missing`.

Set `INTERVIEW_COACH_SPEECH_ENDPOINT` and `INTERVIEW_COACH_SPEECH_API_KEY` to run `npm run desktop:speech-smoke`. You can also set `INTERVIEW_COACH_SPEECH_REGION`, `INTERVIEW_COACH_SPEECH_LOCALE`, and `INTERVIEW_COACH_SPEECH_VOICE`.

Run `npm run desktop:secret-store-smoke-source` to test the source helper. Run `npm run desktop:secret-store-smoke` to build the ARM64 package and test the packaged helper.

Latest live run: 8/8 GPT and Decision label agreement, 8/8 pair agreement, and zero false-covered missing cases for either model. GPT average/p95 latency was 3356.3/5810.1 ms; Decision-1 was 1609.1/1716.9 ms. The run returned 16 responses.
The shadow p95 measures one standalone scoring request. It does not measure the UI Send target.
The Send-to-Next rule accepts a probe resolved within 2400 ms. A slower probe must save the answer and enable Next, leaving 600 ms for IPC and rendering within the 3000 ms UI target.
The latest packaged slow-probe run measured 2422.1 ms for the first Send and 2417.0 ms for the next Send. It reached the next and final base questions.

## Local transcription

The app runs Nemotron Speech Streaming on this PC. It does not send microphone audio to Azure or save raw audio. Settings can download, load, and test the model with synthetic PCM. The SDK keeps the model in its local cache.

The Windows ARM64 package loads `nemotron-speech-streaming-en-0.6b-generic-cpu:3` from its cache and transcribes the bundled CC0 sample `public/audio/transcription-test.wav` as 16 kHz mono 16-bit PCM. The expected transcript is “This sample voice recording is used for testing speech recognition systems.” Two packaged runs matched the expected words and reused the same 730 MB cache without a download.

Packaged model cache: `%APPDATA%\Interview Coach\foundry-local\models`. Development cache: `%APPDATA%\Electron\foundry-local\models`.

If the model is not ready, the app uses browser-local recognition or typing.

## Speech output

Speech settings control voice output. They do not configure transcription.

Set `INTERVIEW_COACH_SPEECH_ENDPOINT` to the HTTPS root endpoint. The default locale is `en-US`. The default voice is `en-US-Harper:MAI-Voice-2-Preview`.

Without a Speech endpoint and saved key, voice output uses the bundled or local OS voice. Fixture smoke uses local audio and does not access the microphone.

## Agent profiles

On Windows, the app keeps editable profiles in `%APPDATA%\Interview Coach\agent-assets`. It copies the packaged defaults there on first launch. Each interview keeps the profile revision that it started with.

New interviews use the app's Simple Technical English and Dehedge finishing skills. Older editable profiles receive missing default finishing files without losing profile edits. Saved interviews keep their pinned skill files.

The desktop bridge exposes `window.interviewCoach.agent.restoreDefaults()`. Settings does not yet include a restore control.

## Permissions and validation

Live Speech capture requires microphone permission. Live cloud checks require a valid API key and access to the configured endpoint.

Run `npm test` for unit and agent-core tests. Run `npm run typecheck` for TypeScript checks.

The fixture Electron smoke uses local data. The packaged secret-store smoke uses a random key and removes it when it finishes. Cloud smoke commands use synthetic requests.
Smoke handles a closed stdout or stderr pipe without an `EPIPE` crash. Open pipes keep the pass marker, and a forced failure exits with code `1`.
