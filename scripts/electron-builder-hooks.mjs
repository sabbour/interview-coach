import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

const architectureNames = new Map([
  [1, 'x64'],
  [3, 'arm64'],
]);

export default async function afterPack(context) {
  const architecture = architectureNames.get(context.arch);
  if (!architecture) {
    throw new Error(`Unsupported electron-builder architecture: ${context.arch}.`);
  }

  const resources = path.join(context.appOutDir, 'resources');
  const unpackedModules = path.join(resources, 'app.asar.unpacked', 'node_modules');
  const foundryPrebuilds = path.join(unpackedModules, 'foundry-local-sdk', 'prebuilds');
  const targetPlatform = `win32-${architecture}`;
  const copilotDirectory = path.join(resources, 'copilot-cli');
  await mkdir(copilotDirectory, { recursive: true });
  await copyFile(
    path.join(context.packager.projectDir, 'build', 'copilot-cli', targetPlatform, 'copilot.exe'),
    path.join(copilotDirectory, 'copilot.exe'),
  );

  for (const entry of await readdir(foundryPrebuilds, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== targetPlatform) {
      await rm(path.join(foundryPrebuilds, entry.name), { recursive: true, force: true });
    }
  }
  console.log(`Staged packaged native runtimes for ${targetPlatform}.`);
}
