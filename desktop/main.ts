import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  ipcMain,
  protocol,
  shell,
  session,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MessagePortMain,
  type WebContents,
} from 'electron';
import {
  assertAgentStatusReply,
  assertAgentStatusRequest,
  assertCloseReply,
  assertCloseRequest,
  assertConnectionKeyRequest,
  assertConnectionKeyResult,
  assertConnectionKeySaveRequest,
  assertConnectionKeyStatusReply,
  assertConnectionTestReply,
  assertConnectionTestRequest,
  assertFoundryLocalModelStatusReply,
  assertFoundryLocalTestReply,
  assertProviderSettings,
  assertPrepareReply,
  assertPrepareRequest,
  assertReviewReply,
  assertReviewRequest,
  assertSpeechStatusReply,
  assertSpeechStatusRequest,
  assertSpeechCaptureOpenRequest,
  assertSpeechCaptureStatusReply,
  assertSpeechConnectionTestRequest,
  assertSpeechSynthesizeReply,
  assertSpeechSynthesizeRequest,
  assertSubmitTurnReply,
  assertSubmitTurnRequest,
  type ProviderSettings,
  type SpeechSettings,
} from './contracts';
import {
  captureInterviewSecrets,
  ConnectionKeyError,
  ConnectionKeyManager,
  connectionSecretTarget,
  requireConnectionKey,
  type ActiveConnectionSecrets,
} from './connection-keys';
import { AgentAssetStore, resolveAgentAssetRoots } from './agent-assets';
import {
  AgentRuntime,
  PRESENTATION_PROBE_DEADLINE_MS,
  type CoachOperationDiagnostic,
} from './agent-runtime';
import { createFixtureAgentAdapters } from './fixture-responses';
import { createFoundryAdapters } from './foundry';
import { createPublicReader } from './public-reader';
import { createSpeechAdapter, speechErrorMessage } from './speech';
import { SpeechCaptureManager, fixtureStreamFactory, foundryLocalStreamFactory } from './speech-recognition';
import { FoundryLocalSpeech, runFoundryLocalSpike } from './foundry-local';
import {
  connectionErrorMessage,
  connectionFailureReply,
  readProviderSettings,
  testDecisionConnection,
  testResponsesConnection,
  testSpeechConnection,
} from './provider-connections';
import { WindowsCredentialSecretStore, type SecretStore } from './secret-store';
import type { AgentAdapters } from '@agent-core';

const APP_URL = 'app://interview/';
const APP_HOST = 'interview';
const CSP = [
  "default-src 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');
const MIME_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wav': 'audio/wav',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
const smokeMode = process.argv.includes('--smoke');
const foundrySmokeMode = process.argv.includes('--foundry-smoke');
const foundryLocalSmokeMode = process.argv.includes('--foundry-local-smoke');
const secretStoreSmokeMode = process.argv.includes('--secret-store-smoke');
const speechSmokeMode = process.argv.includes('--speech-smoke');
const slowProbeSmokeMode = smokeMode && process.argv.includes('--slow-probe');
const failSmokeMode = smokeMode && process.argv.includes('--smoke-fail');
const smokeOutputMode = smokeMode || foundrySmokeMode || foundryLocalSmokeMode
  || secretStoreSmokeMode || speechSmokeMode;

function isClosedPipeError(error: NodeJS.ErrnoException) {
  return ['EPIPE', 'ERR_STREAM_DESTROYED', 'ECONNRESET'].includes(String(error.code));
}

if (smokeOutputMode) {
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (error: NodeJS.ErrnoException) => {
      if (!isClosedPipeError(error)) finishSmoke(error);
    });
  }
}

protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: false,
    stream: true,
  },
}]);

let mainWindow: BrowserWindow | null = null;
let assetStore: AgentAssetStore;
let agentRuntime: AgentRuntime;
let speechCaptureManager: SpeechCaptureManager;
let foundryLocalSpeech: FoundryLocalSpeech;
let secretStore: SecretStore;
let connectionKeys: ConnectionKeyManager;
let defaultProviderSettings: ProviderSettings;
let backend: 'fixture' | 'foundry';
let smokeTimeout: ReturnType<typeof setTimeout> | undefined;
let smokeFinished = false;
let foundrySmokeDiagnostic: readonly CoachOperationDiagnostic[] = [];
const activeConnectionSecrets = new Map<string, ActiveConnectionSecrets>();

function speechAdapterFor(settings: SpeechSettings = defaultProviderSettings, apiKey?: string) {
  return createSpeechAdapter({
    env: {
      INTERVIEW_COACH_SPEECH_ENDPOINT: settings.speechEndpoint,
      INTERVIEW_COACH_SPEECH_REGION: settings.speechRegion,
      INTERVIEW_COACH_SPEECH_LOCALE: settings.speechLocale,
      INTERVIEW_COACH_SPEECH_VOICE: settings.speechVoice,
    },
    forceFixture: smokeMode,
    apiKey,
  });
}

function createSecretStore() {
  const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
  const scriptPath = app.isPackaged
    ? path.join(process.resourcesPath, 'windows-secret-store.ps1')
    : path.resolve(moduleDirectory, '..', '..', 'desktop', 'windows-secret-store.ps1');
  return new WindowsCredentialSecretStore(scriptPath);
}

