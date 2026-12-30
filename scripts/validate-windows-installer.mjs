import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';
import { assertExecutableUsesIcon } from './windows-icon.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const archIndex = process.argv.indexOf('--arch');
const arch = archIndex >= 0 ? process.argv[archIndex + 1] : null;
const artifactIndex = process.argv.indexOf('--artifact');
const customArtifact = artifactIndex >= 0 ? process.argv[artifactIndex + 1] : null;
const packageJson = (await import('../package.json', { with: { type: 'json' } })).default;
if (!['arm64', 'x64'].includes(arch)) {
  console.error(
    'Usage: node scripts/validate-windows-installer.mjs --arch arm64|x64 '
      + '[--artifact appx-or-exe] [--require-signed]',
  );
  process.exit(1);
}

const iconBuffer = await readFile(path.join(root, 'assets', 'app.ico'));
const expectedMachine = arch === 'arm64' ? 0xaa64 : 0x8664;
function validateExecutable(data, label) {
  const peOffset = data.readUInt32LE(0x3c);
  const machine = data.readUInt16LE(peOffset + 4);
  if (machine !== expectedMachine) {
    throw new Error(`${label} has PE machine 0x${machine.toString(16)}, expected 0x${expectedMachine.toString(16)}.`);
  }
  assertExecutableUsesIcon(data, iconBuffer, label);
}

if (customArtifact && path.extname(customArtifact).toLowerCase() === '.exe') {
  const executablePath = path.resolve(root, customArtifact);
  validateExecutable(await readFile(executablePath), executablePath);
  console.log(`Validated ${arch} executable icon: ${executablePath}`);
  process.exit(0);
}

const expectedIdentity = 'InterviewCoach.App';
const expectedPublisher = 'CN=Ahmed Sabbour, O=Ahmed Sabbour, L=Redmond, S=Washington, C=US';
const expectedVersion = `${packageJson.version}.0`;
const artifactName = `Interview-Coach-${packageJson.version}-${arch}.appx`;
const artifactPath = customArtifact
  ? path.resolve(root, customArtifact)
  : path.join(root, 'release', artifactName);
if (path.basename(artifactPath) !== artifactName) {
  throw new Error(`${artifactPath} must be named ${artifactName}.`);
}
const zip = new AdmZip(artifactPath);
const entries = new Map(zip.getEntries().map((entry) => [
  decodeURIComponent(entry.entryName.replaceAll('\\', '/')),
  entry,
]));
for (const name of ['StoreLogo.png', 'Square44x44Logo.png', 'Square150x150Logo.png', 'Wide310x150Logo.png']) {
  const expected = await readFile(path.join(root, 'assets', 'appx', name));
  if (!entries.get(`assets/${name}`)?.getData().equals(expected)) {
    throw new Error(`${artifactPath} does not contain the Interview Coach ${name}.`);
  }
}
const suffixes = [
  'AppxManifest.xml',
  'app/Interview Coach.exe',
  'app/resources/agent-assets/manifest.json',
  'app/resources/windows-secret-store.ps1',
  'app/resources/icon.ico',
  `app/resources/app.asar.unpacked/node_modules/foundry-local-sdk/prebuilds/win32-${arch}/foundry_local.dll`,
  `app/resources/app.asar.unpacked/node_modules/foundry-local-sdk/prebuilds/win32-${arch}/foundry_local_node.node`,
  `app/resources/app.asar.unpacked/node_modules/foundry-local-sdk/prebuilds/win32-${arch}/onnxruntime.dll`,
  `app/resources/app.asar.unpacked/node_modules/foundry-local-sdk/prebuilds/win32-${arch}/onnxruntime-genai.dll`,
  'app/resources/copilot-cli/copilot.exe',
];

for (const suffix of suffixes) {
  const found = [...entries.keys()].find((name) => name === suffix || name.endsWith(`/${suffix}`));
  if (!found) throw new Error(`${artifactPath} is missing ${suffix}.`);
}

