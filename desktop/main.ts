import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateExternalUrl } from '../src/external-url';
import {
  DESKTOP_APP_NAME,
  isDesktopSmokeRun,
  resolveDesktopLogsDirectory,
  resolveSmokeUserDataPath,
} from './app-identity';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  protocol,
  shell,
  session,
  utilityProcess,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MessagePortMain,
  type WebContents,
} from 'electron';
import {
  assertClipboardText,
  assertAgentStatusReply,
  assertAgentStatusRequest,
  assertCancelPrefetchReply,
  assertCancelPrefetchRequest,
  assertCloseReply,
  assertCloseRequest,
  assertClearSetupReply,
  assertClearSetupRequest,
  assertConnectionKeyRequest,
  assertConnectionKeyResult,
  assertConnectionKeySaveRequest,
  assertConnectionKeyStatusReply,
  assertConnectionTestReply,
  assertConnectionTestRequest,
  assertCoverageReply,
  assertCoachFeedbackReply,
  assertCoachAskReply,
  assertCoachAskRequest,
  assertDiagnosticLogOpenReply,
  assertDiagnosticLogStatusReply,
  assertFoundryLocalModelStatusReply,
  assertFoundryLocalTestReply,
  assertPacketExtractReply,
  assertPacketExtractRequest,
  assertProviderSettings,
  interviewInference,
  assertWindowRequest,
  assertWindowStateReply,
  assertPrepareReply,
  assertPrepareRequest,
  assertPrefetchReply,
  assertPrefetchRequest,
  assertReviewReply,
  assertReviewRequest,
  assertResearchBrowserBoundsRequest,
  assertResearchBrowserCloseRequest,
  assertResearchBrowserReply,
  assertSkipQuestionRequest,
  assertSpeechStatusReply,
  assertSpeechStatusRequest,
  assertSpeechCaptureOpenRequest,
  assertSpeechCaptureStatusReply,
  assertSpeechConnectionTestRequest,
  assertSpeechSynthesizeReply,
  assertSpeechSynthesizeRequest,
  assertSubmitTurnRequest,
  SUBMIT_TURN_FAILED_MESSAGE,
  type ProbeReply,
  type ProviderSettings,
  type SpeechSettings,
} from './contracts';
import { createCustomDecisionConnection, createDecisionCoverageCache, createDecisionCoverageClient, type DecisionConnection } from './decision-coverage';
import { openDiagnosticLogsFolder } from './diagnostic-folder';
import {
  captureInterviewSecrets,
  ConnectionKeyError,
  ConnectionKeyManager,
  connectionSecretTarget,
  storedCustomHeaders,
  requireConnectionKey,
  type ActiveConnectionSecrets,
} from './connection-keys';
import { AgentAssetStore, OPERATION_DEADLINES, resolveAgentAssetRoots } from './agent-assets';
import {
  AgentRuntime,
  PRESENTATION_PROBE_DEADLINE_MS,
  type CoachOperationDiagnostic,
  type PrepareRequest,
} from './agent-runtime';
import { createFixtureAgentAdapters } from './fixture-responses';
import { createFoundryAdapters } from './foundry';
import { isLoopbackFoundryEndpoint } from './contracts';
import { CopilotSdkRuntime, type LocalFoundryAdapterOptions } from './copilot-sdk';
import { EmbeddedResearchBrowser } from './browser-page-reader';
import {
  createDiagnosticLog,
  createSetupFailureLog,
  diagnosticErrorSummary,
  setupHttpSummary,
  setupResponseSummary,
  type AppDiagnosticEntry,
} from './foundry-setup-log';
import { extractPacketText } from './packet-extractor';
import {
  extractSetupUrls,
  assertSetupReply,
  assertSetupRequest,
  assertSetupResult,
  sanitizeSetupUrlDisplay,
  type SetupResearchUpdate,
} from './setup-chat';
import { createActivityRecorder, runDeciderActivity, type ActivityTarget } from './activity';
import { replyWithValidActivities, submitTurnFailureReason, validSubmitTurnReply } from './ipc-replies';
import { createSpeechAdapter, speechErrorMessage } from './speech';
import { SpeechCaptureManager, fixtureStreamFactory, foundryLocalStreamFactory } from './speech-recognition';
import {
  FoundryLocalChatProvider,
  FoundryLocalSpeech,
  readPcm16Wav,
  runFoundryLocalSpike,
} from './foundry-local';
import {
  connectionErrorMessage,
  customConnectionFailure,
  connectionFailureReply,
  prepareFailureMessage,
  setupFailureMessage,
  readProviderSettings,
  testDecisionConnection,
  testResponsesConnection,
  testSpeechConnection,
} from './provider-connections';
import { WindowsCredentialSecretStore, type SecretStore } from './secret-store';
import { AgentAdapterError, type AgentAdapters, type SourceExcerpt } from '@agent-core';
import {
  FoundryLocalSpeechClient,
  type FoundryLocalWorkerProcess,
} from './foundry-local-client';
import {
  InitialNavigationRecovery,
  type NavigationFailure,
} from './window-recovery';

const APP_URL = 'app://interview/';
const APP_HOST = 'interview';
app.setName(DESKTOP_APP_NAME);
let setupFailureLog: ReturnType<typeof createSetupFailureLog>;
const transcriptionSamplePath = () => app.isPackaged
  ? path.join(app.getAppPath(), 'dist', 'audio', 'transcription-test.wav')
  : path.resolve('dist', 'audio', 'transcription-test.wav');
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
const verificationScreenshotsMode = process.argv.includes('--verification-screenshots');
const smokeMode = process.argv.includes('--smoke') || verificationScreenshotsMode;
const setupChatSmokeMode = smokeMode && process.argv.includes('--setup-chat-smoke');
let setupChatSmokeRequests = 0;
const callScreenScreenshotMode = process.argv.includes('--call-screen-screenshot');
const setupCueScreenshotMode = process.argv.includes('--setup-key-cue-screenshot');
const foundrySmokeMode = process.argv.includes('--foundry-smoke');
const foundryLocalSmokeMode = process.argv.includes('--foundry-local-smoke');
const foundryCaptureSmokeMode = process.argv.includes('--foundry-capture-smoke');
const secretStoreSmokeMode = process.argv.includes('--secret-store-smoke');
const speechSmokeMode = process.argv.includes('--speech-smoke');
const desktopSmokeRun = isDesktopSmokeRun(process.argv.slice(1)) || verificationScreenshotsMode;
const smokeUserDataPath = verificationScreenshotsMode
  ? path.resolve('release', `verification-user-data-${randomUUID()}`)
  : resolveSmokeUserDataPath(process.argv.slice(1));
if (smokeUserDataPath) app.setPath('userData', smokeUserDataPath);
const logsDirectory = resolveDesktopLogsDirectory({
  platform: process.platform,
  packaged: app.isPackaged,
  userDataPath: app.getPath('userData'),
  executablePath: process.execPath,
  localAppDataPath: process.env.LOCALAPPDATA,
  smokeRun: Boolean(smokeUserDataPath),
});
app.setAppLogsPath(logsDirectory);
const diagnosticLog = createDiagnosticLog(logsDirectory);
setupFailureLog = diagnosticLog.write;
const recordDiagnostic = (
  entry: Omit<AppDiagnosticEntry, 'timestamp'>,
) => diagnosticLog.write({ timestamp: new Date().toISOString(), ...entry });
recordDiagnostic({
  component: 'app',
  stage: 'launch',
  outcome: 'started',
  reason: 'process_started',
  details: {
    version: app.getVersion(),
    platform: process.platform,
    packaged: app.isPackaged,
  },
});
process.on('uncaughtExceptionMonitor', (error) => {
  recordDiagnostic({
    component: 'app',
    stage: 'process',
    outcome: 'failed',
    reason: 'uncaught_exception',
    error: diagnosticErrorSummary(error),
  });
});
process.on('unhandledRejection', (error) => {
  recordDiagnostic({
    component: 'app',
    stage: 'process',
    outcome: 'failed',
    reason: 'unhandled_rejection',
    error: diagnosticErrorSummary(error),
  });
});
const slowProbeSmokeMode = smokeMode && process.argv.includes('--slow-probe');
const failSmokeMode = smokeMode && process.argv.includes('--smoke-fail');
const smokeOutputMode = smokeMode || foundrySmokeMode || foundryLocalSmokeMode
  || foundryCaptureSmokeMode || secretStoreSmokeMode || speechSmokeMode;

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
let researchBrowser: EmbeddedResearchBrowser | null = null;
const hasSingleInstanceLock = verificationScreenshotsMode || app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();
if (hasSingleInstanceLock && !desktopSmokeRun) {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}
let assetStore: AgentAssetStore;
let agentRuntime: AgentRuntime;
let copilotSdkRuntime: CopilotSdkRuntime | undefined;
let copilotQuitDone = false;
let speechCaptureManager: SpeechCaptureManager;
let foundryLocalSpeech: FoundryLocalSpeech | FoundryLocalSpeechClient;
let foundryLocalChat: FoundryLocalChatProvider | FoundryLocalSpeechClient;

function localDecisionConnection(model: string): DecisionConnection {
  return { endpoint: '', model, apiKey: '',
    decide: (request, signal) => foundryLocalChat.decide(model, request, signal) };
}

function decisionConnection(settings: ActiveConnectionSecrets['decision'] | undefined): DecisionConnection | undefined {
  if (!settings?.coverageEnabled || !settings.deployment) return undefined;
  const model = settings.deployment;
  if (settings.local) return localDecisionConnection(model);
  if (settings.service === 'custom-decision') {
    return createCustomDecisionConnection({ endpoint: settings.endpoint, model, apiKey: settings.key ?? '',
      wireApi: settings.wireApi, headers: settings.headers });
  }
  if (settings.key && settings.endpoint) return { endpoint: settings.endpoint, model, apiKey: settings.key };
}

function directChatAdapters(
  options: LocalFoundryAdapterOptions & Parameters<typeof createFoundryAdapters>[0],
) {
  if (options.provider === 'custom') return createFoundryAdapters(options);
  if (copilotSdkRuntime && foundryLocalChat.toolCallingSupport(options.deployment, options.endpoint) === true) {
    return copilotSdkRuntime.createLocalFoundryAdapters({
      ...options,
      onToolCallingUnavailable: () => {
        foundryLocalChat.markToolCallingUnsupported(options.deployment);
      },
    });
  }
  return createFoundryAdapters(options);
}
function setupRoute(request: { endpoint: string; provider?: 'custom' }) {
  if (request.provider === 'custom') return 'custom_chat';
  return isLoopbackFoundryEndpoint(request.endpoint) ? 'local_chat' : 'azure';
}
let agentRuntimeReady: Promise<void> = Promise.resolve();
let secretStore: SecretStore;
let connectionKeys: ConnectionKeyManager;
let defaultProviderSettings: ProviderSettings;
let backend: 'fixture' | 'foundry';
let smokeTimeout: ReturnType<typeof setTimeout> | undefined;
let smokeFinished = false;
let foundrySmokeDiagnostic: readonly CoachOperationDiagnostic[] = [];
const smokeSpeechRequests: {
  voice: string;
  text: string;
  interviewId: boolean;
  role: 'interviewer' | 'coach' | undefined;
}[] = [];
const activeConnectionSecrets = new Map<string, ActiveConnectionSecrets>();
const decisionCoverageCache = createDecisionCoverageCache();
const turnActivityRecorders = new Map<string, ReturnType<typeof createActivityRecorder>>();
// Live Setup research per conversation: status, source URLs, and pages the user explored.
const setupResearchState = new Map<string, {
  status: SetupResearchUpdate['status'];
  run?: symbol;
  read: Set<string>;
  unreadable: Set<string>;
  explored: Map<string, { title: string; text: string; truncated: boolean }>;
}>();
const smokePrefetches: {
  afterQuestionId: string;
  sequence: number;
  status: string;
}[] = [];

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
    if (settings.speechVoice !== snapshot.settings.speechVoice
      && settings.speechVoice !== snapshot.coachVoice) {
      throw new Error('The requested voice is not pinned to this interview.');
    }
    return {
      settings: { ...snapshot.settings, speechVoice: settings.speechVoice },
      apiKey: snapshot.key ?? undefined,
    };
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
  if ((!smokeMode && !foundrySmokeMode && !foundryLocalSmokeMode && !foundryCaptureSmokeMode
    && !secretStoreSmokeMode && !speechSmokeMode) || smokeFinished) return;
  smokeFinished = true;
  decisionCoverageCache.clearAll();
  if (smokeTimeout) clearTimeout(smokeTimeout);
  const cleanup = Promise.allSettled([
    verificationScreenshotsMode ? undefined : copilotSdkRuntime?.close(),
    Promise.resolve(foundryLocalSpeech?.close()),
    Promise.resolve(foundryLocalChat?.close()),
  ]);
  if (error) {
    const message = error instanceof Error ? error.message : 'Unknown failure.';
    const output = secretStoreSmokeMode
      ? ['Windows Credential Manager smoke failed.']
      : speechSmokeMode
        ? ['Speech smoke failed.']
      : foundrySmokeMode
      ? [JSON.stringify(foundrySmokeDiagnostic), `Electron smoke failed: ${message}`]
      : [foundryLocalSmokeMode || foundryCaptureSmokeMode
        ? `Foundry Local native smoke failed: ${message}`
        : `Electron smoke failed: ${message}`];
    if (smokeMode) output.push(`Speech requests: ${JSON.stringify(smokeSpeechRequests)}`);
    void cleanup.finally(() => writeSmokeResult(process.stderr, output.join('\n'), 1));
    return;
  }
  const message = foundrySmokeMode
    ? 'Foundry smoke passed.'
    : secretStoreSmokeMode
      ? 'Windows Credential Manager smoke passed.'
      : speechSmokeMode
        ? 'Speech smoke passed.'
        : foundryLocalSmokeMode || foundryCaptureSmokeMode
          ? 'Foundry Local native smoke passed.'
          : 'Electron smoke passed.';
  void cleanup.finally(() => writeSmokeResult(process.stdout, message, 0));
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
  if (mainWindow === null || mainWindow.isDestroyed() || event.sender.isDestroyed()) return false;
  const frame = event.senderFrame;
  return event.sender === mainWindow.webContents
    && frame !== null
    && frame === mainWindow.webContents.mainFrame
    && frame.url === APP_URL
    && event.sender.getURL() === APP_URL;
}

function requireTrustedFrame(event: IpcMainInvokeEvent) {
  if (!isTrustedFrame(event)) throw new Error('Untrusted desktop request.');
}

function createActivities(target: ActivityTarget) {
  return createActivityRecorder(target, (step) => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
    mainWindow.webContents.send('agent.activity', step);
  });
}

function setupResearchFor(conversationId: string) {
  let state = setupResearchState.get(conversationId);
  if (!state) {
    state = { status: 'completed', read: new Set(), unreadable: new Set(), explored: new Map() };
    setupResearchState.set(conversationId, state);
  }
  return state;
}

