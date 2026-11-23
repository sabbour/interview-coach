import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, cp, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadAgentBundle, type AgentBundle, type AgentOperation, type AgentRole } from '@agent-core';

const FINISHING_MANIFEST = 'finishing-manifest.json';
const FINISHING_SKILLS = {
  dehedge: 'finishing-skills/dehedge/SKILL.md',
  'simple-english': 'finishing-skills/simple-english/SKILL.md',
} as const;
const FINISHING_LICENSES = {
  dehedge: 'finishing-skills/dehedge/LICENSE',
  'simple-english': 'finishing-skills/simple-english/LICENSE',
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
} as const;
const LEGACY_FINISHING_MANIFEST_HASH = '4584119c13a269bc993ad96ac9a0c1e39353eaa6a77b707b355fbe569f2c3d0d';
const LEGACY_V2_FINISHING_MANIFEST_HASH = 'c33fccae0db320d3ff70a9768c2359cd2dd0d8a96db939c8198fd949b3310c37';
const LEGACY_DEHEDGE_SKILL_HASH = '80f249ece7bc3252be81ff99124ce145655e20d951159e949abe002ec52507a7';
const LEGACY_V2_DEHEDGE_SKILL_HASH = '7c5e554373d7f00e8c94d10c719e3c45e1afcea9eff906e5d1cb5eb32dd04e48';
const LEGACY_SIMPLE_SKILL_HASH = '987b5d957ad978bfb07be837600bba7ed6e6dd69171d08e1c339f14a00bb488a';
const LEGACY_SIMPLE_SKILL = 'finishing-skills/simple-technical-english/SKILL.md';

export const OPERATION_DEADLINES: Record<AgentOperation, number> = {
  research: 60_000,
  prepare: 60_000,
  proposeProbe: 6_000,
  observe: 10_000,
  review: 15_000,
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

function hash(value: string) {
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
  const body = match[2].trim();
  const scannerStart = body.indexOf('\n## Scanner');
  const instructions = (expectedName === 'dehedge' && scannerStart >= 0
    ? body.slice(0, scannerStart)
    : body).trim();
  if (!instructions) throw new Error('Finishing skill asset is empty.');
  return instructions;
}

async function readFinishingAssets(root: string) {
  const manifestText = await readRegularFile(root, FINISHING_MANIFEST);
  let manifest: unknown;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    throw new Error('Finishing skill manifest is invalid.');
  }
  if (!isRecord(manifest) || manifest.formatVersion !== 3
    || !isRecord(manifest.skills) || !isRecord(manifest.licenses)
    || !Array.isArray(manifest.support) || !isRecord(manifest.sources)) {
    throw new Error('Finishing skill manifest is invalid.');
  }
  const skills = manifest.skills;
  const licenses = manifest.licenses;
  const support = manifest.support;
  if (Object.keys(skills).length !== Object.keys(FINISHING_SKILLS).length
    || Object.entries(FINISHING_SKILLS).some(([name, assetPath]) => skills[name] !== assetPath)
    || Object.keys(licenses).length !== Object.keys(FINISHING_LICENSES).length
    || Object.entries(FINISHING_LICENSES).some(([name, assetPath]) => licenses[name] !== assetPath)
    || support.length !== FINISHING_SUPPORT.length
    || FINISHING_SUPPORT.some((assetPath) => !support.includes(assetPath))
    || Object.entries(FINISHING_SOURCES).some(([name, source]) => {
      const actual = (manifest.sources as Record<string, unknown>)[name];
      return !isRecord(actual)
        || actual.repository !== source.repository
        || actual.revision !== source.revision;
    })) {
    throw new Error('Finishing skill manifest is invalid.');
  }
  const files = {
    [FINISHING_MANIFEST]: manifestText,
    [FINISHING_SKILLS.dehedge]: await readRegularFile(root, FINISHING_SKILLS.dehedge),
    [FINISHING_SKILLS['simple-english']]: await readRegularFile(root, FINISHING_SKILLS['simple-english']),
    [FINISHING_LICENSES.dehedge]: await readRegularFile(root, FINISHING_LICENSES.dehedge),
    [FINISHING_LICENSES['simple-english']]: await readRegularFile(root, FINISHING_LICENSES['simple-english']),
    ...Object.fromEntries(await Promise.all(FINISHING_SUPPORT.map(async (assetPath) =>
      [assetPath, await readRegularFile(root, assetPath)]))),
  };
  const instructions = {
    dehedge: parseFinishingSkill(files[FINISHING_SKILLS.dehedge], 'dehedge'),
    simpleEnglish: parseFinishingSkill(files[FINISHING_SKILLS['simple-english']], 'simple-english'),
  };
  return { files, instructions };
}

