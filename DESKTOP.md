# Desktop app

## Run and package

Setup and Coach chat display Markdown in sent messages and replies. Lists, emphasis, code, and HTTPS links render in the conversation. Raw HTML stays text.

Install dependencies with `npm ci`. Start the development app with `npm run desktop:dev`.

For live Foundry sessions on Windows, stage the Copilot CLI with `npm run desktop:copilot-runtime`.
The app uses the staged executable in `build\copilot-cli` for source runs.

Run the fixture-backed Electron check with `npm run desktop:smoke`. It needs no API keys or microphone.

Run `npm run desktop:slow-probe-smoke` to verify that a five-second fixture probe does not delay Send-to-Next. It also checks that the next base question can be submitted.
The packaged slow-probe check writes `release/send-to-next-smoke.json`.

Regular desktop interviews start with one base question. The desktop runtime prepares one additional base in the background, keeps one answer-specific probe first, and refills after the next base appears. Saved questions keep their exact text and Answer Guide after restart.

`npm run desktop:build` type-checks and compiles the renderer and Electron entry points. The command does not package native runtimes.

`npm run desktop:package` builds unpacked directories for ARM64 and AMD64. Use `npm run desktop:package:arm64` or `npm run desktop:package:x64` for one architecture. Unpacked validation apps are written to `release\win-arm64-unpacked` and `release\win-unpacked`.

`npm run desktop:dist` builds the installable, unsigned AppX packages for both architectures. Use `npm run desktop:dist:arm64` or `npm run desktop:dist:x64` for one package. Artifacts are `release\Interview-Coach-0.2.1-arm64.appx` and `release\Interview-Coach-0.2.1-x64.appx`.

The same build and content validation is available from PowerShell:

```powershell
pwsh -NoProfile -File .\scripts\Build-WindowsInstallers.ps1 -Architecture all
```

Each installer contains the app icon, agent assets, Windows credential-store helper, and the matching Copilot and Foundry local native runtimes. Files for the other architecture are removed before the package is created.

Windows uses the tile images in `assets/appx` for the installed app. These images use the same artwork as `assets/app.ico`.
Package validation also compares the executable's primary embedded icon resources byte-for-byte with `assets\app.ico`.

The Windows packaging scripts download Copilot CLI `v1.0.125-5` from GitHub Releases. They verify the archive against the published SHA-256 checksum.

