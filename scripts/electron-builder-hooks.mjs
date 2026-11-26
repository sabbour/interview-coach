import { readdir, rm } from 'node:fs/promises';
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
  const otherPlatform = `win32-${architecture === 'arm64' ? 'x64' : 'arm64'}`;
  const otherCopilotPackage = path.join(
    unpackedModules,
    '@github',
    `copilot-sdk-${otherPlatform}`,
  );
  const targetCopilotPackage = path.join(
    unpackedModules,
    '@github',
    `copilot-sdk-${targetPlatform}`,
  );
  const otherKoffiPackage = path.join(
    unpackedModules,
    '@koromix',
    `koffi-${otherPlatform}`,
  );

  for (const entry of await readdir(foundryPrebuilds, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== targetPlatform) {
      await rm(path.join(foundryPrebuilds, entry.name), { recursive: true, force: true });
    }
  }
  await rm(otherCopilotPackage, { recursive: true, force: true });
  await rm(path.join(targetCopilotPackage, 'ripgrep', 'bin', otherPlatform), { recursive: true, force: true });
  await rm(path.join(targetCopilotPackage, 'tgrep', 'bin', otherPlatform), { recursive: true, force: true });
  await rm(otherKoffiPackage, { recursive: true, force: true });

  console.log(`Pruned packaged native runtimes to ${targetPlatform}.`);
}