function addFinishingSkills(
  bundle: AgentBundle,
  finishing: Awaited<ReturnType<typeof readFinishingAssets>>,
): AgentBundle {
  const suffix = [
    `Dehedge:\n${finishing.instructions.dehedge}`,
    `Simple English:\n${finishing.instructions.simpleEnglish}`,
    [
      'Application boundary:',
      'Keep the existing JSON shape and scoring fields.',
      'Keep exact quotes, source excerpts, citations, IDs, numeric claims, ratings, and scoring decisions unchanged.',
      'Do not execute commands, load tools, or access the filesystem from prose.',
    ].join('\n'),
  ].join('\n\n');
  const skills = Object.fromEntries(
    Object.entries(bundle.skills).map(([id, skill]) => [
      id,
      {
        ...skill,
        instructions: `${skill.instructions}\n\n${suffix}`,
        skillVersion: hash(`${skill.skillVersion}\n${suffix}`),
      },
    ]),
  ) as AgentBundle['skills'];
  const promptVersions = Object.fromEntries(
    Object.entries(bundle.manifest.operations).map(([operation, reference]) => [
      operation,
      hash(`${bundle.roles[reference.roleId].instructions}\n${skills[reference.skillId].instructions}`),
    ]),
  ) as AgentBundle['promptVersions'];
  const files = { ...bundle.files, ...finishing.files };
  const revision = hash(JSON.stringify([
    bundle.revision,
    finishing.files[FINISHING_MANIFEST],
    finishing.files[FINISHING_SKILLS.dehedge],
    finishing.files[FINISHING_SKILLS['simple-english']],
    finishing.files[FINISHING_LICENSES.dehedge],
    finishing.files[FINISHING_LICENSES['simple-english']],
    ...FINISHING_SUPPORT.map((assetPath) => finishing.files[assetPath]),
  ]));
  return { ...bundle, revision, skills, promptVersions, files };
}

async function replaceFinishingDefaultIfLegacy(
  localRoot: string,
  defaultRoot: string,
  relativePath: string,
  legacyHash: string,
) {
  const destination = path.join(localRoot, ...relativePath.split('/'));
  try {
    const current = await readFile(destination, 'utf8');
    if (hash(current.replace(/\r\n/g, '\n')) !== legacyHash) return;
  } catch (error) {
    if (!isRecord(error) || error.code !== 'ENOENT') throw error;
  }
  await mkdir(path.dirname(destination), { recursive: true });
  await copyFile(path.join(defaultRoot, ...relativePath.split('/')), destination);
}

async function migrateFinishingAssets(localRoot: string, defaultRoot: string) {
  await replaceFinishingDefaultIfLegacy(
    localRoot,
    defaultRoot,
    FINISHING_MANIFEST,
    LEGACY_FINISHING_MANIFEST_HASH,
  );
  await replaceFinishingDefaultIfLegacy(
    localRoot,
    defaultRoot,
    FINISHING_MANIFEST,
    LEGACY_V2_FINISHING_MANIFEST_HASH,
  );
  await replaceFinishingDefaultIfLegacy(
    localRoot,
    defaultRoot,
    FINISHING_SKILLS.dehedge,
    LEGACY_DEHEDGE_SKILL_HASH,
  );
  await replaceFinishingDefaultIfLegacy(
    localRoot,
    defaultRoot,
    FINISHING_SKILLS.dehedge,
    LEGACY_V2_DEHEDGE_SKILL_HASH,
  );
  const legacySimplePath = path.join(localRoot, ...LEGACY_SIMPLE_SKILL.split('/'));
  try {
    const legacySimple = await readFile(legacySimplePath, 'utf8');
    if (hash(legacySimple.replace(/\r\n/g, '\n')) === LEGACY_SIMPLE_SKILL_HASH) {
      await rm(legacySimplePath, { force: true });
    }
  } catch (error) {
    if (!isRecord(error) || error.code !== 'ENOENT') throw error;
  }
}

async function migrateQuestionBufferAssets(localRoot: string, defaultRoot: string) {
  const schemaPath = path.join(localRoot, 'schemas', 'prepare.input.schema.json');
  const skillPath = path.join(localRoot, 'skills', 'prepare', 'SKILL.md');
  const defaultSchemaPath = path.join(defaultRoot, 'schemas', 'prepare.input.schema.json');
  const [schemaText, defaultSchemaText, skillText] = await Promise.all([
    readFile(schemaPath, 'utf8'),
    readFile(defaultSchemaPath, 'utf8'),
    readFile(skillPath, 'utf8'),
  ]);
  const schema = JSON.parse(schemaText) as Record<string, unknown>;
  const defaultSchema = JSON.parse(defaultSchemaText) as Record<string, unknown>;
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const defaultProperties = isRecord(defaultSchema.properties)
    ? defaultSchema.properties
    : {};
  if (!properties.previousQuestions && defaultProperties.previousQuestions) {
    await writeFile(schemaPath, `${JSON.stringify({
      ...schema,
      properties: { ...properties, previousQuestions: defaultProperties.previousQuestions },
    }, null, 2)}\n`);
  }
  const instruction = 'Use previousQuestions as history. Generate a new question that covers new ground. Do not repeat a previous ID or topic.';
  if (!skillText.includes(instruction)) {
    await writeFile(skillPath, `${skillText.trimEnd()}\n\n${instruction}\n`);
  }
}

