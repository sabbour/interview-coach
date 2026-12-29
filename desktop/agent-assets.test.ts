import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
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
const legacyV3Manifest = `${JSON.stringify({
  formatVersion: 3,
  skills: {
    dehedge: 'finishing-skills/dehedge/SKILL.md',
    'simple-english': 'finishing-skills/simple-english/SKILL.md',
  },
  licenses: {
    dehedge: 'finishing-skills/dehedge/LICENSE',
    'simple-english': 'finishing-skills/simple-english/LICENSE',
  },
  support: [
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
  ],
  sources: {
    dehedge: {
      repository: 'sabbour/dehedge',
      revision: '554e28a42e8af009d477e5cbcc06b7d6ff0f77cc',
    },
    'simple-english': {
      repository: 'AminBlg/SimpleEnglish',
      revision: '300432a9e4c473229a7049ab61b8ca2522d9214c',
    },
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
const legacyResearchInputSchema = `{
  "type": "object",
  "properties": {
    "publicContext": {
      "type": "object",
      "properties": {
        "company": { "type": "string", "minLength": 1, "maxLength": 200 },
        "role": { "type": "string", "minLength": 1, "maxLength": 200 }
      },
      "required": ["company", "role"],
      "additionalProperties": false
    },
    "publicLinks": {
      "type": "array",
      "items": { "type": "string", "maxLength": 2048 },
      "maxItems": 10
    },
    "candidateSources": {
      "type": "array",
      "items": { "$ref": "#/definitions/candidateSource" },
      "maxItems": 30
    },
    "evidenceRevision": { "type": "string", "minLength": 1, "maxLength": 128 }
  },
  "definitions": {
    "candidateSource": {
      "type": "object",
      "properties": {
        "id": { "type": "string", "minLength": 1, "maxLength": 128 },
        "label": { "type": "string", "minLength": 1, "maxLength": 300 },
        "locator": { "type": "string", "minLength": 1, "maxLength": 300 },
        "text": { "type": "string", "minLength": 1, "maxLength": 12000 },
        "contentHash": { "type": "string", "minLength": 1, "maxLength": 128 }
      },
      "required": ["id", "label", "locator", "text", "contentHash"],
      "additionalProperties": false
    }
  },
  "required": ["publicContext", "publicLinks", "candidateSources", "evidenceRevision"],
  "additionalProperties": false
}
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
  'humanizer/LICENSE': '4ac4810254ab36d45419141aeb8e69bf50652cfafe5b2dab947d06d44e5cbf96',
  'humanizer/SKILL.md': '3013910ef5433dab12f0d2b86d9cf9e3421a253ef986518a68ef07aa29629bdc',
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
      const probeSchemaPath = path.join(localRoot, 'schemas', 'probe.input.schema.json');
      const observeSchemaPath = path.join(localRoot, 'schemas', 'observe.input.schema.json');
      const researchSchemaPath = path.join(localRoot, 'schemas', 'research.input.schema.json');
      await writeFile(interviewerPath, legacyInterviewer, 'utf8');
      await writeFile(preparePath, legacyPrepare, 'utf8');
      await writeFile(researchSchemaPath, legacyResearchInputSchema, 'utf8');
      const bundle = await store.loadCurrent();

      expect(await readFile(interviewerPath, 'utf8')).toBe(
        await readFile(path.join(defaultRoot, 'agents', 'interviewer.agent.md'), 'utf8'),
      );
      expect(await readFile(preparePath, 'utf8')).toBe(
        await readFile(path.join(defaultRoot, 'skills', 'prepare', 'SKILL.md'), 'utf8'),
      );
      expect(bundle.roles.interviewer.instructions).toContain('bounded search plan');
      expect(bundle.skills.research.instructions).toContain('official candidate prep from the company for this role and round');
      expect(bundle.skills.prepare.instructions).toContain('Do not fetch public pages or read raw packets.');
      expect(bundle.skills.research.instructions).toContain('Use up to five `web_search` calls for gaps.');
      expect(bundle.skills.research.instructions).toContain('Respect HTTP 403');
      expect(bundle.skills.research.instructions).toContain('do not rely on fixed URLs');
      expect(bundle.skills.research.instructions).toContain('Mark community-derived claims as anecdotal');
      expect(bundle.skills.research.instructions).toContain('Put unanswered questions about the company, round, or answer method in `gaps`.');
      expect(bundle.skills.probe.instructions).toContain('maximum number of follow-up questions');
      expect(bundle.roles.interviewer.instructions).toContain('moves to the next base question');
      expect(bundle.skills.probe.instructions).toContain('Do not repeat a request for exact metrics');
      expect(bundle.skills.probe.instructions).toContain('Recognize explicit passes, skips, and refusals');
      expect(bundle.skills.probe.instructions).toContain('keep the examples separate unless the candidate has linked them');
      expect(bundle.skills.observe.instructions).toContain('Mark affected anchors `not_assessed`');
      expect(bundle.skills.observe.instructions).toContain('distinguish details newly supplied');
      expect(bundle.skills.review.instructions).toContain('Do not combine examples from different products or decisions');
      expect(bundle.skills.review.instructions).toContain('Do not invent figures, executive sponsorship');
      const migratedResearchSchema = JSON.parse(await readFile(researchSchemaPath, 'utf8')) as {
        properties: Record<string, unknown>;
      };
      expect(migratedResearchSchema.properties.interviewType).toEqual({ type: 'string', maxLength: 200 });
      const restoredProbeSchema = JSON.parse(await readFile(probeSchemaPath, 'utf8')) as {
        properties: Record<string, unknown>;
        required: string[];
      };
      const defaultProbeSchema = JSON.parse(await readFile(
        path.join(defaultRoot, 'schemas', 'probe.input.schema.json'),
        'utf8',
      )) as { properties: Record<string, unknown>; required: string[] };
      expect(restoredProbeSchema.properties).toEqual(defaultProbeSchema.properties);
      expect(new Set(restoredProbeSchema.required)).toEqual(new Set(defaultProbeSchema.required));
      const customizedProbeSchema = JSON.parse(await readFile(probeSchemaPath, 'utf8')) as {
        properties: Record<string, unknown>;
        required: string[];
      };
      delete customizedProbeSchema.properties.followUpPolicy;
      delete customizedProbeSchema.properties.answerHistory;
      customizedProbeSchema.properties.localPolicyNote = { type: 'string' };
      customizedProbeSchema.required = customizedProbeSchema.required.filter(
        (property) => property !== 'followUpPolicy' && property !== 'answerHistory',
      );
      await writeFile(probeSchemaPath, `${JSON.stringify(customizedProbeSchema, null, 2)}\n`);
      const customizedObserveSchema = JSON.parse(await readFile(observeSchemaPath, 'utf8')) as {
        properties: Record<string, unknown>;
        required: string[];
      };
      delete customizedObserveSchema.properties.answerHistory;
      customizedObserveSchema.properties.localCoachNote = { type: 'string' };
      customizedObserveSchema.required = customizedObserveSchema.required.filter(
        (property) => property !== 'answerHistory',
      );
      await writeFile(observeSchemaPath, `${JSON.stringify(customizedObserveSchema, null, 2)}\n`);
      await store.loadCurrent();
      const migratedCustomProbeSchema = JSON.parse(await readFile(probeSchemaPath, 'utf8')) as {
        properties: Record<string, unknown>;
        required: string[];
      };
      expect(migratedCustomProbeSchema.properties.localPolicyNote).toBeUndefined();
      expect(migratedCustomProbeSchema).toEqual(defaultProbeSchema);
      const migratedCustomObserveSchema = JSON.parse(await readFile(observeSchemaPath, 'utf8')) as {
        properties: Record<string, unknown>;
        required: string[];
      };
      expect(migratedCustomObserveSchema.properties.localCoachNote).toBeUndefined();
      expect(await readFile(observeSchemaPath, 'utf8')).toBe(
        await readFile(path.join(defaultRoot, 'schemas', 'observe.input.schema.json'), 'utf8'),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('replaces a stale prepare contract that rejected packet research', async () => {
    const root = path.resolve('desktop', `.test-stale-prepare-schema-${randomUUID()}`);
    const localRoot = path.join(root, 'profile');
    const store = new AgentAssetStore(defaultRoot, localRoot);
    try {
      await store.initialize();
      const schemaPath = path.join(localRoot, 'schemas', 'prepare.input.schema.json');
      const stale = JSON.parse(await readFile(schemaPath, 'utf8')) as {
        properties: { company?: unknown };
        definitions: {
          roleBrief: { properties: { stage?: unknown; frameworkClaims?: unknown } };
          claim: { properties: { packetKind?: unknown; packetField?: unknown } };
        };
      };
      delete stale.properties.company;
      delete stale.definitions.roleBrief.properties.stage;
      delete stale.definitions.roleBrief.properties.frameworkClaims;
      delete stale.definitions.claim.properties.packetKind;
      delete stale.definitions.claim.properties.packetField;
      await writeFile(schemaPath, `${JSON.stringify(stale, null, 2)}\n`, 'utf8');

      const bundle = await store.loadCurrent();
      const definitions = bundle.schemas['prepare.input'].definitions as {
        roleBrief: { properties: Record<string, unknown> };
        claim: { properties: Record<string, unknown> };
      };
      const roleBrief = definitions.roleBrief;
      const claim = definitions.claim;

      expect(roleBrief.properties.stage).toEqual({ type: 'string', minLength: 1, maxLength: 200 });
      expect(roleBrief.properties.frameworkClaims).toBeDefined();
      expect(claim.properties.packetKind).toBeDefined();
      expect(claim.properties.packetField).toBeDefined();
      expect(await readFile(schemaPath, 'utf8')).toBe(
        await readFile(path.join(defaultRoot, 'schemas', 'prepare.input.schema.json'), 'utf8'),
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
      expect(status.operations?.research.deadlineMs).toBe(600_000);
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
      expect(await readFile(
        path.join(defaultRoot, 'finishing-skills', 'humanizer', 'LICENSE'),
        'utf8',
      )).toContain('Copyright (c) 2025 Siqi Chen');
      expect(await readFile(
        path.join(defaultRoot, 'finishing-skills', 'humanizer', 'SKILL.md'),
        'utf8',
      )).toContain('version: "4.0.0"');
      expect(JSON.parse(await readFile(
        path.join(defaultRoot, 'finishing-manifest.json'),
        'utf8',
      ))).toMatchObject({
        formatVersion: 4,
        sources: {
          humanizer: {
            repository: 'blader/humanizer',
            revision: 'a32f24407364c74c812b43c15926d638bee1e072',
          },
        },
      });
      expect(bundle.files).toHaveProperty('finishing-skills/dehedge/scripts/cya_scan.py');
      expect(bundle.files).toHaveProperty('finishing-skills/simple-english/references/rule-catalog.md');
      expect(bundle.files).toHaveProperty('finishing-skills/humanizer/SKILL.md');
      expect(bundle.files).toHaveProperty('finishing-skills/humanizer/LICENSE');
      for (const skillId of ['prepare', 'probe', 'observe', 'review']) {
        expect(bundle.skills[skillId as keyof typeof bundle.skills].instructions).toContain('Humanizer:');
      }

      const pinned = await store.pin(bundle);
      expect(pinned.revision).toBe(bundle.revision);
      expect((await store.loadPinned(bundle.revision)).revision).toBe(bundle.revision);
      expect((await store.restoreDefaults()).revision).toBe(bundle.revision);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('loads and pins the profile when a junction or AppX redirection is above user data', async () => {
    const root = path.resolve('desktop', `.test-agent-assets-${randomUUID()}`);
    await mkdir(path.join(root, 'physical'), { recursive: true });
    await symlink(path.join(root, 'physical'), path.join(root, 'userData'), 'junction');
    const store = new AgentAssetStore(defaultRoot, path.join(root, 'userData', 'profile'));
    try {
      const bundle = await store.loadCurrent();
      expect((await store.pin(bundle)).revision).toBe(bundle.revision);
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
        formatVersion: 4,
        skills: {
          dehedge: expect.any(String),
          'simple-english': expect.any(String),
          humanizer: expect.any(String),
        },
      });
      expect(await readFile(legacySimplePath, 'utf8')).toBe(legacySimple);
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

      expect(manifest.formatVersion).toBe(4);
      expect(bundle.files).toHaveProperty('finishing-skills/dehedge/scripts/cya_scan.py');
      expect(bundle.files).toHaveProperty('finishing-skills/simple-english/LICENSE');
      expect(bundle.files).toHaveProperty('finishing-skills/simple-english/references/word-swaps.md');
      expect(bundle.files).toHaveProperty('finishing-skills/humanizer/SKILL.md');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('migrates the stock v3 finishing manifest and fills Humanizer assets', async () => {
    const root = path.resolve('desktop', `.test-agent-finishing-v3-${randomUUID()}`);
    const localRoot = path.join(root, 'profile');
    const store = new AgentAssetStore(defaultRoot, localRoot);
    try {
      await store.initialize();
      await writeFile(path.join(localRoot, 'finishing-manifest.json'), legacyV3Manifest);
      await rm(
        path.join(localRoot, 'finishing-skills', 'humanizer'),
        { recursive: true, force: true },
      );

      const bundle = await store.loadCurrent();
      const manifest = JSON.parse(await readFile(
        path.join(localRoot, 'finishing-manifest.json'),
        'utf8',
      ));

      expect(manifest.formatVersion).toBe(4);
      expect(manifest.sources.humanizer).toEqual({
        repository: 'blader/humanizer',
        revision: 'a32f24407364c74c812b43c15926d638bee1e072',
      });
      expect(bundle.files).toHaveProperty('finishing-skills/humanizer/SKILL.md');
      expect(bundle.files).toHaveProperty('finishing-skills/humanizer/LICENSE');
      expect(bundle.skills.prepare.instructions).toContain('Humanizer:');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('pins Humanizer metadata and content into skill and bundle revisions', async () => {
    const root = path.resolve('desktop', `.test-agent-humanizer-revision-${randomUUID()}`);
    const localRoot = path.join(root, 'profile');
    const store = new AgentAssetStore(defaultRoot, localRoot);
    try {
      await store.initialize();
      const original = await store.loadCurrent();
      const skillPath = path.join(localRoot, 'finishing-skills', 'humanizer', 'SKILL.md');
      const skill = await readFile(skillPath, 'utf8');
      await writeFile(skillPath, `${skill}\nLocal version marker.\n`, 'utf8');
      const edited = await store.loadCurrent();

      expect(edited.revision).not.toBe(original.revision);
      expect(edited.skills.prepare.skillVersion).not.toBe(original.skills.prepare.skillVersion);
      expect(edited.files['finishing-skills/humanizer/SKILL.md']).toContain('Local version marker.');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects a Humanizer asset that does not match the pinned skill version', async () => {
    const root = path.resolve('desktop', `.test-agent-humanizer-version-${randomUUID()}`);
    const localRoot = path.join(root, 'profile');
    const store = new AgentAssetStore(defaultRoot, localRoot);
    try {
      await store.initialize();
      const skillPath = path.join(localRoot, 'finishing-skills', 'humanizer', 'SKILL.md');
      const skill = await readFile(skillPath, 'utf8');
      await writeFile(skillPath, skill.replace('version: "4.0.0"', 'version: "4.0.1"'), 'utf8');
      await expect(store.loadCurrent()).rejects.toThrow('Finishing skill asset is invalid.');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('updates a v1 prepare prompt and prior defaults while preserving custom files', async () => {
    const root = path.resolve('desktop', `.test-custom-prepare-schema-${randomUUID()}`);
    const localRoot = path.join(root, 'profile');
    const store = new AgentAssetStore(defaultRoot, localRoot);
    try {
      await mkdir(path.join(localRoot, 'skills', 'prepare'), { recursive: true });
      await mkdir(path.join(localRoot, 'agents'));
      const preparePath = path.join(localRoot, 'skills', 'prepare', 'SKILL.md');
      // Git 37a0afd with the exact suffix appended by the former question buffer migration.
      const oldPrepare = [
        '---', 'name: prepare',
        'description: Write focused interview questions and frozen, observable rubric anchors.',
        '---', '',
        'Use the supplied brief and requested interview settings. Give each question a',
        'small set of distinct, frozen observable rubric anchors. Cite brief claim IDs',
        'when the question depends on evidence. Do not write answer keys or score',
        'candidates.', '',
        'Use previousQuestions as history. Generate a new question that covers new ground. Do not repeat a previous ID or topic.', '',
      ].join('\n');
      const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
      expect(sha(oldPrepare)).toBe('dd13170a2bc9f563e1126a58dfd756412001bffc941dbefea491ae70106f11e0');
      await writeFile(preparePath, oldPrepare);
      const coachPath = path.join(localRoot, 'agents', 'coach.agent.md');
      const customCoach = '---\r\nname: coach\r\ndescription: My coach.\r\n---\r\n\r\nKeep this prompt.\r\ntools: This line belongs to the prompt.\r\n';
      await writeFile(coachPath, customCoach.replace('description: My coach.\r\n',
        'description: My coach.\r\ntools:\r\n  - old-tool\r\n'));
      const previousDefault = 'Default from a prior installation.\n';
      const readme = path.join(localRoot, 'README.md');
      const extra = path.join(localRoot, 'extra.txt');
      const ledger = path.join(localRoot, '.defaults.json');
      await writeFile(readme, previousDefault);
      await writeFile(extra, 'Keep my file.');
      await writeFile(ledger, JSON.stringify({
        'README.md': sha(previousDefault),
        'agents/coach.agent.md': sha('A different stock prompt.'),
      }));

      await store.initialize();
      const bundle = await store.loadCurrent();
      expect(await readFile(preparePath)).toEqual(await readFile(path.join(defaultRoot, 'skills', 'prepare', 'SKILL.md')));
      expect(await readFile(readme)).toEqual(await readFile(path.join(defaultRoot, 'README.md')));
      expect(await readFile(coachPath, 'utf8')).toBe(customCoach);
      expect(await readFile(extra, 'utf8')).toBe('Keep my file.');
      expect(JSON.parse(await readFile(ledger, 'utf8'))['agents/coach.agent.md'])
        .toBe(sha(await readFile(path.join(defaultRoot, 'agents', 'coach.agent.md'))));
      expect((await store.pin(bundle)).files).not.toHaveProperty('.defaults.json');
      expect((await store.loadCurrent()).revision).toBe(bundle.revision);
      expect((await store.restoreDefaults()).ready).toBe(true);
      expect(await readFile(extra, 'utf8')).toBe('Keep my file.');
      expect((await store.loadPinned(bundle.revision)).roles.coach.instructions).toContain('Keep this prompt.');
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
      for (const skill of Object.values(bundle.skills).filter(({ id }) => id !== 'research')) {
        expect(skill.instructions).toContain('Read each sentence in the voice of the announcer');
        expect(skill.instructions).not.toContain('Simple English:');
        expect(skill.instructions).toContain('Humanizer:');
        expect(skill.instructions).toContain('low-priority, prose-only style pass');
        expect(skill.instructions).toContain('system, safety, logic, or output-contract instructions');
        expect(skill.instructions).toContain('technical identifiers, facts, claims, code');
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

  it('restores a saved format-3 finishing bundle without Humanizer', async () => {
    const root = path.resolve('desktop', `.test-v3-agent-pin-${randomUUID()}`);
    const localRoot = path.join(root, 'profile');
    const store = new AgentAssetStore(defaultRoot, localRoot);
    try {
      await store.initialize();
      await writeFile(path.join(localRoot, 'finishing-manifest.json'), legacyV3Manifest);
      await rm(path.join(localRoot, 'finishing-skills', 'humanizer'), {
        recursive: true,
        force: true,
      });
      const manifest = JSON.parse(legacyV3Manifest) as {
        skills: Record<string, string>;
        licenses: Record<string, string>;
        support: string[];
      };
      const base = await loadAgentBundle(localRoot);
      const finishingPaths = [
        'finishing-manifest.json',
        ...Object.values(manifest.skills),
        ...Object.values(manifest.licenses),
        ...manifest.support,
      ];
      const contents = Object.fromEntries(await Promise.all(
        finishingPaths.map(async (assetPath) => [
          assetPath,
          await readFile(path.join(localRoot, ...assetPath.split('/')), 'utf8'),
        ]),
      ));
      const revision = createHash('sha256')
        .update(JSON.stringify([
          base.revision,
          ...finishingPaths.map((assetPath) => contents[assetPath]),
        ]))
        .digest('hex');
      const snapshot = path.join(store.snapshotRoot, revision);
      for (const [assetPath, text] of Object.entries({
        ...base.files,
        ...contents,
      } as Record<string, string>)) {
        const destination = path.join(snapshot, ...assetPath.split('/'));
        await mkdir(path.dirname(destination), { recursive: true });
        await writeFile(destination, text, 'utf8');
      }

      const restored = await store.loadPinned(revision);
      expect(restored.revision).toBe(revision);
      expect(restored.files).not.toHaveProperty('finishing-skills/humanizer/SKILL.md');
      expect(restored.skills.prepare.instructions).toContain('Read each sentence in the voice of the announcer');
      expect(restored.skills.prepare.instructions).not.toContain('Simple English:');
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