function initializeConnectionKeys() {
  secretStore = createSecretStore();
  connectionKeys = new ConnectionKeyManager(secretStore);
}

async function captureSpeechSettings(settings: SpeechSettings, interviewId?: string) {
  if (interviewId) {
    const snapshot = activeConnectionSecrets.get(interviewId)?.speech;
    if (!snapshot) return { settings, apiKey: undefined };
    return { settings: snapshot.settings, apiKey: snapshot.key ?? undefined };
  }
  if (!settings.speechEndpoint.trim()) return { settings, apiKey: undefined };
  const connection = await connectionKeys.resolve('speech', settings.speechEndpoint);
  return { settings, apiKey: connection.key ?? undefined };
}

function writeSmokeResult(stream: NodeJS.WriteStream, text: string, exitCode: number) {
  let settled = false;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  const settle = (error?: NodeJS.ErrnoException) => {
    if (settled) return;
    settled = true;
    if (fallback) clearTimeout(fallback);
    stream.off('error', onError);
    process.exitCode = error && !isClosedPipeError(error) ? 1 : exitCode;
    app.exit(process.exitCode);
  };
  const onError = (error: NodeJS.ErrnoException) => settle(error);

  stream.once('error', onError);
  fallback = setTimeout(() => settle(), 500);
  try {
    stream.write(`${text}\n`, (error) => settle(error as NodeJS.ErrnoException | undefined));
  } catch (error) {
    settle(error as NodeJS.ErrnoException);
  }
}

function finishSmoke(error?: unknown) {
  if ((!smokeMode && !foundrySmokeMode && !foundryLocalSmokeMode
    && !secretStoreSmokeMode && !speechSmokeMode) || smokeFinished) return;
  smokeFinished = true;
  if (smokeTimeout) clearTimeout(smokeTimeout);
  if (error) {
    const message = error instanceof Error ? error.message : 'Unknown failure.';
    const output = secretStoreSmokeMode
      ? ['Windows Credential Manager smoke failed.']
      : speechSmokeMode
        ? ['Speech smoke failed.']
      : foundrySmokeMode
      ? [JSON.stringify(foundrySmokeDiagnostic), `Electron smoke failed: ${message}`]
      : [foundryLocalSmokeMode
        ? `Foundry Local native smoke failed: ${message}`
        : `Electron smoke failed: ${message}`];
    writeSmokeResult(process.stderr, output.join('\n'), 1);
    return;
  }
  const message = foundrySmokeMode
    ? 'Foundry smoke passed.'
    : secretStoreSmokeMode
      ? 'Windows Credential Manager smoke passed.'
      : speechSmokeMode
        ? 'Speech smoke passed.'
        : foundryLocalSmokeMode
          ? 'Foundry Local native smoke passed.'
          : 'Electron smoke passed.';
  writeSmokeResult(process.stdout, message, 0);
}

async function runSecretStoreSmoke() {
  initializeConnectionKeys();
  const digest = createHash('sha256').update(randomUUID()).digest('hex');
  const target = `InterviewCoach/v1/foundry/${digest}`;
  const original = randomUUID();
  const replacement = randomUUID();
  try {
    await secretStore.set(target, original);
    if (await secretStore.get(target) !== original) throw new Error('Secret store smoke failed.');
    await secretStore.set(target, replacement);
    if (await secretStore.get(target) !== replacement) throw new Error('Secret store smoke failed.');
    await secretStore.delete(target);
    if (await secretStore.get(target) !== null) throw new Error('Secret store smoke failed.');
  } finally {
    await secretStore.delete(target);
  }
}

function isWithin(parent: string, candidate: string) {
  const relativePath = path.relative(parent, candidate);
  return relativePath === ''
    || (relativePath !== '..'
      && !relativePath.startsWith(`..${path.sep}`)
      && !path.isAbsolute(relativePath));
}

function isTraversal(pathname: string) {
  return pathname.includes('\\')
    || pathname.includes('\0')
    || pathname.split('/').some((segment) => segment === '.' || segment === '..');
}

