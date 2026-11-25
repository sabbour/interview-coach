import { describe, expect, it, vi } from 'vitest';
import { replyWithValidActivities, submitTurnFailureReason, validSubmitTurnReply } from './ipc-replies';
import type { ActivityStep } from './activity';
import { SUBMIT_TURN_REJECTED_MESSAGE, type ProbeReply, type SubmittedTurn } from './contracts';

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
    expect(submitTurnFailureReason(new TypeError('Cannot read properties of undefined'))).toBe('runtime_error');
    expect(submitTurnFailureReason(new Error('Submitted answer is stale.'))).toBe('stale');
    expect(submitTurnFailureReason(new Error('Submitted answer conflicts with a saved attempt.'))).toBe('conflict');
    expect(submitTurnFailureReason(new Error('Submitted answer is invalid or duplicated.'))).toBe('invalid_turn');
    expect(submitTurnFailureReason(new Error('private provider text'))).toBe('unavailable');
    expect(submitTurnFailureReason('text')).toBe('unknown');
  });
});

describe('submitTurn reply checks', () => {
  const anchor = { id: 'q1-context', label: 'Context', coveredWhen: 'clear', partialWhen: 'some' };
  const followUpTurn: SubmittedTurn = {
    interviewId: 'interview-1',
    turnId: 'turn-follow-up',
    question: { id: 'followup-turn-original', text: 'What does the product tell the organizer?' },
    rubric: [anchor],
    committedAnswer: { version: 'v-follow-up', text: 'Call the branch.' },
    evidenceRevision: 'evidence-1',
    bundleRevision: 'a'.repeat(64),
    rubricVersion: 'rubric-v1',
  };
  const reply: ProbeReply = {
    key: {
      interviewId: 'interview-1',
      turnId: 'turn-follow-up',
      answerVersion: 'v-follow-up',
      operation: 'proposeProbe',
    },
    bundleRevision: 'a'.repeat(64),
    status: 'completed',
    followUp: { anchorId: 'q1-role', text: 'What would you measure to know the message works?' },
  };

  it('sends a follow-up on any base anchor', () => {
    const discard = vi.fn();
    expect(validSubmitTurnReply(reply, followUpTurn, ['q1-context', 'q1-role'], discard, vi.fn()))
      .toEqual(reply);
    expect(discard).not.toHaveBeenCalled();
  });

  it('discards a rejected reply core and names the field', () => {
    const discard = vi.fn();
    const warn = vi.fn();
    const call = () => validSubmitTurnReply(
      { ...reply, activities: [{ id: 'bad' } as unknown as ActivityStep] },
      followUpTurn,
      ['q1-context'],
      discard,
      warn,
    );
    expect(call).toThrow(SUBMIT_TURN_REJECTED_MESSAGE);
    expect(discard).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenLastCalledWith(
      'Interview submitTurn failed: contract_rejected at followUp.anchorId. The follow-up was discarded so Retry can ask again.',
    );
  });
});