function sendSetupResearch(conversationId: string) {
  const state = setupResearchState.get(conversationId);
  if (!state || !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  const labels = (urls: Set<string>) => [...new Set([...urls]
    .map((url) => sanitizeSetupUrlDisplay(url))
    .filter((label) => !/[?#@]/.test(label)))].slice(-10);
  const update: SetupResearchUpdate = {
    conversationId,
    status: state.status,
    readUrls: labels(state.read),
    unreadableUrls: labels(state.unreadable),
  };
  mainWindow.webContents.send('setup.research', update);
}

function exploredSourcesFor(conversationId: string | undefined): SourceExcerpt[] {
  const explored = conversationId ? setupResearchState.get(conversationId)?.explored : undefined;
  return [...explored ?? []].map(([url, page], index) => {
    const text = page.text.slice(0, 12_000);
    return {
      id: `explored-${index + 1}`,
      kind: 'employer_public',
      title: page.title || new URL(url).hostname,
      locator: url,
      url,
      text,
      contentHash: createHash('sha256').update(text).digest('hex'),
      partial: page.truncated || text.length < page.text.length,
    };
  });
}

function activitiesForTurn(interviewId: string, turnId: string) {
  const key = `${interviewId}:${turnId}`;
  let activities = turnActivityRecorders.get(key);
  if (!activities) {
    activities = createActivities({ kind: 'turn', interviewId, turnId });
    turnActivityRecorders.set(key, activities);
    if (turnActivityRecorders.size > 100) {
      const oldest = turnActivityRecorders.keys().next().value;
      if (oldest) turnActivityRecorders.delete(oldest);
    }
  }
  return activities;
}

function windowStateReply() {
  return {
    maximized: Boolean(mainWindow?.isMaximized()),
    minimized: Boolean(mainWindow?.isMinimized()),
  };
}

function registerIpcHandlers() {
  ipcMain.handle('clipboard.writeText', (event, text: unknown) => {
    requireTrustedFrame(event);
    assertClipboardText(text);
    clipboard.writeText(text);
    return true;
  });
  ipcMain.on('diagnostics.rendererFailure', (event, report: unknown) => {
    if (!isTrustedFrame(event)
      || typeof report !== 'object'
      || report === null
      || !('reason' in report)
      || (report.reason !== 'window_error' && report.reason !== 'unhandled_rejection')) return;
    recordDiagnostic({
      component: 'renderer',
      stage: 'uncaught',
      outcome: 'failed',
      reason: report.reason,
    });
  });
  ipcMain.handle('diagnostics.status', (event, request: unknown) => {
    requireTrustedFrame(event);
    assertWindowRequest(request);
    const reply = diagnosticLog.status();
    assertDiagnosticLogStatusReply(reply);
    return reply;
  });
  ipcMain.handle('diagnostics.openLogsFolder', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertWindowRequest(request);
    const { reply, reason } = await openDiagnosticLogsFolder(
      logsDirectory,
      (directory) => shell.openPath(directory),
    );
    if (reason) {
      recordDiagnostic({
        component: 'logs',
        stage: 'open_folder',
        outcome: 'failed',
        reason,
      });
    }
    assertDiagnosticLogOpenReply(reply);
    return reply;
  });
  ipcMain.handle('window.minimize', (event, request: unknown) => {
    requireTrustedFrame(event);
    assertWindowRequest(request);
    mainWindow?.minimize();
    const reply = windowStateReply();
    assertWindowStateReply(reply);
    return reply;
  });
  ipcMain.handle('window.toggleMaximize', (event, request: unknown) => {
    requireTrustedFrame(event);
    assertWindowRequest(request);
    if (mainWindow?.isMaximized()) mainWindow.unmaximize();
    else mainWindow?.maximize();
    const reply = windowStateReply();
    assertWindowStateReply(reply);
    return reply;
  });
  ipcMain.handle('window.close', (event, request: unknown) => {
    requireTrustedFrame(event);
    assertWindowRequest(request);
    const reply = windowStateReply();
    assertWindowStateReply(reply);
    setImmediate(() => mainWindow?.close());
    return reply;
  });
  ipcMain.handle('window.state', (event, request: unknown) => {
    requireTrustedFrame(event);
    assertWindowRequest(request);
    const reply = windowStateReply();
    assertWindowStateReply(reply);
    return reply;
  });
  ipcMain.handle('researchBrowser.setupActive', (event, active: unknown) => {
    requireTrustedFrame(event);
    if (typeof active !== 'boolean') throw new TypeError('Invalid Setup state.');
    if (active) researchBrowser?.beginSetup();
    else researchBrowser?.endSetup();
  });
  ipcMain.handle('researchBrowser.bounds', (event, request: unknown) => {
    requireTrustedFrame(event);
    assertResearchBrowserBoundsRequest(request);
    if (!researchBrowser?.setBounds(request.readId, request)) {
      throw new Error('Research browser read is no longer active.');
    }
    const reply = { active: true as const };
    assertResearchBrowserReply(reply);
    return reply;
  });
  ipcMain.handle('researchBrowser.close', (event, request: unknown) => {
    requireTrustedFrame(event);
    assertResearchBrowserCloseRequest(request);
    researchBrowser?.close(request.readId);
    const reply = { closed: true as const };
    assertResearchBrowserReply(reply);
    return reply;
  });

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
    await agentRuntimeReady;
    const reply = await agentRuntime.status();
    assertAgentStatusReply(reply);
    return reply;
  });

  ipcMain.handle('agent.restoreDefaults', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertAgentStatusRequest(request);
    await agentRuntimeReady;
    try {
      const reply = await agentRuntime.restoreDefaults();
      assertAgentStatusReply(reply);
      return reply;
    } catch {
      throw new Error('Agent defaults could not be restored.');
    }
  });

  ipcMain.handle('interview.extractPacket', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertPacketExtractRequest(request);
    const reply = await extractPacketText(request);
    assertPacketExtractReply(reply);
    return reply;
  });

  ipcMain.handle('interview:clear-setup', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertClearSetupRequest(request);
    if (researchBrowser && !researchBrowser.setupSignal.aborted) {
      researchBrowser.endSetup();
      researchBrowser.beginSetup();
    }
    await agentRuntimeReady;
    agentRuntime.clearSetupResearch(request.conversationId);
    setupResearchState.delete(request.conversationId);
    await copilotSdkRuntime?.clearSetupConversation(request.conversationId);
    const reply = { cleared: true as const };
    assertClearSetupReply(reply);
    return reply;
  });

  ipcMain.handle('interview.setup', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertSetupRequest(request);
    const setupSignal = researchBrowser?.setupSignal;
    await agentRuntimeReady;
    const route = smokeMode ? 'fixture' : setupRoute(request);
    let activities: ReturnType<typeof createActivityRecorder> | undefined;
    recordDiagnostic({
      component: 'setup',
      stage: 'request',
      outcome: 'started',
      reason: 'setup_requested',
      details: { route, userTurnCount: request.messages.filter((message) => message.role === 'user').length },
    });
    try {
      const foundryConnection = smokeMode
        ? null
        : await connectionKeys.resolve(request.provider === 'custom' ? 'custom-inference' : 'foundry', request.endpoint);
      const apiKey = smokeMode ? 'fixture-key'
        : request.provider === 'custom' || isLoopbackFoundryEndpoint(request.endpoint)
          ? foundryConnection?.key ?? ''
          : requireConnectionKey(foundryConnection!);
      if (setupSignal?.aborted) throw new Error('Setup closed.');
      const userTurnCount = request.messages.filter((message) => message.role === 'user').length;
      activities = createActivities({
        kind: 'setup',
        requestId: request.requestId,
        turnIndex: userTurnCount - 1,
      });

      const smokeTurnNumber = setupChatSmokeMode ? ++setupChatSmokeRequests : 0;
      const smokeFetch: typeof globalThis.fetch | undefined = smokeMode ? async (_input, init) => {
        const body = JSON.parse(String(init?.body));
        assert.equal(body.store, false);
        assert.equal(body.max_output_tokens, 8192);
        assert.equal(init?.redirect, 'error');
        assert.ok(
          Array.isArray(body.tools)
          && body.tools.some((tool: { name?: string }) => tool.name === 'submit_setup_reply'),
        );
        if (smokeTurnNumber === 1) {
          return new Response(
            JSON.stringify({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        const fixtureReply = userTurnCount === 1
          ? { kind: 'question' as const, message: 'What kind of interview would you like to practice?', choices: ['Behavioral', 'Technical'], optional: true, role: '', interviewType: '' }
          : setupChatSmokeMode && request.messages.some((message) => message.text.includes('Change the role to engineer'))
            ? { kind: 'plan' as const, message: 'Practice a technical interview for an engineer role.', choices: [], optional: false, role: 'Engineer', interviewType: 'Technical interview' }
          : setupChatSmokeMode && request.messages.some((message) => message.text === 'Technical')
            ? { kind: 'plan' as const, message: 'Practice a technical interview for a product manager role.', choices: [], optional: false, role: 'Product manager', interviewType: 'Technical interview' }
          : { kind: 'plan' as const, message: 'Practice a behavioral interview for a product manager role.', choices: [], optional: false, role: 'Product manager', interviewType: 'Behavioral interview' };
        return new Response(JSON.stringify({
          id: `resp_${randomUUID()}`,
          status: 'completed',
          model: 'fixture',
          output: [{
            id: `fc_${randomUUID()}`,
            type: 'function_call',
            status: 'completed',
            call_id: `call_submit_${randomUUID()}`,
            name: 'submit_setup_reply',
            arguments: JSON.stringify(fixtureReply),
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      } : undefined;
      const directChat = route === 'custom_chat' || route === 'local_chat';
      const setupResult = directChat
        ? {
            reply: await directChatAdapters({
              provider: request.provider,
              wireApi: request.wireApi,
              headers: request.provider === 'custom' ? storedCustomHeaders((await connectionKeys.resolve('custom-inference-headers', request.endpoint)).key) : undefined,
              endpoint: request.endpoint,
              deployment: request.deployment,
              apiKey,
              setupFailureLog,
            }).setup(request.messages, {
              reviewPlan: request.reviewPlan,
              packetExcerpts: request.excerpts,
            }),
            sources: undefined,
          }
        : copilotSdkRuntime
          ? await copilotSdkRuntime.runSetupTurn({
              foundrySearch: request.foundrySearch,
              conversationId: request.conversationId,
              company: request.company,
              messages: request.messages,
              excerpts: request.excerpts,
              endpoint: smokeMode ? 'https://fixture.services.ai.azure.com' : request.endpoint,
              deployment: smokeMode ? 'fixture' : request.deployment,
              apiKey,
              activities,
              fetch: smokeFetch,
            })
          : null;
      if (!setupResult) throw new Error('Copilot runtime is not initialized.');
      const { reply, sources } = setupResult;
      assertSetupReply(reply);
      const company = reply.company?.trim() || request.company?.trim() || 'Not specified';
      if (!smokeMode && !request.reviewPlan && !setupSignal?.aborted
        && request.conversationId && reply.kind === 'plan' && reply.role.trim()) {
        const conversationId = request.conversationId;
        const userText = request.messages
          .filter(({ role }) => role === 'user')
          .map(({ text }) => text)
          .join('\n');
        const privateExcerpts = (request.excerpts ?? []).map((excerpt) => ({
          id: excerpt.id,
          label: excerpt.name,
          locator: excerpt.name,
          text: excerpt.text,
          ...(excerpt.contentHash ? { contentHash: excerpt.contentHash } : {}),
          ...(excerpt.extractionStatus ? { extractionStatus: excerpt.extractionStatus } : {}),
          ...(excerpt.extractionReason ? { extractionReason: excerpt.extractionReason } : {}),
        }));
        const researchRequest: PrepareRequest = {
          interviewId: conversationId,
          setupConversationId: conversationId,
          publicContext: {
            company,
            role: reply.role,
          },
          interviewType: reply.interviewType,
          brief: userText,
          questionCount: 1,
          publicLinks: extractSetupUrls(request.messages).map((url) => ({ url })),
          privateExcerpts,
          exploredSources: exploredSourcesFor(conversationId),
          providerSettings: {
            ...defaultProviderSettings,
            responsesEndpoint: request.endpoint,
            responsesDeployment: request.deployment,
            ...(request.provider === 'custom' ? { modelProvider: 'custom', customEndpoint: request.endpoint, customDeployment: request.deployment, customWireApi: request.wireApi } : {}),
            localWebSearch: route === 'local_chat' ? request.localWebSearch : undefined,
            foundrySearch: route === 'azure' ? request.foundrySearch : undefined,
          },
        };
        const prefetchActivities = createActivities({
          kind: 'prefetch', interviewId: conversationId, sequence: userTurnCount,
        });
        const research = setupResearchFor(conversationId);
        const run = Symbol();
        const researchAdapters: AgentAdapters = directChat
          ? directChatAdapters({
              provider: request.provider,
              wireApi: request.wireApi,
              headers: request.provider === 'custom' ? storedCustomHeaders((await connectionKeys.resolve('custom-inference-headers', request.endpoint)).key) : undefined,
              endpoint: request.endpoint,
              deployment: request.deployment,
              apiKey,
              setupFailureLog,
              activities: prefetchActivities,
              privateExcerpts,
              localWebSearch: route === 'local_chat' && request.localWebSearch,
              conversationId,
              exploredSources: researchRequest.exploredSources,
              onSource: (url, read) => {
                if (research.status !== 'running') return;
                if (read) {
                  research.read.add(url);
                  research.unreadable.delete(url);
                } else if (!research.read.has(url)) {
                  research.unreadable.add(url);
                }
                sendSetupResearch(conversationId);
              },
              searchContext: {
                company: researchRequest.publicContext.company,
                role: researchRequest.publicContext.role,
                interviewType: researchRequest.interviewType,
              },
            })
          : copilotSdkRuntime!.createAgentAdapters({
              foundrySearch: request.foundrySearch,
              endpoint: request.endpoint,
              deployment: request.deployment,
              apiKey,
              activities: prefetchActivities,
              privateExcerpts,
              conversationId,
              exploredSources: researchRequest.exploredSources,
              onSource: (url, read) => {
                if (research.status !== 'running') return;
                if (read) {
                  research.read.add(url);
                  research.unreadable.delete(url);
                } else if (!research.read.has(url)) {
                  research.unreadable.add(url);
                }
                sendSetupResearch(conversationId);
              },
              searchContext: {
                company: researchRequest.publicContext.company,
                role: researchRequest.publicContext.role,
                interviewType: researchRequest.interviewType,
              },
            });
        const settle = (status: SetupResearchUpdate['status']) => {
          if (research.run !== run) return;
          research.status = status;
          sendSetupResearch(conversationId);
        };
        research.run = run;
        research.status = 'running';
        sendSetupResearch(conversationId);
        recordDiagnostic({
          component: 'research',
          stage: 'prewarm',
          outcome: 'started',
          reason: 'research_started',
        });
        void agentRuntime.prewarmSetupResearch(researchRequest, researchAdapters, prefetchActivities, setupSignal)
          .then(() => {
            settle('completed');
            recordDiagnostic({
              component: 'research',
              stage: 'prewarm',
              outcome: 'completed',
              reason: 'research_completed',
            });
          }, (error) => {
            settle('failed');
            recordDiagnostic({
              component: 'research',
              stage: 'prewarm',
              outcome: 'failed',
              reason: 'research_failed',
              error: diagnosticErrorSummary(error),
            });
          });
      }
      const { company: _replyCompany, ...replyFields } = reply;
      const result = {
        ...replyFields,
        ...(company !== 'Not specified' ? { company } : {}),
        activities: activities.snapshot(),
        ...(sources ? { sources } : {}),
      };
      assertSetupResult(result);
      recordDiagnostic({
        component: 'setup',
        stage: 'reply',
        outcome: 'completed',
        reason: reply.kind,
        details: { route },
      });
      return result;
    } catch (error) {
      recordDiagnostic({
        component: 'setup',
        stage: 'request',
        outcome: 'failed',
        reason: 'setup_failed',
        details: { route },
        error: diagnosticErrorSummary(error),
      });
      return {
        kind: 'error',
        message: request.provider === 'custom' ? customConnectionFailure('foundry', error).message
          : setupFailureMessage(error, isLoopbackFoundryEndpoint(request.endpoint)),
        ...(activities ? { activities: activities.snapshot() } : {}),
      };
    }
  });

  ipcMain.handle('interview.prepare', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertPrepareRequest(request);
    const setupSignal = researchBrowser?.setupSignal.aborted ? undefined : researchBrowser?.setupSignal;
    await agentRuntimeReady;
    const activities = createActivities({ kind: 'prepare', interviewId: request.interviewId });
    let captured: ActiveConnectionSecrets;
    recordDiagnostic({
      component: 'setup',
      stage: 'prepare',
      outcome: 'started',
      reason: 'prepare_started',
      details: { sample: Boolean(request.sample), restore: Boolean(request.restore) },
    });
    try {
      const { endpoint, deployment } = interviewInference(request.providerSettings);
      if (!smokeMode
        && !request.sample
        && !request.restore
        && !(endpoint && deployment)) {
        throw new Error('Foundry endpoint, deployment, and key are required for tailored interviews.');
      }
      captured = await captureInterviewSecrets(request.providerSettings, connectionKeys);
      if (setupSignal?.aborted) throw new Error('Setup closed.');
      activeConnectionSecrets.set(request.interviewId, captured);
      const reply = await agentRuntime.prepare({
        ...request,
        exploredSources: exploredSourcesFor(request.setupConversationId),
      }, activities);
      assertPrepareReply(reply, request);
      recordDiagnostic({
        component: 'setup',
        stage: 'prepare',
        outcome: 'completed',
        reason: 'prepare_completed',
        details: { backend: reply.backend },
      });
      if (request.setupConversationId) {
        agentRuntime.clearSetupResearch(request.setupConversationId);
        setupResearchState.delete(request.setupConversationId);
      }
      if (!request.restore && !setupSignal?.aborted) {
        await copilotSdkRuntime?.clearSetupConversations();
      }
      return reply;
    } catch (error) {
      activeConnectionSecrets.delete(request.interviewId);
      recordDiagnostic({
        component: 'setup',
        stage: 'prepare',
        outcome: 'failed',
        reason: 'prepare_failed',
        error: diagnosticErrorSummary(error),
      });
      if (error instanceof ConnectionKeyError) {
        throw new Error(connectionErrorMessage(error.code));
      }
      if (error instanceof AgentAdapterError && error.code === 'invalid_output') {
        setupFailureLog?.({
          timestamp: new Date().toISOString(),
          operation: 'prepare',
          stage: 'schema',
          reason: 'contract_rejected',
          http: setupHttpSummary(),
          response: setupResponseSummary(undefined),
        });
      }
      if (smokeMode && error instanceof Error) {
        throw new Error(`Interview preparation failed: ${error.message}`);
      }
      throw new Error(request.providerSettings.modelProvider === 'custom' ? customConnectionFailure('foundry', error).message : prepareFailureMessage(error));
    }
  });

  ipcMain.handle('interview.skipQuestion', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertSkipQuestionRequest(request);
    await agentRuntimeReady;
    agentRuntime.skipQuestion(request);
    return true;
  });

  ipcMain.handle('interview.submitTurn', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertSubmitTurnRequest(request);
    await agentRuntimeReady;
    recordDiagnostic({
      component: 'runtime',
      stage: 'submit_turn',
      outcome: 'started',
      reason: 'submit_turn_started',
    });
    let reply: ProbeReply;
    try {
      const activities = activitiesForTurn(request.interviewId, request.turnId);
      reply = await agentRuntime.submitTurn(request, activities);
    } catch (error) {
      recordDiagnostic({
        component: 'runtime',
        stage: 'submit_turn',
        outcome: 'failed',
        reason: 'submit_turn_failed',
        error: diagnosticErrorSummary(error),
      });
      console.warn(`Interview submitTurn failed: ${submitTurnFailureReason(error)}.`);
      throw new Error(SUBMIT_TURN_FAILED_MESSAGE);
    }
    recordDiagnostic({
      component: 'runtime',
      stage: 'submit_turn',
      outcome: 'completed',
      reason: reply.status,
    });
    return validSubmitTurnReply(
      reply,
      request,
      agentRuntime.followUpAnchorIds(request),
      () => agentRuntime.discardProbe(request),
    );
  });

  ipcMain.handle('interview.coverage', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertSubmitTurnRequest(request);
    await agentRuntimeReady;
    const activities = activitiesForTurn(request.interviewId, request.turnId);
    const validated = agentRuntime.validateCoverageTurn(request);
    const fallback = agentRuntime.coachCoverage(request);
    const identity = {
      key: {
        interviewId: request.interviewId,
        turnId: request.turnId,
        answerVersion: request.committedAnswer.version,
        questionId: request.question.id,
      },
      bundleRevision: request.bundleRevision,
      evidenceRevision: request.evidenceRevision,
      rubricVersion: request.rubricVersion,
    };
    const connection = activeConnectionSecrets.get(request.interviewId)?.decision;
    if (smokeMode && connection?.coverageEnabled) {
      agentRuntime.validateCoverageTurn(request);
      const reply = {
        ...identity,
        source: 'decision' as const,
        coveredAnchorIds: validated.anchors.slice(0, 1).map(({ id }) => id),
        activities: activities.snapshot(),
      };
      return replyWithValidActivities(reply, (value) => assertCoverageReply(value, request), 'coverage');
    }
    const decision = decisionConnection(connection);
    if (decision) {
      try {
        const result = await runDeciderActivity(activities, () =>
          decisionCoverageCache.classify({
            scopeId: request.interviewId,
            ...decision,
            question: validated.turn.question.text,
            answer: validated.turn.committedAnswer.text,
            anchors: validated.anchors,
          }));
        agentRuntime.validateCoverageTurn(request);
        const reply = {
          ...identity,
          source: 'decision' as const,
          coveredAnchorIds: result.coveredAnchorIds,
          activities: activities.snapshot(),
        };
        return replyWithValidActivities(reply, (value) => assertCoverageReply(value, request), 'coverage');
      } catch {
        // Coach observation is the evidence-backed fallback.
      }
    }
    const coveredAnchorIds = await fallback;
    agentRuntime.validateCoverageTurn(request);
    const reply = {
      ...identity,
      source: coveredAnchorIds ? 'coach' as const : 'unavailable' as const,
      coveredAnchorIds: coveredAnchorIds ?? [],
      activities: activities.snapshot(),
    };
    return replyWithValidActivities(reply, (value) => assertCoverageReply(value, request), 'coverage');
  });

  ipcMain.handle('interview.coachFeedback', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertSubmitTurnRequest(request);
    await agentRuntimeReady;
    recordDiagnostic({
      component: 'runtime',
      stage: 'coach_feedback',
      outcome: 'started',
      reason: 'coach_feedback_started',
    });
    try {
      const reply = await agentRuntime.coachFeedback(request);
      assertCoachFeedbackReply(reply, request);
      recordDiagnostic({
        component: 'runtime',
        stage: 'coach_feedback',
        outcome: 'completed',
        reason: reply.status,
      });
      return reply;
    } catch (error) {
      recordDiagnostic({
        component: 'runtime',
        stage: 'coach_feedback',
        outcome: 'failed',
        reason: 'coach_feedback_failed',
        error: diagnosticErrorSummary(error),
      });
      throw new Error('Coach feedback is unavailable for this answer.');
    }
  });

  ipcMain.handle('interview.askCoach', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertCoachAskRequest(request);
    await agentRuntimeReady;
    const activities = createActivities({
      kind: 'askCoach',
      interviewId: request.interviewId,
      requestId: request.requestId,
    });
    try {
      const reply = await agentRuntime.askCoach(request, activities);
      assertCoachAskReply(reply, request);
      return reply;
    } catch {
      throw new Error('The Coach could not reply. Your message is still here.');
    }
  });

  ipcMain.handle('interview.prefetch', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertPrefetchRequest(request);
    await agentRuntimeReady;
    const activities = createActivities({
      kind: 'prefetch',
      interviewId: request.interviewId,
      sequence: request.sequence,
    });
    const reply = await agentRuntime.prefetch(request, activities);
    if (smokeMode) smokePrefetches.push({
      afterQuestionId: reply.afterQuestionId,
      sequence: reply.sequence,
      status: reply.status,
    });
    assertPrefetchReply(reply, request);
    return reply;
  });

  ipcMain.handle('interview.cancelPrefetch', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertCancelPrefetchRequest(request);
    await agentRuntimeReady;
    const reply = agentRuntime.cancelPrefetch(request);
    assertCancelPrefetchReply(reply, request);
    return reply;
  });

  ipcMain.handle('interview.review', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertReviewRequest(request);
    await agentRuntimeReady;
    const activities = createActivities({ kind: 'review', interviewId: request.interviewId });
    try {
      const reply = await agentRuntime.review(request, activities);
      assertReviewReply(reply, request);
      return reply;
    } catch {
      throw new Error('Coach review is not available. The local review is still here.');
    }
  });

  ipcMain.handle('interview.close', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertCloseRequest(request);
    await agentRuntimeReady;
    agentRuntime.closeInterview(request.interviewId);
    activeConnectionSecrets.delete(request.interviewId);
    decisionCoverageCache.clearScope(request.interviewId);
    for (const key of turnActivityRecorders.keys()) {
      if (key.startsWith(`${request.interviewId}:`)) turnActivityRecorders.delete(key);
    }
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
      if (smokeMode) {
        smokeSpeechRequests.push({
          voice: captured.settings.speechVoice,
          text: request.text,
          interviewId: Boolean(request.interviewId),
          role: request.role,
        });
      }
      const reply = await speechAdapterFor(captured.settings, captured.apiKey)
        .synthesize(request.text, request.role);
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

  ipcMain.handle('foundryLocal.download', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertAgentStatusRequest(request);
    const reply = await foundryLocalSpeech.startDownload();
    assertFoundryLocalModelStatusReply(reply);
    return reply;
  });

  ipcMain.handle('foundryLocal.cancelDownload', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertAgentStatusRequest(request);
    const reply = await foundryLocalSpeech.cancelDownload();
    assertFoundryLocalModelStatusReply(reply);
    return reply;
  });

  ipcMain.handle('foundryLocal.retry', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertAgentStatusRequest(request);
    const reply = await foundryLocalSpeech.retry();
    assertFoundryLocalModelStatusReply(reply);
    return reply;
  });

  const localModelKind = (value: unknown) => {
    if (value === undefined || value === 'chat') return 'chat';
    if (value === 'decision') return 'decision';
    throw new TypeError('Invalid Foundry Local model type.');
  };
  const localModelId = (value: unknown) => {
    if (typeof value !== 'string' || value.length === 0 || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new TypeError('Invalid Foundry Local model.');
    }
    return value;
  };
  ipcMain.handle('foundryLocal.chatModels', async (event, kind: unknown) => {
    requireTrustedFrame(event);
    return foundryLocalChat instanceof FoundryLocalSpeechClient
      ? foundryLocalChat.discover(localModelKind(kind))
      : foundryLocalChat.discover(localModelKind(kind), true);
  });

  ipcMain.handle('foundryLocal.startChatModel', async (event, modelId: unknown, kind: unknown) => {
    requireTrustedFrame(event);
    return foundryLocalChat.start(localModelId(modelId), localModelKind(kind));
  });

  ipcMain.handle('foundryLocal.downloadChatModel', async (event, modelId: unknown, kind: unknown) => {
    requireTrustedFrame(event);
    return foundryLocalChat.download(localModelId(modelId), localModelKind(kind));
  });

  ipcMain.handle('foundryLocal.cancelChatModelDownload', async (event) => {
    requireTrustedFrame(event);
    return foundryLocalChat instanceof FoundryLocalSpeechClient
      ? foundryLocalChat.cancelChatDownload()
      : foundryLocalChat.cancelDownload();
  });

  ipcMain.handle('foundryLocal.retryChatModelDownload', async (event, modelId: unknown, kind: unknown) => {
    requireTrustedFrame(event);
    return foundryLocalChat.retryDownload(localModelId(modelId), localModelKind(kind));
  });

  ipcMain.handle('foundryLocal.testDecisionModel', async (event, modelId: unknown) => {
    requireTrustedFrame(event);
    const model = localModelId(modelId);
    try {
      await createDecisionCoverageClient(localDecisionConnection(model)).classify('I measured a ten percent reduction in wait time.', [{
        id: 'impact', label: 'Impact', coveredWhen: 'The answer gives a measured outcome.',
        partialWhen: 'The answer gives an outcome without a measurement.',
      }]);
      return { ok: true, backend: 'decision', message: 'The local Decision model works.' };
    } catch (error) {
      return connectionFailureReply('decision', error);
    }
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
    const route = setupRoute(request);
    recordDiagnostic({
      component: 'provider',
      stage: 'connection_test',
      outcome: 'started',
      reason: 'foundry_test_started',
      details: { route },
    });
    let reply;
    try {
      const connection = await connectionKeys.resolve(route === 'custom_chat' ? 'custom-inference' : 'foundry', request.endpoint, request.draftKey);
      const apiKey = route !== 'azure'
        ? connection.key ?? ''
        : requireConnectionKey(connection);
      const setup = route === 'azure' ? undefined : directChatAdapters({
        provider: request.provider,
        wireApi: request.wireApi,
        headers: route === 'custom_chat' ? storedCustomHeaders((await connectionKeys.resolve('custom-inference-headers', request.endpoint)).key) : undefined,
        endpoint: request.endpoint, deployment: request.deployment, apiKey,
      }).setup;
      reply = await testResponsesConnection(request, apiKey, undefined, setup);
    } catch (error) {
      reply = request.provider === 'custom' ? customConnectionFailure('foundry', error) : connectionFailureReply('foundry', error);
    }
    assertConnectionTestReply(reply);
    recordDiagnostic({
      component: 'provider',
      stage: 'connection_test',
      outcome: reply.ok ? 'completed' : 'failed',
      reason: reply.ok ? 'foundry_test_completed' : reply.error ?? 'provider_unavailable',
      details: { backend: 'foundry', route },
    });
    return reply;
  });

  ipcMain.handle('connections.testDecision', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertConnectionTestRequest(request);
    recordDiagnostic({
      component: 'provider',
      stage: 'connection_test',
      outcome: 'started',
      reason: 'decision_test_started',
    });
    let reply;
    try {
      const connection = await connectionKeys.resolve(request.provider === 'custom' ? 'custom-decision' : 'decision', request.endpoint, request.draftKey);
      const apiKey = request.provider === 'custom' ? connection.key ?? '' : requireConnectionKey(connection);
      reply = await testDecisionConnection({ ...request, headers: request.provider === 'custom'
        ? storedCustomHeaders((await connectionKeys.resolve('custom-decision-headers', request.endpoint)).key) : undefined }, apiKey);
    } catch (error) {
      reply = request.provider === 'custom' ? customConnectionFailure('decision', error) : connectionFailureReply('decision', error);
    }
    assertConnectionTestReply(reply);
    recordDiagnostic({
      component: 'provider',
      stage: 'connection_test',
      outcome: reply.ok ? 'completed' : 'failed',
      reason: reply.ok ? 'decision_test_completed' : reply.error ?? 'provider_unavailable',
      details: { backend: 'decision' },
    });
    return reply;
  });

  ipcMain.handle('connections.testSpeech', async (event, request: unknown) => {
    requireTrustedFrame(event);
    assertSpeechConnectionTestRequest(request);
    recordDiagnostic({
      component: 'provider',
      stage: 'connection_test',
      outcome: 'started',
      reason: 'speech_test_started',
    });
    let reply;
    try {
      const connection = await connectionKeys.resolve('speech', request.endpoint, request.draftKey);
      const apiKey = requireConnectionKey(connection);
      reply = await testSpeechConnection(request, apiKey);
    } catch (error) {
      reply = connectionFailureReply('speech', error);
    }
    assertConnectionTestReply(reply);
    recordDiagnostic({
      component: 'provider',
      stage: 'connection_test',
      outcome: reply.ok ? 'completed' : 'failed',
      reason: reply.ok ? 'speech_test_completed' : reply.error ?? 'provider_unavailable',
      details: { backend: 'speech' },
    });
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

async function runCallScreenScreenshot(window: BrowserWindow) {
  const result = await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async (predicate, label) => {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('Timed out waiting for ' + label + '.');
    };
    await waitFor(() => document.querySelector('.sample-button'), 'sample interview action');
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
      configurable: true,
      value: async () => [
        { deviceId: 'default', groupId: '', kind: 'audioinput', label: 'Default', toJSON: () => ({}) },
        { deviceId: 'desk-device-1', groupId: 'desk', kind: 'audioinput', label: '', toJSON: () => ({}) },
        { deviceId: 'usb-device-2', groupId: 'usb', kind: 'audioinput', label: 'USB microphone', toJSON: () => ({}) },
      ],
    });
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    document.querySelector('.sample-button').click();
    await waitFor(() => document.querySelector('.call-screen'), 'sample call screen');
    await new Promise((resolve) => setTimeout(resolve, 250));
    const answer = document.querySelector('#answer-draft');
    if (!(answer instanceof HTMLTextAreaElement)) throw new Error('Missing answer draft.');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
      .set.call(answer, 'Preserved interview draft.');
    answer.dispatchEvent(new Event('input', { bubbles: true }));
    const recipient = document.querySelector('.recipient-toggle');
    if (!(recipient instanceof HTMLButtonElement)) throw new Error('Missing recipient toggle.');
    recipient.click();
    await waitFor(() => recipient.textContent?.includes('To: Coach'), 'Coach recipient');
    if (recipient.getAttribute('aria-label')
      !== 'Current recipient: Coach. Switch recipient to Interviewer.') {
      throw new Error('The Coach recipient label does not describe the current recipient and action.');
    }
    if (/Microphone stopped/i.test(document.querySelector('.mic-status p')?.textContent ?? '')) {
      throw new Error('Switching recipients with the microphone off changed the microphone status.');
    }
    const coach = document.querySelector('#answer-draft');
    if (!(coach instanceof HTMLTextAreaElement)) throw new Error('The Coach composer is missing.');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
      .set.call(coach, 'Preserved Coach draft.');
    coach.dispatchEvent(new Event('input', { bubbles: true }));
    const footer = document.querySelector('.answer-composer .composer-actions');
    if (!(footer instanceof HTMLElement)) throw new Error('Missing Coach composer actions.');
    const fieldStyle = getComputedStyle(coach);
    const footerStyle = getComputedStyle(footer);
    if (Number.parseFloat(fieldStyle.paddingLeft) < 0
      || Number.parseFloat(footerStyle.paddingLeft) < 0) {
      throw new Error('Coach composer insets are invalid.');
    }
    recipient.click();
    await waitFor(() => recipient.textContent?.includes('To: Interviewer'), 'Interviewer recipient');
    if (recipient.getAttribute('aria-label')
      !== 'Current recipient: Interviewer. Switch recipient to Coach.') {
      throw new Error('The Interviewer recipient label does not describe the current recipient and action.');
    }
    if (document.querySelector('#answer-draft').value !== 'Preserved interview draft.') {
      throw new Error('Ask Coach changed the interview draft.');
    }
    recipient.click();
    await waitFor(() => recipient.textContent?.includes('To: Coach'), 'restored Coach recipient');
    if (document.querySelector('#answer-draft').value !== 'Preserved Coach draft.') {
      throw new Error('Returning to Coach changed the Coach draft.');
    }
    recipient.click();
    await waitFor(() => recipient.textContent?.includes('To: Interviewer'), 'final Interviewer recipient');
    document.querySelector('#answer-draft').blur();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
      .set.call(document.querySelector('#answer-draft'), '');
    document.querySelector('#answer-draft').dispatchEvent(new Event('input', { bubbles: true }));
    const activityTrace = document.querySelector('.answer-content .activity-trace[aria-label="Interview activity"]');
    return {
      question: document.querySelector('#question-title')?.textContent?.trim(),
      toolbarControls: Array.from(document.querySelectorAll('.call-toolbar button'))
        .map((button) => button.textContent?.trim()),
      composerControls: Array.from(document.querySelectorAll('.answer-compose-wrap .mic-link'))
        .map((button) => button.textContent?.trim()),
      recipientLabel: recipient.textContent?.trim(),
      sendLabel: document.querySelector('.answer-composer .primary-button')?.textContent?.trim(),
      prepareTraceVisible: activityTrace !== null,
      preAnswerFeedbackButton: document.querySelector('.feedback-actions button')?.textContent?.trim() ?? null,
      micStatus: document.querySelector('.mic-status p')?.textContent?.trim(),
      micButtonDisabled: document.querySelector('.answer-compose-wrap .mic-link')?.disabled,
    };
  })()`, true);
  assert.ok(result.question);
  assert.ok(!result.toolbarControls.includes('Mic'));
  assert.ok(!result.toolbarControls.includes('Type answer'));
  assert.deepStrictEqual(result.composerControls, ['Use microphone']);
  assert.equal(result.recipientLabel, 'To: Interviewer');
  assert.equal(result.sendLabel, 'Submit answer');
  assert.equal(result.prepareTraceVisible, false);
  assert.equal(result.preAnswerFeedbackButton, null);
  assert.equal(result.micButtonDisabled, false);
  assert.doesNotMatch(result.micStatus ?? '', /Microphone stopped/);
  assert.doesNotMatch(result.micStatus ?? '', /Local English recognition is unavailable/);
  const settingsScreenshot = await window.webContents.executeJavaScript(`(async () => {
    const waitForPicker = async () => {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        if (document.querySelector('#microphone-device option[value="usb-device-2"]')) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('Timed out waiting for the microphone picker.');
    };
    document.querySelector('.call-toolbar button')?.closest?.('.app');
    const settingsButton = Array.from(document.querySelectorAll('.call-toolbar button'))
      .find((button) => button.textContent?.trim() === 'Settings');
    settingsButton?.click();
    await waitForPicker();
    const picker = document.querySelector('#microphone-device');
    if (!(picker instanceof HTMLSelectElement)) throw new Error('Missing microphone picker.');
    picker.value = 'usb-device-2';
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    picker.scrollIntoView({ block: 'center' });
    await new Promise((resolve) => setTimeout(resolve, 150));
    return picker.value;
  })()`, true);
  assert.equal(settingsScreenshot, 'usb-device-2');
  const wideLayout = await window.webContents.executeJavaScript(`(() => {
    const primary = document.querySelector('.answer-composer .primary-button');
    const card = document.querySelector('.feedback-cue');
    if (!(primary instanceof HTMLElement) || !(card instanceof HTMLElement)) {
      throw new Error('Missing feedback controls on the call screen.');
    }
    const buttonRect = primary.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    if (getComputedStyle(primary).whiteSpace !== 'nowrap'
      || primary.scrollWidth > primary.clientWidth
      || document.documentElement.scrollWidth > window.innerWidth) {
      throw new Error('The answer action wrapped or widened the call screen.');
    }
    return document.querySelector('.feedback-actions button')
      ? 'unexpected-feedback-action'
      : 'hidden-before-answer';
  })()`, true);
  assert.equal(wideLayout, 'hidden-before-answer');
  const releaseDir = path.join(process.cwd(), 'release');
  await fs.mkdir(releaseDir, { recursive: true });
  const settingsVisible = await window.webContents.executeJavaScript(`(() => {
    const screen = document.querySelector('.settings-screen');
    return screen instanceof HTMLElement
      && getComputedStyle(screen).display !== 'none'
      && Boolean(document.querySelector('#microphone-device'));
  })()`, true);
  assert.equal(settingsVisible, true);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const settingsImage = await window.webContents.capturePage();
  await fs.writeFile(path.join(releaseDir, 'settings-microphone.png'), settingsImage.toPNG());
  await window.webContents.executeJavaScript(`(() => {
    document.querySelector('.settings-brand-bar .brand')?.click();
  })()`, true);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const screenshot = await window.webContents.capturePage();
  await fs.writeFile(path.join(releaseDir, 'call-screen.png'), screenshot.toPNG());
  window.setSize(760, 840);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const narrow = await window.webContents.executeJavaScript(`(() => {
    const button = document.querySelector('.answer-composer .primary-button');
    const composer = document.querySelector('.answer-composer');
    if (!(button instanceof HTMLElement) || !(composer instanceof HTMLElement)) {
      throw new Error('Missing answer controls on the narrow call screen.');
    }
    const buttonRect = button.getBoundingClientRect();
    const composerRect = composer.getBoundingClientRect();
    const style = getComputedStyle(button);
    if (style.whiteSpace !== 'nowrap'
      || buttonRect.left < composerRect.left
      || buttonRect.right > composerRect.right
      || document.documentElement.scrollWidth > window.innerWidth) {
      throw new Error('Answer action did not reflow within the narrow composer.');
    }
    return {
      width: window.innerWidth,
      label: button.textContent?.trim(),
      feedbackHidden: !document.querySelector('.feedback-actions button'),
    };
  })()`, true);
  assert.equal(narrow.label, 'Submit answer');
  assert.equal(narrow.feedbackHidden, true);
  const narrowScroll = await window.webContents.executeJavaScript(`(() => {
    const cue = document.querySelector('.feedback-cue');
    const stage = document.querySelector('.interview-stage');
    const scroller = document.scrollingElement;
    if (!(cue instanceof HTMLElement) || !(stage instanceof HTMLElement) || !scroller) return 0;
    stage.style.display = 'none';
    scroller.scrollTop = scroller.scrollTop + cue.getBoundingClientRect().top - 120;
    return scroller.scrollTop;
  })()`, true);
  assert.ok(narrowScroll > 0);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const narrowScreenshot = await window.webContents.capturePage();
  await fs.writeFile(path.join(releaseDir, 'call-screen-narrow.png'), narrowScreenshot.toPNG());
}

async function runVerificationScreenshots(window: BrowserWindow) {
  const outputDirectory = path.resolve('release', 'verification-screenshots');
  await fs.mkdir(outputDirectory, { recursive: true });
  const existingOutputs = await fs.readdir(outputDirectory);
  await Promise.all(existingOutputs.map((name) =>
    fs.rm(path.join(outputDirectory, name), { recursive: true, force: true })));

  window.setContentSize(1440, 900);
  window.center();
  window.show();
  await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async (predicate, label) => {
      for (let attempt = 0; attempt < 400; attempt += 1) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('Timed out waiting for ' + label + '.');
    };
    await waitFor(() => document.querySelector('.sample-button'), 'sample interview action');
    document.querySelector('.sample-button').click();
    await waitFor(() => document.querySelector('.call-screen'), 'sample call screen');
    await waitFor(() => document.querySelector('#question-title'), 'first question');
    const recipient = document.querySelector('.recipient-toggle');
    if (!(recipient instanceof HTMLButtonElement)
      || recipient.textContent?.trim() !== 'To: Interviewer'
      || recipient.getAttribute('aria-label')
        !== 'Current recipient: Interviewer. Switch recipient to Coach.') {
      throw new Error('The interviewer recipient control is missing or mislabeled.');
    }
    if (/Microphone stopped/i.test(document.querySelector('.mic-status p')?.textContent ?? '')) {
      throw new Error('The call starts with an unexpected microphone-stopped message.');
    }
    if (document.querySelector('.answer-content .activity-trace[aria-label="Interview activity"]')) {
      throw new Error('Preparation activity appeared in the call answer pane.');
    }
  })()`, true);

  await new Promise((resolve) => setTimeout(resolve, 150));
  await fs.writeFile(
    path.join(outputDirectory, 'call-interviewer-toggle.png'),
    (await window.webContents.capturePage()).toPNG(),
  );

  window.setContentSize(1440, 1200);
  window.center();
  await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async (predicate, label) => {
      for (let attempt = 0; attempt < 400; attempt += 1) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('Timed out waiting for ' + label + '.');
    };
    const recipient = document.querySelector('.recipient-toggle');
    const coach = document.querySelector('#answer-draft');
    if (!(recipient instanceof HTMLButtonElement) || !(coach instanceof HTMLTextAreaElement)) {
      throw new Error('The call composer is missing.');
    }
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    const answeredQuestion = document.querySelector('#question-title')?.textContent?.trim();
    setter.call(coach, 'I compared the options, measured the risk, and explained the trade-off.');
    coach.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.answer-composer .primary-button').click();
    await waitFor(
      () => document.querySelector('#question-title')?.textContent?.trim() !== answeredQuestion,
      'automatic Interviewer progression',
    );
    await waitFor(() => {
      const status = document.querySelector('.coach-evaluation-status')?.textContent ?? '';
      return status.includes('Coach evaluated your last answer')
        && document.querySelectorAll('.coach-evaluation .activity-trace__step').length > 0;
    }, 'Coach evaluation activity');
    recipient.click();
    await waitFor(
      () => recipient.textContent?.trim() === 'To: Coach'
        && recipient.getAttribute('aria-label')
          === 'Current recipient: Coach. Switch recipient to Interviewer.',
      'Coach recipient after evaluation',
    );
    if (Array.from(document.querySelectorAll('.answer-composer button'))
      .some((button) => ['Next question', 'Review interview'].includes(button.textContent?.trim()))) {
      throw new Error('The composer still asks the user to advance an answered question.');
    }
    const scroll = document.querySelector('.answer-content');
    if (!(scroll instanceof HTMLElement) || getComputedStyle(scroll).overflowY !== 'auto') {
      throw new Error('The answer pane must keep its content in one bounded scroll area.');
    }
    scroll.scrollTop = scroll.scrollHeight;
  })()`, true);
  await new Promise((resolve) => setTimeout(resolve, 150));
  await fs.writeFile(
    path.join(outputDirectory, 'call-coach-evaluation.png'),
    (await window.webContents.capturePage()).toPNG(),
  );

  window.setContentSize(1440, 900);
  await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async (predicate, label) => {
      for (let attempt = 0; attempt < 400; attempt += 1) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('Timed out waiting for ' + label + '.');
    };
    document.querySelector('.brand').click();
    await waitFor(() => document.querySelector('.app--setup'), 'Setup screen');
    const draft = document.querySelector('#setup-draft');
    if (!(draft instanceof HTMLTextAreaElement)) throw new Error('The Setup composer is missing.');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(draft, '/');
    draft.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(() => document.querySelector('.setup-command-list'), 'Setup slash commands');
    if (document.querySelectorAll('.setup-command-action').length !== 5) {
      throw new Error('The Setup command list does not show all command actions.');
    }
    setter.call(draft, '/unknown');
    draft.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(() => document.querySelector('.setup-command-list'), 'unknown command suggestions');
    draft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await waitFor(
      () => document.querySelector('.setup-dictation-status p')?.textContent
        ?.includes('Available: /clear, /attach, /sample, /settings, /start.'),
      'unknown command status',
    );
    setter.call(draft, '/');
    draft.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(() => document.querySelector('.setup-command-list'), 'Setup slash command capture');
  })()`, true);
  await new Promise((resolve) => setTimeout(resolve, 150));
  await fs.writeFile(
    path.join(outputDirectory, 'setup-slash-commands.png'),
    (await window.webContents.capturePage()).toPNG(),
  );
}

