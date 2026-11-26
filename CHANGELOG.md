# interview-coach-local-prototype

## 0.2.1 (2026-11-25)

### Fixed

- Keep the saved answer and Coach feedback when a follow-up fails. Retry asks for the next question without saving the answer again.
- Keep question progress in sync after a skip or resume. Allow pausing or ending practice while the next question loads.
- Preserve the Coach conversation and unsent draft when resuming the same question.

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
