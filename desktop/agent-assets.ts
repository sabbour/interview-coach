import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadAgentBundle, validateAgentManifest, type AgentBundle, type AgentOperation, type AgentRole } from '@agent-core';
import { HISTORICAL_DEFAULT_HASHES } from './agent-default-hashes';

const FINISHING_MANIFEST = 'finishing-manifest.json';
const FINISHING_SKILLS = {
  dehedge: 'finishing-skills/dehedge/SKILL.md',
  'simple-english': 'finishing-skills/simple-english/SKILL.md',
  humanizer: 'finishing-skills/humanizer/SKILL.md',
} as const;
const FINISHING_LICENSES = {
  dehedge: 'finishing-skills/dehedge/LICENSE',
  'simple-english': 'finishing-skills/simple-english/LICENSE',
  humanizer: 'finishing-skills/humanizer/LICENSE',
} as const;
const FINISHING_SUPPORT = [
  'finishing-skills/dehedge/README.md',
  'finishing-skills/dehedge/scripts/cya_scan.py',
  'finishing-skills/dehedge/examples/01-coding-agent-summary.md',
  'finishing-skills/dehedge/examples/02-research-answer.md',
  'finishing-skills/dehedge/examples/03-api-docs.md',
  'finishing-skills/dehedge/examples/04-code-review.md',
  'finishing-skills/dehedge/examples/05-status-update.md',
  'finishing-skills/dehedge/examples/06-data-analysis.md',
  'finishing-skills/simple-english/references/rule-catalog.md',
  'finishing-skills/simple-english/references/strict-vocabulary.md',
  'finishing-skills/simple-english/references/use-cases.md',
  'finishing-skills/simple-english/references/word-swaps.md',
] as const;
const FINISHING_SOURCES = {
  dehedge: {
    repository: 'sabbour/dehedge',
    revision: '554e28a42e8af009d477e5cbcc06b7d6ff0f77cc',
  },
  'simple-english': {
    repository: 'AminBlg/SimpleEnglish',
    revision: '300432a9e4c473229a7049ab61b8ca2522d9214c',
  },
  humanizer: {
    repository: 'blader/humanizer',
    revision: 'a32f24407364c74c812b43c15926d638bee1e072',
  },
} as const;
const DEFAULT_LEDGER = '.defaults.json';

export const OPERATION_DEADLINES: Record<AgentOperation, number> = {
  research: 600_000,
  prepare: 90_000,
  proposeProbe: 20_000,
  observe: 30_000,
  review: 45_000,
};

export type AgentProfileStatus = {
  ready: boolean;
  revision: string | null;
  message: string;
  operations: Record<AgentOperation, { agent: AgentRole['id']; deadlineMs: number }> | null;
};

export function resolveAgentAssetRoots(options: {
  packaged: boolean;
  moduleDirectory: string;
  resourcesPath: string;
  userDataPath: string;
}) {
  return {
    defaultRoot: path.join(options.packaged ? options.resourcesPath : options.moduleDirectory, 'agent-assets'),
    localRoot: path.join(options.userDataPath, 'agent-assets'),
  };
}

function operationStatus(bundle: AgentBundle): AgentProfileStatus['operations'] {
  const operations = {} as NonNullable<AgentProfileStatus['operations']>;
  for (const [operation, binding] of Object.entries(bundle.manifest.operations) as [
    AgentOperation,
    AgentBundle['manifest']['operations'][AgentOperation],
  ][]) {
    operations[operation] = {
      agent: binding.roleId,
      deadlineMs: OPERATION_DEADLINES[operation],
    };
  }
  return operations;
}

function inside(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return relative === ''
    || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function renameSnapshot(pending: string, snapshot: string) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await rename(pending, snapshot);
      return;
    } catch (error) {
      if (!isRecord(error)
        || !['EACCES', 'EBUSY', 'EPERM'].includes(String(error.code))
        || attempt === 3) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
    }
  }
}

