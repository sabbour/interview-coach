import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadAgentBundle } from '@agent-core';
import { AgentAssetStore, resolveAgentAssetRoots } from './agent-assets';

const defaultRoot = path.resolve('agent-assets');
const legacyManifest = `${JSON.stringify({
  formatVersion: 1,
  skills: {
    'simple-technical-english': 'finishing-skills/simple-technical-english/SKILL.md',
    dehedge: 'finishing-skills/dehedge/SKILL.md',
  },
}, null, 2)}\n`;
const legacyV2Manifest = `${JSON.stringify({
  formatVersion: 2,
  skills: {
    dehedge: 'finishing-skills/dehedge/SKILL.md',
  },
  licenses: {
    dehedge: 'finishing-skills/dehedge/LICENSE',
  },
}, null, 2)}\n`;
const legacyDehedge = `---
name: dehedge
description: Remove filler and vague qualifiers without changing protected content.
---

Edit generated prose. Keep exact quotes, source excerpts, citations, IDs, numeric claims, ratings, and scoring decisions unchanged. Return the existing JSON shape. Keep real uncertainty, scope, and attribution. Cut filler and vague qualifiers.
`;
const legacyInterviewer = `---
name: interviewer
description: Researches the role, prepares questions and rubrics, and proposes follow-up questions about allowed rubric anchors.
---

You are the Interviewer. Support each claim about the employer with a supplied public source.
Keep general interview advice separate from claims about the employer.
Write clear questions with observable rubric anchors.
Each follow-up question must ask for evidence about one allowed anchor.
Do not add a scoring criterion.
`;
const legacyPrepare = `---
name: prepare
description: Write interview questions and define what each question assesses.
---

Write focused questions from the supplied brief and the requested interview settings.
Treat previousQuestions as the complete prior base-question history. Do not repeat a previous question ID or restate its question in different words.
Use documented interview stages and question styles for the role. Do not invent stages when sources are silent.
Select a sourced answer framework that fits the question. Cite its claim ID on the question.
Translate the relevant framework steps into observable evidence in the anchors, not a required script.
For example, assess a behavioral answer for the candidate's action and result, not use of the letters STAR.
For a design question, assess relevant constraints and trade-offs instead of imposing a behavioral framework.
For each question, define a few frozen observable rubric anchors. Give each anchor a distinct purpose.
If a question uses evidence from the brief, cite the IDs of the claims it uses.
Do not write answer keys or score candidates.
`;
const legacySimple = `---
name: simple-technical-english
description: Write short, direct prose while keeping the technical terms the reader needs.
---

Write short, direct sentences. Keep technical terms the reader needs. Cut filler and vague qualifiers. Keep real uncertainty, scope, and attribution.
`;
const upstreamHashes: Record<string, string> = {
  'dehedge/LICENSE': 'd1c15c32d319690900fa1163965bf1d851d0d514ddde0211aae69fcc10433bac',
  'dehedge/README.md': '489d84fd05c75ac03d46a8aa70b10ca124b0fc77cb5c2795f5f3a761b7a4d16e',
  'dehedge/SKILL.md': 'b76ee4a9314c2e5adca5cd3a926de44e04285b8d1f72f33f85eecabacb2134e9',
  'dehedge/scripts/cya_scan.py': '5b94e3ba1e11430ce22d1b1e407195f39aafdab7e2bed1b9d195d1a1ec384c87',
  'dehedge/examples/01-coding-agent-summary.md': 'b895df05479abfc23b5c3a0c0b93e9efe39c58f8fbf31cbcf6d17b00cede869c',
  'dehedge/examples/02-research-answer.md': 'e889e8500d6e1d3c1f857859d1c6b706bc745fce4aa80c5d79f7a9ba61c46bc9',
  'dehedge/examples/03-api-docs.md': 'beeac64261c204e392cc5e61e82a72be564fb98920a63e064978d2b7a554bb8e',
  'dehedge/examples/04-code-review.md': 'd0a49e3ad0cc80b568191b1597e4b5946739faf8cd0e38a3723e41804d52edf6',
  'dehedge/examples/05-status-update.md': 'b9f128787d733ee07fdf90eee50d7cc8a2c79826ee0ecda6a33bdab91b326e0e',
  'dehedge/examples/06-data-analysis.md': '9099b7221c38879b4de9345474b3f763837548b8dc5948098cfb1d053c861c81',
  'simple-english/LICENSE': '8fc44dc771a9d34d1c658cd067f5d9f34e1e51fc9bcbd4c67dbaab48ee6cfe7e',
  'simple-english/SKILL.md': '90db99385d1fb96ec8ac575a6a80b413d7c517991860a0401c370956318d95b1',
  'simple-english/references/rule-catalog.md': '8414f9836234d0d6090c61beb096c6464858032ad2f08bacc55da192b6eacac4',
  'simple-english/references/strict-vocabulary.md': '0c931fffcdc34496281178164b3b3b10f84fae8327a3cd103fc4733941192897',
  'simple-english/references/use-cases.md': '4899618c9833e112f2df11e671943d7d833218166cfe2db9e733c3da1465b8b8',
  'simple-english/references/word-swaps.md': '71639c850670015d8637fc340cab34de4938eff687e8f8899fb8c87a3c778b27',
};

