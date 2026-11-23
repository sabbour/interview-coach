import { app } from 'electron';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConnectionKeyError, ConnectionKeyManager, requireConnectionKey } from './connection-keys';
import { WindowsCredentialSecretStore } from './secret-store';
import { diagnosticArguments, runFoundryDiagnostic } from './foundry-diagnostic';

async function main() {
  let profile: string | undefined;
  let exitCode = 1;
  let stage = 'arguments';
  try {
    const options = diagnosticArguments(process.argv.slice(2));
    stage = 'temporary_profile';
    profile = mkdtempSync(path.join(os.tmpdir(), 'interview-coach-diagnostic-'));
    app.setPath('userData', profile);
    app.setPath('sessionData', profile);
    await app.whenReady();
    stage = 'credential';
    const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..',
      'desktop', 'windows-secret-store.ps1');
    const apiKey = options.dryRun ? 'fixture-key' : requireConnectionKey(
      await new ConnectionKeyManager(new WindowsCredentialSecretStore(scriptPath))
        .resolve('foundry', options.endpoint),
    );
    stage = 'request';
    const result = await runFoundryDiagnostic({
      ...options,
      apiKey,
      ...(options.dryRun ? {
        fetch: async () => new Response(JSON.stringify({
          object: 'response', status: 'completed', output: [], output_text: 'ok',
        }), { status: 200, headers: { 'content-type': 'application/json' } }),
      } : {}),
    });
    console.log(JSON.stringify({ mode: options.dryRun ? 'synthetic' : 'live', ...result }));
    exitCode = result.failure === null ? 0 : 1;
  } catch (error) {
    console.error(JSON.stringify({
      failure: stage, code: error instanceof ConnectionKeyError ? error.code : 'diagnostic_failed',
    }));
    if (stage === 'arguments') {
      console.error('Use --dry-run or --approve-one-foundry-request with --endpoint=URL and --deployment=NAME.');
    }
  } finally {
    if (profile) {
      try {
        rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        console.error('The temporary diagnostic profile could not be removed.');
        exitCode = 1;
      }
    }
    app.exit(exitCode);
  }
}

void main();