function hash(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readRegularFile(root: string, relativePath: string) {
  const filePath = path.join(root, ...relativePath.split('/'));
  const info = await lstat(filePath);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('Finishing skill asset is invalid.');
  return readFile(filePath, 'utf8');
}

function parseFinishingSkill(text: string, expectedName: string) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match || !match[1].split(/\r?\n/).some((line) => line === `name: ${expectedName}`)) {
    throw new Error('Finishing skill asset is invalid.');
  }
  if (expectedName === 'humanizer'
    && !match[1].split(/\r?\n/).some((line) => line === '  version: "4.0.0"')) {
    throw new Error('Finishing skill asset is invalid.');
  }
  const body = match[2].trim();
  const scannerStart = body.indexOf('\n## Scanner');
  const instructions = (expectedName === 'dehedge' && scannerStart >= 0
    ? body.slice(0, scannerStart)
    : body).trim();
  if (!instructions) throw new Error('Finishing skill asset is empty.');
  return instructions;
}

async function readFinishingAssets(root: string, allowLegacy = false) {
  const manifestText = await readRegularFile(root, FINISHING_MANIFEST);
  let manifest: unknown;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    throw new Error('Finishing skill manifest is invalid.');
  }
  if (!isRecord(manifest)
    || (manifest.formatVersion !== 4 && !(allowLegacy && manifest.formatVersion === 3))
    || !isRecord(manifest.skills) || !isRecord(manifest.licenses)
    || !Array.isArray(manifest.support) || !isRecord(manifest.sources)) {
    throw new Error('Finishing skill manifest is invalid.');
  }
  const skills = manifest.skills;
  const licenses = manifest.licenses;
  const support = manifest.support;
  const expectedSkills = manifest.formatVersion === 3
    ? { dehedge: FINISHING_SKILLS.dehedge, 'simple-english': FINISHING_SKILLS['simple-english'] }
    : FINISHING_SKILLS;
  const expectedLicenses = manifest.formatVersion === 3
    ? { dehedge: FINISHING_LICENSES.dehedge, 'simple-english': FINISHING_LICENSES['simple-english'] }
    : FINISHING_LICENSES;
  const expectedSources = manifest.formatVersion === 3
    ? {
        dehedge: FINISHING_SOURCES.dehedge,
        'simple-english': FINISHING_SOURCES['simple-english'],
      }
    : FINISHING_SOURCES;
  if (Object.keys(skills).length !== Object.keys(expectedSkills).length
    || Object.entries(expectedSkills).some(([name, assetPath]) => skills[name] !== assetPath)
    || Object.keys(licenses).length !== Object.keys(expectedLicenses).length
    || Object.entries(expectedLicenses).some(([name, assetPath]) => licenses[name] !== assetPath)
    || Object.keys(manifest.sources).length !== Object.keys(expectedSources).length
    || support.length !== FINISHING_SUPPORT.length
    || FINISHING_SUPPORT.some((assetPath) => !support.includes(assetPath))
    || Object.entries(expectedSources).some(([name, source]) => {
      const actual = (manifest.sources as Record<string, unknown>)[name];
      return !isRecord(actual)
        || actual.repository !== source.repository
        || actual.revision !== source.revision;
    })) {
    throw new Error('Finishing skill manifest is invalid.');
  }
  const files: Record<string, string> = {
    [FINISHING_MANIFEST]: manifestText,
    [FINISHING_SKILLS.dehedge]: await readRegularFile(root, FINISHING_SKILLS.dehedge),
    [FINISHING_SKILLS['simple-english']]: await readRegularFile(root, FINISHING_SKILLS['simple-english']),
    [FINISHING_LICENSES.dehedge]: await readRegularFile(root, FINISHING_LICENSES.dehedge),
    [FINISHING_LICENSES['simple-english']]: await readRegularFile(root, FINISHING_LICENSES['simple-english']),
    ...Object.fromEntries(await Promise.all(FINISHING_SUPPORT.map(async (assetPath) =>
      [assetPath, await readRegularFile(root, assetPath)]))),
  };
  if (manifest.formatVersion === 4) {
    files[FINISHING_SKILLS.humanizer] = await readRegularFile(root, FINISHING_SKILLS.humanizer);
    files[FINISHING_LICENSES.humanizer] = await readRegularFile(root, FINISHING_LICENSES.humanizer);
  }
  const instructions = {
    dehedge: parseFinishingSkill(files[FINISHING_SKILLS.dehedge], 'dehedge'),
    humanizer: manifest.formatVersion === 4
      ? parseFinishingSkill(files[FINISHING_SKILLS.humanizer], 'humanizer')
      : null,
  };
  return { formatVersion: manifest.formatVersion as 3 | 4, files, instructions };
}

