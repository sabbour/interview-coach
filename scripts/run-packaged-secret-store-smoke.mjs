import { spawnSync } from 'node:child_process';
import path from 'node:path';

const executable = path.resolve('release', 'win-arm64-unpacked', 'Interview Coach.exe');
const result = spawnSync(executable, ['--secret-store-smoke'], {
  encoding: 'utf8',
  shell: false,
  timeout: 30_000,
  windowsHide: true,
});

if (result.error || result.status !== 0
  || result.stdout.trim() !== 'Windows Credential Manager smoke passed.') {
  console.error('Packaged Windows Credential Manager smoke failed.');
  process.exitCode = 1;
} else {
  console.log('Packaged Windows Credential Manager smoke passed.');
}
