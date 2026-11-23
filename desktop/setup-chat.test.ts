import { describe, expect, it } from 'vitest';
import { assertSetupReply, assertSetupRequest, assertSetupResult, setupMessagesForProvider } from './setup-chat';
import { createActivityRecorder } from './activity';

describe('setup chat contracts', () => {
  const plan = {
    kind: 'plan', message: 'Practice a technical interview.', choices: [],
    optional: false, role: 'Engineer', interviewType: 'Technical interview',
  };

  it('accepts a bounded conversation and rejects unknown or oversized input', () => {
    expect(() => assertSetupRequest({
      requestId: 'setup-1', endpoint: '', deployment: '', messages: [{ role: 'user', text: 'Engineer' }],
    })).not.toThrow();
    expect(() => assertSetupRequest({
      requestId: 'setup-1', endpoint: '', deployment: '', messages: [{ role: 'user', text: 'x'.repeat(4001) }],
    })).toThrow();
    expect(() => assertSetupRequest({
      requestId: 'setup-1', endpoint: '', deployment: '', messages: [{ role: 'user', text: 'Engineer', extra: true }],
    })).toThrow();
    expect(() => assertSetupRequest({
      endpoint: '', deployment: '', messages: [{ role: 'user', text: 'Engineer' }],
    })).toThrow();
  });

  it('rejects invalid plans and malformed picker data', () => {
    expect(() => assertSetupReply(plan)).not.toThrow();
    expect(() => assertSetupReply({ ...plan, role: '  ' })).toThrow();
    expect(() => assertSetupReply({ ...plan, choices: ['Extra'] })).toThrow();
    expect(() => assertSetupReply({
      ...plan, kind: 'question', role: '', interviewType: '', choices: ['Same', 'Same'],
    })).toThrow();
    expect(() => assertSetupReply({ ...plan, action: 'start' })).toThrow();
  });

  it('removes credentials, queries and fragments from links sent for setup', () => {
    expect(setupMessagesForProvider([{
      role: 'user', text: 'See https://user:secret@example.com/job?id=private#token',
    }])).toEqual([{ role: 'user', text: 'See https://example.com/job' }]);
  });

  it('accepts bounded setup errors but rejects extra fields and malformed replies', () => {
    expect(() => assertSetupResult({ kind: 'error', message: 'Foundry setup timed out. Retry the request.' })).not.toThrow();
    expect(() => assertSetupResult(plan)).not.toThrow();
    expect(() => assertSetupResult({ kind: 'error', message: '', raw: 'private' })).toThrow();
    expect(() => assertSetupResult({ kind: 'error', message: 'x'.repeat(1001) })).toThrow();
    expect(() => assertSetupResult({ kind: 'plan', message: 'Incomplete plan' })).toThrow();
  });

  it('accepts activity snapshots on setup replies and errors', () => {
    const recorder = createActivityRecorder({ kind: 'setup', requestId: 'setup-1', turnIndex: 0 });
    const activity = recorder.start('skill', 'setup-planner');
    activity.complete();
    expect(() => assertSetupResult({ ...plan, activities: recorder.snapshot() })).not.toThrow();
    expect(() => assertSetupResult({
      kind: 'error', message: 'Setup failed.', activities: recorder.snapshot(),
    })).not.toThrow();
  });
});
