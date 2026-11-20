import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const executable = path.join(root, 'release', 'win-arm64-unpacked', 'Interview Coach.exe');

function run(args, closePipes) {
  return new Promise((resolve, reject) => {
    const profile = mkdtempSync(path.join(tmpdir(), 'interview-coach-smoke-'));
    const child = spawn(executable, [...args, `--user-data-dir=${profile}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let errorOutput = '';
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('Packaged smoke timed out.'));
    }, 90_000);

    child.stdout.on('error', () => {});
    child.stderr.on('error', () => {});
    if (closePipes) {
      child.stdout.destroy();
      child.stderr.destroy();
    } else {
      child.stdout.setEncoding('utf8').on('data', (text) => { output += text; });
      child.stderr.setEncoding('utf8').on('data', (text) => { errorOutput += text; });
    }

    child.once('error', (error) => {
      clearTimeout(timeout);
      rmSync(profile, { recursive: true, force: true });
      reject(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timeout);
      rmSync(profile, { recursive: true, force: true });
      resolve({ code, signal, output, errorOutput });
    });
  });
}

function runNormal() {
  return new Promise((resolve, reject) => {
    const profile = mkdtempSync(path.join(tmpdir(), 'interview-coach-launch-'));
    const child = spawn(executable, [`--user-data-dir=${profile}`], {
      stdio: 'ignore',
      windowsHide: true,
    });
    let stopping = false;
    const cleanup = () => rmSync(profile, { recursive: true, force: true });
    const timeout = setTimeout(() => {
      stopping = true;
      child.kill();
      setTimeout(() => {
        if (child.exitCode === null) reject(new Error('Normal launch did not stop after its health check.'));
      }, 5_000);
    }, 3_000);

    child.once('error', (error) => {
      clearTimeout(timeout);
      cleanup();
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timeout);
      cleanup();
      if (!stopping) {
        reject(new Error(`Normal launch exited during its health check with code ${code}.`));
      } else {
        resolve();
      }
    });
  });
}

const normalOpen = await run(['--smoke'], false);
console.log('open smoke complete');
assert.equal(normalOpen.code, 0, normalOpen.errorOutput);
assert.match(normalOpen.output, /Electron smoke passed\./);

const normalClosed = await run(['--smoke'], true);
console.log('closed smoke complete');
assert.equal(normalClosed.code, 0, 'Closing output pipes must not fail a successful smoke.');

const failureOpen = await run(['--smoke', '--smoke-fail'], false);
console.log('failure smoke complete');
assert.equal(failureOpen.code, 1, failureOpen.errorOutput);
assert.match(failureOpen.errorOutput, /Smoke failure requested\./);

const failureClosed = await run(['--smoke', '--smoke-fail'], true);
console.log('closed failure smoke complete');
assert.equal(failureClosed.code, 1, 'Closing output pipes must not hide a smoke failure.');

await runNormal();
console.log('normal launch stayed open');

console.log('Packaged smoke child checks passed.');
