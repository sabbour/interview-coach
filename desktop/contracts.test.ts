import { describe, expect, it } from 'vitest';
import {
  assertAgentStatusReply,
  assertActivityStep,
  assertConnectionKeyRequest,
  assertConnectionKeyResult,
  assertConnectionKeySaveRequest,
  assertConnectionKeyStatusReply,
  assertConnectionTestReply,
  assertConnectionTestRequest,
  assertCoverageReply,
  assertCoachAskReply,
  assertCoachFeedbackReply,
  assertCoachAskRequest,
  assertCancelPrefetchReply,
  assertCancelPrefetchRequest,
  assertPacketExtractReply,
  assertPacketExtractRequest,
  assertPrepareReply,
  assertPrepareRequest,
  assertPrefetchReply,
  assertPrefetchRequest,
  assertSpeechStatusReply,
  assertSpeechStatusRequest,
  assertSpeechCaptureClientMessage,
  assertSpeechCaptureEvent,
  assertSpeechCaptureStatusReply,
  assertSpeechSynthesizeReply,
  assertSpeechSynthesizeRequest,
  assertSubmitTurnReply,
  assertSubmitTurnRequest,
  assertWindowRequest,
  assertWindowStateReply,
  submitTurnReplyProblem,
} from './contracts';
import { createActivityRecorder } from './activity';
import type { PrepareRequest } from './agent-runtime';

const request: PrepareRequest = {
  interviewId: 'interview-1',
  publicContext: { company: 'Example', role: 'Product manager' },
  interviewType: 'Behavioral',
  brief: '',
  questionCount: 1,
  publicLinks: [],
  privateExcerpts: [],
  providerSettings: {
    responsesEndpoint: '',
    responsesDeployment: '',
    decisionEndpoint: '',
    decisionDeployment: 'Decision-1',
    decisionCoverageEnabled: false,
    speechEndpoint: '',
    speechRegion: '',
    speechLocale: 'en-US',
    speechVoice: 'en-US-Harper:MAI-Voice-2-Preview',
    speechCoachVoice: 'en-US-Sage:MAI-Voice-2-Preview',
  },
};
const anchor = {
  id: 'impact',
  label: 'Impact',
  coveredWhen: 'measurable result',
  partialWhen: 'some result',
};
const prepared = {
  interviewId: request.interviewId,
  bundleRevision: 'a'.repeat(64),
  evidenceRevision: `sha256:${'b'.repeat(64)}`,
  rubricVersion: 'rubric-v1',
  questions: [{
    id: 'q1',
    text: 'Tell me about a project.',
    competency: 'Product management',
    difficulty: 'intermediate',
    claimIds: [],
    generic: true,
    followUpIntent: null,
    anchors: [anchor],
  }],
  sourceCount: 0,
  sourceStatus: 'general_only',
  warnings: [],
  backend: 'fixture',
  roleBrief: {
    roleScope: 'Product manager',
    seniority: 'Not specified.',
    competencies: [],
    employerClaims: [],
    suppliedClaims: [],
    generalSuggestions: [],
    gaps: [],
    sourceStatus: 'general_only',
  },
} as const;
const turn = {
  interviewId: request.interviewId,
  turnId: 'turn-1',
  question: { id: 'q1', text: 'Tell me about a project.' },
  rubric: [anchor],
  committedAnswer: { version: 'answer-1', text: 'The result was measurable.' },
  evidenceRevision: prepared.evidenceRevision,
  bundleRevision: prepared.bundleRevision,
  rubricVersion: prepared.rubricVersion,
};