async function serveRenderer(request: Request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (url.protocol !== 'app:'
    || url.hostname !== APP_HOST
    || url.host !== APP_HOST
    || url.username
    || url.password) {
    return new Response(null, { status: 404 });
  }

  const rawPath = request.url.match(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*([^?#]*)/i)?.[1] || '/';
  let pathname: string;
  try {
    pathname = decodeURIComponent(rawPath);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!pathname.startsWith('/') || isTraversal(pathname)) {
    return new Response(null, { status: 403 });
  }

  const rendererRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist');
  const requestedPath = pathname === '/'
    ? path.join(rendererRoot, 'index.html')
    : path.resolve(rendererRoot, `.${pathname}`);
  if (!isWithin(rendererRoot, requestedPath)) return new Response(null, { status: 403 });

  try {
    const [realRoot, realFile] = await Promise.all([
      fs.realpath(rendererRoot),
      fs.realpath(requestedPath),
    ]);
    if (!isWithin(realRoot, realFile) || !(await fs.stat(realFile)).isFile()) {
      return new Response(null, { status: 404 });
    }

    const headers = new Headers({
      'Content-Type': MIME_TYPES[path.extname(realFile).toLowerCase()] ?? 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    if (path.basename(realFile).toLowerCase() === 'index.html') {
      headers.set('Content-Security-Policy', CSP);
      headers.set('X-Frame-Options', 'DENY');
    }
    if (request.method === 'HEAD') return new Response(null, { status: 200, headers });

    const file = await fs.readFile(realFile);
    const body = new Uint8Array(file.byteLength);
    body.set(file);
    return new Response(body, { status: 200, headers });
  } catch {
    return new Response(null, { status: 404 });
  }
}

function isTrustedFrame(event: IpcMainInvokeEvent | IpcMainEvent) {
  const frame = event.senderFrame;
  return mainWindow !== null
    && event.sender === mainWindow.webContents
    && frame !== null
    && frame === mainWindow.webContents.mainFrame
    && frame.url === APP_URL
    && event.sender.getURL() === APP_URL;
}

function requireTrustedFrame(event: IpcMainInvokeEvent) {
  if (!isTrustedFrame(event)) throw new Error('Untrusted desktop request.');
}

function registerIpcHandlers() {
  ipcMain.on('speech.capture', (event, request: unknown) => {
    const port = event.ports[0];
    try {
      requireTrustedFrame(event);
      assertSpeechCaptureOpenRequest(request);
      if (event.ports.length !== 1 || !port) throw new Error('Invalid capture port.');
      speechCaptureManager.open(electronCapturePort(port));
    } catch {
      for (const transferredPort of event.ports) transferredPort.close();
    }
  });

  ipcMain.handle('agent.status', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertAgentStatusRequest(request);
    const reply = await agentRuntime.status();
    assertAgentStatusReply(reply);
    return reply;
  });

  ipcMain.handle('agent.restoreDefaults', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertAgentStatusRequest(request);
    try {
      const reply = await agentRuntime.restoreDefaults();
      assertAgentStatusReply(reply);
      return reply;
    } catch {
      throw new Error('Agent defaults could not be restored.');
    }
  });

  ipcMain.handle('interview.prepare', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertPrepareRequest(request);
    let captured: ActiveConnectionSecrets;
    try {
      captured = await captureInterviewSecrets(request.providerSettings, connectionKeys);
      activeConnectionSecrets.set(request.interviewId, captured);
      const reply = await agentRuntime.prepare(request);
      assertPrepareReply(reply, request);
      return reply;
    } catch (error) {
      activeConnectionSecrets.delete(request.interviewId);
      if (error instanceof ConnectionKeyError) {
        throw new Error(connectionErrorMessage(error.code));
      }
      throw new Error('Interview preparation failed. Check the profile settings and try again.');
    }
  });

  ipcMain.handle('interview.submitTurn', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertSubmitTurnRequest(request);
    try {
      const reply = await agentRuntime.submitTurn(request);
      assertSubmitTurnReply(reply, request);
      return reply;
    } catch {
      throw new Error('The answer was saved, but the interviewer could not prepare a follow-up.');
    }
  });

  ipcMain.handle('interview.review', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertReviewRequest(request);
    try {
      const reply = await agentRuntime.review(request);
      assertReviewReply(reply, request);
      return reply;
    } catch {
      throw new Error('Coach review is not available. The local review is still here.');
    }
  });

  ipcMain.handle('interview.close', (event, request: unknown) => {
    requireTrustedFrame(event);
    assertCloseRequest(request);
    agentRuntime.closeInterview(request.interviewId);
    activeConnectionSecrets.delete(request.interviewId);
    const reply = { closed: true as const };
    assertCloseReply(reply);
    return reply;
  });

  ipcMain.handle('speech.status', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertSpeechStatusRequest(request);
    const settings = request?.settings ?? defaultProviderSettings;
    let captured: { settings: SpeechSettings; apiKey: string | undefined };
    try {
      captured = await captureSpeechSettings(settings, request?.interviewId);
    } catch {
      captured = { settings, apiKey: undefined };
    }
    const reply = speechAdapterFor(captured.settings, captured.apiKey).status();
    assertSpeechStatusReply(reply);
    return reply;
  });

  ipcMain.handle('speech.synthesize', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertSpeechSynthesizeRequest(request);
    try {
      const settings = request.settings ?? defaultProviderSettings;
      const captured = await captureSpeechSettings(settings, request.interviewId);
      const reply = await speechAdapterFor(captured.settings, captured.apiKey).synthesize(request.text);
      assertSpeechSynthesizeReply(reply);
      return reply;
    } catch (error) {
      if (error instanceof ConnectionKeyError) {
        throw new Error(connectionErrorMessage(error.code));
      }
      throw new Error(speechErrorMessage(error));
    }
  });

  ipcMain.handle('speech.captureStatus', (event, request: unknown) => {
    requireTrustedFrame(event);
    assertSpeechCaptureOpenRequest(request);
    const reply = speechCaptureManager.status();
    assertSpeechCaptureStatusReply(reply);
    return reply;
  });

  ipcMain.handle('foundryLocal.status', (event, request: unknown) => {
    requireTrustedFrame(event);
    assertAgentStatusRequest(request);
    const reply = foundryLocalSpeech.status();
    assertFoundryLocalModelStatusReply(reply);
    return reply;
  });

  ipcMain.handle('foundryLocal.download', (event, request: unknown) => {
    requireTrustedFrame(event);
    assertAgentStatusRequest(request);
    const reply = foundryLocalSpeech.startDownload();
    assertFoundryLocalModelStatusReply(reply);
    return reply;
  });

  ipcMain.handle('foundryLocal.cancelDownload', (event, request: unknown) => {
    requireTrustedFrame(event);
    assertAgentStatusRequest(request);
    const reply = foundryLocalSpeech.cancelDownload();
    assertFoundryLocalModelStatusReply(reply);
    return reply;
  });

  ipcMain.handle('foundryLocal.retry', (event, request: unknown) => {
    requireTrustedFrame(event);
    assertAgentStatusRequest(request);
    const reply = foundryLocalSpeech.retry();
    assertFoundryLocalModelStatusReply(reply);
    return reply;
  });

  ipcMain.handle('foundryLocal.testTranscription', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertAgentStatusRequest(request);
    const reply = await foundryLocalSpeech.testTranscription();
    assertFoundryLocalTestReply(reply);
    return reply;
  });

  ipcMain.handle('connections.defaults', (event, request: unknown) => {
    requireTrustedFrame(event);
    assertAgentStatusRequest(request);
    assertProviderSettings(defaultProviderSettings);
    return defaultProviderSettings;
  });

  ipcMain.handle('connection.keyStatus', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertConnectionKeyRequest(request);
    const reply = await connectionKeys.status(request);
    assertConnectionKeyStatusReply(reply);
    return reply;
  });

  ipcMain.handle('connection.saveKey', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertConnectionKeySaveRequest(request);
    const reply = await connectionKeys.save(request);
    assertConnectionKeyResult(reply);
    return reply;
  });

  ipcMain.handle('connection.removeKey', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertConnectionKeyRequest(request);
    const reply = await connectionKeys.remove(request);
    assertConnectionKeyResult(reply);
    return reply;
  });

  ipcMain.handle('connections.testResponses', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertConnectionTestRequest(request);
    let reply;
    try {
      const connection = await connectionKeys.resolve('foundry', request.endpoint, request.draftKey);
      const apiKey = requireConnectionKey(connection);
      reply = await testResponsesConnection(request, apiKey);
    } catch (error) {
      reply = connectionFailureReply('foundry', error);
    }
    assertConnectionTestReply(reply);
    return reply;
  });

  ipcMain.handle('connections.testDecision', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertConnectionTestRequest(request);
    let reply;
    try {
      const connection = await connectionKeys.resolve('decision', request.endpoint, request.draftKey);
      const apiKey = requireConnectionKey(connection);
      reply = await testDecisionConnection(request, apiKey);
    } catch (error) {
      reply = connectionFailureReply('decision', error);
    }
    assertConnectionTestReply(reply);
    return reply;
  });

  ipcMain.handle('connections.testSpeech', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertSpeechConnectionTestRequest(request);
    let reply;
    try {
      const connection = await connectionKeys.resolve('speech', request.endpoint, request.draftKey);
      const apiKey = requireConnectionKey(connection);
      reply = await testSpeechConnection(request, apiKey);
    } catch (error) {
      reply = connectionFailureReply('speech', error);
    }
    assertConnectionTestReply(reply);
    return reply;
  });
}

