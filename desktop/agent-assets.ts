import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, cp, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadAgentBundle, type AgentBundle, type AgentOperation, type AgentRole } from '@agent-core';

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
const LEGACY_FINISHING_MANIFEST_HASH = '4584119c13a269bc993ad96ac9a0c1e39353eaa6a77b707b355fbe569f2c3d0d';
const LEGACY_V2_FINISHING_MANIFEST_HASH = 'c33fccae0db320d3ff70a9768c2359cd2dd0d8a96db939c8198fd949b3310c37';
const LEGACY_V3_FINISHING_MANIFEST_HASH = '344ab45c55113822e9ab79482fc82cc6c7b8f676ea8ad1e7e1e2da19c697d030';
const LEGACY_DEHEDGE_SKILL_HASH = '80f249ece7bc3252be81ff99124ce145655e20d951159e949abe002ec52507a7';
const LEGACY_V2_DEHEDGE_SKILL_HASH = '7c5e554373d7f00e8c94d10c719e3c45e1afcea9eff906e5d1cb5eb32dd04e48';
const LEGACY_SIMPLE_SKILL_HASH = '987b5d957ad978bfb07be837600bba7ed6e6dd69171d08e1c339f14a00bb488a';
const LEGACY_SIMPLE_SKILL = 'finishing-skills/simple-technical-english/SKILL.md';
const LEGACY_AGENT_ASSET_HASHES: Record<string, readonly string[]> = {
  'agents/interviewer.agent.md': [
    '321bdd49dbb7a5f3a56036309f05d84700c87720a29457955796718a122c97f3',
    'eb8083efd38945f542809b73e02f7d196dd6e14b8ea3bbcdbacd56a15929a544',
    '7d6bfa77a935bd8b99a6c0cc45a59b6131ad337a607793f8f3d75dcf4ef951db',
    'a3fc5bd707b19c5650179a6d779eb680ace19169846452fd26c2e9013c40fb40',
    'a8f67e96ec6d8adb3bf24910e015b9a155d84c8a156764fc964f8874919fb40a',
  ],
  'skills/research/SKILL.md': [
    '6ba700855e71efa9f579c543a898baf4117a04f5bee7cdfd481e487feea2b496',
    'e8f0b4061f8b8e3c9a6c4732d68b10d85e99db8ee70d0de656d40e8a896f67b6',
    '5e1a825d8dabd5eb0228ef17752d7b77447b8ec9568794954eb9f1e46a80db14',
  ],
  'schemas/research.input.schema.json': [
    'f3c061a3b3989ecca9d4c217ac2f0775f973cd81d566a2adca539bf3ae1aeb3b',
  ],
  'agents/coach.agent.md': [
    '656ddfbda68c4a5ebc45ba6671b012b0ad08c532a5bbf374433332ee4269fdb9',
    'f43a7263632680f0c9884fd6cbc968c38ec80a67676e7519a7fbbc48c61e4d23',
    'c5f56957c0309761e5853f1a51af076bb50212288e925379e9b528e064ae3eee',
  ],
  'skills/prepare/SKILL.md': [
    '07edd515ce18fa3ba15ddf5fa4c0e1ba62b4c4c0c38969948afc46e2d6f89011',
    'ef8aada485dbc1af4693cc3522ad3f3f8fd445ee71f946c0cf1de48f7e642405',
    'e48a607222adc2d8be9ae36008cebd7d35586939739130ca5a2cb7f9c7cca97c',
    '2841844eff0ea3a61f78b390d174bb37e27ca6fb0a2cc82f5aac0ae20d9e1194',
  ],
  'skills/probe/SKILL.md': [
    '50cd93b2f521ecabf7a0b010c57f7fab903f38f2d560ea4b28d540e9f1e75071',
    'ce137b65b83d9c08cd6bf5bfeb7d4f43eb5cb4ab1db322d95485c6fb88e0061f',
    'fc9c9dd7242ee2d5c36b509661e9a9724d043737d691e56cf4c101b4c80bcb0d',
    '6737ccfb937db472271458db63092856cc68f8c6fe3881a48764ab0fad253aef',
  ],
  'schemas/probe.input.schema.json': [
    '1e11b3547b966df566615f47068fe319838b44fcd6f0a1efb124001ae7c0a64f',
  ],
  'skills/observe/SKILL.md': [
    '8b8c72d77c8b9a301db462db225fb49c4642c80936064e931415dbe44a0650b0',
    'afd7817f2dde2fba6fb8c9fc2f947e3a5c7b765e16fa8fd93af309936cd8f7e3',
    '9670bbb6f70cb041daeb1cb5c80879b053d9e6142f97a029bab0003eca70c3c6',
  ],
  'skills/review/SKILL.md': [
    'fa37008d40db1b619bd50030151ba9b5087ef9c35609fa2b801c9d7f722f20be',
    '8cc9b5c20ea5dc71bf7246ef46e009ea428ddea6c9212d0c8c34367c8c0911f8',
    '87b16ec24a1bc2d5f7355f2aed81efab00e0eb19616c429e7ba7ed943e464da0',
  ],
};
const LEGACY_PREVIOUS_QUESTIONS_SKILL_HASHES = new Set([
  '07edd515ce18fa3ba15ddf5fa4c0e1ba62b4c4c0c38969948afc46e2d6f89011',
  'ef8aada485dbc1af4693cc3522ad3f3f8fd445ee71f946c0cf1de48f7e642405',
  'e48a607222adc2d8be9ae36008cebd7d35586939739130ca5a2cb7f9c7cca97c',
]);

