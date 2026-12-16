import { describe, expect, it } from 'vitest';
import {
  assertSetupReply,
  assertSetupRequest,
  assertSetupResearchUpdate,
  assertSetupResult,
  extractSetupUrls,
  groupSetupExcerpts,
  MAX_SETUP_PACKETS,
  sanitizeSetupUrlDisplay,
  setupMessagesForProvider,
} from './setup-chat';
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
      requestId: 'setup-1',
      conversationId: 'conv-123',
      endpoint: '',
      deployment: '',
      messages: [{ role: 'user', text: 'Engineer' }],
    })).not.toThrow();
    expect(() => assertSetupRequest({
      requestId: 'setup-1',
      conversationId: '   ',
      endpoint: '',
      deployment: '',
      messages: [{ role: 'user', text: 'Engineer' }],
    })).toThrow();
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
    expect(() => assertSetupReply({
      ...plan,
      message: 'x'.repeat(1000),
      role: 'r'.repeat(200),
      interviewType: 't'.repeat(80),
    })).not.toThrow();
    const boundedQuestion = {
      kind: 'question' as const,
      message: 'x'.repeat(1000),
      choices: ['c'.repeat(100)],
      optional: true,
      role: '',
      interviewType: '',
    };
    expect(() => assertSetupReply(boundedQuestion)).not.toThrow();
    expect(() => assertSetupReply({ ...plan, role: '  ' })).toThrow();
    expect(() => assertSetupReply({ ...plan, message: 'x'.repeat(1001) })).toThrow();
    expect(() => assertSetupReply({ ...plan, role: 'r'.repeat(201) })).toThrow();
    expect(() => assertSetupReply({ ...plan, interviewType: 't'.repeat(81) })).toThrow();
    expect(() => assertSetupReply({ ...boundedQuestion, choices: Array.from({ length: 7 }, () => 'stage') })).toThrow();
    expect(() => assertSetupReply({ ...boundedQuestion, choices: ['c'.repeat(101)] })).toThrow();
    expect(() => assertSetupReply({
      ...plan, kind: 'question', role: '', interviewType: '', choices: ['Same', 'Same'],
    })).toThrow();
    expect(() => assertSetupReply({ ...plan, action: 'start' })).toThrow();
  });

  it('accepts a bounded company on Setup replies', () => {
    expect(() => assertSetupReply({ ...plan, company: 'Amazon' })).not.toThrow();
    expect(() => assertSetupReply({ ...plan, company: '' })).not.toThrow();
    expect(() => assertSetupResult({ ...plan, company: 'Amazon', activities: [] })).not.toThrow();
    expect(() => assertSetupReply({ ...plan, company: 7 })).toThrow();
    expect(() => assertSetupReply({ ...plan, company: 'c'.repeat(201) })).toThrow();
  });

  it('accepts Setup research updates with clean source labels only', () => {
    const update = {
      conversationId: 'conv-1',
      status: 'running',
      readUrls: ['atoz.amazon.work/pmt-prep'],
      unreadableUrls: ['careers.example.com/jobs/1'],
    };
    expect(() => assertSetupResearchUpdate(update)).not.toThrow();
    expect(() => assertSetupResearchUpdate({ ...update, status: 'paused' })).toThrow();
    expect(() => assertSetupResearchUpdate({ ...update, readUrls: ['example.com/jobs?token=1'] })).toThrow();
    expect(() => assertSetupResearchUpdate({ ...update, conversationId: 'conv 1' })).toThrow();
    expect(() => assertSetupResearchUpdate({ ...update, extra: true })).toThrow();
  });

  it('removes credentials and credential parameters but keeps functional links', () => {
    expect(setupMessagesForProvider([{
      role: 'user', text: 'See https://user:secret@example.com/job?id=7&token=private#section',
    }])).toEqual([{ role: 'user', text: 'See https://example.com/job?id=7' }]);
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

  it('validates packet excerpts, source summaries, and URL extraction helpers', () => {
    expect(() => assertSetupRequest({
      requestId: 'setup-2',
      endpoint: '',
      deployment: '',
      messages: [{ role: 'user', text: 'Staff Engineer' }],
      excerpts: [{ id: 'packet-1', name: 'resume.pdf', text: 'Principal systems engineer.' }],
    })).not.toThrow();
    expect(() => assertSetupRequest({
      requestId: 'setup-2',
      endpoint: '',
      deployment: '',
      messages: [{ role: 'user', text: 'Staff Engineer' }],
      excerpts: [
        { id: 'dup', name: 'a.txt', text: 'one' },
        { id: 'dup', name: 'b.txt', text: 'two' },
      ],
    })).toThrow();
    expect(() => assertSetupResult({
      ...plan,
      sources: {
        readUrls: ['careers.example.com/jobs/123'],
        unreadableUrls: ['private.example.com/login'],
        packetNames: ['resume.pdf'],
      },
    })).not.toThrow();
    expect(() => assertSetupResult({
      ...plan,
      sources: {
        readUrls: ['careers.example.com/jobs/123?secret=1'],
        unreadableUrls: [],
        packetNames: [],
      },
    })).toThrow();

    expect(extractSetupUrls([
      { role: 'user', text: 'Check https://careers.example.com/jobs/1?gh_jid=9#apply).' },
      { role: 'assistant', text: 'Ignored https://assistant.example.com/nope' },
      { role: 'user', text: 'Also https://user:pw@example.com/bad and https://careers.example.com/jobs/2,' },
    ])).toEqual([
      'https://careers.example.com/jobs/1?gh_jid=9',
      'https://careers.example.com/jobs/2',
    ]);
    expect(sanitizeSetupUrlDisplay('https://user:pw@careers.example.com/jobs/42/?token=secret#frag'))
      .toBe('careers.example.com/jobs/42');
    expect(sanitizeSetupUrlDisplay('https://careers.example.com/jobs/42/?token=secret', true))
      .toBe('careers.example.com');
  });

  it('counts logical packets, groups chunks in order, and joins their text without separators', () => {
    const excerpts = Array.from({ length: MAX_SETUP_PACKETS }, (_, packetIndex) => {
      const base = `packet-${packetIndex + 1}`;
      return [
        { id: `${base}-part-2`, name: `Packet ${packetIndex + 1}.txt`, text: 'second' },
        { id: base, name: `Packet ${packetIndex + 1}.txt`, text: 'first' },
      ];
    }).flat();
    expect(() => assertSetupRequest({
      requestId: 'setup-packets',
      endpoint: '',
      deployment: '',
      messages: [{ role: 'user', text: 'Prepare me.' }],
      excerpts,
    })).not.toThrow();
    expect(groupSetupExcerpts(excerpts)[0]).toMatchObject({
      id: 'packet-1',
      name: 'Packet 1.txt',
      text: 'firstsecond',
    });

    expect(() => assertSetupRequest({
      requestId: 'setup-packets-over-limit',
      endpoint: '',
      deployment: '',
      messages: [{ role: 'user', text: 'Prepare me.' }],
      excerpts: [
        ...excerpts,
        { id: 'packet-11', name: 'Packet 11.txt', text: 'extra' },
      ],
    })).toThrow();
  });

  it('accepts whitespace-only chunks when the logical packet contains text', () => {
    const request = {
      requestId: 'setup-raw-chunks',
      endpoint: '',
      deployment: '',
      messages: [{ role: 'user' as const, text: 'Prepare me.' }],
      excerpts: [
        { id: 'packet-1', name: 'Role notes.txt', text: ' '.repeat(12_000) },
        { id: 'packet-1-part-2', name: 'Role notes.txt', text: 'Role details.' },
      ],
    };
    expect(() => assertSetupRequest(request)).not.toThrow();
    expect(groupSetupExcerpts(request.excerpts)[0].text)
      .toBe(`${' '.repeat(12_000)}Role details.`);
    expect(() => assertSetupRequest({
      ...request,
      excerpts: [{ id: 'packet-1', name: 'Role notes.txt', text: ' '.repeat(12_000) }],
    })).toThrow();
  });
});