function electronCapturePort(port: MessagePortMain) {
  return {
    postMessage: (message: import('./contracts').SpeechCaptureEvent) => port.postMessage(message),
    onMessage: (listener: (message: unknown) => void) => {
      const receive = (event: Electron.MessageEvent) => listener(event.data);
      port.on('message', receive);
      port.start();
      return () => port.removeListener('message', receive);
    },
    close: () => port.close(),
  };
}

function validateExternalUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:'
      || !url.hostname
      || url.username
      || url.password
      || /[\u0000-\u001f\u007f]/.test(value)) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

function isTrustedContents(contents: WebContents) {
  return mainWindow !== null
    && contents === mainWindow.webContents
    && contents.mainFrame.url === APP_URL;
}

async function runSmoke(window: BrowserWindow) {
  if (failSmokeMode) throw new Error('Smoke failure requested.');
  if (window.webContents.getURL() !== APP_URL) throw new Error('Renderer did not load the app origin.');
  const result = await window.webContents.executeJavaScript(`(async () => {
    const bridge = window.interviewCoach;
    if (!bridge) throw new Error('Desktop bridge is missing.');
    const speechStatus = await bridge.speech.status();
    const speech = await bridge.speech.synthesize({ text: 'Desktop speech fixture.' });
    const captureStatus = await bridge.speech.captureStatus();
    const localStatus = await bridge.foundryLocal.status();
    const localTest = await bridge.foundryLocal.testTranscription();
    const providerSettings = await bridge.connections.defaults();
    const captureEvents = [];
    const capture = await bridge.speech.openCapture();
    capture.onEvent((event) => captureEvents.push(event));
    capture.pushFrame(0, new Uint8Array([0, 0, 1, 0]));
    capture.pushFrame(1, new Uint8Array([2, 0, 3, 0]));
    const captureFinished = await capture.finish();
    const cancelCapture = await bridge.speech.openCapture();
    cancelCapture.pushFrame(0, new Uint8Array([0, 0, 1, 0]));
    const captureCancelled = await cancelCapture.cancel();
    const status = await bridge.agent.status();
    const interviewId = 'desktop-smoke-interview';
    const request = {
      interviewId,
      publicContext: { company: 'Example', role: 'Product manager' },
      approvedDomains: ['example.com'],
      interviewType: 'Behavioral interview',
      brief: '',
      questionCount: 3,
      publicLinks: [],
      privateExcerpts: [],
      providerSettings,
    };
    const prepared = await bridge.interview.prepare(request);
    const question = prepared.questions[0];
    const answer = 'I led a team and shipped the project.';
    const turn = {
      interviewId,
      turnId: 'desktop-smoke-turn',
      question: { id: question.id, text: question.text },
      rubric: question.anchors,
      committedAnswer: { version: 'desktop-smoke-answer', text: answer },
      evidenceRevision: prepared.evidenceRevision,
      bundleRevision: prepared.bundleRevision,
      rubricVersion: prepared.rubricVersion,
    };
    const submitted = await bridge.interview.submitTurn(turn);
    const review = await bridge.interview.review({
      interviewId,
      bundleRevision: prepared.bundleRevision,
      evidenceRevision: prepared.evidenceRevision,
      rubricVersion: prepared.rubricVersion,
    });
    const closed = await bridge.interview.close({ interviewId });
    return {
      status, prepared, submitted, review, closed, speechStatus, speech,
      captureStatus, captureEvents, captureFinished, captureCancelled,
      localStatus, localTest, providerSettings,
    };
  })()`, true);
  assert.equal(result.speechStatus.backend, 'fixture');
  assert.equal(result.speechStatus.ready, true);
  assert.equal(result.speech.mimeType, 'audio/wav');
  assert.ok(result.speech.audio instanceof Uint8Array);
  assert.equal(String.fromCharCode(...result.speech.audio.slice(0, 4)), 'RIFF');
  assert.deepStrictEqual(result.captureStatus, { backend: 'fixture', ready: true, locale: 'en-US' });
  assert.equal(result.localStatus.backend, 'fixture');
  assert.equal(result.localStatus.state, 'ready');
  assert.deepStrictEqual(result.localTest, {
    ok: true,
    transcript: 'Fixture transcription completed.',
    finalSegments: 1,
  });
  assert.equal(result.providerSettings.speechVoice, 'en-US-Harper:MAI-Voice-2-Preview');
  assert.equal(result.captureFinished.status, 'completed');
  assert.equal(
    result.captureFinished.text,
    'Fixture transcript from ordered PCM frames.',
    JSON.stringify({ events: result.captureEvents, finished: result.captureFinished }),
  );
  assert.deepStrictEqual(
    result.captureFinished.segments.map((segment: { sequence: number }) => segment.sequence),
    [0],
  );
  assert.ok(result.captureEvents.some((event: { type: string }) => event.type === 'partial'));
  assert.ok(result.captureEvents.some((event: { type: string }) => event.type === 'final'));
  assert.equal(result.captureCancelled.status, 'cancelled');
  assert.equal(result.captureCancelled.text, '');
  assert.equal(result.status.backend, backend);
  assert.equal(result.status.backend, 'fixture');
  assert.equal(result.status.ready, true);
  assert.match(result.status.revision, /^[a-f0-9]{64}$/);
  assert.deepStrictEqual(result.status.operations, {
    research: { agent: 'interviewer', deadlineMs: 30_000 },
    prepare: { agent: 'interviewer', deadlineMs: 30_000 },
    proposeProbe: { agent: 'interviewer', deadlineMs: 6_000 },
    observe: { agent: 'coach', deadlineMs: 10_000 },
    review: { agent: 'coach', deadlineMs: 15_000 },
  });
  assert.equal(result.prepared.backend, 'fixture');
  assert.equal(result.prepared.bundleRevision, result.status.revision);
  assert.match(result.prepared.evidenceRevision, /^sha256:[a-f0-9]{64}$/);
  assert.equal(result.prepared.questions.length, 3);
  assert.equal(result.submitted.key.operation, 'proposeProbe');
  assert.equal(result.submitted.key.interviewId, 'desktop-smoke-interview');
  assert.equal(result.submitted.status, slowProbeSmokeMode ? 'deadline' : 'completed');
  if (slowProbeSmokeMode) assert.equal(result.submitted.followUp, null);
  else assert.ok(result.submitted.followUp);
  assert.ok(result.review);
  assert.equal(result.review.interviewId, 'desktop-smoke-interview');
  assert.ok(result.review.observations.length > 0);
  assert.ok(result.review.review.keep.length > 0);
  assert.deepStrictEqual(result.closed, { closed: true });

  const rendererFlow = await window.webContents.executeJavaScript(`(async () => {
    const slowProbeMode = ${slowProbeSmokeMode};
    const fill = (id, value) => {
      const field = document.getElementById(id);
      if (!(field instanceof HTMLTextAreaElement)) throw new Error('Missing field: ' + id);
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const waitFor = async (predicate, label) => {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const button = document.querySelector('.answer-composer .primary-button');
      throw new Error('Timed out waiting for ' + label + '. ' + JSON.stringify({
        question: document.querySelector('#question-title')?.textContent?.trim(),
        answer: document.querySelector('#answer-draft')?.value,
        answerSaved: Boolean(document.querySelector('.answer-saved')),
        button: button instanceof HTMLButtonElement
          ? { disabled: button.disabled, text: button.textContent?.trim() }
          : null,
      }));
    };
    await waitFor(() => document.getElementById('setup-draft'), 'setup screen');
    Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Settings')?.click();
    await waitFor(() => document.querySelector('.settings-screen'), 'Settings screen');
    await waitFor(() => document.querySelector('.speech-status'), 'speech status');
    const speechStatusText = document.querySelector('.speech-status')?.textContent?.trim();
    const maiVoiceAvailable = Array.from(document.querySelector('#voice-choice')?.options ?? [])
      .some((option) => option.value === 'mai-voice-2');
    document.querySelector('.settings-brand-bar .brand').click();
    await waitFor(() => document.getElementById('setup-draft'), 'setup screen after Settings');
    fill('setup-draft', 'Product manager. Behavioral interview.');
    document.querySelector('.setup-form').requestSubmit();
    await waitFor(() => document.querySelector('.call-screen'), 'prepared interview');
    fill('answer-draft', 'I led a team and shipped the project.');
    const firstSendButton = document.querySelector('.answer-composer .primary-button');
    const firstSendStartedAt = performance.now();
    firstSendButton.click();
    await waitFor(() => {
      const button = document.querySelector('.answer-composer .primary-button');
      return document.querySelector('.answer-saved') && button instanceof HTMLButtonElement && !button.disabled;
    }, 'saved answer and completed interviewer response');
    const firstSendElapsedMs = performance.now() - firstSendStartedAt;
    const answerSaved = Boolean(document.querySelector('.answer-saved'));
    if (slowProbeMode) {
      if (firstSendElapsedMs >= 3000) throw new Error('Send-to-Next exceeded 3000ms.');
      const firstQuestion = document.querySelector('#question-title')?.textContent?.trim();
      firstSendButton.click();
      await waitFor(
        () => document.querySelector('#question-title')?.textContent?.trim() === 'Tell me about a difficult trade-off.',
        'next base question after deadline probe',
      );
      fill('answer-draft', 'I compared delivery time and reliability, then chose the safer rollout.');
      const secondSendButton = document.querySelector('.answer-composer .primary-button');
      const secondSendStartedAt = performance.now();
      secondSendButton.click();
      await waitFor(() => {
        const button = document.querySelector('.answer-composer .primary-button');
        return document.querySelector('.answer-saved') && button instanceof HTMLButtonElement && !button.disabled;
      }, 'second saved answer and enabled Next');
      const secondSendElapsedMs = performance.now() - secondSendStartedAt;
      if (secondSendElapsedMs >= 3000) throw new Error('Second Send-to-Next exceeded 3000ms.');
      secondSendButton.click();
      await waitFor(
        () => document.querySelector('#question-title')?.textContent?.trim() === 'How did you handle conflicting feedback?',
        'third base question after second answer',
      );
      const question = document.querySelector('#question-title')?.textContent?.trim();
      document.querySelector('button.toolbar-button--danger').click();
      await waitFor(() => document.querySelector('#desktop-review-title'), 'Coach review');
      return {
        speechStatusText,
        maiVoiceAvailable,
        answerSaved,
        firstQuestion,
        secondBaseQuestion: 'Tell me about a difficult trade-off.',
        firstSendElapsedMs,
        secondSendElapsedMs,
        question,
        coachReview: document.querySelector('#desktop-review-title')?.textContent?.trim(),
      };
    }
    document.querySelector('.answer-composer .primary-button').click();
    await waitFor(() => document.querySelector('#question-title')?.textContent?.trim() === 'What did you decide, and why?', 'Interviewer probe');
    const question = document.querySelector('#question-title')?.textContent?.trim();
    document.querySelector('button.toolbar-button--danger').click();
    await waitFor(() => document.querySelector('#desktop-review-title'), 'Coach review');
    return {
      speechStatusText,
      maiVoiceAvailable,
      answerSaved,
      question,
      coachReview: document.querySelector('#desktop-review-title')?.textContent?.trim(),
    };
  })()`, true);
  assert.equal(rendererFlow.speechStatusText, 'Fixture voice');
  assert.equal(rendererFlow.maiVoiceAvailable, true);
  assert.equal(rendererFlow.answerSaved, true);
  if (slowProbeSmokeMode) {
    assert.equal(rendererFlow.firstQuestion, 'Tell me about a project you led.');
    assert.equal(rendererFlow.secondBaseQuestion, 'Tell me about a difficult trade-off.');
    assert.equal(rendererFlow.question, 'How did you handle conflicting feedback?');
    assert.ok(rendererFlow.firstSendElapsedMs < 3000);
    assert.ok(rendererFlow.secondSendElapsedMs < 3000);
    console.log(
      `Slow-probe Send-to-Next: ${rendererFlow.firstSendElapsedMs.toFixed(1)} ms first, ` +
      `${rendererFlow.secondSendElapsedMs.toFixed(1)} ms second.`,
    );
    await fs.mkdir(path.join(process.cwd(), 'release'), { recursive: true });
    await fs.writeFile(
      path.join(process.cwd(), 'release', 'send-to-next-smoke.json'),
      `${JSON.stringify({
        target_ms: 3000,
        presentation_deadline_ms: PRESENTATION_PROBE_DEADLINE_MS,
        first_send_to_next_ms: Math.round(rendererFlow.firstSendElapsedMs * 10) / 10,
        second_send_to_next_ms: Math.round(rendererFlow.secondSendElapsedMs * 10) / 10,
        next_base_question: rendererFlow.secondBaseQuestion,
        final_base_question: rendererFlow.question,
      }, null, 2)}\n`,
      'utf8',
    );
  } else {
    assert.equal(rendererFlow.question, 'What did you decide, and why?');
  }
  assert.equal(rendererFlow.coachReview, 'Coach review');
}

