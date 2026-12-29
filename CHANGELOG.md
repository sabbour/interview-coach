# interview-coach-local-prototype

## 0.2.14

### Patch Changes

- Fix Markdown copy through the desktop clipboard bridge, with browser, legacy, and manual selection fallbacks that report failures.
- Expand exported interview plans with safe reusable questions, clear question sources, and guidance for asking another assistant to generate more questions from approved sources.

## 0.2.13

### Patch Changes

- Fix research when Windows redirects AppX app data or a folder junction is above the user data folder. The agent profile now loads, so research no longer fails before it contacts Foundry.
- Log agent bundle errors by name. Document that startup provider flags show environment defaults only.

## 0.2.12

### Patch Changes

- Fix research prewarm validation for host-verified packet claims and make AppX log folders discoverable and openable.

## 0.2.11

### Patch Changes

- Add Copy Markdown and Save Markdown actions for a standalone interview plan.
- Export role context, interviewer and Coach instructions, generated questions, and answer criteria. Private packet content and candidate answers stay excluded.

## 0.2.10

### Patch Changes

- Add persistent desktop diagnostics for startup, setup, research, provider initialization, interview preparation, turn processing, and Coach feedback.
- Add the log location and an **Open logs folder** action in Settings. Logs stay bounded and omit credentials, provider content, packets, prompts, and answers.

## 0.2.9

### Patch Changes

- Add packaged diagnostic logs for research runtime startup failures and create the desktop logs directory during app initialization.

## 0.2.1 (2026-11-25)

### Fixed

- If a follow-up fails, the app keeps the saved answer and Coach feedback. Retry asks for the next question without saving the answer again. The app blocks dictation while the next question loads and discards late words from the previous question.
- The app keeps question progress in sync after a skip or resume. You can pause or end practice while the next question loads. While Pause saves the latest question and draft, the app blocks new skips and answer submissions.
- Each paused loop keeps its Coach conversation, unsent draft, and selected recipient. The app saves Coach replies that arrive for paused loops without playing them.

## 0.2.0

### Added

- Add an end-to-end desktop interview flow for setup, practice, Coach feedback, and final review.
- Add tailored question preparation from a role brief, interview stage, public links, and uploaded text, Markdown, HTML, or PDF packets.
- Add Foundry BYOK with grounded public research, bounded web search and fetch, adaptive follow-up questions, and frozen answer guides.
- Add live Setup and answer transcription, on-device speech recognition, voice output, microphone tests, and typing fallback.
- Add saved interview attempts, resume support, provider settings, Windows credential storage, and local sample practice without cloud access.
- Add Coach conversations, approach guidance, Markdown replies, activity traces, review summaries, and editable Interviewer and Coach instructions.
- Add signed Windows installers for both ARM64 and AMD64, with local speech runtime checks and packaged smoke tests.

### Changed

- Reuse setup research when the interview inputs stay the same and refresh it when the role, company, stage, packet, or provider changes.
- Keep Coach observations, feedback, and follow-up questions tied to the exact submitted answer and revision.
- Show a compact Coach activity state and improve the Setup, Call, and interview-summary layouts.
- Use bounded, source-aware web research and move past blocked or inaccessible sources without treating search snippets as evidence.
- Apply finishing style skills only when user-facing text is ready to submit.

### Fixed

- Restore usable Retry actions for rejected follow-ups and saved interviews.
- Preserve the submitted answer when interview preparation or a follow-up fails.
- Prevent stale Coach playback and out-of-date probe results from changing the current question.
- Keep live speech segments, composer text, and microphone state consistent during Setup and answer capture.
- Handle PDF extraction timeouts, Copilot session cleanup, package validation, and provider failures without losing the active interview.
- Keep the title bar, Setup activity, Coach feedback, and review controls visible and stable.

### Removed

- None.
