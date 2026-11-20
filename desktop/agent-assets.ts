import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, cp, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadAgentBundle, type AgentBundle, type AgentOperation, type AgentRole } from '@agent-core';

const FINISHING_MANIFEST = 'finishing-manifest.json';
const FINISHING_SKILLS = {
  'simple-technical-english': 'finishing-skills/simple-technical-english/SKILL.md',
  dehedge: 'finishing-skills/dehedge/SKILL.md',
} as const;

export const OPERATION_DEADLINES: Record<AgentOperation, number> = {
  research: 30_000,
  prepare: 30_000,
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
  const instructions = match[2].trim();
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
  if (!isRecord(manifest) || manifest.formatVersion !== 1 || !isRecord(manifest.skills)) {
    throw new Error('Finishing skill manifest is invalid.');
  }
  const skills = manifest.skills;
  if (Object.keys(skills).length !== Object.keys(FINISHING_SKILLS).length
    || Object.entries(FINISHING_SKILLS).some(([name, assetPath]) => skills[name] !== assetPath)) {
    throw new Error('Finishing skill manifest is invalid.');
  }
  const files = {
    [FINISHING_MANIFEST]: manifestText,
    [FINISHING_SKILLS['simple-technical-english']]:
      await readRegularFile(root, FINISHING_SKILLS['simple-technical-english']),
    [FINISHING_SKILLS.dehedge]: await readRegularFile(root, FINISHING_SKILLS.dehedge),
  };
  const instructions = {
    simple: parseFinishingSkill(files[FINISHING_SKILLS['simple-technical-english']], 'simple-technical-english'),
    dehedge: parseFinishingSkill(files[FINISHING_SKILLS.dehedge], 'dehedge'),
  };
  return { files, instructions };
}

function addFinishingSkills(
  bundle: AgentBundle,
  finishing: Awaited<ReturnType<typeof readFinishingAssets>>,
): AgentBundle {
  const suffix = [
    `Simple Technical English:\n${finishing.instructions.simple}`,
    `Dehedge:\n${finishing.instructions.dehedge}`,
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
    finishing.files[FINISHING_SKILLS['simple-technical-english']],
    finishing.files[FINISHING_SKILLS.dehedge],
  ]));
  return { ...bundle, revision, skills, promptVersions, files };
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
    for (const relativePath of [FINISHING_MANIFEST, ...Object.values(FINISHING_SKILLS)]) {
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