async function initializeAgentRuntime() {
  const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
  const assetRoots = resolveAgentAssetRoots({
    packaged: app.isPackaged,
    moduleDirectory,
    resourcesPath: process.resourcesPath,
    userDataPath: app.getPath('userData'),
  });
  assetStore = new AgentAssetStore(assetRoots.defaultRoot, assetRoots.localRoot);
  await assetStore.initialize();

  initializeConnectionKeys();
  defaultProviderSettings = readProviderSettings(process.env);
  const endpoint = defaultProviderSettings.responsesEndpoint;
  const deployment = defaultProviderSettings.responsesDeployment;
  if (foundrySmokeMode && (!endpoint || !deployment || !process.env.INTERVIEW_COACH_FOUNDRY_API_KEY)) {
    throw new Error('Set the Foundry endpoint, deployment, and API key for the Foundry smoke.');
  }
  const useFoundry = foundrySmokeMode || (!smokeMode && Boolean(endpoint && deployment));
  backend = useFoundry ? 'foundry' : 'fixture';
  const reader = createPublicReader();
  const fixtureAdapters: AgentAdapters = createFixtureAgentAdapters(reader, {
    probeDelayMs: slowProbeSmokeMode ? 5_000 : 0,
  });
  agentRuntime = new AgentRuntime(assetStore, (request) => {
    const settings = request.providerSettings;
    if (!smokeMode && settings.responsesEndpoint && settings.responsesDeployment) {
      const captured = activeConnectionSecrets.get(request.interviewId)?.foundry;
      return {
        adapters: {
          ...createFoundryAdapters({
            endpoint: captured?.endpoint ?? settings.responsesEndpoint,
            deployment: captured?.deployment ?? settings.responsesDeployment,
            apiKey: captured?.key ?? (foundrySmokeMode ? process.env.INTERVIEW_COACH_FOUNDRY_API_KEY ?? '' : ''),
          }),
          reader,
        },
        backend: 'foundry',
      };
    }
    return { adapters: fixtureAdapters, backend: 'fixture' };
  }, backend);
  foundryLocalSpeech = new FoundryLocalSpeech({
    appDataPath: app.getPath('userData'),
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    forceFixture: smokeMode,
    samplePcmPath: path.join(app.getAppPath(), 'dist', 'audio', 'transcription-test.wav'),
  });
  if (!smokeMode) void foundryLocalSpeech.initialize();
  speechCaptureManager = new SpeechCaptureManager(() => ({
    backend: smokeMode
      ? 'fixture'
      : foundryLocalSpeech.status().ready
        ? 'foundry-local'
        : 'local',
    locale: defaultProviderSettings.speechLocale || 'en-US',
  }), {
    streamFactory: smokeMode
      ? fixtureStreamFactory()
      : foundryLocalStreamFactory(foundryLocalSpeech),
  });
}

