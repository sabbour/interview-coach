import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';

const version = 'v1.0.125-5';
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Archive digests are from SHA256SUMS.txt on the pinned GitHub release.
const releases = {
  'win32-arm64': {
    archive: 'c5cf3578e681f9cba570e96771b50197fb3bc3ce188d9c734d6c5abde634d5cd',
    executable: 'ea1a8f33017920ddc2dda32ab2325cf9d9033c024cb98e95773c11c82407c41f',
  },
  'win32-x64': {
    archive: 'b611e381b2959f843e0a3c39dd9dff10310bfa89f2946ebd973b0579a96303ed',
    executable: 'c1554d75ecee9190b59cca9369c47c1f876bfb39a9c6ca458789f4e295b37fc5',
  },
};

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function extractCopilotExecutable(archive, expected) {
  if (sha256(archive) !== expected.archive) throw new Error('Copilot CLI archive checksum does not match.');
  const executable = new AdmZip(archive).readFile('copilot.exe');
  if (!executable || sha256(executable) !== expected.executable) {
    throw new Error('Copilot CLI executable checksum does not match.');
  }
  return executable;
}

export async function stageCopilotRuntime(target) {
  if (!Object.hasOwn(releases, target)) throw new Error(`Unsupported Copilot CLI target: ${target}.`);
  const expected = releases[target];
  const directory = path.join(projectRoot, 'build', 'copilot-cli', target);
  const executable = path.join(directory, 'copilot.exe');
  const cached = await readFile(executable).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (cached && sha256(cached) === expected.executable) return executable;

  const url = `https://github.com/github/copilot-cli/releases/download/${version}/copilot-${target}.zip`;
  const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error(`Copilot CLI download failed: HTTP ${response.status}.`);
  const bytes = extractCopilotExecutable(Buffer.from(await response.arrayBuffer()), expected);
  await mkdir(directory, { recursive: true });
  const staging = `${executable}.${randomUUID()}.partial`;
  try {
    await writeFile(staging, bytes, { flag: 'wx' });
    await rename(staging, executable);
  } finally {
    await rm(staging, { force: true });
  }
  return executable;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const targetIndex = process.argv.indexOf('--target');
  const target = targetIndex < 0 ? `${process.platform}-${process.arch}` : process.argv[targetIndex + 1];
  const executable = await stageCopilotRuntime(target);
  console.log(`Copilot CLI ${version}: ${executable}`);
}
