export function advanceSetupEpoch(epoch: { current: number }): number {
  epoch.current += 1;
  return epoch.current;
}

export function isCurrentSetupEpoch(epoch: { current: number }, expected: number): boolean {
  return epoch.current === expected;
}