async function runSetupCueScreenshot(window: BrowserWindow) {
  const cue = await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async () => {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        const value = document.querySelector('.required-key-cue');
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('Timed out waiting for the required key cue.');
    };
    const note = await waitFor();
    const button = document.querySelector('.setup-settings-button');
    const path = note.querySelector('path');
    if (!(button instanceof HTMLElement) || !(path instanceof SVGGraphicsElement)) {
      throw new Error('Missing Settings key cue geometry.');
    }
    const svgPoint = path.ownerSVGElement.createSVGPoint();
    svgPoint.x = 48;
    svgPoint.y = 9;
    const tip = svgPoint.matrixTransform(path.getScreenCTM());
    const buttonRect = button.getBoundingClientRect();
    const noteRect = note.getBoundingClientRect();
    const delta = tip.x - (buttonRect.left + buttonRect.width / 2);
    if (Math.abs(delta) > 1) {
      throw new Error('The cue arrow is not centered under Settings: ' + delta + 'px.');
    }
    return {
      x: Math.max(0, Math.floor(Math.min(buttonRect.left, noteRect.left) - 20)),
      y: Math.max(0, Math.floor(Math.min(buttonRect.top, noteRect.top) - 16)),
      right: Math.ceil(Math.max(buttonRect.right, noteRect.right) + 20),
      bottom: Math.ceil(Math.max(buttonRect.bottom, noteRect.bottom) + 16),
      font: getComputedStyle(note).fontFamily,
      weight: getComputedStyle(note).fontWeight,
    };
  })()`, true);
  assert.match(cue.font, /Caveat/);
  assert.equal(cue.weight, '600');
  const releaseDir = path.join(process.cwd(), 'release');
  await fs.mkdir(releaseDir, { recursive: true });
  const screenshot = await window.webContents.capturePage({
    x: cue.x,
    y: cue.y,
    width: cue.right - cue.x,
    height: cue.bottom - cue.y,
  });
  await fs.writeFile(path.join(releaseDir, 'setup-key-cue.png'), screenshot.toPNG());
}

async function runFoundryCaptureSmoke(window: BrowserWindow) {
  const samplePcm = await readPcm16Wav(
    transcriptionSamplePath(),
  );
  const base64Pcm = Buffer.from(samplePcm).toString('base64');
  const result = await window.webContents.executeJavaScript(`(async () => {
    const waitForReady = async () => {
      for (let attempt = 0; attempt < 72_000; attempt += 1) {
        const status = await window.interviewCoach.foundryLocal.status();
        if (status.ready) return status;
        if (status.state === 'error' || status.state === 'not-downloaded') {
          throw new Error('Cached model required for capture smoke: ' + status.message);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('Timed out waiting for Foundry Local readiness.');
    };
    const model = await waitForReady();
    const direct = await window.interviewCoach.foundryLocal.testTranscription();
    const capture = await window.interviewCoach.speech.openCapture();
    const events = [];
    capture.onEvent((event) => events.push(event));
    const bytes = Uint8Array.from(atob(${JSON.stringify(base64Pcm)}), (value) => value.charCodeAt(0));
    const frameBytes = 3200;
    for (let offset = 0, sequence = 0; offset < bytes.length; offset += frameBytes, sequence += 1) {
      capture.pushFrame(sequence, bytes.slice(offset, Math.min(offset + frameBytes, bytes.length)));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const finished = await capture.finish();
    return {
      model,
      direct: {
        finalSegments: direct.finalSegments,
        expectedWordsMatched: true,
      },
      capture: {
        status: finished.status,
        text: finished.text,
        finalSegments: finished.segments.length,
        frames: finished.input.frames,
        bytes: finished.input.bytes,
        nonSilentFrames: finished.input.nonSilentFrames,
        finalEvents: events.filter((event) => event.type === 'final').length,
      },
    };
  })()`, true);
  const expectedWords = 'this sample voice recording is used for testing speech recognition systems'
    .toLowerCase().split(' ');
  const capturedWords = new Set(String(result.capture.text).toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const captureExpectedWordsMatched = expectedWords.every((word) => capturedWords.has(word));
  const report = {
    ...result,
    capture: { ...result.capture, expectedWordsMatched: captureExpectedWordsMatched },
  };
  await fs.mkdir(path.join(process.cwd(), 'release'), { recursive: true });
  await fs.writeFile(
    path.join(process.cwd(), 'release', 'foundry-capture-smoke-report.json'),
    `${JSON.stringify(report, null, 2)}\n`,
    'utf8',
  );
  assert.equal(report.model.ready, true);
  assert.equal(report.direct.expectedWordsMatched, true);
  assert.equal(report.capture.status, 'completed');
  assert.ok(report.capture.frames > 0);
  assert.ok(report.capture.bytes > 0);
  assert.ok(report.capture.nonSilentFrames > 0);
  assert.equal(report.capture.expectedWordsMatched, true);
}


function isTrustedContents(contents: WebContents) {
  return mainWindow !== null
    && contents === mainWindow.webContents
    && contents.mainFrame.url === APP_URL;
}

async function runSetupChatSmoke(window: BrowserWindow) {
  window.setSize(1280, 800);
  const layouts = await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async (predicate, label) => {
      for (let i = 0; i < 400; i += 1) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('Timed out waiting for ' + label + ': '
        + document.querySelector('.setup-dictation-status')?.textContent?.trim());
    };
    const fill = (value) => {
      const field = document.getElementById('setup-draft');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const button = (selector, text) => Array.from(document.querySelectorAll(selector))
      .find((element) => element.textContent?.trim() === text);
    const submit = () => document.querySelector('.setup-form').requestSubmit();
    const pressEnter = (options = {}) => {
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
        ...options,
      });
      document.getElementById('setup-draft').dispatchEvent(event);
      return event.defaultPrevented;
    };
    window.__setupComposerLayoutCheck = async () => {
      const field = document.getElementById('setup-draft');
      const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
      fill('Engineer');
      await settle();
      const short = field.getBoundingClientRect().height;
      fill('Engineer\\nTechnical interview\\nPractice leadership questions');
      await settle();
      const multiline = field.getBoundingClientRect().height;
      if (multiline <= short) throw new Error('Composer did not grow for new lines.');
      fill('Practice a technical interview with architecture and leadership questions. '.repeat(8));
      await settle();
      const wrapped = field.getBoundingClientRect().height;
      if (wrapped <= short) throw new Error('Composer did not grow for wrapped text.');
      fill('Practice a technical interview with architecture and leadership questions.\\n'.repeat(40));
      await settle();
      const capped = field.getBoundingClientRect().height;
      const maximum = parseFloat(getComputedStyle(field).maxHeight);
      if (capped > maximum + 1 || field.scrollHeight <= field.clientHeight) {
        throw new Error('Long composer did not scroll at its height cap.');
      }
      field.scrollTop = field.scrollHeight;
      if (field.scrollTop <= 0) throw new Error('Composer cannot scroll.');
      for (const selector of ['.add-button', '.setup-dictation-button', '.send-button']) {
        const rect = document.querySelector(selector).getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > innerHeight || rect.left < 0 || rect.right > innerWidth) {
          throw new Error('Composer control is outside the viewport: ' + selector);
        }
      }
      const messages = Array.from(document.querySelectorAll('.setup-chat-message'));
      for (let i = 1; i < messages.length; i += 1) {
        if (messages[i].getBoundingClientRect().top < messages[i - 1].getBoundingClientRect().bottom) {
          throw new Error('Setup conversation messages overlap.');
        }
      }
      fill('Engineer');
      await settle();
      const shrunk = field.getBoundingClientRect().height;
      if (shrunk > short + 1) throw new Error('Composer did not shrink after deletion.');
      return { width: innerWidth, height: innerHeight, short, multiline, wrapped, capped, maximum, shrunk };
    };
    await waitFor(() => document.getElementById('setup-draft'), 'setup screen');
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (!document.querySelector('[aria-label="Send setup message"]').disabled) {
      throw new Error('Empty setup draft did not disable Send.');
    }
    if (document.querySelector('.setup-meta > span')) {
      throw new Error('Footer fine-print disclaimer was not removed.');
    }
    const welcome = await window.__setupComposerLayoutCheck();
    fill('Product manager\\nTechnical interview\\nPractice leadership questions');
    await new Promise((resolve) => setTimeout(resolve, 30));
    const beforeDictation = document.getElementById('setup-draft').getBoundingClientRect().height;
    Object.defineProperty(window, '__interviewCoachAudioCaptureFixture', {
      configurable: true,
      value: async (sendFrame) => {
        const pcm = new Uint8Array(3200);
        new Int16Array(pcm.buffer)[0] = 1000;
        queueMicrotask(() => sendFrame(pcm));
        return async () => {};
      },
    });
    document.querySelector('[aria-label="Start voice dictation"]').click();
    await waitFor(() => document.querySelector('[aria-label="Stop dictation"]'), 'dictation');
    if (!document.querySelector('[aria-label="Send setup message"]').disabled) {
      throw new Error('Setup can be sent while dictation is active.');
    }
    submit();
    if (document.querySelector('.setup-chat-message--user')) throw new Error('Dictation submission was not blocked.');
    document.querySelector('[aria-label="Stop dictation"]').click();
    await waitFor(() => document.getElementById('setup-draft').value.includes('Fixture transcript'), 'final dictation');
    await waitFor(() => !document.querySelector('[aria-label="Send setup message"]').disabled, 'dictation stop');
    if (document.getElementById('setup-draft').getBoundingClientRect().height <= beforeDictation) {
      throw new Error('Composer did not grow for final dictation.');
    }
    fill('Product manager');
    const field = document.getElementById('setup-draft');
    field.setSelectionRange(7, 7);
    if (!pressEnter({ ctrlKey: true })) throw new Error('Ctrl+Enter did not insert a newline.');
    await new Promise((resolve) => setTimeout(resolve, 30));
    if (field.value !== 'Product\\n manager' || field.selectionStart !== 8) {
      throw new Error('Ctrl+Enter did not preserve the newline caret position.');
    }
    fill('Product manager');
    if (!pressEnter({ shiftKey: true }) || document.querySelector('.setup-chat-message--user')) {
      throw new Error('Shift+Enter submitted the setup draft.');
    }
    if (!pressEnter()) throw new Error('Enter did not submit the setup draft.');
    await waitFor(() => button('.setup-form button', 'Retry'), 'failed setup');
    const failedSummary = document.querySelector('.activity-trace__summary');
    if (failedSummary?.getAttribute('aria-expanded') !== 'true'
      || !failedSummary.textContent?.includes('Failed · 1 step')) {
      throw new Error('Failed setup trace did not auto-expand with failure summary.');
    }
    if (!document.querySelector('.setup-dictation-status').textContent.includes('response token limit')) {
      throw new Error('The setup token error was hidden.');
    }
    if (!document.querySelector('.setup-chat-message--user')?.textContent?.includes('Product manager')) {
      throw new Error('The failed message was lost.');
    }
    button('.setup-form button', 'Retry').click();
    await waitFor(() => document.querySelectorAll('.setup-choice').length === 2, 'suggested answers');
    const settledSummary = document.querySelector('.activity-trace__summary');
    if (settledSummary?.getAttribute('aria-expanded') !== 'false'
      || !settledSummary.textContent?.includes('Used 1 skill')) {
      throw new Error('Settled setup trace did not collapse with Copilot summary.');
    }
    settledSummary.click();
    await waitFor(() => settledSummary.getAttribute('aria-expanded') === 'true'
      && Boolean(document.querySelector('.activity-trace__steps')), 'manual trace expand');
    settledSummary.click();
    await waitFor(() => settledSummary.getAttribute('aria-expanded') === 'false'
      && !document.querySelector('.activity-trace__steps'), 'manual trace collapse');
    if (document.querySelectorAll('.setup-chat-message--user').length !== 1) {
      throw new Error('Retry duplicated the user message.');
    }
    button('.setup-choice', 'Technical').click();
    await waitFor(() => document.getElementById('setup-draft').value === 'Technical', 'choice filled setup draft');
    if (document.activeElement !== document.getElementById('setup-draft')) {
      throw new Error('Clicking a suggested answer did not focus the setup composer.');
    }
    if (button('.setup-picker button', 'Continue')) {
      throw new Error('Duplicate Continue button was not removed from setup picker.');
    }
    if (!pressEnter()) throw new Error('Enter did not submit the selected setup choice.');
    await waitFor(() => document.querySelector('.setup-plan .setup-action'), 'setup plan');
    if (document.querySelector('.call-screen')) throw new Error('The plan started practice automatically.');
    fill('Change the role to engineer https://careers.example.com/jobs/engineer?gh_jid=99');
    if (!document.querySelector('.setup-plan button').disabled) throw new Error('A draft did not block the old plan.');
    if (!pressEnter()) throw new Error('Enter did not send the setup revision.');
    await waitFor(() => document.querySelector('.setup-transcript')?.textContent?.includes('Role: Engineer'), 'revised plan');
    const sourcesText = document.querySelector('.setup-sources')?.textContent ?? '';
    if (!sourcesText.includes('Read careers.example.com/jobs/engineer')
      || sourcesText.includes('gh_jid=99')) {
      throw new Error('Setup transcript did not display sanitized job link source.');
    }
    const summaries = Array.from(document.querySelectorAll('.activity-trace__summary'));
    if (!summaries.at(-1)?.textContent?.includes('Used 1 skill, 1 tool')) {
      throw new Error('Setup URL turn did not record the Copilot SDK tool trace.');
    }
    if (document.querySelector('.call-screen')) throw new Error('The revised plan started practice automatically.');
    const chat = await window.__setupComposerLayoutCheck();
    fill('');
    return { welcome, chat };
  })()`, true);
  const screenshotArg = process.argv.find((argument) => argument.startsWith('--setup-chat-screenshot='));
  if (screenshotArg) {
    window.showInactive();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const image = await window.webContents.capturePage();
    await fs.writeFile(path.resolve(screenshotArg.slice('--setup-chat-screenshot='.length)), image.toPNG());
    window.hide();
  }
  window.setSize(960, 640);
  const smallChat = await window.webContents.executeJavaScript(`window.__setupComposerLayoutCheck()`, true);
  await window.webContents.executeJavaScript(`(() => {
    const draft = document.getElementById('setup-draft');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(draft, '');
    draft.dispatchEvent(new Event('input', { bubbles: true }));
  })()`, true);
  if (screenshotArg) {
    const screenshotPath = path.resolve(screenshotArg.slice('--setup-chat-screenshot='.length));
    const extension = path.extname(screenshotPath);
    window.showInactive();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const image = await window.webContents.capturePage();
    await fs.writeFile(`${screenshotPath.slice(0, -extension.length)}-small${extension}`, image.toPNG());
    window.hide();
  }
  await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async (predicate, label) => {
      for (let i = 0; i < 400; i += 1) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('Timed out waiting for ' + label);
    };
    const draft = document.getElementById('setup-draft');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(draft, '');
    draft.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(() => !document.querySelector('.setup-plan button').disabled, 'cleared draft');
    document.querySelector('.setup-plan button').click();
    await waitFor(() => document.querySelector('.call-screen'), 'explicit practice start');
    document.querySelector('.brand-bar .brand').click();
    await waitFor(() => document.getElementById('setup-draft'), 'new setup');
    const smallWelcome = await window.__setupComposerLayoutCheck();
    window.__setupSmallWelcome = smallWelcome;
    const field = document.getElementById('setup-draft');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, 'Designer');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.setup-form').requestSubmit();
    await waitFor(() => Array.from(document.querySelectorAll('.setup-picker button'))
      .some((button) => button.textContent?.trim() === 'Skip'), 'optional question');
    Array.from(document.querySelectorAll('.setup-picker button'))
      .find((button) => button.textContent?.trim() === 'Skip').click();
    await waitFor(() => document.querySelector('.setup-plan .setup-action'), 'plan after skip');
  })()`, true);
  const smallWelcome = await window.webContents.executeJavaScript('window.__setupSmallWelcome', true);
  assert.equal(setupChatSmokeRequests, 6);
  const reportArg = process.argv.find((argument) => argument.startsWith('--setup-chat-report='));
  if (reportArg) {
    await fs.writeFile(path.resolve(reportArg.slice('--setup-chat-report='.length)),
      `${JSON.stringify({ ok: true, layouts: { ...layouts, smallChat, smallWelcome }, requests: setupChatSmokeRequests }, null, 2)}\n`);
  }
}

async function runSmoke(window: BrowserWindow) {
  if (failSmokeMode) throw new Error('Smoke failure requested.');
  assert.equal(window.isVisible(), true, 'The desktop window must be visible after startup.');
  if (window.webContents.getURL() !== APP_URL) throw new Error('Renderer did not load the app origin.');
  const firstPaint = await window.webContents.capturePage();
  assert.equal(firstPaint.isEmpty(), false, 'Chromium must paint the first page before the smoke check.');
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
    capture.pushFrame(0, new Uint8Array(new Int16Array([0, 256]).buffer));
    capture.pushFrame(1, new Uint8Array(new Int16Array([2, 3]).buffer));
    const captureFinished = await capture.finish();
    const cancelCapture = await bridge.speech.openCapture();
    cancelCapture.pushFrame(0, new Uint8Array(new Int16Array([0, 256]).buffer));
    const captureCancelled = await cancelCapture.cancel();
    const buildMinimalPdf = (label) => {
      const streamBody = 'BT\\n/F1 18 Tf\\n24 72 Td\\n(' + label + ') Tj\\nET';
      const objects = [
        '1 0 obj\\n<< /Type /Catalog /Pages 2 0 R >>\\nendobj\\n',
        '2 0 obj\\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\\nendobj\\n',
        '3 0 obj\\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\\nendobj\\n',
        '4 0 obj\\n<< /Length ' + streamBody.length + ' >>\\nstream\\n' + streamBody + '\\nendstream\\nendobj\\n',
        '5 0 obj\\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\\nendobj\\n',
      ];
      let pdf = '%PDF-1.4\\n';
      const offsets = [0];
      for (const obj of objects) {
        offsets.push(pdf.length);
        pdf += obj;
      }
      const xrefOffset = pdf.length;
      pdf += 'xref\\n0 ' + offsets.length + '\\n0000000000 65535 f \\n';
      for (let i = 1; i < offsets.length; i += 1) {
        pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \\n';
      }
      pdf += 'trailer\\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\\nstartxref\\n' + xrefOffset + '\\n%%EOF\\n';
      return new TextEncoder().encode(pdf);
    };
    const htmlPacket = await bridge.interview.extractPacket({
      name: 'role.html',
      bytes: new TextEncoder().encode('<script>evil()</script><h1>Senior PM</h1><p>Platform strategy</p>'),
    });
    const pdfPacket = await bridge.interview.extractPacket({
      name: 'packet.pdf',
      bytes: buildMinimalPdf('Staff PM packet'),
    });
    const status = await bridge.agent.status();
    const interviewId = 'desktop-smoke-interview';
    const request = {
      interviewId,
      publicContext: { company: 'Example', role: 'Product manager' },
      interviewType: 'Behavioral interview',
      brief: '',
      questionCount: 1,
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
      localStatus, localTest, providerSettings, htmlPacket, pdfPacket,
    };
  })()`, true);
  assert.ok(result.htmlPacket.text.includes('Platform strategy') && !result.htmlPacket.text.includes('evil'));
  assert.ok(result.pdfPacket.text.includes('Staff PM packet'));
  assert.equal(result.pdfPacket.pageCount, 1);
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
  assert.equal(result.providerSettings.speechVoice, 'en-US-Harper:MAI-Voice-2.1');
  assert.equal(result.providerSettings.speechCoachVoice, 'en-US-Sage:MAI-Voice-2.1');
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
  assert.deepStrictEqual(result.captureFinished.input, {
    frames: 2,
    bytes: 8,
    nonSilentFrames: 1,
  });
  assert.ok(result.captureEvents.some((event: { type: string }) => event.type === 'partial'));
  assert.ok(result.captureEvents.some((event: { type: string }) => event.type === 'final'));
  assert.equal(result.captureCancelled.status, 'cancelled');
  assert.equal(result.captureCancelled.text, '');
  assert.equal(result.status.backend, backend);
  assert.equal(result.status.backend, 'fixture');
  assert.equal(result.status.ready, true);
  assert.match(result.status.revision, /^[a-f0-9]{64}$/);
  assert.deepStrictEqual(result.status.operations, {
    research: { agent: 'interviewer', deadlineMs: OPERATION_DEADLINES.research },
    prepare: { agent: 'interviewer', deadlineMs: OPERATION_DEADLINES.prepare },
    proposeProbe: { agent: 'interviewer', deadlineMs: OPERATION_DEADLINES.proposeProbe },
    observe: { agent: 'coach', deadlineMs: OPERATION_DEADLINES.observe },
    review: { agent: 'coach', deadlineMs: OPERATION_DEADLINES.review },
  });
  assert.equal(result.prepared.backend, 'fixture');
  assert.equal(result.prepared.bundleRevision, result.status.revision);
  assert.match(result.prepared.evidenceRevision, /^sha256:[a-f0-9]{64}$/);
  assert.equal(result.prepared.questions.length, 1);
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
    window.Audio = class SmokeAudio {
      currentTime = 0;
      onplay = null;
      onended = null;
      onerror = null;
      src = '';
      constructor(src) { this.src = src; }
      play() {
        return Promise.resolve().then(() => {
          this.onplay?.();
          setTimeout(() => this.onended?.(), 1500);
        });
      }
      pause() {}
      removeAttribute() { this.src = ''; }
      load() {}
    };
    const fill = (id, value) => {
      const field = document.getElementById(id);
      if (!(field instanceof HTMLTextAreaElement)) throw new Error('Missing field: ' + id);
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const waitFor = async (predicate, label, attempts = 300) => {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const button = document.querySelector('.answer-composer .primary-button');
      throw new Error('Timed out waiting for ' + label + '. ' + JSON.stringify({
        question: document.querySelector('#question-title')?.textContent?.trim(),
        answer: document.querySelector('#answer-draft')?.value,
        answerSaved: Boolean(document.querySelector('.coverage-status')),
        button: button instanceof HTMLButtonElement
          ? { disabled: button.disabled, text: button.textContent?.trim() }
          : null,
        coach: document.querySelector('.coach-role')?.textContent?.trim(),
        feedbackCue: document.querySelector('.feedback-cue')?.className,
        feedbackButton: document.querySelector('.feedback-cue button')?.textContent?.trim(),
        feedbackPlayed: Boolean(document.querySelector('.answer-feedback')),
        coverageStatus: document.querySelector('.coverage-status')?.textContent?.trim(),
        coachRequest: document.querySelector('.coach-composer')?.textContent?.trim(),
        coachEvaluation: document.querySelector('.coach-evaluation')?.textContent?.trim(),
        coachEvaluationSteps: Array.from(document.querySelectorAll('.coach-evaluation .activity-trace__step'))
          .map((step) => step.textContent?.trim()),
        audioNote: document.querySelector('.audio-note')?.textContent?.trim(),
        localMicMessage: document.querySelector('.local-model .connection-test')?.textContent?.trim(),
        localMicTranscript: document.querySelector('.local-model-transcript')?.textContent?.trim(),
        localMicButton: Array.from(document.querySelectorAll('.local-model-actions button'))
          .map((button) => button.textContent?.trim()),
      }));
    };
    await waitFor(() => document.getElementById('setup-draft'), 'setup screen');
    Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Settings')?.click();
    await waitFor(() => document.querySelector('.settings-screen'), 'Settings screen');
    await waitFor(() => document.querySelector('.speech-status'), 'speech status');
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
      configurable: true,
      value: async () => [
        { deviceId: 'default', groupId: '', kind: 'audioinput', label: 'Default', toJSON: () => ({}) },
        { deviceId: 'desk-device-1', groupId: 'desk', kind: 'audioinput', label: '', toJSON: () => ({}) },
        { deviceId: 'usb-device-2', groupId: 'usb', kind: 'audioinput', label: 'USB microphone', toJSON: () => ({}) },
      ],
    });
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    await waitFor(() => {
      const options = Array.from(document.querySelectorAll('#microphone-device option'))
        .map((option) => option.textContent);
      return options.join('|') === 'System default|Microphone 1|USB microphone';
    }, 'ordered microphone picker');
    const microphonePicker = document.querySelector('#microphone-device');
    if (!(microphonePicker instanceof HTMLSelectElement)) throw new Error('Missing microphone picker.');
    microphonePicker.value = 'usb-device-2';
    microphonePicker.dispatchEvent(new Event('change', { bubbles: true }));
    for (const id of ['interviewer-voice-choice', 'coach-voice-choice']) {
      const select = document.getElementById(id);
      if (!(select instanceof HTMLSelectElement)) throw new Error('Missing role voice control: ' + id);
      select.value = 'mai-voice-2';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const decisionEndpoint = Array.from(document.querySelectorAll('.connection-row label'))
      .find((label) => label.textContent?.startsWith('SystemOne endpoint'))
      ?.querySelector('input');
    if (!(decisionEndpoint instanceof HTMLInputElement)) throw new Error('Missing Decision endpoint');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(
      decisionEndpoint,
      'https://resource.cognitiveservices.azure.com/',
    );
    decisionEndpoint.dispatchEvent(new Event('input', { bubbles: true }));
    const decisionSwitch = document.querySelector('[aria-label="Use Decision during practice"]');
    if (decisionSwitch?.getAttribute('aria-checked') === 'false') decisionSwitch.click();
    await waitFor(
      () => decisionSwitch?.getAttribute('aria-checked') === 'true',
      'Decision coverage setting',
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const speechStatusText = document.querySelector('.speech-status')?.textContent?.trim();
    const maiVoiceAvailable = Array.from(document.querySelector('#interviewer-voice-choice')?.options ?? [])
      .some((option) => option.value === 'mai-voice-2');
    for (const role of ['interviewer', 'coach']) {
      document.querySelector('[aria-label="Preview ' + role + ' voice"]').click();
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    let stoppedCaptureTracks = 0;
    let selectedCaptureDeviceId = '';
    const installCaptureFixture = (emitFrame, nonSilent = false) => {
      Object.defineProperty(window, '__interviewCoachAudioCaptureFixture', {
        configurable: true,
        value: async (sendFrame, deviceId = '') => {
          selectedCaptureDeviceId = deviceId;
          if (emitFrame) {
            const pcm = new Uint8Array(3200);
            if (nonSilent) {
              new Int16Array(pcm.buffer)[0] = 1_000;
            }
            queueMicrotask(() => sendFrame(pcm));
          }
          let stopped = false;
          return async () => {
            if (stopped) return;
            stopped = true;
            stoppedCaptureTracks += 1;
          };
        },
      });
    };
    const microphoneButton = (text) => Array.from(document.querySelectorAll('.local-model-actions button'))
      .find((button) => button.textContent?.trim().includes(text));
    installCaptureFixture(true, true);
    microphoneButton('Test microphone').click();
    await waitFor(() => microphoneButton('Stop test'), 'local microphone listening');
    microphoneButton('Stop test').click();
    await waitFor(
      () => document.querySelector('.local-model-transcript span')?.textContent
        ?.includes('Fixture transcript from ordered PCM frames.'),
      'local microphone transcript',
    );
    if (selectedCaptureDeviceId !== 'usb-device-2') {
      throw new Error('Settings microphone test did not use the selected device.');
    }
    installCaptureFixture(false);
    microphoneButton('Test microphone').click();
    await waitFor(() => microphoneButton('Stop test'), 'silent microphone test');
    microphoneButton('Stop test').click();
    await waitFor(
      () => document.querySelector('.local-model .connection-test')?.textContent
        ?.includes('No microphone audio reached'),
      'no-input microphone retry',
    );
    installCaptureFixture(true);
    microphoneButton('Test microphone').click();
    await waitFor(() => microphoneButton('Stop test'), 'silent microphone test');
    microphoneButton('Stop test').click();
    await waitFor(
      () => document.querySelector('.local-model .connection-test')?.textContent
        ?.includes('The microphone signal was silent'),
      'silent microphone retry',
    );
    installCaptureFixture(true, true);
    const releasedBeforeClose = stoppedCaptureTracks;
    microphoneButton('Test microphone').click();
    await waitFor(() => microphoneButton('Stop test'), 'microphone test before Settings close');
    document.querySelector('.settings-brand-bar .brand').click();
    await waitFor(() => document.getElementById('setup-draft'), 'setup screen after Settings');
    await waitFor(() => stoppedCaptureTracks > releasedBeforeClose, 'microphone release on Settings close');
    fill('setup-draft', '/unknown');
    document.querySelector('.setup-form').requestSubmit();
    await waitFor(
      () => document.querySelector('.setup-dictation-status--message p')
        ?.textContent?.includes('Unknown command. Available:'),
      'local unknown-command status',
    );
    if (document.querySelector('.setup-chat-message--user')) {
      throw new Error('An unknown Setup command was sent as a chat message.');
    }
    fill('setup-draft', 'Product manager. Behavioral interview.');
    document.querySelector('.setup-form').requestSubmit();
    await waitFor(() => document.querySelector('.setup-chat-message--user'), 'setup transcript');
    await waitFor(() => document.querySelector('.setup-choice'), 'setup choices');
    const setupActionGap = (() => {
      const transcript = document.querySelector('.setup-transcript');
      const assistant = Array.from(document.querySelectorAll('.setup-chat-message--assistant')).at(-1);
      const actions = document.querySelector('.setup-inline-actions');
      const content = assistant?.querySelector('.setup-sources')
        ?? assistant?.querySelector('.setup-plan-tags')
        ?? assistant?.querySelector('p');
      if (!transcript || !assistant || !actions || !content || actions.parentElement !== assistant) {
        throw new Error('Setup choices must follow the latest assistant response in the transcript.');
      }
      return actions.getBoundingClientRect().top - content.getBoundingClientRect().bottom;
    })();
    if (setupActionGap < 0 || setupActionGap >= 80) {
      throw new Error('Setup choices are too far from the latest assistant response: ' + setupActionGap);
    }
    const selectedChoice = document.querySelector('.setup-choice');
    const selectedChoiceText = selectedChoice.textContent?.trim();
    selectedChoice.click();
    await waitFor(() => document.getElementById('setup-draft').value === selectedChoiceText, 'choice filled setup draft');
    document.querySelector('.setup-form').requestSubmit();
    await waitFor(() => document.querySelector('.setup-plan .setup-action'), 'setup plan');
    const setupPlanGap = (() => {
      const assistant = Array.from(document.querySelectorAll('.setup-chat-message--assistant')).at(-1);
      const actions = document.querySelector('.setup-inline-actions');
      const content = assistant?.querySelector('.setup-sources')
        ?? assistant?.querySelector('.setup-plan-tags')
        ?? assistant?.querySelector('p');
      if (!assistant || !actions || !content || actions.parentElement !== assistant) {
        throw new Error('The Setup plan must follow the latest assistant response in the transcript.');
      }
      return actions.getBoundingClientRect().top - content.getBoundingClientRect().bottom;
    })();
    if (setupPlanGap < 0 || setupPlanGap >= 80) {
      throw new Error('The Setup plan is too far from the latest assistant response: ' + setupPlanGap);
    }
    const setupPlanText = Array.from(document.querySelectorAll('.setup-chat-message--assistant'))
      .at(-1)?.textContent?.trim() ?? '';
    if (!/Product manager/i.test(setupPlanText) || !/Behavioral interview/i.test(setupPlanText)) {
      throw new Error('The Setup plan did not identify the researched role and interview stage.');
    }
    if (/\b(question|scenario|rubric|competenc\w*|focus topic|focus area)\b/i.test(setupPlanText)) {
      throw new Error('The Setup plan revealed an upcoming question or focus area.');
    }
    document.querySelector('.setup-plan .setup-action').click();
    await waitFor(() => document.querySelector('.call-screen'), 'prepared interview', 1500);
    if (document.querySelector('.answer-content .activity-trace[aria-label="Interview activity"]')) {
      throw new Error('Preparation activity appeared in the call answer pane.');
    }
    const playButtonText = document.querySelector('.play-question')?.textContent?.trim();
    await waitFor(() => document.querySelector('.portrait-wrap--speaking'), 'initial question autoplay');
    await waitFor(() => !document.querySelector('.portrait-wrap--speaking'), 'initial question playback end');
    const recipientToggle = document.querySelector('.recipient-toggle');
    if (!(recipientToggle instanceof HTMLButtonElement)) {
      throw new Error('The recipient toggle is missing.');
    }
    const micNoteBeforeIdleToggle = document.querySelector('.mic-status p')?.textContent ?? '';
    recipientToggle.click();
    await waitFor(() => recipientToggle.textContent?.trim() === 'To: Coach', 'idle Coach recipient');
    if ((document.querySelector('.mic-status p')?.textContent ?? '') !== micNoteBeforeIdleToggle
      || /Microphone stopped/i.test(document.querySelector('.mic-status p')?.textContent ?? '')) {
      throw new Error('Switching recipients while the microphone was off changed its status.');
    }
    recipientToggle.click();
    await waitFor(() => recipientToggle.textContent?.trim() === 'To: Interviewer', 'idle Interviewer recipient');
    const preservedInterviewDraft = 'I led a team and shipped the project.';
    const preservedCoachDraft = 'How much context should I include?';
    fill('answer-draft', preservedInterviewDraft);
    installCaptureFixture(true, true);
    const answerMicButton = (text) => Array.from(document.querySelectorAll('.answer-compose-wrap .mic-link'))
      .find((button) => button.textContent?.trim() === text);
    answerMicButton('Use microphone').click();
    await waitFor(() => answerMicButton('Stop microphone'), 'active answer microphone');
    if (selectedCaptureDeviceId !== 'usb-device-2') {
      throw new Error('Practice microphone did not use the selected device.');
    }
    Array.from(document.querySelectorAll('.call-toolbar button'))
      .find((button) => button.textContent?.trim() === 'Settings')?.click();
    await waitFor(
      () => document.querySelector('.mic-status p')?.textContent?.includes('Stop the active microphone before'),
      'active answer capture Settings gate',
    );
    if (document.querySelector('.settings-screen') || !answerMicButton('Stop microphone')) {
      throw new Error('Opening Settings interrupted the active answer capture.');
    }
    if (recipientToggle.textContent?.trim() !== 'To: Interviewer') {
      throw new Error('The Interviewer recipient toggle is missing.');
    }
    recipientToggle.click();
    recipientToggle.click();
    await waitFor(
      () => recipientToggle.textContent?.trim() === 'To: Interviewer'
        && answerMicButton('Use microphone')
        && document.querySelector('#answer-draft')?.value?.includes(
          'Fixture transcript from ordered PCM frames.',
        ),
      'serialized recipient switches and completed answer capture',
    );
    if (!document.querySelector('#answer-draft')?.value?.startsWith(preservedInterviewDraft)) {
      throw new Error('Rapid recipient switches discarded the outgoing Interviewer draft.');
    }
    const micNoteBeforeIdleCoachSwitch = document.querySelector('.mic-status p')?.textContent ?? '';
    recipientToggle.click();
    await waitFor(
      () => recipientToggle.textContent?.trim() === 'To: Coach'
        && recipientToggle.getAttribute('aria-label')
          === 'Current recipient: Coach. Switch recipient to Interviewer.',
      'Coach recipient selection after capture',
    );
    if ((document.querySelector('.mic-status p')?.textContent ?? '') !== micNoteBeforeIdleCoachSwitch
      || document.querySelector('#answer-draft')?.value !== '') {
      throw new Error('Switching recipients while the microphone was off changed its status or draft.');
    }
    fill('answer-draft', preservedCoachDraft);
    recipientToggle.click();
    await waitFor(() => recipientToggle.textContent?.trim() === 'To: Interviewer', 'restored Interviewer recipient');
    const capturedInterviewDraft = document.querySelector('#answer-draft')?.value ?? '';
    if (!capturedInterviewDraft.startsWith(preservedInterviewDraft)
      || !capturedInterviewDraft.includes('Fixture transcript from ordered PCM frames.')) {
      throw new Error('The active microphone result did not stay in the Interviewer draft.');
    }
    recipientToggle.click();
    await waitFor(() => recipientToggle.textContent?.trim() === 'To: Coach', 'restored Coach recipient');
    if (document.querySelector('#answer-draft')?.value !== preservedCoachDraft) {
      throw new Error('Switching recipients changed the Coach draft.');
    }
    Array.from(document.querySelectorAll('.call-toolbar button'))
      .find((button) => button.textContent?.trim() === 'Settings')?.click();
    await waitFor(() => document.querySelector('.settings-screen'), 'call Settings screen');
    document.querySelector('.settings-brand-bar .brand').click();
    await waitFor(() => document.querySelector('.call-screen'), 'call after Settings');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const toolbarControlText = Array.from(document.querySelectorAll('.call-toolbar button'))
      .map((button) => button.textContent?.trim());
    if (toolbarControlText.includes('Mic') || toolbarControlText.includes('Type answer')) {
      throw new Error('Answer controls were duplicated in the call toolbar.');
    }
    if (document.querySelectorAll('.answer-compose-wrap .mic-link').length !== 1) {
      throw new Error('The answer composer must have one microphone control.');
    }
    const restoredRecipientToggle = document.querySelector('.recipient-toggle');
    if (restoredRecipientToggle?.textContent?.trim() !== 'To: Coach'
      || document.querySelector('#answer-draft')?.value !== preservedCoachDraft) {
      throw new Error('Returning from Settings changed the Coach recipient or draft.');
    }
    if (document.querySelector('.answer-composer .primary-button')?.textContent?.trim() !== 'Ask coach') {
      throw new Error('The Coach composer submit button has the wrong label.');
    }
    document.querySelector('.answer-composer .primary-button')?.click();
    await new Promise((resolve) => setTimeout(resolve, 450));
    await waitFor(() => document.querySelector('.coach-reply'), 'Coach reply');
    const coachReply = document.querySelector('.coach-reply .markdown-body')?.textContent?.trim() ?? '';
    const coachReplyButton = Array.from(document.querySelectorAll('.coach-reply button'))
      .find((button) => button.textContent?.includes('Hear reply'));
    coachReplyButton?.click();
    await waitFor(
      () => document.querySelector('.coach-reply button')?.textContent?.includes('Stop reply'),
      'Coach reply playback',
    );
    document.querySelector('.coach-reply button')?.click();
    await waitFor(
      () => document.querySelector('.coach-reply button')?.textContent?.includes('Hear reply'),
      'Coach reply cancellation',
    );
    recipientToggle.click();
    await waitFor(() => recipientToggle.textContent?.trim() === 'To: Interviewer', 'restored Interviewer recipient');
    const restoredInterviewDraft = document.getElementById('answer-draft')?.value ?? '';
    if (restoredInterviewDraft !== capturedInterviewDraft) {
      throw new Error('Coach routing changed the Interviewer draft.');
    }
    if (document.querySelector('.answer-composer .primary-button')?.textContent?.trim() !== 'Submit answer') {
      throw new Error('The unsaved Interviewer answer button has the wrong label.');
    }
    if (!slowProbeMode && document.querySelector('.feedback-actions button')) {
      throw new Error('Feedback action was visible before the answer was sent.');
    }
    const coachTurnsBeforeApproach = document.querySelectorAll('.coach-thread-turn').length;
    const approachButton = document.querySelector('.coach-approach button');
    if (!(approachButton instanceof HTMLButtonElement) || approachButton.textContent?.trim() !== 'Hear approach') {
      throw new Error('The Hear approach action is missing.');
    }
    approachButton.click();
    await waitFor(
      () => document.querySelectorAll('.coach-thread-turn').length === coachTurnsBeforeApproach
        && document.getElementById('coach-approach-text')?.textContent?.trim().length
        && document.querySelector('.coach-approach button')?.textContent?.includes('Stop approach'),
      'Coach approach reply',
    );
    if (recipientToggle.textContent?.trim() !== 'To: Interviewer'
      || document.getElementById('answer-draft')?.value !== capturedInterviewDraft) {
      throw new Error('Hear approach changed the recipient or the draft.');
    }
    document.querySelector('.coach-approach button')?.click();
    await waitFor(
      () => document.querySelector('.coach-approach button')?.textContent?.includes('Hear approach'),
      'Coach approach playback cancellation',
    );
    const firstSendButton = document.querySelector('.answer-composer .primary-button');
    const firstSendStartedAt = performance.now();
    const firstQuestion = document.querySelector('#question-title')?.textContent?.trim();
    const expectedFirstAdvance = slowProbeMode
      ? 'Walk me through a difficult trade-off you made.'
      : 'What did you decide, and why?';
    let activeCaptureSubmitted = false;
    if (slowProbeMode) {
      fill('answer-draft', '');
      installCaptureFixture(true, true);
      answerMicButton('Use microphone').click();
      await waitFor(() => answerMicButton('Stop microphone'), 'active microphone before Submit');
      firstSendButton.click();
      await waitFor(
        () => document.querySelector('#question-title')?.textContent?.trim() === firstQuestion
          && document.querySelector('#answer-draft')?.value?.includes(
            'Fixture transcript from ordered PCM frames.',
          ),
        'active microphone transcript submitted as the answer draft',
      );
      activeCaptureSubmitted = true;
    } else {
      firstSendButton.click();
    }
    await waitFor(
      () => document.querySelector('#question-title')?.textContent?.trim() === expectedFirstAdvance,
      'automatic Interviewer progression',
    );
    const firstSendElapsedMs = performance.now() - firstSendStartedAt;
    const answerSaved = Boolean(document.querySelector('.coach-evaluation'));
    if (!slowProbeMode) {
      await waitFor(() => {
        const status = document.querySelector('.coach-evaluation-status')?.textContent ?? '';
        const steps = document.querySelectorAll('.coach-evaluation .activity-trace__step');
        return status.includes('Coach evaluated your last answer') && steps.length > 0;
      }, 'Coach evaluation activity');
      const feedbackText = document.querySelector('.coach-evaluation .coach-feedback')?.textContent ?? '';
      if (!/The answer includes a specific detail\\.|Add one specific example from your experience\\./.test(feedbackText)
        || /Use the answer guide/i.test(document.querySelector('.answer-content')?.textContent ?? '')) {
        throw new Error('Coach feedback was missing or generic: ' + feedbackText);
      }
      await waitFor(() => document.querySelector('.portrait-wrap--speaking'), 'automatic follow-up playback');
    }
    if (slowProbeMode) {
      if (firstSendElapsedMs >= 3000) throw new Error('Send-to-Next exceeded 3000ms.');
      fill('answer-draft', 'I compared delivery time and reliability, then chose the safer rollout.');
      const secondSendButton = document.querySelector('.answer-composer .primary-button');
      const secondSendStartedAt = performance.now();
      secondSendButton.click();
      await waitFor(
        () => document.querySelector('#question-title')?.textContent?.trim() === 'How did you handle conflicting feedback?',
        'automatic base-question progression after second answer',
      );
      const secondSendElapsedMs = performance.now() - secondSendStartedAt;
      if (secondSendElapsedMs >= 3000) throw new Error('Second Send-to-Next exceeded 3000ms.');
      const question = document.querySelector('#question-title')?.textContent?.trim();
      document.querySelector('button.toolbar-button--danger').click();
      await waitFor(() => document.querySelector('#desktop-review-title'), 'Coach review');
      return {
        speechStatusText,
        maiVoiceAvailable,
        answerSaved,
        playButtonText,
        firstQuestion,
        secondBaseQuestion: 'Walk me through a difficult trade-off you made.',
        firstSendElapsedMs,
        secondSendElapsedMs,
        activeCaptureSubmitted,
        question,
        coachReview: document.querySelector('#desktop-review-title')?.textContent?.trim(),
        coachReply,
        restoredInterviewDraft,
      };
    }
    await waitFor(() => document.querySelector('#question-title')?.textContent?.trim() === 'What did you decide, and why?', 'Interviewer probe');
    await waitFor(() => {
      const status = document.querySelector('.coach-evaluation-status')?.textContent ?? '';
      return status.includes('Coach evaluated your last answer')
        && document.querySelectorAll('.coach-evaluation .activity-trace__step').length > 0;
    }, 'Coach evaluation activity');
    await waitFor(() => document.querySelector('.portrait-wrap--speaking'), 'next question autoplay');
    document.querySelector('.play-question').click();
    await waitFor(() => document.querySelector('.portrait-wrap--speaking'), 'manual question replay');
    const question = document.querySelector('#question-title')?.textContent?.trim();
    document.querySelector('button.toolbar-button--danger').click();
    await waitFor(() => document.querySelector('#desktop-review-title'), 'Coach review');
    return {
      speechStatusText,
      maiVoiceAvailable,
      answerSaved,
      playButtonText,
      question,
      coachReview: document.querySelector('#desktop-review-title')?.textContent?.trim(),
      coachReply,
      restoredInterviewDraft,
    };
  })()`, true);
  assert.equal(rendererFlow.speechStatusText, 'Fixture voice');
  assert.equal(rendererFlow.maiVoiceAvailable, true);
  assert.equal(rendererFlow.answerSaved, true);
  if (slowProbeSmokeMode) assert.equal(rendererFlow.activeCaptureSubmitted, true);
  assert.match(rendererFlow.coachReply, /short sentence/);
  assert.ok(rendererFlow.restoredInterviewDraft.startsWith('I led a team and shipped the project.'));
  assert.ok(rendererFlow.restoredInterviewDraft.includes('Fixture transcript from ordered PCM frames.'));
  assert.equal(rendererFlow.playButtonText, 'Play again');
  assert.ok(smokePrefetches.length > 0, 'The question buffer must start before automatic advancement.');
  assert.equal(smokePrefetches[0].status, 'completed');
  assert.ok(smokeSpeechRequests.some(({ voice, text, interviewId, role }) =>
    voice === 'en-US-Harper:MAI-Voice-2.1'
      && text === 'Tell me about a project you led.'
      && role === 'interviewer'
      && !interviewId));
  assert.ok(smokeSpeechRequests.some(({ voice, text, interviewId, role }) =>
    voice === 'en-US-Sage:MAI-Voice-2.1'
      && text === 'Your decision is clear. Add one result to show its impact.'
      && role === 'coach'
      && !interviewId));
  assert.ok(smokeSpeechRequests.some(({ voice, interviewId }) =>
    voice === 'en-US-Harper:MAI-Voice-2.1' && interviewId));
  assert.equal(smokeSpeechRequests.filter(({ text, interviewId }) =>
    text === 'Tell me about a project you led?' && interviewId).length, 1);
  if (!slowProbeSmokeMode) {
    assert.ok(smokeSpeechRequests.some(({ voice, interviewId }) =>
      voice === 'en-US-Sage:MAI-Voice-2.1' && interviewId));
    assert.equal(smokeSpeechRequests.filter(({ text, interviewId }) =>
      text === 'What did you decide, and why?' && interviewId).length, 2);
  }
  if (slowProbeSmokeMode) {
    assert.equal(rendererFlow.firstQuestion, 'Tell me about a project you led?');
    assert.equal(rendererFlow.secondBaseQuestion, 'Walk me through a difficult trade-off you made.');
    assert.equal(rendererFlow.question, 'How did you handle conflicting feedback?');
    assert.ok(rendererFlow.firstSendElapsedMs < 3000);
    assert.ok(rendererFlow.secondSendElapsedMs < 3000);
    console.log(
      `Slow-probe automatic progression: ${rendererFlow.firstSendElapsedMs.toFixed(1)} ms first, ` +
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
  window.setMinimumSize(760, 0);
  window.setSize(1280, 520);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const shortReviewLayout = await window.webContents.executeJavaScript(`(() => {
    const header = document.querySelector('.brand-bar');
    const controls = document.querySelector('.brand-bar .window-controls');
    const content = document.querySelector('.app-content');
    if (!(header instanceof HTMLElement)
      || !(controls instanceof HTMLElement)
      || !(content instanceof HTMLElement)) {
      return { error: 'Review title bar, window controls, or content area is missing.' };
    }
    if (innerHeight >= 600) {
      return { error: 'Review smoke did not use a short window height.', viewportHeight: innerHeight };
    }
    if (content.scrollHeight <= content.clientHeight) {
      return {
        error: 'Review content does not scroll at a short window height.',
        viewportHeight: innerHeight,
        contentScrollHeight: content.scrollHeight,
        contentClientHeight: content.clientHeight,
      };
    }
    content.scrollTop = content.scrollHeight;
    const headerRect = header.getBoundingClientRect();
    const controlsRect = controls.getBoundingClientRect();
    if (Math.abs(headerRect.top) > 1 || headerRect.bottom > innerHeight) {
      return {
        error: 'The review title bar moved out of view while content scrolled.',
        headerTop: headerRect.top,
        headerBottom: headerRect.bottom,
        viewportHeight: innerHeight,
      };
    }
    if (controlsRect.top < 0 || controlsRect.bottom > headerRect.bottom
      || controlsRect.bottom > innerHeight) {
      return {
        error: 'Window controls moved out of view while review content scrolled.',
        controlsTop: controlsRect.top,
        controlsBottom: controlsRect.bottom,
        headerBottom: headerRect.bottom,
        viewportHeight: innerHeight,
      };
    }
    if (content.scrollTop <= 0 || document.scrollingElement?.scrollTop !== 0) {
      return {
        error: 'Review content did not scroll inside the app shell.',
        contentScrollTop: content.scrollTop,
        documentScrollTop: document.scrollingElement?.scrollTop,
      };
    }
    const layout = {
      viewportHeight: innerHeight,
      headerTop: headerRect.top,
      controlsTop: controlsRect.top,
      contentScrollTop: content.scrollTop,
    };
    content.scrollTop = 0;
    return layout;
  })()`, true);
  assert.equal(shortReviewLayout.error, undefined, JSON.stringify(shortReviewLayout));
  assert.ok(shortReviewLayout.viewportHeight < 600);
  assert.ok(Math.abs(shortReviewLayout.headerTop) <= 1);
  assert.ok(shortReviewLayout.controlsTop >= 0);
  assert.ok(shortReviewLayout.contentScrollTop > 0);
  window.setMinimumSize(760, 640);
  window.setSize(1440, 960);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const secondStartWorked = await window.webContents.executeJavaScript(`(async () => {
    const waitFor = async (predicate, label) => {
      for (let attempt = 0; attempt < 400; attempt += 1) {
        if (predicate()) return true;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('Timed out waiting for ' + label + '.');
    };
    document.querySelector('.brand')?.click();
    await waitFor(() => document.querySelector('.app--setup'), 'Setup after the first interview');
    await waitFor(() => document.querySelector('.sample-button'), 'sample interview action');
    document.querySelector('.sample-button').click();
    await waitFor(() => document.querySelector('.call-screen'), 'second interview start');
    const title = document.querySelector('#question-title')?.textContent?.trim();
    const skip = Array.from(document.querySelectorAll('.answer-composer button'))
      .find((button) => button.textContent?.trim() === 'Skip question');
    if (!(skip instanceof HTMLButtonElement) || skip.disabled) {
      throw new Error('An unanswered question must offer an explicit Skip question action.');
    }
    if (Array.from(document.querySelectorAll('.answer-composer button'))
      .some((button) => button.textContent?.trim() === 'Next question')) {
      throw new Error('The composer must not ask the user to advance an answered question.');
    }
    skip.click();
    await waitFor(
      () => document.querySelector('#question-title')?.textContent?.trim() !== title,
      'explicit Skip question progression',
    );
    return true;
  })()`, true);
  assert.equal(secondStartWorked, true, 'A successful start must release Setup and preserve explicit Skip.');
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

  const endpoint = defaultProviderSettings.responsesEndpoint;
  const deployment = defaultProviderSettings.responsesDeployment;
  if (foundrySmokeMode && (!endpoint || !deployment || !process.env.INTERVIEW_COACH_FOUNDRY_API_KEY)) {
    throw new Error('Set the Foundry endpoint, deployment, and API key for the Foundry smoke.');
  }
  const useFoundry = foundrySmokeMode || (!smokeMode && Boolean(endpoint && deployment));
  backend = useFoundry ? 'foundry' : 'fixture';
  copilotSdkRuntime = new CopilotSdkRuntime({
    userDataPath: app.getPath('userData'),
    assetRoot: assetRoots.localRoot,
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    setupFailureLog,
    getBrowser: (_operation, conversationId) => researchBrowser?.forSetup(conversationId),
  });
  if ((smokeMode && !verificationScreenshotsMode) || foundrySmokeMode) {
    await copilotSdkRuntime.warmup();
  }
  const fixtureAdapters: AgentAdapters = createFixtureAgentAdapters({
    probeDelayMs: slowProbeSmokeMode ? 5_000 : 0,
    prefetchDelayMs: 300,
    coachReplyDelayMs: 300,
    markdownCoachReply: verificationScreenshotsMode,
  });
  agentRuntime = new AgentRuntime(assetStore, (request, activities) => {
    const settings = request.providerSettings;
    const { endpoint, deployment } = interviewInference(settings);
    if (!smokeMode && !request.sample && endpoint && deployment && (settings.modelProvider === 'custom' || copilotSdkRuntime)) {
      const captured = activeConnectionSecrets.get(request.interviewId)?.foundry;
      const decision = decisionConnection(activeConnectionSecrets.get(request.interviewId)?.decision);
      return {
        adapters: settings.modelProvider === 'custom' || isLoopbackFoundryEndpoint(endpoint)
          ? directChatAdapters({
              provider: settings.modelProvider === 'custom' ? 'custom' : undefined,
              wireApi: captured?.wireApi,
              headers: captured?.headers,
              endpoint: captured?.endpoint ?? endpoint,
              deployment: captured?.deployment ?? deployment,
              apiKey: captured?.key ?? '',
              setupFailureLog,
              activities,
              privateExcerpts: request.privateExcerpts,
              conversationId: request.setupConversationId,
              localWebSearch: settings.localManaged && settings.localWebSearch,
              exploredSources: request.exploredSources,
              searchContext: {
                company: request.publicContext.company,
                role: request.publicContext.role,
                interviewType: request.interviewType,
              },
              ...(decision
                ? {
                    decider: {
                      scopeId: request.interviewId,
                      ...decision,
                      cache: decisionCoverageCache,
                    },
                  }
                : {}),
            })
          : copilotSdkRuntime!.createAgentAdapters({
              foundrySearch: settings.foundrySearch,
              endpoint: captured?.endpoint ?? settings.responsesEndpoint,
              deployment: captured?.deployment ?? settings.responsesDeployment,
              apiKey: captured?.key ?? (foundrySmokeMode ? process.env.INTERVIEW_COACH_FOUNDRY_API_KEY ?? '' : ''),
              activities,
              privateExcerpts: request.privateExcerpts,
              conversationId: request.setupConversationId,
              exploredSources: request.exploredSources,
              searchContext: {
                company: request.publicContext.company,
                role: request.publicContext.role,
                interviewType: request.interviewType,
              },
              ...(decision
                ? {
                    decider: {
                      scopeId: request.interviewId,
                      ...decision,
                      cache: decisionCoverageCache,
                    },
                  }
                : {}),
            }),
        backend: 'foundry',
      };
    }
    return { adapters: fixtureAdapters, backend: 'fixture' };
  }, backend, (request) => {
    if (smokeMode || request.sample) return undefined;
    const secrets = activeConnectionSecrets.get(request.interviewId);
    const decision = decisionConnection(secrets?.decision);
    if (!decision) return undefined;
    return {
      ...decision,
      redact: [secrets?.foundry?.key, secrets?.speech?.key].filter((key): key is string => Boolean(key)),
    };
  });
}

function initializeLocalServices() {
  recordDiagnostic({
    component: 'provider',
    stage: 'initialize',
    outcome: 'started',
    reason: 'local_services_started',
  });
  initializeConnectionKeys();
  defaultProviderSettings = readProviderSettings(process.env);
  if (smokeMode) {
    foundryLocalChat = new FoundryLocalChatProvider({
      appDataPath: app.getPath('userData'),
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
    });
    foundryLocalSpeech = new FoundryLocalSpeech({
      appDataPath: app.getPath('userData'),
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      forceFixture: true,
      samplePcmPath: transcriptionSamplePath(),
    });
  } else {
    const workerPath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'foundry-local-worker.mjs',
    );
    const worker = utilityProcess.fork(
      workerPath,
      [`--options=${JSON.stringify({
        appDataPath: app.getPath('userData'),
        packaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        samplePcmPath: transcriptionSamplePath(),
      })}`],
      { serviceName: 'Foundry Local Speech' },
    );
    const foundryLocalClient = new FoundryLocalSpeechClient(worker as FoundryLocalWorkerProcess);
    foundryLocalSpeech = foundryLocalClient;
    foundryLocalChat = foundryLocalClient;
    recordDiagnostic({
      component: 'provider',
      stage: 'initialize',
      outcome: 'started',
      reason: 'foundry_local_initialization_started',
    });
    void foundryLocalSpeech.initialize().then(() => {
      recordDiagnostic({
        component: 'provider',
        stage: 'initialize',
        outcome: 'completed',
        reason: 'foundry_local_initialization_completed',
      });
    }, (error) => {
      recordDiagnostic({
        component: 'provider',
        stage: 'initialize',
        outcome: 'failed',
        reason: 'foundry_local_initialization_failed',
        error: diagnosticErrorSummary(error),
      });
    });
  }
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
  recordDiagnostic({
    component: 'provider',
    stage: 'initialize',
    outcome: 'completed',
    reason: 'local_services_initialized',
    details: {
      foundryConfigured: Boolean(
        defaultProviderSettings.responsesEndpoint && defaultProviderSettings.responsesDeployment,
      ),
      decisionConfigured: Boolean(
        defaultProviderSettings.decisionEndpoint && defaultProviderSettings.decisionDeployment,
      ),
      speechConfigured: Boolean(defaultProviderSettings.speechEndpoint),
    },
  });
}

async function showInitialNavigationFailure(window: BrowserWindow, failure: NavigationFailure) {
  if (window.isDestroyed()) return;
  window.show();
  const result = await dialog.showMessageBox(window, {
    type: 'error',
    title: 'Interview Coach could not load',
    message: 'Interview Coach could not finish loading.',
    detail: failure.message,
    buttons: ['Retry', 'Quit'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (result.response === 1) {
    app.quit();
    return;
  }
  try {
    await window.loadURL(APP_URL);
  } catch (error) {
    await showInitialNavigationFailure(window, {
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

async function runFoundrySmoke() {
  const interviewId = `foundry-smoke-${randomUUID()}`;
  let closed = false;
  try {
    const prepared = await agentRuntime.prepare({
      interviewId,
      publicContext: { company: 'Example Corporation', role: 'Product manager' },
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
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.ico')
    : path.join(process.cwd(), 'assets', 'app.ico');
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: verificationScreenshotsMode ? 320 : 760,
    minHeight: 640,
    icon: iconPath,
    show: false,
    backgroundColor: '#101817',
    ...(process.platform === 'win32' ? { frame: false } : {}),
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  researchBrowser = new EmbeddedResearchBrowser(mainWindow);
  researchBrowser.onExplore = (conversationId, page) => {
    const research = setupResearchFor(conversationId);
    research.explored.delete(page.url);
    research.explored.set(page.url, { title: page.title, text: page.text, truncated: page.truncated });
    if (research.explored.size > 10) research.explored.delete(research.explored.keys().next().value!);
    research.read.add(page.url);
    research.unreadable.delete(page.url);
    sendSetupResearch(conversationId);
  };

  const contents = mainWindow.webContents;
  const readyToShow = new Promise<void>((resolve) => {
    mainWindow?.once('ready-to-show', () => {
      mainWindow?.show();
      resolve();
    });
  });
  const navigationRecovery = new InitialNavigationRecovery({
    load: () => mainWindow!.loadURL(APP_URL),
    terminalFailure: (failure) => {
      recordDiagnostic({
        component: 'window',
        stage: 'navigation',
        outcome: 'failed',
        reason: 'initial_navigation_failed',
        details: { errorCode: failure.errorCode ?? null },
      });
      if (smokeMode || foundryCaptureSmokeMode) finishSmoke(new Error(failure.message));
      else void showInitialNavigationFailure(mainWindow!, failure);
    },
  });
  const sendWindowState = () => {
    if (contents.isDestroyed()) return;
    const reply = windowStateReply();
    assertWindowStateReply(reply);
    contents.send('window.stateChanged', reply);
  };
  mainWindow.on('maximize', sendWindowState);
  mainWindow.on('unmaximize', sendWindowState);
  mainWindow.on('minimize', sendWindowState);
  mainWindow.on('restore', sendWindowState);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, targetUrl) => {
    event.preventDefault();
    if (!isTrustedContents(contents)) return;
    const externalUrl = validateExternalUrl(targetUrl);
    if (externalUrl) void shell.openExternal(externalUrl).catch(() => {});
  });
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('did-start-navigation', () => navigationRecovery.navigationStarted());
  contents.on('did-navigate', () => navigationRecovery.pageCommitted());
  contents.on('did-finish-load', () => navigationRecovery.pageLoaded());
  contents.on('render-process-gone', (_event, details) => {
    recordDiagnostic({
      component: 'renderer',
      stage: 'process',
      outcome: 'failed',
      reason: 'renderer_process_gone',
      details: { exitCode: details.exitCode },
    });
    navigationRecovery.rendererFailed(details.reason);
  });
  contents.on('did-fail-load', (_event, errorCode, errorDescription, _validatedUrl, isMainFrame) => {
    if (!isMainFrame) return;
    recordDiagnostic({
      component: 'window',
      stage: 'navigation',
      outcome: 'failed',
      reason: 'did_fail_load',
      details: { errorCode },
    });
    navigationRecovery.loadFailed(errorCode, errorDescription);
  });
  const recoverNetworkService = (
    _event: Electron.Event,
    details: Electron.Details,
  ) => {
    recordDiagnostic({
      component: 'window',
      stage: 'child_process',
      outcome: 'failed',
      reason: 'chromium_child_process_gone',
      details: { exitCode: details.exitCode ?? null },
    });
    navigationRecovery.networkServiceFailed(details.serviceName);
  };
  app.on('child-process-gone', recoverNetworkService);
  mainWindow.once('closed', () => app.off('child-process-gone', recoverNetworkService));

  if (smokeMode) {
    smokeTimeout = setTimeout(() => finishSmoke(new Error('Timed out waiting for the Electron smoke check.')), 45_000);
  }
  try {
    const loaded = await navigationRecovery.start();
    if (!loaded) return;
    await readyToShow;
    recordDiagnostic({
      component: 'window',
      stage: 'load',
      outcome: 'completed',
      reason: 'window_ready',
    });
    if (verificationScreenshotsMode) await runVerificationScreenshots(mainWindow);
    else if (setupChatSmokeMode) await runSetupChatSmoke(mainWindow);
    else if (smokeMode && setupCueScreenshotMode) await runSetupCueScreenshot(mainWindow);
    else if (smokeMode && callScreenScreenshotMode) await runCallScreenScreenshot(mainWindow);
    else if (smokeMode) await runSmoke(mainWindow);
    else if (foundryCaptureSmokeMode) await runFoundryCaptureSmoke(mainWindow);
    finishSmoke();
  } catch (error) {
    recordDiagnostic({
      component: 'window',
      stage: 'load',
      outcome: 'failed',
      reason: 'window_load_failed',
      error: diagnosticErrorSummary(error),
    });
    if (smokeMode || foundryCaptureSmokeMode) finishSmoke(error);
    else console.error('Could not load Interview Coach:', error);
  }
}

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  recordDiagnostic({
    component: 'app',
    stage: 'ready',
    outcome: 'completed',
    reason: 'electron_ready',
  });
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
        samplePcmPath: transcriptionSamplePath(),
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
  if (foundryCaptureSmokeMode) {
    smokeTimeout = setTimeout(
      () => finishSmoke(new Error('Timed out waiting for packaged capture-path PCM inference.')),
      2 * 60 * 60_000,
    );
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
  initializeLocalServices();
  protocol.handle('app', serveRenderer);
  recordDiagnostic({
    component: 'runtime',
    stage: 'initialize',
    outcome: 'started',
    reason: 'agent_runtime_started',
  });
  agentRuntimeReady = initializeAgentRuntime();
  void agentRuntimeReady.then(() => {
    recordDiagnostic({
      component: 'runtime',
      stage: 'initialize',
      outcome: 'completed',
      reason: 'agent_runtime_ready',
      details: { backend },
    });
  }, (error) => {
    recordDiagnostic({
      component: 'runtime',
      stage: 'initialize',
      outcome: 'failed',
      reason: 'agent_runtime_failed',
      error: diagnosticErrorSummary(error),
    });
  });
  registerIpcHandlers();
  if (smokeMode || foundrySmokeMode) await agentRuntimeReady;
  else void agentRuntimeReady.catch((error) => {
    console.error('Could not initialize Interview Coach:', error);
    app.quit();
  });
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
  if (smokeMode || foundrySmokeMode || foundryLocalSmokeMode || foundryCaptureSmokeMode
    || secretStoreSmokeMode || speechSmokeMode) finishSmoke(error);
  else {
    recordDiagnostic({
      component: 'app',
      stage: 'start',
      outcome: 'failed',
      reason: 'app_start_failed',
      error: diagnosticErrorSummary(error),
    });
    console.error('Could not start Interview Coach:', error);
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (speechCaptureManager) void speechCaptureManager.cancelActive().finally(() => app.quit());
  else app.quit();
});

app.on('before-quit', (event) => {
  decisionCoverageCache.clearAll();
  if (copilotSdkRuntime && !copilotQuitDone) {
    event.preventDefault();
    copilotQuitDone = true;
    void copilotSdkRuntime.close().finally(() => app.quit());
  }
});

app.on('will-quit', () => {
  void foundryLocalSpeech?.close();
  foundryLocalChat?.close();
});
