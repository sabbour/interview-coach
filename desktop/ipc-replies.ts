import type { ActivityStep } from './activity';

type WithActivities = { activities?: readonly ActivityStep[] };

/**
 * Activity traces are display data. A trace that fails the IPC contract must not
 * make a valid interview reply fail, so the reply is sent without the trace.
 */
export function replyWithValidActivities<T extends WithActivities>(
  reply: T,
  assert: (value: unknown) => void,
  operation: string,
  warn: (message: string) => void = console.warn,
): T {
  try {
    assert(reply);
    return reply;
  } catch (error) {
    if (reply.activities === undefined) throw error;
    const { activities: _activities, ...withoutActivities } = reply;
    assert(withoutActivities);
    warn(`Interview ${operation} sent its reply without an invalid activity trace.`);
    return withoutActivities as T;
  }
}

export function submitTurnFailureReason(error: unknown) {
  if (error instanceof TypeError) return 'contract_rejected';
  if (!(error instanceof Error)) return 'unknown';
  if (error.message === 'Submitted answer is stale.') return 'stale';
  if (error.message === 'Submitted answer conflicts with a saved attempt.') return 'conflict';
  if (error.message === 'Submitted answer is invalid or duplicated.') return 'invalid_turn';
  return 'unavailable';
}