async function runFoundrySmoke() {
  const interviewId = `foundry-smoke-${randomUUID()}`;
  let closed = false;
  try {
    const prepared = await agentRuntime.prepare({
      interviewId,
      publicContext: { company: 'Example Corporation', role: 'Product manager' },
      approvedDomains: [],
      interviewType: 'Behavioral interview',
      brief: 'Synthetic public smoke input. Practice a product launch example; no candidate data is included.',
      questionCount: 1,
      publicLinks: [],
      privateExcerpts: [],
      providerSettings: defaultProviderSettings,
    });
    if (prepared.backend !== 'foundry' || prepared.questions.length !== 1) {
      throw new Error('Foundry preparation did not complete.');
    }
    const question = prepared.questions[0];
    const submitted = await agentRuntime.submitTurn({
      interviewId,
      turnId: randomUUID(),
      question: { id: question.id, text: question.text },
      rubric: question.anchors,
      committedAnswer: {
        version: randomUUID(),
        text: 'I planned a synthetic launch, aligned three teams, shipped on schedule, and measured a ten percent improvement.',
      },
      evidenceRevision: prepared.evidenceRevision,
      bundleRevision: prepared.bundleRevision,
      rubricVersion: prepared.rubricVersion,
    });
    if (submitted.status !== 'completed') throw new Error('Foundry interviewer did not complete.');
    const review = await agentRuntime.review({
      interviewId,
      bundleRevision: prepared.bundleRevision,
      evidenceRevision: prepared.evidenceRevision,
      rubricVersion: prepared.rubricVersion,
    });
    if (!review) throw new Error('Foundry coach review did not complete.');
    closed = true;
  } catch (error) {
    foundrySmokeDiagnostic = agentRuntime.coachDiagnosticsForMain(interviewId);
    throw error;
  } finally {
    agentRuntime.closeInterview(interviewId);
  }
  if (!closed) throw new Error('Foundry smoke did not complete.');
}

