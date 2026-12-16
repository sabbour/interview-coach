import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageCopilotRuntime } from './ensure-copilot-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const archIndex = process.argv.indexOf('--arch');
const arch = archIndex >= 0 ? process.argv[archIndex + 1] : null;
const target = arch === 'arm64' ? 'win32-arm64' : arch === 'x64' ? 'win32-x64' : null;
if (!target) {
  console.error('Usage: node scripts/build-windows-installer.mjs --arch arm64|x64 [--dir]');
  process.exit(1);
}

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: {
      ...process.env,
      CSC_IDENTITY_AUTO_DISCOVERY: 'false',
      CSC_LINK: '',
      WIN_CSC_LINK: '',
    },
    shell: false,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(process.execPath, ['scripts/ensure-foundry-local-runtime.mjs', '--target', target]);
await stageCopilotRuntime(target);

const builder = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
const args = [builder, '--win', `--${arch}`, '--publish', 'never'];
if (process.argv.includes('--dir')) args.push('--dir');
run(process.execPath, args);