const foundryPlatforms = new Set(
  [...entries.keys()].flatMap((name) => {
    const match = name.match(/\/foundry-local-sdk\/prebuilds\/([^/]+)\//);
    return match ? [match[1]] : [];
  }),
);
const expectedFoundryPlatform = `win32-${arch}`;
for (const platform of foundryPlatforms) {
  if (platform !== expectedFoundryPlatform) {
    throw new Error(`${artifactPath} contains unexpected Foundry prebuilds: ${platform}.`);
  }
}

const manifest = zip.readAsText(entries.get('AppxManifest.xml')).replace(/<!--[\s\S]*?-->/g, '');
if (!manifest) throw new Error(`${artifactPath} has no readable AppxManifest.xml.`);
const identity = manifest.match(/<Identity\b([^>]*)>/)?.[1] ?? '';
const readAttribute = (attributes, name) =>
  attributes.match(new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`))?.[2];
const manifestFields = {
  Name: readAttribute(identity, 'Name'),
  Publisher: readAttribute(identity, 'Publisher'),
  Version: readAttribute(identity, 'Version'),
  ProcessorArchitecture: readAttribute(identity, 'ProcessorArchitecture'),
};
for (const [name, expected] of Object.entries({
  Name: expectedIdentity,
  Publisher: expectedPublisher,
  Version: expectedVersion,
  ProcessorArchitecture: arch,
})) {
  if (manifestFields[name] !== expected) {
    throw new Error(
      `${artifactPath} manifest ${name} is '${manifestFields[name]}', expected '${expected}'.`,
    );
  }
}

const runtimeName = 'Microsoft.VCLibs.140.00.UWPDesktop';
const runtimePublisher = 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US';
const runtimeMinVersion = '14.0.33728.0';
const dependencies = manifest.match(/<Dependencies>([\s\S]*?)<\/Dependencies>/)?.[1] ?? '';
const runtimeDependencies = [...dependencies.matchAll(/<PackageDependency(\s[^<>]*)>/g)]
  .map(([, attributes]) => attributes)
  .filter((attributes) => readAttribute(attributes, 'Name') === runtimeName);
if (
  runtimeDependencies.length !== 1
  || readAttribute(runtimeDependencies[0], 'Publisher') !== runtimePublisher
  || readAttribute(runtimeDependencies[0], 'MinVersion') !== runtimeMinVersion
) {
  throw new Error(
    `${artifactPath} must declare ${runtimeName} from '${runtimePublisher}' with MinVersion ${runtimeMinVersion}.`,
  );
}

const signature = entries.get('AppxSignature.p7x');
const requireSigned = process.argv.includes('--require-signed');
if (signature && !requireSigned) {
  throw new Error(`${artifactPath} is signed; unsigned package validation requires a fresh build.`);
}
if (!signature && requireSigned) {
  throw new Error(`${artifactPath} is unsigned; signed package validation expected a signature.`);
}

for (const suffix of [
  'app/Interview Coach.exe',
  `app/resources/app.asar.unpacked/node_modules/foundry-local-sdk/prebuilds/win32-${arch}/foundry_local.dll`,
  'app/resources/copilot-cli/copilot.exe',
]) {
  const name = [...entries.keys()].find((entry) => entry === suffix || entry.endsWith(`/${suffix}`));
  const data = entries.get(name).getData();
  if (suffix === 'app/Interview Coach.exe') validateExecutable(data, suffix);
  else {
    const peOffset = data.readUInt32LE(0x3c);
    const machine = data.readUInt16LE(peOffset + 4);
    if (machine !== expectedMachine) {
      throw new Error(`${suffix} has PE machine 0x${machine.toString(16)}, expected 0x${expectedMachine.toString(16)}.`);
    }
  }
}

console.log(`Validated ${arch} ${signature ? 'signed' : 'unsigned'} package: ${artifactPath}`);