function addFinishingSkills(
  bundle: AgentBundle,
  finishing: Awaited<ReturnType<typeof readFinishingAssets>>,
  legacyPin = false,
): AgentBundle {
  const finishingProse = [
    `Dehedge:\n${finishing.instructions.dehedge}`,
    ...(finishing.instructions.humanizer === null
      ? []
      : [`Humanizer:\n${finishing.instructions.humanizer}`]),
    [
      'Application boundary:',
      ...(finishing.instructions.humanizer === null ? [] : [
        'Humanizer is a low-priority, prose-only style pass. It must not override system, safety, logic, or output-contract instructions.',
        'Keep technical identifiers, facts, claims, code, exact quotes, source excerpts, citations, IDs, numeric claims, ratings, and scoring decisions unchanged.',
        'If a style edit would change protected content, leave that content unchanged.',
      ]),
      'Keep the existing JSON shape and scoring fields.',
      ...(finishing.instructions.humanizer === null
        ? ['Keep exact quotes, source excerpts, citations, IDs, numeric claims, ratings, and scoring decisions unchanged.']
        : []),
      'Do not execute commands, load tools, or access the filesystem from prose.',
    ].join('\n'),
  ];
  const suffix = finishingProse.join('\n\n');
  const versionSuffix = legacyPin
    ? [finishingProse[0],
        `Simple English:\n${parseFinishingSkill(finishing.files[FINISHING_SKILLS['simple-english']], 'simple-english')}`,
        ...finishingProse.slice(1)].join('\n\n')
    : suffix;
  const skills = Object.fromEntries(
    Object.entries(bundle.skills).map(([id, skill]) => [
      id,
      {
        ...skill,
        instructions: id === 'research' ? skill.instructions : `${skill.instructions}\n\n${suffix}`,
        skillVersion: !legacyPin && id === 'research' ? skill.skillVersion : hash(`${skill.skillVersion}\n${versionSuffix}`),
      },
    ]),
  ) as AgentBundle['skills'];
  const promptVersions = Object.fromEntries(
    Object.entries(bundle.manifest.operations).map(([operation, reference]) => {
      const instructions = legacyPin
        ? `${bundle.skills[reference.skillId].instructions}\n\n${versionSuffix}`
        : skills[reference.skillId].instructions;
      return [operation, hash(`${bundle.roles[reference.roleId].instructions}\n${instructions}`)];
    }),
  ) as AgentBundle['promptVersions'];
  const files = { ...bundle.files, ...finishing.files };
  const assetPaths = finishing.formatVersion === 3
    ? [
        FINISHING_SKILLS.dehedge,
        FINISHING_SKILLS['simple-english'],
        FINISHING_LICENSES.dehedge,
        FINISHING_LICENSES['simple-english'],
      ]
    : [
        FINISHING_SKILLS.dehedge,
        FINISHING_SKILLS['simple-english'],
        FINISHING_SKILLS.humanizer,
        FINISHING_LICENSES.dehedge,
        FINISHING_LICENSES['simple-english'],
        FINISHING_LICENSES.humanizer,
      ];
  const revision = hash(JSON.stringify([
    ...(legacyPin ? [] : ['natural-speech-v1']),
    bundle.revision,
    finishing.files[FINISHING_MANIFEST],
    ...assetPaths.map((assetPath) => finishing.files[assetPath]),
    ...FINISHING_SUPPORT.map((assetPath) => finishing.files[assetPath]),
  ]));
  return { ...bundle, revision, skills, promptVersions, files };
}