async function migrateZeroDomainResearchAssets(localRoot: string, defaultRoot: string) {
  for (const relativePath of [
    ['schemas', 'research.input.schema.json'],
    ['tools', 'public-discovery.json'],
  ] as const) {
    const targetPath = path.join(localRoot, ...relativePath);
    const defaultPath = path.join(defaultRoot, ...relativePath);
    const [targetText, defaultText] = await Promise.all([
      readFile(targetPath, 'utf8'),
      readFile(defaultPath, 'utf8'),
    ]);
    const targetJson = JSON.parse(targetText) as Record<string, unknown>;
    const defaultJson = JSON.parse(defaultText) as Record<string, unknown>;
    const targetContainer = relativePath[0] === 'tools' && isRecord(targetJson.parameters)
      ? targetJson.parameters
      : targetJson;
    const defaultContainer = relativePath[0] === 'tools' && isRecord(defaultJson.parameters)
      ? defaultJson.parameters
      : defaultJson;
    const targetProps = isRecord(targetContainer.properties) ? targetContainer.properties : {};
    const defaultProps = isRecord(defaultContainer.properties) ? defaultContainer.properties : {};
    if (isRecord(targetProps.approvedDomains)
      && targetProps.approvedDomains.minItems === 1
      && isRecord(defaultProps.approvedDomains)
      && defaultProps.approvedDomains.minItems === 0) {
      const updatedContainer = {
        ...targetContainer,
        properties: { ...targetProps, approvedDomains: defaultProps.approvedDomains },
      };
      const updatedJson = relativePath[0] === 'tools'
        ? { ...targetJson, parameters: updatedContainer }
        : updatedContainer;
      await writeFile(targetPath, `${JSON.stringify(updatedJson, null, 2)}\n`);
    }
  }
}

export class AgentAssetStore {
  readonly snapshotRoot: string;

  constructor(readonly defaultRoot: string, readonly localRoot: string) {
    this.snapshotRoot = path.join(path.dirname(localRoot), 'agent-snapshots');
  }

  async initialize() {
    try {
      await access(this.localRoot);
    } catch {
      await mkdir(path.dirname(this.localRoot), { recursive: true });
      await cp(this.defaultRoot, this.localRoot, { recursive: true, errorOnExist: true });
    }
  }

  async loadCurrent() {
    await migrateFinishingAssets(this.localRoot, this.defaultRoot);
    for (const relativePath of [
      FINISHING_MANIFEST,
      ...Object.values(FINISHING_SKILLS),
      ...Object.values(FINISHING_LICENSES),
      ...FINISHING_SUPPORT,
    ]) {
      try {
        await access(path.join(this.localRoot, ...relativePath.split('/')));
      } catch (error) {
        if (!isRecord(error) || error.code !== 'ENOENT') throw error;
        const source = path.join(this.defaultRoot, ...relativePath.split('/'));
        const destination = path.join(this.localRoot, ...relativePath.split('/'));
        await mkdir(path.dirname(destination), { recursive: true });
        try {
          await copyFile(source, destination, constants.COPYFILE_EXCL);
        } catch (error) {
          if (!isRecord(error) || error.code !== 'EEXIST') throw error;
        }
      }
    }
    await migrateQuestionBufferAssets(this.localRoot, this.defaultRoot);
    await migrateZeroDomainResearchAssets(this.localRoot, this.defaultRoot);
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
    } catch {
      await rm(snapshot, { recursive: true, force: true });
    }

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
        await rename(pending, snapshot);
      } catch {
        const existing = await this.loadPinned(bundle.revision);
        if (existing.revision !== bundle.revision) throw new Error('Pinned agent bundle changed.');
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
    if (hasFinishingManifest) bundle = addFinishingSkills(base, await readFinishingAssets(snapshot));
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
    await rm(this.localRoot, { recursive: true, force: true });
    await mkdir(path.dirname(this.localRoot), { recursive: true });
    await cp(this.defaultRoot, this.localRoot, { recursive: true });
    return this.status();
  }
}
