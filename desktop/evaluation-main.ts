import { access, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compareEvaluationReports,
  ensureScenarioSource,
  loadComparisonRun,
  runEvaluation,
  WindowsEvaluationCredentials,
  writeComparison,
} from './evaluation/runner';
import type { EvaluationScenarioSet, EvaluationVariant } from './evaluation/contracts';
import { createDashboardPreflight, startEvaluationDashboard } from './evaluation/dashboard';
import { readBrowserPage } from './browser-page-reader';

type EvaluationConfig = {
  foundry?: { endpoint?: string; deployment?: string };
  decision?: { enabled?: boolean; endpoint?: string; deployment?: string };
  assets?: { baseline?: string; candidate?: string };
  scenarioSet?: EvaluationScenarioSet;
  protocolMode?: 'automatic' | 'manual';
  maxProtocolPasses?: number;
};

type ResumeSettings = {
  endpoint?: string;
  deployment?: string;
  decisionEnabled?: boolean;
  decisionEndpoint?: string;
  decisionDeployment?: string;
  scenarioSet?: string;
  variant?: EvaluationVariant;
  sourceRoot?: string;
  maxTurns?: number;
};

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function parseArgs(argv: readonly string[]) {
  const command = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'run';
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = command === argv[0] ? 1 : 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) throw new TypeError(`Unexpected argument: ${arg}`);
    const [name, inlineValue] = arg.slice(2).split('=', 2);
    if (/(?:api.?key|secret|token|password)/i.test(name)) {
      throw new TypeError('Do not pass credentials as command arguments.');
    }
    if (inlineValue !== undefined) values.set(name, inlineValue);
    else if (['decision-enabled', 'live-run', 'manual-protocol'].includes(name)) flags.add(name);
    else {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new TypeError(`Missing value for --${name}.`);
      values.set(name, value);
      index += 1;
    }
  }
  return { command, values, flags };
}

function integerOption(value: string | undefined, fallback: number, label: string) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new TypeError(`${label} must be an integer.`);
  return parsed;
}

function resolvePath(value: string | undefined, fallback: string) {
  return path.resolve(repositoryRoot, value ?? fallback);
}

function selectedScenarioSet(value: string | undefined): EvaluationScenarioSet {
  if (value === 'v1' || value === 'focused-v1') return value;
  throw new TypeError('Scenario set must be v1 or focused-v1.');
}

async function loadConfig(configPath: string): Promise<EvaluationConfig> {
  try {
    await access(configPath);
  } catch {
    return {};
  }
  const parsed = JSON.parse(await readFile(configPath, 'utf8')) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('Evaluation config must be a JSON object.');
  }
  const containsCredentialField = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.some(containsCredentialField);
    return Object.entries(value).some(([key, item]) =>
      /(?:api.?key|secret|token|password)/i.test(key) || containsCredentialField(item));
  };
  if (containsCredentialField(parsed)) {
    throw new TypeError('Remove credential fields from the evaluation config.');
  }
  const config = parsed as EvaluationConfig;
  if (config.protocolMode !== undefined
    && config.protocolMode !== 'automatic' && config.protocolMode !== 'manual') {
    throw new TypeError('Evaluation protocolMode must be automatic or manual.');
  }
  if (config.maxProtocolPasses !== undefined
    && (!Number.isInteger(config.maxProtocolPasses)
      || config.maxProtocolPasses < 1 || config.maxProtocolPasses > 256)) {
    throw new TypeError('Evaluation maxProtocolPasses must be an integer from 1 to 256.');
  }
  return config;
}