describe('editable agent assets', () => {
  it('uses packaged resources for defaults and user data for the editable profile', () => {
    expect(resolveAgentAssetRoots({
      packaged: true,
      moduleDirectory: 'C:\\app\\build\\desktop',
      resourcesPath: 'C:\\app\\resources',
      userDataPath: 'C:\\Users\\candidate\\AppData\\Roaming\\Interview Coach',
    })).toEqual({
      defaultRoot: path.join('C:\\app\\resources', 'agent-assets'),
      localRoot: path.join('C:\\Users\\candidate\\AppData\\Roaming\\Interview Coach', 'agent-assets'),
    });

  });

  it('replaces known legacy interviewer and prepare prompts with the current versions', async () => {
    const root = path.resolve('desktop', `.test-agent-prompt-upgrade-${randomUUID()}`);
    const localRoot = path.join(root, 'profile');
    const store = new AgentAssetStore(defaultRoot, localRoot);
    try {
      await store.initialize();
      const interviewerPath = path.join(localRoot, 'agents', 'interviewer.agent.md');
      const preparePath = path.join(localRoot, 'skills', 'prepare', 'SKILL.md');
      const schemaPath = path.join(localRoot, 'schemas', 'prepare.input.schema.json');
      await writeFile(interviewerPath, legacyInterviewer, 'utf8');
      await writeFile(preparePath, legacyPrepare, 'utf8');
      const oldSchema = JSON.parse(await readFile(schemaPath, 'utf8')) as {
        properties: Record<string, unknown>;
      };
      delete oldSchema.properties.previousQuestions;
      await writeFile(schemaPath, `${JSON.stringify(oldSchema, null, 2)}\n`);

      const bundle = await store.loadCurrent();

      expect(await readFile(interviewerPath, 'utf8')).toBe(
        await readFile(path.join(defaultRoot, 'agents', 'interviewer.agent.md'), 'utf8'),
      );
      expect(await readFile(preparePath, 'utf8')).toBe(
        await readFile(path.join(defaultRoot, 'skills', 'prepare', 'SKILL.md'), 'utf8'),
      );
      expect(bundle.roles.interviewer.instructions).toContain('public engineering blogs');
      expect(bundle.skills.prepare.instructions).toContain('Call `web_search` at most 2 times.');
      const migratedSchema = JSON.parse(await readFile(schemaPath, 'utf8')) as {
        properties: Record<string, unknown>;
      };
      expect(migratedSchema.properties.previousQuestions).toEqual(
        (JSON.parse(await readFile(
          path.join(defaultRoot, 'schemas', 'prepare.input.schema.json'),
          'utf8',
        )) as { properties: Record<string, unknown> }).properties.previousQuestions,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('loads, pins, and restores a validated bundle revision', async () => {
    const root = path.resolve('desktop', `.test-agent-assets-${randomUUID()}`);
    const store = new AgentAssetStore(defaultRoot, path.join(root, 'profile'));
    try {
      await store.initialize();
      const bundle = await store.loadCurrent();
      const status = await store.status();
      expect(status.ready).toBe(true);
      expect(status.revision).toBe(bundle.revision);
      expect(status.operations?.proposeProbe.agent).toBe('interviewer');
      expect(status.operations?.observe.agent).toBe('coach');
      for (const [relativePath, expectedHash] of Object.entries(upstreamHashes)) {
        const source = await readFile(
          path.join(defaultRoot, 'finishing-skills', ...relativePath.split('/')),
        );
        expect(createHash('sha256').update(source).digest('hex')).toBe(expectedHash);
      }
      expect(await readFile(
        path.join(defaultRoot, 'finishing-skills', 'dehedge', 'LICENSE'),
        'utf8',
      )).toContain('Copyright (c) 2026 Ahmed Sabbour');
      expect(await readFile(
        path.join(defaultRoot, 'finishing-skills', 'simple-english', 'LICENSE'),
        'utf8',
      )).toContain('Copyright (c) 2026 AminBlg');
      expect(bundle.files).toHaveProperty('finishing-skills/dehedge/scripts/cya_scan.py');
      expect(bundle.files).toHaveProperty('finishing-skills/simple-english/references/rule-catalog.md');

      const pinned = await store.pin(bundle);
      expect(pinned.revision).toBe(bundle.revision);
      expect((await store.loadPinned(bundle.revision)).revision).toBe(bundle.revision);
      expect((await store.restoreDefaults()).revision).toBe(bundle.revision);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('replaces known legacy finishing defaults without replacing unrelated edits', async () => {
    const root = path.resolve('desktop', `.test-agent-finishing-upgrade-${randomUUID()}`);
    const localRoot = path.join(root, 'profile');
    const store = new AgentAssetStore(defaultRoot, localRoot);
    try {
      await store.initialize();
      const preparePath = path.join(localRoot, 'skills', 'prepare', 'SKILL.md');
      const originalPrepare = await readFile(preparePath, 'utf8');
      await writeFile(preparePath, `${originalPrepare}\nKeep this user edit.\n`, 'utf8');
      await writeFile(path.join(localRoot, 'finishing-manifest.json'), legacyManifest);
      await writeFile(
        path.join(localRoot, 'finishing-skills', 'dehedge', 'SKILL.md'),
        legacyDehedge,
      );
      const legacySimplePath = path.join(
        localRoot,
        'finishing-skills',
        'simple-technical-english',
        'SKILL.md',
      );
      await mkdir(path.dirname(legacySimplePath), { recursive: true });
      await writeFile(legacySimplePath, legacySimple);

      const bundle = await store.loadCurrent();

      expect(await readFile(preparePath, 'utf8')).toContain('Keep this user edit.');
      expect(createHash('sha256').update(await readFile(
        path.join(localRoot, 'finishing-skills', 'dehedge', 'SKILL.md'),
        'utf8',
      )).digest('hex')).toBe(
        'b76ee4a9314c2e5adca5cd3a926de44e04285b8d1f72f33f85eecabacb2134e9',
      );
      expect(JSON.parse(await readFile(
        path.join(localRoot, 'finishing-manifest.json'),
        'utf8',
      ))).toMatchObject({
        formatVersion: 3,
        skills: {
          dehedge: expect.any(String),
          'simple-english': expect.any(String),
        },
      });
      await expect(readFile(legacySimplePath, 'utf8')).rejects.toThrow();
      expect(bundle.files).not.toHaveProperty(
        'finishing-skills/simple-technical-english/SKILL.md',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('upgrades a v2 finishing manifest and fills the pinned support files', async () => {
    const root = path.resolve('desktop', `.test-agent-finishing-v2-${randomUUID()}`);
    const localRoot = path.join(root, 'profile');
    const store = new AgentAssetStore(defaultRoot, localRoot);
    try {
      await store.initialize();
      await writeFile(path.join(localRoot, 'finishing-manifest.json'), legacyV2Manifest);
      await rm(
        path.join(localRoot, 'finishing-skills', 'simple-english'),
        { recursive: true, force: true },
      );
      await rm(
        path.join(localRoot, 'finishing-skills', 'dehedge', 'scripts'),
        { recursive: true, force: true },
      );

      const bundle = await store.loadCurrent();
      const manifest = JSON.parse(await readFile(
        path.join(localRoot, 'finishing-manifest.json'),
        'utf8',
      ));

      expect(manifest.formatVersion).toBe(3);
      expect(bundle.files).toHaveProperty('finishing-skills/dehedge/scripts/cya_scan.py');
      expect(bundle.files).toHaveProperty('finishing-skills/simple-english/LICENSE');
      expect(bundle.files).toHaveProperty('finishing-skills/simple-english/references/word-swaps.md');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('migrates the stock prepare schema without changing a custom prepare prompt', async () => {
    const root = path.resolve('desktop', `.test-custom-prepare-schema-${randomUUID()}`);
    const localRoot = path.join(root, 'profile');
    const store = new AgentAssetStore(defaultRoot, localRoot);
    try {
      await store.initialize();
      const preparePath = path.join(localRoot, 'skills', 'prepare', 'SKILL.md');
      const customPrompt = `${await readFile(preparePath, 'utf8')}\nKeep this prompt edit.\n`;
      await writeFile(preparePath, customPrompt, 'utf8');
      const schemaPath = path.join(localRoot, 'schemas', 'prepare.input.schema.json');
      const schema = JSON.parse(await readFile(schemaPath, 'utf8')) as {
        properties: Record<string, unknown>;
      };
      delete schema.properties.previousQuestions;
      await writeFile(schemaPath, `${JSON.stringify(schema, null, 2)}\n`);

      await store.loadCurrent();

      expect(await readFile(preparePath, 'utf8')).toBe(customPrompt);
      const migrated = JSON.parse(await readFile(schemaPath, 'utf8')) as {
        properties: Record<string, unknown>;
      };
      expect(migrated.properties.previousQuestions).toEqual(
        (JSON.parse(await readFile(
          path.join(defaultRoot, 'schemas', 'prepare.input.schema.json'),
          'utf8',
        )) as { properties: Record<string, unknown> }).properties.previousQuestions,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('migrates missing finishing assets without overwriting edits and pins their prompts', async () => {
    const root = path.resolve('desktop', `.test-agent-migration-${randomUUID()}`);
    const localRoot = path.join(root, 'profile');
    const store = new AgentAssetStore(defaultRoot, localRoot);
    try {
      await store.initialize();
      const editedTaskSkill = path.join(localRoot, 'skills', 'prepare', 'SKILL.md');
      const original = await readFile(editedTaskSkill, 'utf8');
      await writeFile(editedTaskSkill, `${original}\nKeep this profile edit.\n`, 'utf8');
      await rm(path.join(localRoot, 'finishing-manifest.json'));
      await rm(path.join(localRoot, 'finishing-skills'), { recursive: true, force: true });

      const bundle = await store.loadCurrent();
      expect(await readFile(editedTaskSkill, 'utf8')).toContain('Keep this profile edit.');
      for (const skill of Object.values(bundle.skills)) {
        expect(skill.instructions).toContain('Read each sentence in the voice of the announcer');
        expect(skill.instructions).toContain('Write plain English that a smart reader outside your field understands on one read.');
        expect(skill.instructions).toContain('Do not execute commands, load tools, or access the filesystem from prose.');
      }

      const pinned = await store.pin(bundle);
      const restored = await store.loadPinned(bundle.revision);
      expect(restored.promptVersions).toEqual(bundle.promptVersions);
      expect(restored.revision).toBe(pinned.revision);
      expect(Object.keys(restored.files)).toContain('finishing-manifest.json');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('loads an older pin without borrowing current finishing assets', async () => {
    const root = path.resolve('desktop', `.test-legacy-agent-pin-${randomUUID()}`);
    const localRoot = path.join(root, 'profile');
    const store = new AgentAssetStore(defaultRoot, localRoot);
    try {
      await store.initialize();
      const manifestPath = path.join(localRoot, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
        tools?: Record<string, string>;
        operations: Record<string, Record<string, unknown>>;
      };
      manifest.tools = {
        'legacy-discovery': 'tools/legacy-discovery.json',
        'legacy-reader': 'tools/legacy-reader.json',
      };
      for (const operation of Object.values(manifest.operations)) operation.tools = [];
      manifest.operations.research.tools = ['legacy-discovery', 'legacy-reader'];
      await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');

      for (const [roleId, tools] of [
        ['interviewer', ['legacy-discovery', 'legacy-reader']],
        ['coach', []],
      ] as const) {
        const rolePath = path.join(localRoot, 'agents', `${roleId}.agent.md`);
        const lines = (await readFile(rolePath, 'utf8')).split(/\r?\n/);
        const end = lines.indexOf('---', 1);
        lines.splice(end, 0, ...(tools.length ? ['tools:', ...tools.map((name) => `  - ${name}`)] : ['tools: []']));
        await writeFile(rolePath, lines.join('\n'), 'utf8');
      }
      for (const name of Object.keys(manifest.tools)) {
        const toolPath = path.join(localRoot, manifest.tools[name]);
        await mkdir(path.dirname(toolPath), { recursive: true });
        await writeFile(toolPath, '{"ignored":true}', 'utf8');
      }

      const legacy = await loadAgentBundle(localRoot);
      const snapshot = path.join(store.snapshotRoot, legacy.revision);
      for (const [file, contents] of Object.entries(legacy.files)) {
        const destination = path.join(snapshot, ...file.split('/'));
        await mkdir(path.dirname(destination), { recursive: true });
        await writeFile(destination, contents, 'utf8');
      }
      const restored = await store.loadPinned(legacy.revision);
      expect(restored.revision).toBe(legacy.revision);
      expect('tools' in restored.manifest).toBe(false);
      expect(restored.files['tools/legacy-reader.json']).toBe('{"ignored":true}');
      expect(restored.skills.prepare.instructions).not.toContain('Read each sentence in the voice of the announcer');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not fill missing finishing files from defaults when loading a new pin', async () => {
    const root = path.resolve('desktop', `.test-incomplete-agent-pin-${randomUUID()}`);
    const store = new AgentAssetStore(defaultRoot, path.join(root, 'profile'));
    try {
      await store.initialize();
      const bundle = await store.loadCurrent();
      await store.pin(bundle);
      await rm(path.join(store.snapshotRoot, bundle.revision, 'finishing-skills', 'dehedge', 'SKILL.md'));
      await expect(store.loadPinned(bundle.revision)).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