The npm lock file pins `@microsoft/copilot-sdk` to the local archive in `vendor`. The Microsoft package feed does not carry `2.0.11`.
The archive contains the compiled Node SDK and license from [GitHub tag `v2.0.11`](https://github.com/microsoft/copilot-sdk/tree/v2.0.11).
Its source commit is `fb287b4e21c276b3f44d5d6901538d323cd8a4cc`.
Rebuild the archive with `node scripts/vendor-copilot-sdk.mjs`.

Both AppX manifests declare `Microsoft.VCLibs.140.00.UWPDesktop` version `14.0.33728.0` or later for the Foundry native runtime. Package validation checks the framework declaration and its Microsoft publisher. The build does not bundle or download the framework.

Run source or unpacked checks without a cloud connection:

```powershell
npm run desktop:smoke
& '.\release\win-arm64-unpacked\Interview Coach.exe' --smoke
& '.\release\win-unpacked\Interview Coach.exe' --smoke
```

Unsigned AppX packages are build-validation artifacts. They are not intended for end-user installation.

## Release preparation

The root npm package is private and versioned with Changesets. The repository default branch is `main`; npm tagging is disabled.

```powershell
npm run changeset
npm run changeset:status
npm run changeset:version
```

Review `package.json`, `package-lock.json`, and `CHANGELOG.md` after versioning. This release is version `0.2.1`.

Windows packaging requires Windows 10 or later, Node.js 24, a compatible Electron toolchain, and the Windows 10/11 SDK with `MakeAppx.exe` and `SignTool.exe`. Cross-architecture packaging downloads and stages the required Copilot and Foundry native packages without requiring a secret.

The Windows Packages GitHub Actions workflow builds and validates unsigned ARM64 and AMD64 AppX artifacts on manual dispatch or a `v*` tag. It never signs or uploads a GitHub release.

## Signing and publishing

Signing is a separate, manual step after reviewing the unsigned packages. It uses the Azure CLI session for the operator's current identity and does not accept credentials in source or command-line arguments.
Electron Builder edits Windows executable resources during the build, including the branded icon, but executable signing remains disabled. The AppX package is still signed only by the separate step below.

```powershell
pwsh -NoProfile -File .\scripts\Sign-WindowsInstallers.ps1 `
  -Architecture all `
  -ConfirmSigning
```

The default Azure Trusted Signing endpoint is `https://eus.codesigning.azure.net/`. The default account is `asabbour-codesigning`, profile `followcursor-cert`, in resource group `rg-codesigning`.

The script uses the active Azure CLI subscription to form the certificate profile resource ID. To use a different subscription or profile, pass the full ID with `-AzureCertificateProfileResourceId`:

```text
/subscriptions/<subscription-id>/resourceGroups/<resource-group>/providers/Microsoft.CodeSigning/codeSigningAccounts/<account>/certificateProfiles/<profile>
```

The script reads the profile directly. It checks the exact certificate subject and the effective sign permission on that profile. Assign the **Artifact Signing Certificate Profile Signer** role on the profile. Read access to the parent signing account is not necessary.

Signing uses the x64 `SignTool.exe` and `Azure.CodeSigning.Dlib.dll`. On ARM64, these signing tools require x64 emulation on Windows 11. The default search for the DLL uses the current user's NuGet cache. If the DLL is in a different directory, pass its path with `-DlibPath`. The script signs with SHA-256 and the RFC3161 timestamp service `http://timestamp.acs.microsoft.com`, then runs `SignTool.exe verify /pa`.

Before signing, the script validates every selected unsigned package for identity `InterviewCoach.App`, the exact publisher, version `0.2.1.0`, the requested architecture, required package contents, and absence of a signature. It then copies each package to `release\signed` and signs only that copy. The signed copies retain the stable filenames `Interview-Coach-0.2.1-arm64.appx` and `Interview-Coach-0.2.1-x64.appx`; the unsigned originals remain unchanged.

To upload signed packages after signing to an existing release, confirm the same manual signing step and add `-Upload`. The script requires an existing `v0.2.1` release in `sabbour/interview-coach`:

```powershell
pwsh -NoProfile -File .\scripts\Sign-WindowsInstallers.ps1 `
  -Architecture all `
  -ConfirmSigning `
  -Upload
```

The Azure signer role is necessary only for signing. GitHub CLI authentication is necessary only for upload. The unsigned build needs neither.

After the signed packages are published and signature-verified, install only the signed package that matches the native Windows architecture:

```powershell
pwsh -NoProfile -File .\scripts\Install-SignedWindowsInstaller.ps1
```

The installer reads signed packages from `release\signed`. It checks the package identity, publisher, version, architecture, and signature. `-ArtifactPath` also requires a signed package.

The installer selects the native SignTool first. The fallback on Windows 11 ARM64 is x64, then x86. On Windows 10 ARM64 and on x64 Windows, the fallback is x86.

To install the matching Microsoft Visual C++ desktop framework from a local AppX, pass it with `-DependencyPath`. Use the Microsoft download for [ARM64](https://aka.ms/Microsoft.VCLibs.arm64.14.00.Desktop.appx) or [x64](https://aka.ms/Microsoft.VCLibs.x64.14.00.Desktop.appx). The install script checks the framework name, publisher, architecture, and minimum version. Windows installs the framework with the app.

```powershell
pwsh -NoProfile -File .\scripts\Install-SignedWindowsInstaller.ps1 `
  -DependencyPath "C:\Downloads\Microsoft.VCLibs.arm64.14.00.Desktop.appx"
```

If Windows requests user or administrator approval, stop. Complete the approval manually.

After installation, open the installed package and confirm that the Interview Coach main window appears without starting a live interview or making a provider call:

```powershell
$package = Get-AppxPackage -Name "InterviewCoach.App"
$manifest = Get-AppxPackageManifest -Package $package.PackageFullName
$applicationId = $manifest.Package.Applications.Application.Id
Start-Process "shell:AppsFolder\$($package.PackageFamilyName)!$applicationId"
```

The launch check is complete only after the main window opens and remains idle on the normal startup screen.

## Cloud connections

The app uses API keys for hosted Foundry Responses, Decision SystemOne, and MAI Voice 2. Interviewer and Coach share one Speech connection and key.

The Responses client accepts a Foundry resource origin, project endpoint, `/openai/v1` base, or full `/openai/v1/responses` URL. The OpenAI SDK sends the saved key as a bearer credential. The app stores one canonical key identity. If an older endpoint duplicated `/openai/v1`, save the Foundry key again for the corrected URL.

A tailored desktop interview uses the chat provider in **Settings**. Azure Foundry requires an endpoint, deployment, and saved API key. Foundry Local runs on this PC without a key. You can also select a custom endpoint for chat, Decision, or both. Switching providers keeps their separate settings. Sample interviews do not need a provider.

In Settings, select **Add custom endpoint** under Inference or Decision. Enter a display name and HTTPS base URL. Select **completions** or **responses** under **Wire API**. The app appends `/chat/completions` or `/responses` to the base URL. The optional **API key** and **Custom headers (JSON)** stay in Windows Credential Manager, separately by role and endpoint. Select **Add provider** to save the endpoint. Enter the model ID outside the form, then select **Test** before practice.

| Service | Base URL | Bearer credential |
| --- | --- | --- |
| [Together AI](https://docs.together.ai/docs/inference/openai-compatibility) | `https://api.together.ai/v1` | Together API key |
| [OpenRouter](https://openrouter.ai/docs/api/reference/authentication) | `https://openrouter.ai/api/v1` | OpenRouter API key |
| [Vertex AI](https://cloud.google.com/vertex-ai/generative-ai/docs/start/openai) | `https://aiplatform.googleapis.com/v1/projects/PROJECT_ID/locations/global/endpoints/openapi` | Google Cloud OAuth access token. Replace it when it expires, usually after one hour. |

Custom inference sends Setup messages, selected packet excerpts, and practice content to the configured provider. Custom Decision sends the text and criteria needed for each check to its own provider. Both models must return the structured replies that Interview Coach requests. Custom Decision uses chat completions, not the Azure SystemOne API.

Select **Choose model** or **Change model**. The list shows the default hardware target for each model. Select **Show all variants** to compare other targets. **Tool-ready only** hides chat models that do not report tool support.

Open **Requirements and this PC** before you download a variant. The catalog estimates download size. The app measures cached model files and available disk space and RAM. The SDK does not specify required RAM or GPU memory. A matching runtime does not prove that a model can complete a task.

The download button shows the catalog size for chat, Decision, and transcription models. During a download, Settings shows progress, estimated megabytes transferred, and estimated speed in MB/s. When the catalog has no size, Settings shows the percentage without a speed estimate.

Download a variant, then select **Use this model**. Local Setup sends the conversation to the model and displays its reply. Select **Start practice** to review the role, employer, and interview stage. You can edit the fields before you confirm. If the model cannot fill them in, enter the details yourself. **Test Setup** checks whether the model can fill in a sample plan. Tool-capable models use tools for research and practice. If you run your own local service, use **Manual loopback connection**.

The model picker uses the standard Foundry cache. If Interview Coach already has chat models in its own cache, it continues to use that cache. When a compatible variant is in the cache, Foundry prefers it as the default target.

With Azure Foundry inference, select **DuckDuckGo** under **Web search** to send public queries there instead of Microsoft Foundry. Microsoft Foundry remains the default. With Foundry Local, select **Search with DuckDuckGo** and use a model that supports tools. DuckDuckGo needs no search key. Both services use the same privacy checks and search limit. The research browser opens source pages, not the DuckDuckGo results page. If DuckDuckGo blocks a request, search stops without switching services. Supply a direct source link in Setup instead.

Select **Decision provider** independently of the chat provider. **Azure Foundry** keeps the SystemOne endpoint, deployment, and saved key. **Foundry Local** runs compatible SystemOne models, such as KEV, through the native Decision session. Use **Test Decision** to run a sample decision on this PC.

Activity traces show live Setup, Call, Ask Coach, and Review steps. They show status, bundled skill names, counts, and fixed error codes. Browser sample sessions show local question selection, answer scoring, and review steps.

Sending a setup message sends the conversation text to the configured Foundry Responses endpoint. Setup removes link credentials, queries, and fragments from the request. Setup shows the plan and packet results while role research runs. **Start practice** appears after research completes or fails, then reuses matching research. If the research fails or the company, role, interview type, links, packets, endpoint, or deployment changes, **Start practice** researches the role again. Question preparation uses the researched brief and packet findings without another web search.

Setup and interview preparation share one research browser. The browser stays on Setup and closes when you clear Setup or enter the call. The file reader reads PDF, JSON, XML, and supported text within size limits. A site that returns HTTP 403 stays unreadable.

Setup gives each of up to ten unique packets one isolated Copilot worker. Each worker can read only its staged file through the host permission boundary. The workers return host-verified findings, and the main research session receives the merged findings without raw packet files. Completed role-independent findings are cached by content hash. The source summary shows analyzed, partial, failed, duplicate, limited, and empty file states.

The Foundry connection test sends one synthetic request with a 1,024-token response budget and retries once on an empty completed reply. A passing test confirms endpoint and deployment access. Setup puts its JSON reply contract in the system instructions and omits `text.format`. The app parses the JSON and validates each reply before use. Setup uses 8,192 response tokens, and interview skill requests use at least 4,096 response tokens. Failed setup requests keep the message for **Retry**.

Setup input messages include `type: "message"`, as required by the [Foundry Responses REST reference](https://learn.microsoft.com/en-us/rest/api/microsoft-foundry/azureopenai/responses#openaieasyinputmessage).

In a packaged full-trust AppX, debug logs are stored at
`%APPDATA%\Interview Coach\logs\foundry-setup-errors.jsonl`. The existing file
name is kept for compatibility, and the file now includes app-wide diagnostics. This path is
the package's private per-user AppData path when Windows redirects AppX
writes. The redirected location is
`%LOCALAPPDATA%\Packages\<PackageFamilyName>\LocalCache\Roaming\Interview Coach\logs`.
Settings shows this physical path so Explorer can open it. It does not use
AppX LocalState or `C:\Program Files\WindowsApps`. Open
**Settings > Debug logs**, then select
**Open logs folder**.

The JSONL log covers app startup, the renderer, runtime and provider setup,
connection tests, Setup, research, and preparation failures. Each line has a
timestamp, stage, outcome, and fixed reason. Foundry failures also include safe
HTTP, request ID, transport, and response-structure details. The app does not
write keys, tokens, URLs, provider messages, request text, packet contents,
interview answers, or raw error messages. Unknown values use fixed categories.

The startup `foundryConfigured`, `decisionConfigured`, and `speechConfigured`
details and the agent runtime `backend` show environment-variable defaults
only. They are `false` and `fixture` in a normal install. Saved Settings and
Credential Manager keys apply to each request. The `prepare_completed` entry
shows the backend that the interview used.

The active log and its previous file are each limited to 256 KiB. The previous
file is `foundry-setup-errors.previous.jsonl`. Settings shows an error
when the app cannot write the log. The app also writes one short warning to the
process error stream.

The opt-in Foundry diagnostic compares raw response metadata with the SDK result from one HTTP request. It runs as a separate headless Electron entry. It uses a temporary profile and leaves the running app and its profile unchanged. The helper reads the saved key through the app's Windows Credential Manager path. The key stays inside the helper.

Build the helper with the installed dependencies:

```powershell
npm run desktop:foundry-diagnostic:build
```

Run the synthetic dry run:

```powershell
npm run desktop:foundry-diagnostic -- --dry-run
```

The dry run uses a fixture key and transport. It reports raw `output_text` length 2 and SDK `output_text` length 0 for an empty `output` array. This fixture shows the SDK transformation, not the live deployment response.

After explicit approval for one live request, supply the same endpoint and deployment as the app:

```powershell
npm run desktop:foundry-diagnostic -- --approve-one-foundry-request --endpoint=https://RESOURCE.services.ai.azure.com --deployment=DEPLOYMENT
```

The live command requires the current Windows user's saved key for that canonical endpoint. It accepts no key argument or key environment variable. It sends only `Synthetic connection test. Reply with ok.`, with `store: false`, 8,192 output tokens, and zero retries. The report contains status, safe request ID, response structure, and text lengths. It omits text and credentials. The helper does not read saved preferences, so the endpoint and deployment arguments must match the app.

Rejected Foundry requests show the HTTP status, safe request ID, and known error code when supplied. Known parameter paths include nested format and input fields. Provider messages and unknown parameter paths stay hidden.

The setup composer grows with typed, pasted, and dictated text. It shrinks when text is deleted. Long drafts scroll within a viewport-based height limit.

Settings stores keys in Windows Credential Manager for the current Windows user. It stores each key under its service and validated endpoint. Preferences store endpoint, deployment, region, locale, and voice values.

Voice settings store a separate choice for Interviewer and Coach. MAI Voice 2 stores an explicit voice ID for each role. Active and saved interviews keep both choices.

Decision-1 is on by default and runs when you save a key for its endpoint. It checks questions, follow-ups, suggested approaches, and Coach feedback. It also checks submitted answers against their criteria without delaying the next question.

Turn off **Quality checks and answer coverage** in Settings to stop Decision-1 on new interviews. If Decision-1 is unavailable, the interview continues.

The API key field masks a draft key. **Save** stores the draft and clears the field. **Cancel** clears the draft. **Remove** deletes the key for the current endpoint.

**Test** sends a synthetic request. It uses the draft key when the field contains one. Otherwise, it uses the saved key for the exact endpoint. A test does not save a draft key.

The key for the old endpoint keeps its value after you change the endpoint. The new endpoint shows **Key not saved** until you save a key for it. Each interview keeps the keys captured when it starts.

Set `INTERVIEW_COACH_FOUNDRY_ENDPOINT`, `INTERVIEW_COACH_FOUNDRY_DEPLOYMENT`, and `INTERVIEW_COACH_FOUNDRY_API_KEY` to run `npm run desktop:foundry-smoke`.

The validated Foundry endpoint is `https://asabbour-demo-resource.cognitiveservices.azure.com/`. The validated GPT deployment and model alias are both `gpt-6.2-sol`.

Set `INTERVIEW_COACH_FOUNDRY_API_KEY` and `INTERVIEW_COACH_DECISION_API_KEY` to run the standalone shadow gate with `npm run desktop:decision-shadow`. Set `INTERVIEW_COACH_DECISION_ENDPOINT` or `INTERVIEW_COACH_SYSTEMONE_ENDPOINT` to use a separate Decision endpoint. `INTERVIEW_COACH_DECISION_DEPLOYMENT` defaults to `Decision-1`.

The shadow gate compares eight synthetic cases against the configured GPT deployment and Decision-1. It writes `release/decision-shadow-report.json`. The report contains case IDs, labels, aggregate metrics, and choice-only disagreements. Ambiguous cases score as `missing`.

Set `INTERVIEW_COACH_SPEECH_ENDPOINT` and `INTERVIEW_COACH_SPEECH_API_KEY` to run `npm run desktop:speech-smoke`. Set `INTERVIEW_COACH_SPEECH_VOICE` for Interviewer and `INTERVIEW_COACH_SPEECH_COACH_VOICE` for Coach. You can also set `INTERVIEW_COACH_SPEECH_REGION` and `INTERVIEW_COACH_SPEECH_LOCALE`.

Run `npm run desktop:secret-store-smoke-source` to test the source helper. Run `npm run desktop:secret-store-smoke` to build the ARM64 unpacked package and test the packaged helper.

Latest live run: 8/8 GPT and Decision label agreement, 8/8 pair agreement, and zero false-covered missing cases for either model. GPT average/p95 latency was 3356.3/5810.1 ms; Decision-1 was 1609.1/1716.9 ms. The run returned 16 responses.
The shadow p95 measures one standalone scoring request. It does not measure the UI Send target.
The Send-to-Next rule accepts a probe resolved within 2400 ms. A slower probe must save the answer and enable Next, leaving 600 ms for IPC and rendering within the 3000 ms UI target.
The latest packaged slow-probe run measured 2422.1 ms for the first Send and 2417.0 ms for the next Send. It reached the next and final base questions.
Cost-per-interview still needs deployed meter data.

## Local transcription

The app runs Nemotron Speech Streaming on this PC. It does not send microphone audio to Azure or save raw audio. Settings can download and load the model, then run a temporary microphone test through the same capture path as an interview. Test text stays in Settings and clears when Settings closes. The SDK keeps the model in its local cache.

Automated model checks keep the bundled CC0 sample `public/audio/transcription-test.wav`. The Windows ARM64 package loads `nemotron-speech-streaming-en-0.6b-generic-cpu:3` from its cache and transcribes the sample as 16 kHz mono 16-bit PCM. The expected transcript is “This sample voice recording is used for testing speech recognition systems.” Two packaged runs matched the expected words and reused the same 730 MB cache without a download.

Packaged model cache: `%APPDATA%\Interview Coach\foundry-local\models`. Development cache: `%APPDATA%\Electron\foundry-local\models`.

If the model is not ready, the desktop app shows the reason and you can type your answers. It does not use browser recognition, because Electron does not provide on-device browser recognition.

The architecture-specific packaging commands check that `foundry_local.dll`, the Foundry local host and Node addons, `onnxruntime.dll`, and `onnxruntime-genai.dll` are present under `node_modules\foundry-local-sdk\prebuilds\win32-arm64` or `win32-x64`. If a file is missing, the packaging script runs the SDK installer for that target. The package stops if the target runtime is still incomplete. Without these files, Windows can load other ONNX Runtime copies from PATH, and the model cannot load.

## Speech output

Speech settings control voice output. Transcription has separate settings.

Set `INTERVIEW_COACH_SPEECH_ENDPOINT` to the HTTPS root endpoint. For regional Speech, use `https://<region>.tts.speech.microsoft.com` and set the matching region. Keep the same region and key from that Speech resource.

New defaults use `en-US-Harper:MAI-Voice-2.1` for Interviewer and `en-US-Sage:MAI-Voice-2.1` for Coach. Saved voice IDs and endpoint settings keep their stored values.

Without a Speech endpoint and saved key, voice output uses the bundled or local OS voice. Fixture smoke uses local audio and does not access the microphone.

## Agent profiles

On Windows, the app keeps editable profiles in `%APPDATA%\Interview Coach\agent-assets`. It copies the packaged defaults there on first launch.
Each interview keeps the profile revision that it started with.
At startup, the app replaces files under `schemas` with the packaged contract files. This keeps the code and schemas compatible.
Prompt and role edits stay preserved.

New interviews use pinned upstream `sabbour/dehedge`, `AminBlg/SimpleEnglish`,
and `blader/humanizer` finishing skills. Humanizer is pinned to commit
`a32f24407364c74c812b43c15926d638bee1e072`, skill version `4.0.0`, and its
MIT license credits Siqi Chen (2025). The package includes its Markdown skill
and license; no Humanizer code is executed. The package also includes the
Dehedge and Simple English references, examples, and the Dehedge scanner. The
app never runs the scanner automatically.

Humanizer is a lower-priority prose-only style pass. It cannot change system,
safety, logic, or output-contract instructions. Technical identifiers, facts,
claims, code, quotes, citations, IDs, numeric claims, ratings, and scoring
decisions remain unchanged. Older editable profiles migrate only when their
finishing manifest matches a known stock version; unrelated profile edits are
preserved. Saved interviews keep their pinned skill files.

The desktop bridge exposes `window.interviewCoach.agent.restoreDefaults()`. Settings does not yet include a restore control.

## Permissions and validation

Live Speech capture requires microphone permission. Live cloud checks require a valid API key and access to the configured endpoint.

Run `npm test` for unit and agent-core tests. Run `npm run typecheck` for TypeScript checks.

The fixture Electron smoke uses local data. The packaged secret-store smoke uses a random key and removes it when it finishes. Cloud smoke commands use synthetic requests.
Smoke handles a closed stdout or stderr pipe without an `EPIPE` crash. Open pipes keep the pass marker, and a forced failure exits with code `1`.
