# Interview Coach

Interview Coach is a Windows desktop app for interview practice. It combines role-specific questions, an answer guide, and private Coach feedback.

## Features

- Start from a role, interview type, company, public job link, or uploaded interview packet.
- Prepare focused interview, case, and writing practice.
- Type or dictate answers, then track the criteria in the live answer guide.
- Ask the Coach about a question, read a suggested approach, and review feedback.
- Pause, save, resume, and restart interviews.
- Export a portable Markdown interview plan without packet text or candidate answers.
- Use a local sample interview without an API key or microphone.

## Screenshots

![Interview setup](docs/screenshots/setup.png)

*Set the role and interview type, add a packet, dictate text, or start the local sample.*

![Setup research in progress](docs/screenshots/setup-research.png)

*Track research activity and read the active source in the embedded browser pane.*

![Interview practice and Coach](docs/screenshots/interview.png)

*Practice one question at a time with a live answer guide, Coach conversation, and typed or dictated answers.*

## Install and run

Interview Coach requires Windows 10 or later and Node.js 24 for a source build.

```powershell
npm ci
npm run desktop:dev
```

Build the renderer and Electron entry points:

```powershell
npm run desktop:build
```

Run the test suite:

```powershell
npm test
```

See [DESKTOP.md](DESKTOP.md) for packaging, diagnostics, provider setup, and local transcription details.

## Use the app

1. Select **Try a sample interview** to practice with the local fixture path.
2. Enter a role and interview type for tailored practice.
3. Add a text, Markdown, HTML, or PDF packet when you have one.
4. Use the answer guide while you type or dictate your response.
5. Ask the Coach for an approach or submit the answer for feedback.
6. Pause the interview to save it, or end practice to open the review.

The tailored flow uses the Foundry Responses, Decision, and Speech settings in **Settings**. The app stores keys in Windows Credential Manager.

The local speech model transcribes microphone audio on the PC. The app does not save raw microphone audio. Cloud setup and research send their input to the configured provider.
