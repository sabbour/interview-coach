import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { c, x } from 'tar';

const version = '2.0.11';
const sourceUrl = `https://codeload.github.com/microsoft/copilot-sdk/tar.gz/refs/tags/v${version}`;
const sourceHash = '11b5af1c7d8416ac9f1cc0953ac4fb812b83c136a9544b5cd17f66c80b33ae5c';
const staging = 'build/copilot-sdk-vendor';
const archive = path.join(staging, 'source.tar.gz');
const source = path.join(staging, `copilot-sdk-${version}`);
const node = path.join(source, 'nodejs');
const destination = path.join(staging, 'package');

await rm(staging, { recursive: true, force: true });
await mkdir(destination, { recursive: true });
try {
  const response = await fetch(sourceUrl);
  if (!response.ok) throw new Error(`SDK source download failed: HTTP ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== sourceHash) {
    throw new Error('SDK source checksum does not match.');
  }
  await writeFile(archive, bytes);
  await x({
    cwd: staging,
    file: archive,
    filter: (entry) => /^copilot-sdk-[^/]+\/(?:LICENSE$|nodejs(?:\/|$))/.test(entry),
  });
  execFileSync(process.execPath, [
    'node_modules/typescript/bin/tsc', '--project', path.join(node, 'tsconfig.json'),
    '--outDir', path.join(destination, 'dist'), '--emitDeclarationOnly', 'false',
  ], { stdio: 'inherit' });
  const upstream = JSON.parse(await readFile(path.join(node, 'package.json'), 'utf8'));
  const { name, description, license, dependencies, engines } = upstream;
  await writeFile(path.join(destination, 'package.json'), JSON.stringify({
    name, version, description, license, dependencies, engines, type: 'module',
    exports: {
      '.': { types: './dist/index.d.ts', default: './dist/index.js' },
      './extension': { types: './dist/extension.d.ts', default: './dist/extension.js' },
    },
  }, null, 2) + '\n');
  await copyFile(path.join(source, 'LICENSE'), path.join(destination, 'LICENSE'));
  await mkdir('vendor', { recursive: true });
  await c({ cwd: staging, file: `vendor/microsoft-copilot-sdk-${version}.tgz`, gzip: true, portable: true, mtime: new Date(0) }, ['package']);
} finally {
  await rm(staging, { recursive: true, force: true });
}
