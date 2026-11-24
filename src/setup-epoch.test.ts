import { describe, expect, it } from 'vitest';
import { advanceSetupEpoch, isCurrentSetupEpoch } from './setup-epoch';

describe('setup epoch', () => {
  it('invalidates in-flight work before reset state is written', () => {
    const epoch = { current: 0 };
    const inFlight = epoch.current;

    expect(advanceSetupEpoch(epoch)).toBe(1);
    expect(isCurrentSetupEpoch(epoch, inFlight)).toBe(false);
    expect(isCurrentSetupEpoch(epoch, epoch.current)).toBe(true);
  });
});