async function createWindow() {
  if (process.platform === 'win32') app.setAppUserModelId('com.interviewcoach.app');
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 760,
    minHeight: 640,
    show: !smokeMode,
    backgroundColor: '#101817',
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  const contents = mainWindow.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, targetUrl) => {
    event.preventDefault();
    if (!isTrustedContents(contents)) return;
    const externalUrl = validateExternalUrl(targetUrl);
    if (externalUrl) void shell.openExternal(externalUrl).catch(() => {});
  });
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('render-process-gone', (_event, details) => {
    if (smokeMode) finishSmoke(new Error(`Renderer exited: ${details.reason}`));
  });
  contents.on('did-fail-load', (_event, errorCode, errorDescription, _validatedUrl, isMainFrame) => {
    if (!isMainFrame) return;
    const error = new Error(`Renderer failed to load (${errorCode}): ${errorDescription}`);
    if (smokeMode) finishSmoke(error);
    else console.error(error.message);
  });

  if (smokeMode) {
    smokeTimeout = setTimeout(() => finishSmoke(new Error('Timed out waiting for the Electron smoke check.')), 20_000);
  }
  try {
    await mainWindow.loadURL(APP_URL);
    if (smokeMode) await runSmoke(mainWindow);
    finishSmoke();
  } catch (error) {
    if (smokeMode) finishSmoke(error);
    else console.error('Could not load Interview Coach:', error);
  }
}

