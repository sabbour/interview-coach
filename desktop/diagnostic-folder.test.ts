import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDiagnosticLogsFolder } from './diagnostic-folder';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('diagnostic logs folder', () => {
  it('creates a missing directory before opening it', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'interview-coach-open-logs-'));
    roots.push(root);
    const directory = path.join(root, 'Roaming', 'Interview Coach', 'logs');
    const openPath = vi.fn(async () => '');

    await expect(openDiagnosticLogsFolder(directory, openPath)).resolves.toEqual({
      reply: { ok: true, message: 'The logs folder is open.' },
      reason: null,
    });
    expect(statSync(directory).isDirectory()).toBe(true);
    expect(openPath).toHaveBeenCalledWith(directory);
  });

  it('reports directory creation failures without calling the shell', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'interview-coach-open-logs-'));
    roots.push(root);
    const directory = path.join(root, 'not-a-directory');
    writeFileSync(directory, '');
    const openPath = vi.fn(async () => '');

    const result = await openDiagnosticLogsFolder(directory, openPath);

    expect(result.reply.ok).toBe(false);
    expect(result.reason).toBe('directory_unavailable');
    expect(openPath).not.toHaveBeenCalled();
  });

  it('reports shell errors without exposing the shell message', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'interview-coach-open-logs-'));
    roots.push(root);
    const directory = path.join(root, 'logs');

    await expect(openDiagnosticLogsFolder(directory, async () => 'private shell path detail'))
      .resolves.toEqual({
        reply: {
          ok: false,
          message: 'The logs folder could not be opened. Open the location shown below.',
        },
        reason: 'shell_open_failed',
      });
    await expect(openDiagnosticLogsFolder(directory, async () => {
      throw new Error('private shell exception');
    })).resolves.toMatchObject({ reply: { ok: false }, reason: 'shell_open_failed' });
  });
});