describe('desktop IPC contracts', () => {
  it('accepts safe activity steps and rejects unlisted metadata', () => {
    const recorder = createActivityRecorder({ kind: 'turn', interviewId: 'interview-1', turnId: 'turn-1' });
    const running = recorder.start('tool', 'web-fetch', {
      toolName: 'web_fetch',
      pageLabel: 'example.com',
    });
    expect(() => assertActivityStep(recorder.snapshot()[0])).not.toThrow();
    const completed = running.complete({ followUp: true });
    expect(() => assertActivityStep({
      ...completed,
      meta: {
        toolName: 'web_fetch',
        pageLabel: 'example.com',
        fileName: 'packet.txt',
        failureReason: 'HTTP 404',
      },
    })).not.toThrow();
    expect(() => assertPrepareReply({ ...prepared, activities: recorder.snapshot() }, request)).not.toThrow();
    expect(() => assertActivityStep({ ...completed, meta: { filename: 'private.txt' } })).toThrow();
    expect(() => assertActivityStep({
      ...completed,
      meta: { failureReason: 'raw network detail' },
    })).toThrow();
    expect(() => assertActivityStep({
      ...completed,
      meta: { pageLabel: 'example.com/path?token=private' },
    })).toThrow();
    expect(() => assertActivityStep({
      ...completed,
      meta: { pageLabel: 'jane-smith-private-diagnosis.example.com' },
    })).toThrow();
    expect(() => assertActivityStep({
      ...completed,
      meta: { queryLabel: 'private packet text' },
    })).toThrow();
    expect(() => assertActivityStep({
      ...completed,
      meta: { url: 'https://example.com/?token=private' },
    })).toThrow();
    expect(() => assertActivityStep({ ...completed, unexpected: true })).toThrow();
  });

  it('accepts tool-category skill and decider activity names', () => {
    const recorder = createActivityRecorder({ kind: 'prepare', interviewId: 'interview-1' });
    expect(() => assertActivityStep(recorder.start('tool', 'skill-invocation', {
      toolName: 'skill',
      skillName: 'interviewer/prepare',
    }).complete())).not.toThrow();
    expect(() => assertActivityStep(recorder.start('tool', 'decider').complete())).not.toThrow();
  });

  it('rejects private preparation reasoning and accepts its safe projection', () => {
    const recorder = createActivityRecorder({ kind: 'prepare', interviewId: 'interview-1' });
    const reasoning = recorder.start('reasoning', 'thinking', {
      heading: 'Future question: system design',
      body: 'Private answer and rubric details.',
    }).complete();

    expect(reasoning.meta).toEqual({ heading: 'Reasoning' });
    expect(() => assertActivityStep(reasoning)).not.toThrow();
    expect(() => assertActivityStep({
      ...reasoning,
      meta: { heading: 'Future question: system design' },
    })).toThrow();
    expect(() => assertActivityStep({
      ...reasoning,
      meta: { heading: 'Reasoning', body: 'Private answer and rubric details.' },
    })).toThrow();
  });

  it('accepts explicit local activity steps without skill tags', () => {
    const recorder = createActivityRecorder({ kind: 'prepare', interviewId: 'interview-1' });
    const activity = recorder.start('local', 'sample-question').complete();
    expect(() => assertActivityStep(activity)).not.toThrow();
    expect(() => assertActivityStep({ ...activity, category: 'skill' })).toThrow();
  });

  it('validates capture status, ordered PCM frames, and bounded event payloads', () => {
    expect(() => assertSpeechCaptureStatusReply({ backend: 'local', ready: false, locale: 'en-US' })).not.toThrow();
    expect(() => assertSpeechCaptureStatusReply({ backend: 'azure', ready: false, locale: 'en-US' })).toThrow();
    expect(() => assertSpeechCaptureStatusReply({ backend: 'foundry-local', ready: true, locale: 'en-US' })).not.toThrow();
    expect(() => assertSpeechCaptureClientMessage({
      type: 'frame',
      sequence: 0,
      pcm: new ArrayBuffer(320),
    })).not.toThrow();
    expect(() => assertSpeechCaptureClientMessage({
      type: 'frame',
      sequence: -1,
      pcm: new ArrayBuffer(4),
    })).toThrow();
    expect(() => assertSpeechCaptureClientMessage({
      type: 'frame',
      sequence: 0,
      pcm: new ArrayBuffer(3),
    })).toThrow();
    expect(() => assertSpeechCaptureClientMessage({ type: 'finish', lastSequence: -1 })).not.toThrow();
    expect(() => assertSpeechCaptureClientMessage({ type: 'finish', lastSequence: 1 })).not.toThrow();
    expect(() => assertSpeechCaptureClientMessage({ type: 'finish' })).toThrow();
    expect(() => assertSpeechCaptureClientMessage({ type: 'finish', lastSequence: -2 })).toThrow();
    expect(() => assertSpeechCaptureClientMessage({ type: 'finish', lastSequence: 1, extra: true })).toThrow();
    expect(() => assertSpeechCaptureEvent({
      type: 'finished',
      status: 'completed',
      text: 'first second',
      segments: [{ sequence: 0, text: 'first' }, { sequence: 1, text: 'second' }],
      input: { frames: 2, bytes: 8, nonSilentFrames: 2 },
    })).not.toThrow();
    expect(() => assertSpeechCaptureEvent({
      type: 'finished',
      status: 'completed',
      text: 'first second',
      segments: [{ sequence: 1, text: 'first' }, { sequence: 2, text: 'second' }],
      input: { frames: 2, bytes: 8, nonSilentFrames: 2 },
    })).toThrow();
  });

  it('rejects unknown fields and duplicate rubric IDs in preparation input', () => {
    expect(() => assertPrepareRequest(request)).not.toThrow();
    expect(() => assertPrepareRequest({ ...request, sample: true })).not.toThrow();
    expect(() => assertPrepareRequest({ ...request, maxFollowUpsPerQuestion: 0 })).not.toThrow();
    expect(() => assertPrepareRequest({ ...request, maxFollowUpsPerQuestion: 2 })).not.toThrow();
    expect(() => assertPrepareRequest({ ...request, maxFollowUpsPerQuestion: 6 })).toThrow();
    expect(() => assertPrepareRequest({ ...request, sample: 'yes' })).toThrow();
    expect(() => assertPrepareRequest({ ...request, unexpected: true })).toThrow();
    expect(() => assertPrepareRequest({
      ...request,
      privateExcerpts: [
        { id: 'source', label: 'A', locator: 'a', text: 'one' },
        { id: 'source', label: 'B', locator: 'b', text: 'two' },
      ],
    })).toThrow();
  });

  it('binds preparation responses to the requested interview and question count', () => {
    expect(() => assertPrepareReply(prepared, request)).not.toThrow();
    expect(() => assertPrepareReply({ ...prepared, interviewId: 'other' }, request)).toThrow();
    expect(() => assertPrepareReply({ ...prepared, questions: [] }, request)).toThrow();
  });

  it('accepts short source labels only for sources the role brief cites', () => {
    const roleBrief = {
      ...prepared.roleBrief,
      employerClaims: [{ id: 'signal', sourceId: 'guide', text: 'Show options.', quote: 'Show options.' }],
    };
    const cited = { ...prepared, roleBrief };
    const restore = {
      bundleRevision: prepared.bundleRevision,
      evidenceRevision: prepared.evidenceRevision,
      rubricVersion: prepared.rubricVersion,
      questions: prepared.questions,
      answeredTurns: [],
      nextQuestionIndex: 0,
      roleBrief,
      sourceCount: 1,
      sourceStatus: 'grounded',
      warnings: [],
    } as const;
    expect(() => assertPrepareReply({ ...cited, sourceLabels: { guide: 'example.com/guide' } }, request))
      .not.toThrow();
    expect(() => assertPrepareRequest({ ...request, restore: { ...restore, sourceLabels: { guide: 'Guide' } } }))
      .not.toThrow();
    for (const sourceLabels of [{ other: 'Guide' }, { guide: '' }, { guide: 'x'.repeat(121) }, { guide: 1 }]) {
      expect(() => assertPrepareReply({ ...cited, sourceLabels }, request)).toThrow();
      expect(() => assertPrepareRequest({ ...request, restore: { ...restore, sourceLabels } })).toThrow();
    }
  });

  it('binds prefetch and cancellation responses to interview revision and sequence', () => {
    const identity = {
      interviewId: request.interviewId,
      bundleRevision: prepared.bundleRevision,
      evidenceRevision: prepared.evidenceRevision,
      rubricVersion: prepared.rubricVersion,
      afterQuestionId: prepared.questions[0].id,
      sequence: 3,
    };
    expect(() => assertPrefetchRequest(identity)).not.toThrow();
    expect(() => assertPrefetchReply({
      ...identity,
      status: 'completed',
      question: prepared.questions[0],
    }, identity)).not.toThrow();
    expect(() => assertPrefetchReply({
      ...identity,
      sequence: 4,
      status: 'stale',
      question: null,
    }, identity)).toThrow();
    const cancellation = {
      interviewId: request.interviewId,
      bundleRevision: prepared.bundleRevision,
      evidenceRevision: prepared.evidenceRevision,
      rubricVersion: prepared.rubricVersion,
      sequence: 3,
    };
    expect(() => assertCancelPrefetchRequest(cancellation)).not.toThrow();
    expect(() => assertCancelPrefetchReply({
      interviewId: cancellation.interviewId,
      sequence: cancellation.sequence,
      cancelled: true,
    }, cancellation)).not.toThrow();
  });

  it('requires the full operation map and validates probe response identity', () => {
    const operations = {
      research: { agent: 'interviewer', deadlineMs: 600_000 },
      prepare: { agent: 'interviewer', deadlineMs: 30_000 },
      proposeProbe: { agent: 'interviewer', deadlineMs: 20_000 },
      observe: { agent: 'coach', deadlineMs: 30_000 },
      review: { agent: 'coach', deadlineMs: 45_000 },
    } as const;
    expect(() => assertAgentStatusReply({
      ready: true,
      revision: 'a'.repeat(64),
      message: 'Editable agent profiles are ready.',
      operations,
      backend: 'fixture',
    })).not.toThrow();
    expect(() => assertAgentStatusReply({
      ready: true,
      revision: 'a'.repeat(64),
      message: 'Editable agent profiles are ready.',
      operations: { ...operations, proposeProbe: { agent: 'coach', deadlineMs: 20_000 } },
      backend: 'fixture',
    })).toThrow();
    expect(() => assertAgentStatusReply({
      ready: true,
      revision: 'a'.repeat(64),
      message: 'Editable agent profiles are ready.',
      operations: { ...operations, prepare: { agent: 'interviewer', deadlineMs: 600_000 } },
      backend: 'fixture',
    })).toThrow();

    expect(() => assertSubmitTurnRequest(turn)).not.toThrow();
    const probe = {
      key: {
        interviewId: turn.interviewId,
        turnId: turn.turnId,
        answerVersion: turn.committedAnswer.version,
        operation: 'proposeProbe',
      },
      bundleRevision: turn.bundleRevision,
      status: 'completed',
      followUp: { anchorId: anchor.id, text: 'What did you decide?' },
    } as const;
    expect(() => assertSubmitTurnReply(probe, turn)).not.toThrow();
    expect(() => assertSubmitTurnReply({
      ...probe,
      followUp: { ...probe.followUp, anchorId: 'untrusted-anchor' },
    }, turn)).toThrow();
    const decisionRecorder = createActivityRecorder({ kind: 'turn', interviewId: turn.interviewId, turnId: turn.turnId });
    decisionRecorder.start('tool', 'decision-api', {
      decisionStatus: 'called',
      decisionSource: 'decision-api',
      decisionOperation: 'classify',
      decisionStartedAt: '2025-01-01T00:00:00.000Z',
      decisionEndedAt: '2025-01-01T00:00:01.000Z',
      decisionDurationMs: 1000,
      decisionErrorCode: null,
    }).complete();
    expect(() => assertSubmitTurnReply({ ...probe, activities: decisionRecorder.snapshot() }, turn)).not.toThrow();
    expect(() => assertActivityStep({
      ...decisionRecorder.snapshot()[0],
      meta: { decisionSource: 'unknown-source' },
    })).toThrow();
    expect(() => assertCoverageReply({
      key: {
        interviewId: turn.interviewId,
        turnId: turn.turnId,
        answerVersion: turn.committedAnswer.version,
        questionId: turn.question.id,
      },
      bundleRevision: turn.bundleRevision,
      evidenceRevision: turn.evidenceRevision,
      rubricVersion: turn.rubricVersion,
      source: 'decision',
      coveredAnchorIds: [turn.rubric[0].id],
    }, turn)).not.toThrow();
    expect(() => assertCoverageReply({
      key: {
        interviewId: turn.interviewId,
        turnId: turn.turnId,
        answerVersion: turn.committedAnswer.version,
        questionId: turn.question.id,
      },
      bundleRevision: turn.bundleRevision,
      evidenceRevision: turn.evidenceRevision,
      rubricVersion: turn.rubricVersion,
      source: 'decision',
    }, turn)).toThrow();
  });

  it('accepts a chained follow-up on another base anchor, which main rejected before', () => {
    const baseAnchorIds = ['q1-context', 'q1-role', 'q1-outcome'];
    const followUpTurn = {
      ...turn,
      turnId: 'turn-follow-up',
      question: {
        id: 'followup-turn-original',
        text: 'Alongside the suggestion to call the branch, what does the product tell the organizer about whether their activity is allowed?',
      },
      rubric: [{ ...anchor, id: 'q1-context' }],
      committedAnswer: { version: 'v-follow-up', text: 'Call the branch for the latest information.' },
    };
    // The exact reply from the failure log: its anchor is a base anchor, not the follow-up's own anchor.
    const reply = {
      key: {
        interviewId: followUpTurn.interviewId,
        turnId: 'turn-follow-up',
        answerVersion: 'v-follow-up',
        operation: 'proposeProbe',
      },
      bundleRevision: followUpTurn.bundleRevision,
      status: 'completed',
      followUp: { anchorId: 'q1-role', text: 'What would you measure to know the message works?' },
    } as const;

    expect(() => assertSubmitTurnReply(reply, followUpTurn, baseAnchorIds)).not.toThrow();
    expect(() => assertSubmitTurnReply(reply, followUpTurn)).not.toThrow();
    expect(submitTurnReplyProblem(reply, followUpTurn, ['q1-context'])).toBe('followUp.anchorId');
    expect(submitTurnReplyProblem({
      ...reply,
      followUp: { ...reply.followUp, anchorId: 'untrusted-anchor' },
    }, followUpTurn, baseAnchorIds)).toBe('followUp.anchorId');
    expect(submitTurnReplyProblem({
      ...reply,
      key: { ...reply.key, operation: 'review' },
    }, followUpTurn, baseAnchorIds)).toBe('key');
    expect(submitTurnReplyProblem({
      ...reply,
      key: { ...reply.key, turnId: turn.turnId, answerVersion: turn.committedAnswer.version },
    }, turn)).toBe('followUp.anchorId');
  });

  it('accepts Coach feedback only for the submitted answer', () => {
    const feedback = {
      key: {
        interviewId: turn.interviewId,
        turnId: turn.turnId,
        answerVersion: turn.committedAnswer.version,
        questionId: turn.question.id,
      },
      bundleRevision: turn.bundleRevision,
      evidenceRevision: turn.evidenceRevision,
      rubricVersion: turn.rubricVersion,
      status: 'ready',
      feedback: { strength: 'You named the result.', improvement: null, missedOpportunities: [] },
    } as const;
    expect(() => assertCoachFeedbackReply(feedback, turn)).not.toThrow();
    expect(() => assertCoachFeedbackReply({ ...feedback, status: 'unavailable', feedback: null }, turn)).not.toThrow();
    expect(() => assertCoachFeedbackReply({
      ...feedback,
      key: { ...feedback.key, answerVersion: 'answer-0' },
    }, turn)).toThrow();
    expect(() => assertCoachFeedbackReply({
      ...feedback,
      key: { ...feedback.key, questionId: 'q2' },
    }, turn)).toThrow();
    expect(() => assertCoachFeedbackReply({
      ...feedback,
      feedback: { strength: null, improvement: null, missedOpportunities: [] },
    }, turn)).toThrow();
    expect(() => assertCoachFeedbackReply({
      ...feedback,
      feedback: { strength: '   ', improvement: 'Add a number.', missedOpportunities: [] },
    }, turn)).toThrow();
    expect(() => assertCoachFeedbackReply({ ...feedback, status: 'unavailable' }, turn)).toThrow();
    const grounded = {
      ...feedback,
      feedback: {
        ...feedback.feedback,
        missedOpportunities: [{ anchorId: anchor.id, text: 'Name the metric.', claimId: 'c1', source: 'example.com/guide' }],
        answerStructure: [{ anchorId: anchor.id, text: 'Lead with the result.' }],
        rewrite: {
          text: 'The result was measurable: [add the metric].',
          evidenceSpans: [{ start: 0, end: 14, quote: 'The result was' }],
        },
      },
    };
    expect(() => assertCoachFeedbackReply(grounded, turn)).not.toThrow();
    expect(() => assertCoachFeedbackReply({
      ...grounded,
      feedback: {
        ...grounded.feedback,
        rewrite: { ...grounded.feedback.rewrite, evidenceSpans: [{ start: 0, end: 14, quote: 'The outcome was' }] },
      },
    }, turn)).toThrow();
    expect(() => assertCoachFeedbackReply({
      ...grounded,
      feedback: { ...grounded.feedback, answerStructure: [{ anchorId: 'other', text: 'Lead with the result.' }] },
    }, turn)).toThrow();
  });

  it('validates speech configuration and bounded synthesis payloads', () => {
    expect(() => assertSpeechStatusRequest(undefined)).not.toThrow();
    expect(() => assertSpeechStatusRequest({
      settings: request.providerSettings && {
        speechEndpoint: '',
        speechRegion: '',
        speechLocale: 'en-US',
        speechVoice: 'en-US-Harper:MAI-Voice-2-Preview',
      },
      interviewId: request.interviewId,
    })).not.toThrow();
    expect(() => assertSpeechStatusRequest({})).toThrow();
    expect(() => assertSpeechStatusReply({
      backend: 'azure',
      ready: true,
      voice: 'en-US-Harper:MAI-Voice-2-Preview',
      locale: 'en-US',
    })).not.toThrow();
    expect(() => assertSpeechStatusReply({
      backend: 'azure',
      ready: false,
      voice: 'en-US-Harper:MAI-Voice-2-Preview',
      locale: 'en-US',
    })).toThrow();

    expect(() => assertSpeechSynthesizeRequest({ text: 'Hello' })).not.toThrow();
    expect(() => assertSpeechSynthesizeRequest({ text: 'Hello', interviewId: request.interviewId })).not.toThrow();
    expect(() => assertSpeechSynthesizeRequest({ text: 'Feedback', role: 'coach' })).not.toThrow();
    expect(() => assertSpeechSynthesizeRequest({ text: 'Hello', role: 'unknown' })).toThrow();
    expect(() => assertSpeechSynthesizeRequest({ text: ' ' })).toThrow();
    expect(() => assertSpeechSynthesizeRequest({ text: 'Hello\u0000' })).toThrow();
    expect(() => assertSpeechSynthesizeRequest({ text: 'x'.repeat(4_001) })).toThrow();
    expect(() => assertSpeechSynthesizeRequest({ text: 'Hello', voice: 'untrusted' })).toThrow();
    expect(() => assertSpeechSynthesizeReply({
      audio: new Uint8Array([1, 2, 3]),
      mimeType: 'audio/wav',
    })).not.toThrow();
    expect(() => assertSpeechSynthesizeReply({
      audio: new Uint8Array([1, 2, 3]),
      mimeType: 'text/plain',
    })).toThrow();
  });

  it('validates only fixed window state messages', () => {
    expect(() => assertWindowRequest(undefined)).not.toThrow();
    expect(() => assertWindowRequest({ command: 'close' })).toThrow();
    expect(() => assertWindowStateReply({ maximized: true, minimized: false })).not.toThrow();
    expect(() => assertWindowStateReply({ maximized: true, minimized: false, command: 'close' })).toThrow();
  });

  it('binds Coach aside requests and replies to the exact question', () => {
    const aside = {
      interviewId: request.interviewId,
      requestId: 'coach-aside-1',
      bundleRevision: 'a'.repeat(64),
      evidenceRevision: 'evidence',
      rubricVersion: 'rubric-v1',
      question: { id: 'question-1', text: 'Tell me about a project.' },
      rubric: [anchor],
      message: 'How much context should I give?',
    };
    expect(() => assertCoachAskRequest(aside)).not.toThrow();
    expect(() => assertCoachAskRequest({
      ...aside,
      history: [
        { role: 'user', text: 'How much detail?' },
        { role: 'coach', text: 'Use one relevant example.' },
      ],
    })).not.toThrow();
    expect(() => assertCoachAskRequest({
      ...aside,
      history: Array.from({ length: 7 }, () => ({ role: 'user', text: 'More context.' })),
    })).toThrow();
    expect(() => assertCoachAskRequest({
      ...aside,
      history: [{ role: 'assistant', text: 'Unsupported role.' }],
    })).toThrow();
    expect(() => assertCoachAskReply({
      key: {
        interviewId: aside.interviewId,
        requestId: aside.requestId,
        questionId: aside.question.id,
      },
      bundleRevision: aside.bundleRevision,
      evidenceRevision: aside.evidenceRevision,
      rubricVersion: aside.rubricVersion,
      text: 'Use one short sentence for the context.',
    }, aside)).not.toThrow();
    expect(() => assertCoachAskReply({
      key: {
        interviewId: aside.interviewId,
        requestId: 'other',
        questionId: aside.question.id,
      },
      bundleRevision: aside.bundleRevision,
      evidenceRevision: aside.evidenceRevision,
      rubricVersion: aside.rubricVersion,
      text: 'Reply',
    }, aside)).toThrow();
  });

  it('bounds API-key IPC drafts and never accepts a key in a reply', () => {
    const keyRequest = { service: 'foundry', endpoint: 'https://resource.cognitiveservices.azure.com' };
    expect(() => assertConnectionKeyRequest(keyRequest)).not.toThrow();
    expect(() => assertConnectionKeyRequest({ ...keyRequest, key: 'secret' })).toThrow();
    expect(() => assertConnectionKeySaveRequest({ ...keyRequest, draftKey: 'key-draft' })).not.toThrow();
    expect(() => assertConnectionKeySaveRequest({ ...keyRequest, draftKey: 'x'.repeat(4_097) })).toThrow();
    expect(() => assertConnectionKeySaveRequest({ ...keyRequest, draftKey: 'bad\nkey' })).toThrow();
    expect(() => assertConnectionKeyStatusReply({ configured: true })).not.toThrow();
    expect(() => assertConnectionKeyStatusReply({ configured: false, error: 'store_unavailable' })).not.toThrow();
    expect(() => assertConnectionKeyStatusReply({ configured: true, key: 'secret' })).toThrow();
    expect(() => assertConnectionKeyResult({ ok: true })).not.toThrow();
    expect(() => assertConnectionKeyResult({ ok: true, draftKey: 'secret' })).toThrow();
    expect(() => assertConnectionTestRequest({
      endpoint: 'https://resource.cognitiveservices.azure.com',
      deployment: 'model',
      draftKey: 'key-draft',
    })).not.toThrow();
    expect(() => assertConnectionTestRequest({
      endpoint: 'https://resource.cognitiveservices.azure.com',
      deployment: 'model',
      draftKey: 'x'.repeat(4_097),
    })).toThrow();
    expect(() => assertConnectionTestReply({
      ok: false,
      backend: 'foundry',
      message: 'The service is unavailable.',
      error: 'provider_unavailable',
    })).not.toThrow();
    expect(() => assertConnectionTestReply({
      ok: false,
      backend: 'foundry',
      message: 'The service is unavailable.',
    })).toThrow();
    expect(() => assertConnectionTestReply({
      ok: true,
      backend: 'foundry',
      message: 'Connected.',
      apiKey: 'secret',
    })).toThrow();
  });

  it('validates packet extraction IPC requests and replies', () => {
    expect(() => assertPacketExtractRequest({
      name: 'resume.pdf',
      bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
    })).not.toThrow();
    expect(() => assertPacketExtractRequest({
      name: 'resume.docx',
      bytes: new Uint8Array([1, 2, 3]),
    })).toThrow();
    expect(() => assertPacketExtractRequest({
      name: 'empty.txt',
      bytes: new Uint8Array(0),
    })).toThrow();
    expect(() => assertPacketExtractReply({
      text: 'Extracted resume text',
      truncated: false,
      pageCount: 2,
    })).not.toThrow();
    expect(() => assertPacketExtractReply({
      text: 'Extracted text',
      truncated: false,
      pageCount: -1,
    })).toThrow();
  });
});
