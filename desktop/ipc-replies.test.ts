import { describe, expect, it, vi } from 'vitest';
import { replyWithValidActivities, submitTurnFailureReason } from './ipc-replies';
import type { ActivityStep } from './activity';

const rejectActivities = (value: unknown) => {
  if ((value as { activities?: unknown }).activities !== undefined) throw new TypeError('Invalid response.');
};

describe('IPC reply activities', () => {
  it('keeps a valid reply and drops only an invalid activity trace', () => {
    const warn = vi.fn();
    const reply = { status: 'completed', activities: [{ id: 'bad' } as unknown as ActivityStep] };

    const valid: { status: string; activities?: ActivityStep[] } = { status: 'completed' };
    expect(replyWithValidActivities(valid, rejectActivities, 'submitTurn', warn))
      .toEqual({ status: 'completed' });
    expect(replyWithValidActivities(reply, rejectActivities, 'submitTurn', warn)).toEqual({ status: 'completed' });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('still rejects a reply that is invalid without its trace', () => {
    const rejectAll = () => {
      throw new TypeError('Invalid response.');
    };
    const reply: { status: string; activities?: ActivityStep[] } = { status: 'completed' };
    expect(() => replyWithValidActivities(reply, rejectAll, 'submitTurn', vi.fn())).toThrow();
    expect(() => replyWithValidActivities({ ...reply, activities: [] }, rejectAll, 'submitTurn', vi.fn()))
      .toThrow();
  });

  it('names the submitTurn failure without private detail', () => {
    expect(submitTurnFailureReason(new TypeError('Invalid response.'))).toBe('contract_rejected');
    expect(submitTurnFailureReason(new Error('Submitted answer is stale.'))).toBe('stale');
    expect(submitTurnFailureReason(new Error('Submitted answer conflicts with a saved attempt.'))).toBe('conflict');
    expect(submitTurnFailureReason(new Error('Submitted answer is invalid or duplicated.'))).toBe('invalid_turn');
    expect(submitTurnFailureReason(new Error('private provider text'))).toBe('unavailable');
    expect(submitTurnFailureReason('text')).toBe('unknown');
  });
});