app.whenReady().then(async () => {
  if (secretStoreSmokeMode) {
    try {
      await runSecretStoreSmoke();
      finishSmoke();
    } catch {
      finishSmoke(new Error('Windows Credential Manager smoke failed.'));
    }
    return;
  }
  if (speechSmokeMode) {
    try {
      const settings = readProviderSettings(process.env);
      const apiKey = process.env.INTERVIEW_COACH_SPEECH_API_KEY;
      if (!settings.speechEndpoint || !apiKey) {
        throw new Error('Speech endpoint and API key are required.');
      }
      const result = await testSpeechConnection({
        endpoint: settings.speechEndpoint,
        region: settings.speechRegion,
        locale: settings.speechLocale,
        voice: settings.speechVoice,
      }, apiKey);
      if (!result.ok) throw new Error(result.message);
      finishSmoke();
    } catch {
      finishSmoke(new Error('Speech smoke failed.'));
    }
    return;
  }
  if (foundryLocalSmokeMode) {
    smokeTimeout = setTimeout(
      () => finishSmoke(new Error('Timed out waiting for Foundry Local model download and PCM inference.')),
      2 * 60 * 60_000,
    );
    try {
      const report = await runFoundryLocalSpike({
        appDataPath: app.getPath('userData'),
        packaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        samplePcmPath: path.join(app.getAppPath(), 'dist', 'audio', 'transcription-test.wav'),
        onProgress: (progress) => {
          if (progress === 0 || progress === 100 || Math.floor(progress) % 10 === 0) {
            console.log(JSON.stringify({ stage: 'download', progress }));
          }
        },
      });
      await fs.mkdir(path.join(process.cwd(), 'release'), { recursive: true });
      await fs.writeFile(
        path.join(process.cwd(), 'release', 'foundry-local-smoke-report.json'),
        `${JSON.stringify(report, null, 2)}\n`,
        'utf8',
      );
      if (!report.inference.expectedWordsMatched) {
        throw new Error(`The transcription sample returned no expected words: "${report.inference.text.trim()}"`);
      }
      finishSmoke();
    } catch (error) {
      finishSmoke(error);
    }
    return;
  }
  if (foundrySmokeMode) {
    smokeTimeout = setTimeout(
      () => finishSmoke(new Error('Timed out waiting for the Foundry smoke.')),
      180_000,
    );
  }
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const audioOnly = permission === 'media'
      && 'mediaTypes' in details
      && details.mediaTypes?.includes('audio') === true;
    callback(audioOnly && isTrustedContents(contents));
  });
  await initializeAgentRuntime();
  protocol.handle('app', serveRenderer);
  registerIpcHandlers();
  if (foundrySmokeMode) {
    try {
      await runFoundrySmoke();
      finishSmoke();
    } catch (error) {
      finishSmoke(error);
    }
    return;
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
  await createWindow();
}).catch((error: unknown) => {
  if (smokeMode || foundrySmokeMode || foundryLocalSmokeMode || secretStoreSmokeMode || speechSmokeMode) finishSmoke(error);
  else {
    console.error('Could not start Interview Coach:', error);
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (speechCaptureManager) void speechCaptureManager.cancelActive().finally(() => app.quit());
  else app.quit();
});

app.on('will-quit', () => {
  void foundryLocalSpeech?.close();
});
