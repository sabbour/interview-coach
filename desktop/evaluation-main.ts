import { access, readFile } from 'node:fs/promises';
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
import type { EvaluationVariant } from './evaluation/contracts';

type EvaluationConfig = {
  foundry?: { endpoint?: string; deployment?: string };
  decision?: { enabled?: boolean; endpoint?: string; deployment?: string };
  assets?: { baseline?: string; candidate?: string };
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
    else if (['decision-enabled'].includes(name)) flags.add(name);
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
  return parsed as EvaluationConfig;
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
  const endpoint = values.get('endpoint')
    ?? process.env.INTERVIEW_COACH_FOUNDRY_ENDPOINT
    ?? config.foundry?.endpoint
    ?? '';
  const deployment = values.get('deployment')
    ?? process.env.INTERVIEW_COACH_FOUNDRY_DEPLOYMENT
    ?? config.foundry?.deployment
    ?? '';
  const decisionEnabled = flags.has('decision-enabled') || config.decision?.enabled === true;
  const decisionEndpoint = values.get('decision-endpoint')
    ?? process.env.INTERVIEW_COACH_DECISION_ENDPOINT
    ?? config.decision?.endpoint
    ?? '';
  const decisionDeployment = values.get('decision-deployment')
    ?? process.env.INTERVIEW_COACH_DECISION_DEPLOYMENT
    ?? config.decision?.deployment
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

  if (command !== 'run') throw new TypeError('Use preflight, run, or compare.');
  if (!endpoint || !deployment) {
    throw new TypeError('Set the Foundry endpoint and deployment in evaluation.config.json or with --endpoint and --deployment.');
  }
  if (decisionEnabled && (!decisionEndpoint || !decisionDeployment)) {
    throw new TypeError('Set the Decision endpoint and deployment, or disable Decision.');
  }

  const variant = (values.get('variant') ?? 'baseline') as EvaluationVariant;
  if (variant !== 'baseline' && variant !== 'candidate') throw new TypeError('Variant must be baseline or candidate.');
  const sourceSetting = values.get('source-root')
    ?? (variant === 'baseline' ? config.assets?.baseline : config.assets?.candidate)
    ?? 'agent-assets';
  const sourceRoot = path.resolve(repositoryRoot, sourceSetting);
  await ensureScenarioSource(sourceRoot);
  const workspace = resolvePath(values.get('workspace'), 'evaluation');
  const protocolDirectory = resolvePath(values.get('protocol-dir'), path.relative(repositoryRoot, workspace));
  const maxTurns = integerOption(values.get('max-turns'), 3, 'Max turns');
  const concurrency = integerOption(values.get('concurrency'), 3, 'Concurrency');
  const waitTimeoutMs = integerOption(values.get('wait-timeout-ms'), 0, 'Wait timeout');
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
  const report = await runEvaluation({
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
    runId: values.get('resume'),
    credentials: resolved,
    secretValues,
  });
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

void main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Evaluation command failed.');
  process.exitCode = 1;
});