async function loadResumeSettings(workspace: string, runId: string | undefined): Promise<ResumeSettings | null> {
  if (!runId) return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(runId)) {
    throw new TypeError('Run ID is invalid.');
  }
  try {
    const manifest = JSON.parse(await readFile(
      path.join(workspace, 'results', runId, 'run.json'),
      'utf8',
    )) as unknown;
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new TypeError('Saved evaluation run manifest is invalid.');
    }
    const value = manifest as Record<string, unknown>;
    if (value.runId !== runId || value.schemaVersion !== 'interview-coach-run/v1') {
      throw new TypeError('Saved evaluation run manifest is invalid.');
    }
    return {
      ...(typeof value.endpoint === 'string' ? { endpoint: value.endpoint } : {}),
      ...(typeof value.deployment === 'string' ? { deployment: value.deployment } : {}),
      ...(typeof value.decisionEnabled === 'boolean' ? { decisionEnabled: value.decisionEnabled } : {}),
      ...(typeof value.decisionEndpoint === 'string' ? { decisionEndpoint: value.decisionEndpoint } : {}),
      ...(typeof value.decisionDeployment === 'string' ? { decisionDeployment: value.decisionDeployment } : {}),
      ...(value.scenarioSet === 'v1' || value.scenarioSet === 'focused-v1'
        ? { scenarioSet: value.scenarioSet }
        : {}),
      ...(value.variant === 'baseline' || value.variant === 'candidate' ? { variant: value.variant } : {}),
      ...(typeof value.sourceRoot === 'string' ? { sourceRoot: value.sourceRoot } : {}),
      ...(Number.isInteger(value.maxTurns) ? { maxTurns: Number(value.maxTurns) } : {}),
    };
  } catch {
    throw new Error('The saved evaluation run configuration could not be read.');
  }
}

function safeConnectionMessage(error: unknown) {
  const code = error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code)
    : '';
  const messages: Record<string, string> = {
    endpoint_invalid: 'The endpoint is invalid. Set a valid HTTPS Foundry endpoint.',
    key_required: 'No saved credential exists for this endpoint.',
    store_unavailable: 'Windows Credential Manager is unavailable.',
    access_denied: 'Windows denied access to the saved credential.',
    timeout: 'Windows Credential Manager timed out.',
    provider_unavailable: 'The provider connection is unavailable.',
  };
  return messages[code] ?? 'Credential resolution failed.';
}

