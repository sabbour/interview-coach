import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { expect, it } from 'vitest';
import afterPack from './electron-builder-hooks.mjs';
import { extractCopilotExecutable } from './ensure-copilot-runtime.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

it('rejects a damaged archive or an executable with the wrong checksum', () => {
  const executable = Buffer.from('copilot fixture');
  const zip = new AdmZip();
  zip.addFile('copilot.exe', executable);
  const archive = zip.toBuffer();
  const expected = { archive: hash(archive), executable: hash(executable) };
  expect(extractCopilotExecutable(archive, expected)).toEqual(executable);
  expect(() => extractCopilotExecutable(archive, { ...expected, archive: '' })).toThrow('archive checksum');
  expect(() => extractCopilotExecutable(archive, { ...expected, executable: '' })).toThrow('executable checksum');
});

it.each([[1, 'x64', 'arm64'], [3, 'arm64', 'x64']])(
  'packages only the %s target runtime (win32-%s)',
  async (builderArch, arch, opposite) => {
    const projectDir = path.resolve('build', `runtime-test-${randomUUID()}`);
    const appOutDir = path.join(projectDir, 'release');
    const resources = path.join(appOutDir, 'resources');
    const foundry = path.join(resources, 'app.asar.unpacked', 'node_modules', 'foundry-local-sdk', 'prebuilds');
    try {
      for (const target of [arch, opposite]) {
        await mkdir(path.join(foundry, `win32-${target}`), { recursive: true });
        const source = path.join(projectDir, 'build', 'copilot-cli', `win32-${target}`);
        await mkdir(source, { recursive: true });
        await writeFile(path.join(source, 'copilot.exe'), target);
      }
      await afterPack({ arch: builderArch, appOutDir, packager: { projectDir } });
      expect(await readFile(path.join(resources, 'copilot-cli', 'copilot.exe'), 'utf8')).toBe(arch);
      expect(await readdir(foundry)).toEqual([`win32-${arch}`]);
    } finally {
      await rm(projectDir, { recursive: true, force: true });
    }
  },
);