export const OPERATION_DEADLINES: Record<AgentOperation, number> = {
  research: 150_000,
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
    simpleEnglish: parseFinishingSkill(files[FINISHING_SKILLS['simple-english']], 'simple-english'),
    humanizer: manifest.formatVersion === 4
      ? parseFinishingSkill(files[FINISHING_SKILLS.humanizer], 'humanizer')
      : null,
  };
  return { formatVersion: manifest.formatVersion as 3 | 4, files, instructions };
}

function addFinishingSkills(
  bundle: AgentBundle,
  finishing: Awaited<ReturnType<typeof readFinishingAssets>>,
): AgentBundle {
  const suffix = [
    `Dehedge:\n${finishing.instructions.dehedge}`,
    `Simple English:\n${finishing.instructions.simpleEnglish}`,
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
    bundle.revision,
    finishing.files[FINISHING_MANIFEST],
    ...assetPaths.map((assetPath) => finishing.files[assetPath]),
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
    FINISHING_MANIFEST,
    LEGACY_V3_FINISHING_MANIFEST_HASH,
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

async function replaceKnownAgentAssets(localRoot: string, defaultRoot: string) {
  for (const [relativePath, knownHashes] of Object.entries(LEGACY_AGENT_ASSET_HASHES)) {
    const destination = path.join(localRoot, ...relativePath.split('/'));
    let current: string;
    try {
      current = await readFile(destination, 'utf8');
    } catch (error) {
      if (!isRecord(error) || error.code !== 'ENOENT') throw error;
      continue;
    }
    if (!knownHashes.includes(hash(current.replace(/\r\n/g, '\n')))) continue;
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(path.join(defaultRoot, ...relativePath.split('/')), destination);
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (!isRecord(value)) return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) =>
    `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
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
  const skillHash = hash(skillText.replace(/\r\n/g, '\n'));
  const isLegacySkill = LEGACY_PREVIOUS_QUESTIONS_SKILL_HASHES.has(skillHash);
  const schema = JSON.parse(schemaText) as Record<string, unknown>;
  const defaultSchema = JSON.parse(defaultSchemaText) as Record<string, unknown>;
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const defaultProperties = isRecord(defaultSchema.properties)
    ? defaultSchema.properties
    : {};
  if (!properties.previousQuestions && defaultProperties.previousQuestions) {
    const legacySchema = {
      ...schema,
      properties: Object.fromEntries(
        Object.entries(properties).filter(([key]) => key !== 'previousQuestions'),
      ),
    };
    const expectedLegacySchema = {
      ...defaultSchema,
      properties: Object.fromEntries(
        Object.entries(defaultProperties).filter(([key]) => key !== 'previousQuestions'),
      ),
    };
    if (canonicalJson(legacySchema) === canonicalJson(expectedLegacySchema)) {
      await writeFile(schemaPath, `${JSON.stringify({
        ...schema,
        properties: { ...properties, previousQuestions: defaultProperties.previousQuestions },
      }, null, 2)}\n`);
    }
  }
  if (!isLegacySkill) return;
  const instruction = 'Use previousQuestions as history. Generate a new question that covers new ground. Do not repeat a previous ID or topic.';
  if (!skillText.includes(instruction)) {
    await writeFile(skillPath, `${skillText.trimEnd()}\n\n${instruction}\n`);
  }
}

async function migrateOperationInputSchema(
  localRoot: string,
  defaultRoot: string,
  schemaName: 'probe.input.schema.json' | 'observe.input.schema.json',
  requiredProperties: readonly string[],
) {
  const schemaPath = path.join(localRoot, 'schemas', schemaName);
  const defaultSchemaPath = path.join(defaultRoot, 'schemas', schemaName);
  const [schemaText, defaultSchemaText] = await Promise.all([
    readFile(schemaPath, 'utf8'),
    readFile(defaultSchemaPath, 'utf8'),
  ]);
  const schema = JSON.parse(schemaText) as Record<string, unknown>;
  const defaultSchema = JSON.parse(defaultSchemaText) as Record<string, unknown>;
  const properties = isRecord(schema.properties) ? schema.properties : null;
  const defaultProperties = isRecord(defaultSchema.properties) ? defaultSchema.properties : null;
  if (!properties || !defaultProperties) return;
  const required = Array.isArray(schema.required)
    ? schema.required.filter((property): property is string => typeof property === 'string')
    : [];
  let changed = false;
  for (const property of requiredProperties) {
    if (!defaultProperties[property]) continue;
    if (!properties[property]) {
      properties[property] = defaultProperties[property];
      changed = true;
    }
    if (!required.includes(property)) {
      required.push(property);
      changed = true;
    }
  }
  if (!changed) return;
  await writeFile(schemaPath, `${JSON.stringify({
    ...schema,
    properties,
    required,
  }, null, 2)}\n`);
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
    await replaceKnownAgentAssets(this.localRoot, this.defaultRoot);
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
    await migrateOperationInputSchema(
      this.localRoot,
      this.defaultRoot,
      'probe.input.schema.json',
      ['followUpPolicy', 'answerHistory'],
    );
    await migrateOperationInputSchema(
      this.localRoot,
      this.defaultRoot,
      'observe.input.schema.json',
      ['answerHistory'],
    );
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
      bundle = addFinishingSkills(base, await readFinishingAssets(snapshot, true));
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
    await rm(this.localRoot, { recursive: true, force: true });
    await mkdir(path.dirname(this.localRoot), { recursive: true });
    await cp(this.defaultRoot, this.localRoot, { recursive: true });
    return this.status();
  }
}
