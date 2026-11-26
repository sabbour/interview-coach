import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// The desktop package copies foundry-local-sdk/prebuilds as-is. If the SDK install step did not
// stage ONNX Runtime there, the packaged app loads other copies from PATH and local speech fails.
const require = createRequire(import.meta.url);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sdkRoot = path.join(projectRoot, 'node_modules', 'foundry-local-sdk');
const installer = require(path.join(sdkRoot, 'script', 'install-native.cjs'));

const TARGET_PLATFORMS = {
  'win32-arm64': { platformKey: 'win32-arm64', rid: 'win-arm64', ext: '.dll', libPrefix: '' },
  'win32-x64': { platformKey: 'win32-x64', rid: 'win-x64', ext: '.dll', libPrefix: '' },
};
const targetIndex = process.argv.indexOf('--target');
const target = targetIndex >= 0 ? process.argv[targetIndex + 1] : null;
const platform = target
  ? TARGET_PLATFORMS[target]
  : installer.detectPlatform();
if (!platform) {
  console.log(target
    ? `[foundry-local] Unsupported speech target: ${target}.`
    : '[foundry-local] No speech runtime is needed for this platform.');
  if (target) process.exit(1);
  process.exit(0);
}

const binDir = path.join(sdkRoot, 'prebuilds', platform.platformKey);
const expected = [
  `${platform.libPrefix}foundry_local${platform.ext}`,
  `${platform.libPrefix}foundry_local_node.node`,
  `${platform.libPrefix}foundry_local_preload.node`,
  'foundry-local-host.exe',
  'foundry-local-runtime.json',
  'Microsoft.Windows.AI.MachineLearning.dll',
  ...installer.buildArtifacts(installer.loadDeps(sdkRoot), platform).map((artifact) => artifact.expected),
];
const missingFiles = () => expected.filter((name) => !fs.existsSync(path.join(binDir, name)));

let missing = missingFiles();
if (missing.length) {
  console.log(`[foundry-local] Missing ${missing.join(', ')}. Installing the speech runtime.`);
  try {
    if (platform.platformKey === installer.detectPlatform()?.platformKey) {
      await installer.main();
    } else {
      const config = installer.readConfig(process.env);
      if (config.mode !== 'http') {
        throw new Error(`Cross-target speech staging supports HTTP mode only, not ${config.mode}.`);
      }
      fs.mkdirSync(binDir, { recursive: true });
      await installer.runHttpMode(
        config,
        installer.buildArtifacts(installer.loadDeps(sdkRoot), platform),
        binDir,
        platform,
      );
      installer.normalizeOrtLibName(binDir, installer.loadDeps(sdkRoot).onnxruntime.version);
    }
  } catch (error) {
    console.error(`[foundry-local] ${installer.safeErrorMessage(error)}`);
  }
  missing = missingFiles();
}

if (missing.length) {
  console.error(
    `[foundry-local] The speech runtime is incomplete in ${binDir}. Missing: ${missing.join(', ')}. `
      + 'Run "node node_modules/foundry-local-sdk/script/install-native.cjs", then build again.',
  );
  process.exit(1);
}

console.log(`[foundry-local] Speech runtime is ready: ${expected.join(', ')}.`);
