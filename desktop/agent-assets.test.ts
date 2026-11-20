import { randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadAgentBundle } from '@agent-core';
import { AgentAssetStore, resolveAgentAssetRoots } from './agent-assets';

const defaultRoot = path.resolve('agent-assets');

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

      const pinned = await store.pin(bundle);
      expect(pinned.revision).toBe(bundle.revision);
      expect((await store.loadPinned(bundle.revision)).revision).toBe(bundle.revision);
      expect((await store.restoreDefaults()).revision).toBe(bundle.revision);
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
        expect(skill.instructions).toContain('Write short, direct sentences.');
        expect(skill.instructions).toContain('Keep exact quotes, source excerpts, citations, IDs, numeric claims, ratings, and scoring decisions unchanged.');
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
    const store = new AgentAssetStore(defaultRoot, path.join(root, 'profile'));
    try {
      await store.initialize();
      const legacy = await loadAgentBundle(defaultRoot);
      await store.pin(legacy);
      const restored = await store.loadPinned(legacy.revision);
      expect(restored.revision).toBe(legacy.revision);
      expect(restored.skills.prepare.instructions).not.toContain('Write short, direct sentences.');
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
