import type { ActivityStep } from './activity';
import {
  SUBMIT_TURN_REJECTED_MESSAGE,
  assertSubmitTurnReply,
  submitTurnReplyProblem,
  type ProbeReply,
  type SubmittedTurn,
} from './contracts';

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

/**
 * Checks an interviewer reply against the base question's anchors. If the reply
 * itself is invalid, `discard` drops the cached reply and the unseen follow-up so
 * that Retry asks the interviewer again. The answer stays saved.
 */
export function validSubmitTurnReply(
  reply: ProbeReply,
  request: SubmittedTurn,
  followUpAnchorIds: readonly string[],
  discard: () => void,
  warn: (message: string) => void = console.warn,
): ProbeReply {
  try {
    return replyWithValidActivities(
      reply,
      (value) => assertSubmitTurnReply(value, request, followUpAnchorIds),
      'submitTurn',
      warn,
    );
  } catch {
    const { activities: _activities, ...core } = reply;
    const field = submitTurnReplyProblem(core, request, followUpAnchorIds) ?? 'reply';
    discard();
    warn(`Interview submitTurn failed: contract_rejected at ${field}. The follow-up was discarded so Retry can ask again.`);
    throw new Error(SUBMIT_TURN_REJECTED_MESSAGE);
  }
}

export function submitTurnFailureReason(error: unknown) {
  if (error instanceof TypeError) return 'runtime_error';
  if (!(error instanceof Error)) return 'unknown';
  if (error.message === 'Submitted answer is stale.') return 'stale';
  if (error.message === 'Submitted answer conflicts with a saved attempt.') return 'conflict';
  if (error.message === 'Submitted answer is invalid or duplicated.') return 'invalid_turn';
  return 'unavailable';
}
