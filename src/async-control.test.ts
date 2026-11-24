import { describe, expect, it, vi } from 'vitest';
import { runSingleFlight, serializeAsync } from './async-control';

describe('async control', () => {
  it('shares one in-flight operation and releases the slot after completion', async () => {
    let resolve!: (value: string) => void;
    const operation = vi.fn(() => new Promise<string>((done) => { resolve = done; }));
    const slot = { current: null as Promise<string> | null };

    const first = runSingleFlight(slot, operation);
    const second = runSingleFlight(slot, operation);
    await Promise.resolve();

    expect(second).toBe(first);
    expect(operation).toHaveBeenCalledTimes(1);
    resolve('finished');
    await expect(first).resolves.toBe('finished');
    await Promise.resolve();
    await expect(runSingleFlight(slot, async () => 'again')).resolves.toBe('again');
  });

  it('runs queued operations in order after the active operation completes', async () => {
    const events: string[] = [];
    let release!: () => void;
    const queue = { current: Promise.resolve() };
    const first = serializeAsync(queue, async () => {
      events.push('first-start');
      await new Promise<void>((resolve) => { release = resolve; });
      events.push('first-end');
    });
    const second = serializeAsync(queue, async () => {
      events.push('second');
    });

    await Promise.resolve();
    expect(events).toEqual(['first-start']);
    release();
    await Promise.all([first, second]);
    expect(events).toEqual(['first-start', 'first-end', 'second']);
  });
});
