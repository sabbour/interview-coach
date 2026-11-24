export function runSingleFlight<T>(
  slot: { current: Promise<T> | null },
  operation: () => Promise<T>,
): Promise<T> {
  if (slot.current) return slot.current;

  const pending = Promise.resolve().then(operation);
  slot.current = pending;
  void pending.then(
    () => {
      if (slot.current === pending) slot.current = null;
    },
    () => {
      if (slot.current === pending) slot.current = null;
    },
  );
  return pending;
}

export function serializeAsync<T>(
  queue: { current: Promise<unknown> },
  operation: () => Promise<T>,
): Promise<T> {
  const pending = queue.current.then(operation, operation);
  queue.current = pending.then(() => undefined, () => undefined);
  return pending;
}
