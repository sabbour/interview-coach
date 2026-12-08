import { describe, expect, it, vi } from 'vitest';
import { InitialNavigationRecovery } from './window-recovery';

describe('initial window navigation recovery', () => {
  it('retries one main-frame load failure', async () => {
    let reject!: (error: Error) => void;
    const terminal = vi.fn();
    const load = vi.fn(() => new Promise<void>((_resolve, fail) => {
      reject = fail;
    }));
    const recovery = new InitialNavigationRecovery({ load, terminalFailure: terminal });
    const completion = recovery.start();

    recovery.loadFailed(-2, 'ERR_FAILED');
    expect(load).toHaveBeenCalledTimes(2);
    recovery.navigationStarted();
    recovery.loadFailed(-3, 'ERR_ABORTED');
    expect(load).toHaveBeenCalledTimes(2);
    reject(new Error('late rejection'));
    recovery.pageLoaded();

    await expect(completion).resolves.toBe(true);
    expect(terminal).not.toHaveBeenCalled();
  });

  it('retries Network Service loss only before commit', () => {
    const load = vi.fn(() => new Promise<void>(() => {}));
    const recovery = new InitialNavigationRecovery({ load, terminalFailure: vi.fn() });
    recovery.start();

    recovery.networkServiceFailed('network.mojom.NetworkService');
    expect(load).toHaveBeenCalledTimes(2);
    recovery.pageLoaded();
    recovery.networkServiceFailed('network.mojom.NetworkService');
    expect(load).toHaveBeenCalledTimes(2);

    const beforeCommit = new InitialNavigationRecovery({ load, terminalFailure: vi.fn() });
    beforeCommit.start();
    beforeCommit.pageCommitted();
    beforeCommit.networkServiceFailed('network.mojom.NetworkService');
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('reports a terminal renderer failure after the single retry', async () => {
    const load = vi.fn(() => new Promise<void>(() => {}));
    const terminal = vi.fn();
    const recovery = new InitialNavigationRecovery({ load, terminalFailure: terminal });
    const completion = recovery.start();

    recovery.rendererFailed('crashed');
    recovery.rendererFailed('duplicate first-attempt failure');
    expect(terminal).not.toHaveBeenCalled();
    recovery.navigationStarted();
    recovery.rendererFailed('crashed');

    await expect(completion).resolves.toBe(false);
    expect(load).toHaveBeenCalledTimes(2);
    expect(terminal).toHaveBeenCalledOnce();
  });
});