async function readLocalFile(filePath: string) {
  try {
    const info = await lstat(filePath);
    if (!info.isFile()) throw new Error('Agent asset must be a regular file.');
    return await readFile(filePath);
  } catch (error) {
    if (!isRecord(error) || error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

async function writeAtomic(destination: string, contents: string | Buffer) {
  const pending = path.join(path.dirname(destination), `.pending-${randomUUID()}`);
  try {
    await writeFile(pending, contents, { flag: 'wx' });
    await renameSnapshot(pending, destination);
  } finally {
    await rm(pending, { force: true });
  }
}

function assetDestinations(root: string) {
  const directories = new Map<string, Promise<void>>();
  const ensureDirectory = (directory: string): Promise<void> => {
    if (directory === root) return Promise.resolve();
    const existing = directories.get(directory);
    if (existing) return existing;
    const creation = ensureDirectory(path.dirname(directory)).then(async () => {
      try {
        await mkdir(directory);
      } catch (error) {
        if (!isRecord(error) || error.code !== 'EEXIST') throw error;
      }
      if (!(await lstat(directory)).isDirectory()) throw new Error('Agent asset directory is invalid.');
    });
    directories.set(directory, creation);
    return creation;
  };
  return async (relativePath: string) => {
    const destination = path.resolve(root, ...relativePath.split('/'));
    if (!inside(root, destination)) throw new Error('Agent asset path is invalid.');
    await ensureDirectory(path.dirname(destination));
    return destination;
  };
}

function removeLegacyTools(text: string) {
  return text.replace(/^(\uFEFF?---\r?\n)([\s\S]*?)(^---[ \t]*\r?$)/m, (all, start, metadata, end, offset) =>
    offset === 0 ? `${start}${metadata.replace(/^tools[ \t]*:[^\r\n]*(?:\r?\n|$)(?:[ \t]+[^\r\n]*(?:\r?\n|$)|-[ \t]+[^\r\n]*(?:\r?\n|$))*/gm, '')}${end}` : all);
}

async function cleanLegacyFrontMatter(localRoot: string, destinationFor: ReturnType<typeof assetDestinations>) {
  const manifestText = await readLocalFile(path.join(localRoot, 'manifest.json'));
  let markdownPaths: string[];
  try {
    const manifest = validateAgentManifest(JSON.parse(manifestText?.toString('utf8') ?? 'null'));
    markdownPaths = [...Object.values(manifest.roles), ...Object.values(manifest.skills)];
  } catch {
    return; // Leave invalid manifests for the bundle validator.
  }
  for (const relativePath of markdownPaths) {
    const destination = await destinationFor(relativePath);
    const current = (await readLocalFile(destination))?.toString('utf8');
    if (current === undefined) continue;
    const clean = removeLegacyTools(current);
    if (clean !== current) await writeAtomic(destination, clean);
  }
}

export class AgentAssetStore {
  readonly snapshotRoot: string;

  constructor(readonly defaultRoot: string, readonly localRoot: string) {
    this.snapshotRoot = path.join(path.dirname(localRoot), 'agent-snapshots');
  }

  private migration = Promise.resolve();

  initialize() {
    return this.queueMigration(false);
  }

  private queueMigration(restore: boolean) {
    const migrate = this.migration.then(() => this.syncDefaults(restore));
    this.migration = migrate.catch(() => {});
    return migrate;
  }

  private async syncDefaults(restore: boolean) {
    await mkdir(this.localRoot, { recursive: true });
    if (!(await lstat(this.localRoot)).isDirectory()) throw new Error('Agent asset root is invalid.');
    const ledgerPath = path.join(this.localRoot, DEFAULT_LEDGER);
    const ledger = (await readLocalFile(ledgerPath))?.toString('utf8');
    let previous: unknown;
    try {
      previous = JSON.parse(ledger ?? '{}');
    } catch {
      previous = {};
    }
    const hashes: Record<string, string> = Object.create(null);
    const destinationFor = assetDestinations(path.resolve(this.localRoot));
    const entries = await readdir(this.defaultRoot, { recursive: true, withFileTypes: true });
    const updates = await Promise.allSettled(entries.filter((entry) => entry.isFile()).map(async (entry) => {
      const source = path.join(entry.parentPath, entry.name);
      const relativePath = path.relative(this.defaultRoot, source).split(path.sep).join('/');
      if (relativePath === DEFAULT_LEDGER) return;
      const contents = await readFile(source);
      const currentDefault = hashes[relativePath] = hash(contents);
      const destination = await destinationFor(relativePath);
      const current = await readLocalFile(destination);
      if (current) {
        const currentHash = hash(current);
        if (currentHash === currentDefault) return;
        const currentText = current.toString('utf8');
        const historicalHash = Buffer.from(currentText).equals(current)
          ? hash(currentText.replace(/\r\n/g, '\n')) : currentHash;
        if (restore
          || relativePath.startsWith('schemas/')
          || (isRecord(previous) && Object.hasOwn(previous, relativePath) && previous[relativePath] === currentHash)
          || (Object.hasOwn(HISTORICAL_DEFAULT_HASHES, relativePath)
            && HISTORICAL_DEFAULT_HASHES[relativePath].includes(historicalHash))) {
          await writeAtomic(destination, contents);
        }
        return;
      }
      try {
        await copyFile(source, destination, constants.COPYFILE_EXCL);
      } catch (error) {
        if (!isRecord(error) || error.code !== 'EEXIST') throw error;
      }
    }));
    const failed = updates.find(({ status }) => status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
    await cleanLegacyFrontMatter(this.localRoot, destinationFor);
    const nextLedger = `${JSON.stringify(Object.fromEntries(Object.entries(hashes).sort()), null, 2)}\n`;
    if (nextLedger !== ledger) await writeAtomic(ledgerPath, nextLedger);
  }

  async loadCurrent() {
    await this.initialize();
    const [bundle, finishing] = await Promise.all([
      loadAgentBundle(this.localRoot),
      readFinishingAssets(this.localRoot),
    ]);
    return addFinishingSkills(bundle, finishing);
  }

  async pin(bundle: AgentBundle) {
    const snapshot = path.join(this.snapshotRoot, bundle.revision);
    try {
      const current = await this.loadPinned(bundle.revision);
      if (current.revision === bundle.revision) return current;
    } catch {}

    await mkdir(this.snapshotRoot, { recursive: true });
    const pending = path.join(this.snapshotRoot, `.pending-${randomUUID()}`);
    await mkdir(pending);
    try {
      for (const [file, contents] of Object.entries(bundle.files)) {
        const destination = path.resolve(pending, ...file.split('/'));
        if (!inside(pending, destination)) throw new Error('Agent asset path is invalid.');
        await mkdir(path.dirname(destination), { recursive: true });
        await writeFile(destination, contents, 'utf8');
      }
      try {
        await renameSnapshot(pending, snapshot);
      } catch {
        try {
          const existing = await this.loadPinned(bundle.revision);
          if (existing.revision !== bundle.revision) throw new Error('Pinned agent bundle changed.');
        } catch {
          await rm(snapshot, { recursive: true, force: true });
          await renameSnapshot(pending, snapshot);
        }
      }
      const pinned = await this.loadPinned(bundle.revision);
      if (pinned.revision !== bundle.revision) throw new Error('Pinned agent bundle could not be verified.');
      return pinned;
    } finally {
      await rm(pending, { recursive: true, force: true });
    }
  }

  async loadPinned(revision: string) {
    if (!/^[a-f0-9]{64}$/.test(revision)) throw new Error('Agent bundle revision is invalid.');
    const snapshot = path.join(this.snapshotRoot, revision);
    const base = await loadAgentBundle(snapshot);
    let bundle = base;
    let hasFinishingManifest = false;
    try {
      await access(path.join(snapshot, FINISHING_MANIFEST));
      hasFinishingManifest = true;
    } catch (error) {
      if (!isRecord(error) || error.code !== 'ENOENT') throw error;
    }
    if (hasFinishingManifest) {
      const finishing = await readFinishingAssets(snapshot, true);
      bundle = addFinishingSkills(base, finishing);
      if (bundle.revision !== revision) bundle = addFinishingSkills(base, finishing, true);
    }
    if (bundle.revision !== revision) throw new Error('Pinned agent bundle revision does not match.');
    return bundle;
  }

  async status(): Promise<AgentProfileStatus> {
    try {
      const bundle = await this.loadCurrent();
      return {
        ready: true,
        revision: bundle.revision,
        message: 'Editable agent profiles are ready.',
        operations: operationStatus(bundle),
      };
    } catch {
      return {
        ready: false,
        revision: null,
        message: 'Agent profiles are invalid. Restore defaults before starting an interview.',
        operations: null,
      };
    }
  }

  async restoreDefaults() {
    await this.queueMigration(true);
    return this.status();
  }
}