async function main(argv: readonly string[]) {
  const { command, values, flags } = parseArgs(argv);
  const configPath = resolvePath(values.get('config'), 'evaluation\\evaluation.config.json');
  const config = await loadConfig(configPath);
  const workspace = resolvePath(values.get('workspace'), 'evaluation');
  const resumeRunId = command === 'run' ? values.get('resume') : undefined;
  const resumeSettings = await loadResumeSettings(workspace, resumeRunId);
  const scenarioSet = selectedScenarioSet(
    values.get('scenario-set') ?? resumeSettings?.scenarioSet ?? config.scenarioSet ?? 'v1',
  );
  const endpoint = values.get('endpoint')
    ?? process.env.INTERVIEW_COACH_FOUNDRY_ENDPOINT
    ?? config.foundry?.endpoint
    ?? resumeSettings?.endpoint
    ?? '';
  const deployment = values.get('deployment')
    ?? process.env.INTERVIEW_COACH_FOUNDRY_DEPLOYMENT
    ?? config.foundry?.deployment
    ?? resumeSettings?.deployment
    ?? '';
  const decisionEnabled = flags.has('decision-enabled')
    || config.decision?.enabled === true
    || (config.decision?.enabled === undefined && resumeSettings?.decisionEnabled === true);
  const decisionEndpoint = values.get('decision-endpoint')
    ?? process.env.INTERVIEW_COACH_DECISION_ENDPOINT
    ?? config.decision?.endpoint
    ?? resumeSettings?.decisionEndpoint
    ?? '';
  const decisionDeployment = values.get('decision-deployment')
    ?? process.env.INTERVIEW_COACH_DECISION_DEPLOYMENT
    ?? config.decision?.deployment
    ?? resumeSettings?.decisionDeployment
    ?? '';
  const scriptPath = path.join(repositoryRoot, 'desktop', 'windows-secret-store.ps1');
  const credentials = new WindowsEvaluationCredentials(scriptPath);

  if (command === 'preflight') {
    if (!endpoint || !deployment) {
      console.log(JSON.stringify({
        ready: false,
        message: 'Set the Foundry endpoint and deployment in evaluation.config.json or with --endpoint and --deployment.',
        decisionEnabled,
      }, null, 2));
      return;
    }
    if (decisionEnabled && (!decisionEndpoint || !decisionDeployment)) {
      console.log(JSON.stringify({
        ready: false,
        message: 'Set the Decision endpoint and deployment, or disable Decision.',
        decisionEnabled,
      }, null, 2));
      return;
    }
    const status = await credentials.preflight(endpoint, {
      endpoint: decisionEndpoint,
      enabled: decisionEnabled,
    });
    console.log(JSON.stringify({
      ready: status.foundryConfigured && (!decisionEnabled || status.decisionConfigured),
      foundryConfigured: status.foundryConfigured,
      foundryError: status.foundryError,
      decisionEnabled: status.decisionEnabled,
      decisionConfigured: status.decisionConfigured,
      decisionError: status.decisionError,
    }, null, 2));
    return;
  }

  if (command === 'compare') {
    const workspace = resolvePath(values.get('workspace'), 'evaluation');
    const baselineIds = (values.get('baseline') ?? '').split(',').filter(Boolean);
    const candidateIds = (values.get('candidate') ?? '').split(',').filter(Boolean);
    if (!baselineIds.length || !candidateIds.length) {
      throw new TypeError('Give --baseline and --candidate run IDs. Use commas for repeated runs.');
    }
    const baseline = await Promise.all(baselineIds.map((id) => loadComparisonRun(workspace, id)));
    const candidate = await Promise.all(candidateIds.map((id) => loadComparisonRun(workspace, id)));
    const comparison = compareEvaluationReports(baseline, candidate);
    const reportId = await writeComparison(workspace, comparison);
    console.log(JSON.stringify({ reportId, reportPath: path.join(workspace, 'reports', `${reportId}.md`) }, null, 2));
    return;
  }

  const scenarioRoot = path.join(repositoryRoot, 'evaluation', 'scenarios');
  const scenarioDirectory = path.join(scenarioRoot, scenarioSet);
  const scenarioDirectories = {
    v1: path.join(scenarioRoot, 'v1'),
    'focused-v1': path.join(scenarioRoot, 'focused-v1'),
  };
  const dashboardDirectory = path.join(repositoryRoot, 'evaluation', 'dashboard');
  const dashboardPort = integerOption(values.get('dashboard-port'), 4178, 'Dashboard port');
  if (command === 'dashboard') {
    const liveRun = flags.has('live-run');
    let credentialStatus: Awaited<ReturnType<typeof credentials.preflight>> | null = null;
    if (!liveRun && endpoint && deployment) {
      credentialStatus = await credentials.preflight(endpoint, {
        endpoint: decisionEndpoint,
        enabled: decisionEnabled,
      });
    }
    const preflight = createDashboardPreflight({
      endpointConfigured: !!endpoint,
      deploymentConfigured: !!deployment,
      credentialAvailable: credentialStatus?.foundryConfigured ?? null,
      decisionEnabled,
      decisionEndpointConfigured: !!decisionEndpoint,
      decisionDeploymentConfigured: !!decisionDeployment,
      decisionCredentialAvailable: decisionEnabled
        ? credentialStatus?.decisionConfigured ?? null
        : true,
    });
    const dashboard = await startEvaluationDashboard({
      workspace,
      scenarioDirectory,
      scenarioDirectories,
      scenarioSet,
      staticDirectory: dashboardDirectory,
      preflight,
      port: dashboardPort,
      runId: values.get('run'),
      liveRun,
    });
    console.log(JSON.stringify({
      dashboardUrl: dashboard.url,
      preflight: liveRun
        ? 'active run readiness; stored credential status unavailable'
        : preflight.ready ? 'ready' : 'blocked',
    }, null, 2));
    await new Promise<void>((resolve, reject) => {
      let closing = false;
      const shutdown = () => {
        if (closing) return;
        closing = true;
        void dashboard.close().then(resolve, reject);
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    });
    return;
  }

  if (command !== 'run') throw new TypeError('Use preflight, run, or compare.');
  if (!process.versions.electron) throw new TypeError('Run evaluation with npm run evaluation:run.');
  if (!endpoint || !deployment) {
    throw new TypeError('Set the Foundry endpoint and deployment in evaluation.config.json or with --endpoint and --deployment.');
  }
  if (decisionEnabled && (!decisionEndpoint || !decisionDeployment)) {
    throw new TypeError('Set the Decision endpoint and deployment, or disable Decision.');
  }

  const variant = (values.get('variant') ?? resumeSettings?.variant ?? 'baseline') as EvaluationVariant;
  if (variant !== 'baseline' && variant !== 'candidate') throw new TypeError('Variant must be baseline or candidate.');
  const sourceSetting = values.get('source-root')
    ?? resumeSettings?.sourceRoot
    ?? (variant === 'baseline' ? config.assets?.baseline : config.assets?.candidate)
    ?? 'agent-assets';
  const sourceRoot = path.resolve(repositoryRoot, sourceSetting);
  await ensureScenarioSource(sourceRoot);
  const runId = resumeRunId ?? randomUUID();
  const protocolDirectory = resolvePath(values.get('protocol-dir'), path.relative(repositoryRoot, workspace));
  const maxTurns = integerOption(values.get('max-turns'), resumeSettings?.maxTurns ?? 3, 'Max turns');
  const concurrency = integerOption(values.get('concurrency'), 3, 'Concurrency');
  const waitTimeoutMs = integerOption(values.get('wait-timeout-ms'), 0, 'Wait timeout');
  const maxProtocolPasses = integerOption(
    values.get('max-passes'),
    config.maxProtocolPasses ?? 128,
    'Max protocol passes',
  );
  const scenarioIds = values.has('scenario-ids')
    ? (values.get('scenario-ids') ?? '').split(',').map((id) => id.trim()).filter(Boolean)
    : undefined;
  let resolved;
  try {
    resolved = await credentials.resolve(endpoint, {
      endpoint: decisionEndpoint,
      enabled: decisionEnabled,
    });
  } catch (error) {
    throw new Error(safeConnectionMessage(error));
  }
  const secretValues = [resolved.foundryKey, resolved.decisionKey ?? ''].filter(Boolean);
  const dashboard = await startEvaluationDashboard({
    workspace,
    scenarioDirectory,
    scenarioDirectories,
    scenarioSet,
    staticDirectory: dashboardDirectory,
    preflight: createDashboardPreflight({
      endpointConfigured: true,
      deploymentConfigured: true,
      credentialAvailable: true,
      decisionEnabled,
      decisionEndpointConfigured: !decisionEnabled || !!decisionEndpoint,
      decisionDeploymentConfigured: !decisionEnabled || !!decisionDeployment,
      decisionCredentialAvailable: !decisionEnabled || !!resolved.decisionKey,
    }),
    port: dashboardPort,
    runId,
    liveRun: true,
  });
  console.error(`Live evaluation dashboard: ${dashboard.url}`);
  let report;
  try {
    report = await runEvaluation({
      repositoryRoot,
      workspace,
      protocolDirectory,
      variant,
      sourceRoot,
      endpoint,
      deployment,
      decisionEnabled,
      ...(decisionEnabled ? { decisionEndpoint, decisionDeployment } : {}),
      maxTurns,
      concurrency,
      waitTimeoutMs,
      manualProtocol: flags.has('manual-protocol') || config.protocolMode === 'manual',
      maxProtocolPasses,
      scenarioIds,
      scenarioSet,
      runId,
      resume: !!resumeRunId,
      credentials: resolved,
      secretValues,
      readBrowserPage,
    });
  } finally {
    await dashboard.close();
  }
  console.log(JSON.stringify({
    runId: report.runId,
    status: report.status,
    reportPath: path.join(workspace, 'reports', `${report.runId}.md`),
    protocolDirectory: report.protocolDirectory,
    pending: report.scenarioResults
      .filter(({ status }) => status === 'awaiting_copilot')
      .map(({ scenarioId, pendingRequestId }) => ({
        scenarioId,
        requestId: pendingRequestId,
        requestPath: pendingRequestId
          ? path.join(report.protocolDirectory, 'copilot', 'requests', `${pendingRequestId}.json`)
          : null,
        responsePath: pendingRequestId
          ? path.join(report.protocolDirectory, 'copilot', 'responses', `${pendingRequestId}.json`)
          : null,
      })),
  }, null, 2));
}

async function start() {
  const electron = process.versions.electron ? await import('electron') : undefined;
  if (electron) {
    electron.app.on('window-all-closed', () => {});
    await electron.app.whenReady();
  }
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Evaluation command failed.');
    process.exitCode = 1;
  } finally {
    electron?.app.exit(Number(process.exitCode ?? 0));
  }
}

void start();
