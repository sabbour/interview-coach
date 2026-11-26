import { execFileSync } from 'node:child_process';
import { access, cp, mkdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targetIndex = process.argv.indexOf('--target');
const target = targetIndex >= 0 ? process.argv[targetIndex + 1] : null;
const targets = new Set(['win32-arm64', 'win32-x64']);

if (!target || !targets.has(target)) {
  console.error('Usage: node scripts/ensure-copilot-runtime.mjs --target win32-arm64|win32-x64');
  process.exit(1);
}

const packageJson = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8'));
const version = packageJson.dependencies['@github/copilot-sdk'];
const arch = target.replace('win32-', '');
const packageName = `@github/copilot-sdk-${target}`;
const packageRoot = path.join(projectRoot, 'node_modules', '@github', `copilot-sdk-${target}`);
const wrapperPath = path.join(packageRoot, 'prebuilds', target, 'copilot-runtime.exe');
const runtimePath = path.join(packageRoot, 'prebuilds', target, 'runtime.node');
const koffiPackageName = `@koromix/koffi-${target}`;
const koffiPackageRoot = path.join(projectRoot, 'node_modules', '@koromix', `koffi-${target}`);
const koffiRuntimePath = path.join(koffiPackageRoot, `win32_${arch}`, 'koffi.node');

async function hasFiles(files) {
  try {
    await Promise.all(files.map((file) => access(file)));
    return true;
  } catch {
    return false;
  }
}

async function stagePackage(name, packageVersion, destination, requiredFiles) {
  if (await hasFiles(requiredFiles)) {
    console.log(`[copilot-sdk] Runtime is ready: ${name}@${packageVersion}.`);
    return;
  }

  const packDirectory = path.join(projectRoot, 'build', 'native-packages');
  await mkdir(packDirectory, { recursive: true });
  const packArguments = [
    'pack',
    `${name}@${packageVersion}`,
    '--pack-destination',
    packDirectory,
    '--json',
    '--silent',
  ];
  const npmCli = process.env.npm_execpath;
  const options = {
    cwd: projectRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  };
  const output = npmCli
    ? execFileSync(process.execPath, [npmCli, ...packArguments], options)
    : execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', packArguments, {
      ...options,
      shell: process.platform === 'win32',
    });
  const [packed] = JSON.parse(output);
  if (!packed?.filename) throw new Error(`npm did not return an archive for ${name}.`);

  const archivePath = path.join(packDirectory, packed.filename);
  const extractionRoot = path.join(packDirectory, name.replaceAll('/', '-').replaceAll('@', ''));
  await rm(extractionRoot, { recursive: true, force: true });
  await mkdir(extractionRoot, { recursive: true });
  const { x } = require('tar');
  await x({ file: archivePath, cwd: extractionRoot, strip: 1 });
  await rm(destination, { recursive: true, force: true });
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(extractionRoot, destination, { recursive: true });
  await rm(archivePath, { force: true });
  await rm(extractionRoot, { recursive: true, force: true });

  if (!await hasFiles(requiredFiles)) {
    throw new Error(`${name} was staged without the required Windows runtime files.`);
  }

  console.log(`[copilot-sdk] Staged cross-architecture runtime: ${name}@${packageVersion}.`);
}

await stagePackage(packageName, version, packageRoot, [wrapperPath, runtimePath]);
const koffiPackageJson = JSON.parse(await readFile(path.join(projectRoot, 'node_modules', 'koffi', 'package.json'), 'utf8'));
await stagePackage(
  koffiPackageName,
  koffiPackageJson.optionalDependencies[koffiPackageName],
  koffiPackageRoot,
  [koffiRuntimePath],
);
