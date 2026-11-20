import { describe, expect, it } from 'vitest';
import {
  assertAgentStatusReply,
  assertConnectionKeyRequest,
  assertConnectionKeyResult,
  assertConnectionKeySaveRequest,
  assertConnectionKeyStatusReply,
  assertConnectionTestReply,
  assertConnectionTestRequest,
  assertPrepareReply,
  assertPrepareRequest,
  assertSpeechStatusReply,
  assertSpeechStatusRequest,
  assertSpeechCaptureClientMessage,
  assertSpeechCaptureEvent,
  assertSpeechCaptureStatusReply,
  assertSpeechSynthesizeReply,
  assertSpeechSynthesizeRequest,
  assertSubmitTurnReply,
  assertSubmitTurnRequest,
} from './contracts';
import type { PrepareRequest } from './agent-runtime';

const request: PrepareRequest = {
  interviewId: 'interview-1',
  publicContext: { company: 'Example', role: 'Product manager' },
  approvedDomains: ['example.com'],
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
    speechEndpoint: '',
    speechRegion: '',
    speechLocale: 'en-US',
    speechVoice: 'en-US-Harper:MAI-Voice-2-Preview',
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
    })).not.toThrow();
    expect(() => assertSpeechCaptureEvent({
      type: 'finished',
      status: 'completed',
      text: 'first second',
      segments: [{ sequence: 1, text: 'first' }, { sequence: 2, text: 'second' }],
    })).toThrow();
  });

  it('rejects unknown fields and duplicate rubric IDs in preparation input', () => {
    expect(() => assertPrepareRequest(request)).not.toThrow();
    expect(() => assertPrepareRequest({ ...request, unexpected: true })).toThrow();
    expect(() => assertPrepareRequest({
      ...request,
      approvedDomains: ['example.com', 'example.com'],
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

  it('requires the full operation map and validates probe response identity', () => {
    const operations = {
      research: { agent: 'interviewer', deadlineMs: 30_000 },
      prepare: { agent: 'interviewer', deadlineMs: 30_000 },
      proposeProbe: { agent: 'interviewer', deadlineMs: 6_000 },
      observe: { agent: 'coach', deadlineMs: 10_000 },
      review: { agent: 'coach', deadlineMs: 15_000 },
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
      operations: { ...operations, proposeProbe: { agent: 'coach', deadlineMs: 6_000 } },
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
});
