import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type FakeChild = EventEmitter & {
  pid: number;
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
  reply: (body: object) => void;
};

const children: FakeChild[] = [];
const killers: { args: string[]; child: EventEmitter & { unref: () => void } }[] = [];
let nextPid = 100;

vi.mock('node:child_process', () => ({
  spawn: vi.fn((command: string, args: string[]) => {
    if (command === 'taskkill.exe') {
      const killer = Object.assign(new EventEmitter(), { unref: vi.fn() });
      killers.push({ args, child: killer });
      return killer;
    }
    const child = Object.assign(new EventEmitter(), {
      pid: nextPid++,
      exitCode: null,
      signalCode: null,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(),
    }) as unknown as FakeChild;
    child.reply = (body) => {
      child.stdout.write(JSON.stringify(body));
      child.emit('close', 0);
    };
    children.push(child);
    return child;
  }),
}));

const { WindowsCredentialSecretStore } = await import('./secret-store');
const target = (service: string) => `InterviewCoach/v1/${service}/${'a'.repeat(64)}`;

describe('Windows Credential Manager store', () => {
  beforeEach(() => {
    children.length = 0;
    killers.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('runs helper processes one at a time so concurrent reads do not contend', async () => {
    const store = new WindowsCredentialSecretStore('store.ps1', 'win32');
    const reads = [store.get(target('foundry')), store.get(target('decision')), store.get(target('speech'))];
    await vi.advanceTimersByTimeAsync(0);
    expect(children).toHaveLength(1);

    children[0].reply({ ok: true, found: true, secret: 'synthetic-value' });
    await vi.advanceTimersByTimeAsync(0);
    expect(children).toHaveLength(2);
    children[1].reply({ ok: true, found: false });
    await vi.advanceTimersByTimeAsync(0);
    children[2].reply({ ok: true, found: false });

    await expect(Promise.all(reads)).resolves.toEqual(['synthetic-value', null, null]);
  });

  it('waits for a slow cold-start helper instead of reporting a missing key', async () => {
    const store = new WindowsCredentialSecretStore('store.ps1', 'win32');
    const read = store.get(target('foundry'));
    await vi.advanceTimersByTimeAsync(8_000);
    expect(killers).toHaveLength(0);

    children[0].reply({ ok: true, found: true, secret: 'synthetic-value' });
    await expect(read).resolves.toBe('synthetic-value');
  });

  it('retries one timed-out read without reporting the key as missing', async () => {
    const store = new WindowsCredentialSecretStore('store.ps1', 'win32');
    const read = store.get(target('foundry'));
    await vi.advanceTimersByTimeAsync(20_000);

    expect(killers).toHaveLength(1);
    expect(killers[0].args).toEqual(['/PID', String(children[0].pid), '/T', '/F']);
    expect(children[0].kill).not.toHaveBeenCalled();
    killers[0].child.emit('exit', 0);
    expect(children[0].kill).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);

    expect(children).toHaveLength(2);
    children[1].reply({ ok: true, found: true, secret: 'synthetic-value' });
    await expect(read).resolves.toBe('synthetic-value');
  });

  it('rejects after a second timeout and lets queued operations run', async () => {
    const store = new WindowsCredentialSecretStore('store.ps1', 'win32');
    const hung = store.get(target('foundry'));
    const hungResult = expect(hung).rejects.toMatchObject({ code: 'timeout' });
    const next = store.get(target('decision'));
    await vi.advanceTimersByTimeAsync(20_000);

    expect(killers).toHaveLength(1);
    killers[0].child.emit('exit', 0);
    await vi.advanceTimersByTimeAsync(0);

    expect(children).toHaveLength(2);
    children[1].reply({ ok: true, found: false });
    await expect(next).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(0);

    expect(children).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(20_000);
    await hungResult;
    expect(killers).toHaveLength(2);
  });

  it('does not retry non-timeout store errors', async () => {
    const store = new WindowsCredentialSecretStore('store.ps1', 'win32');
    const read = store.get(target('foundry'));
    await vi.advanceTimersByTimeAsync(0);

    children[0].reply({ ok: false, error: 'access_denied' });

    await expect(read).rejects.toMatchObject({ code: 'access_denied' });
    expect(children).toHaveLength(1);
  });
});
