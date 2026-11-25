import { describe, expect, it, vi } from 'vitest';
import { MAX_SPEECH_AUDIO_BYTES } from './contracts';
import {
  DEFAULT_COACH_SPEECH_VOICE,
  DEFAULT_SPEECH_LOCALE,
  DEFAULT_SPEECH_VOICE,
  SpeechError,
  buildSpeechSsml,
  createSpeechAdapter,
  speechErrorMessage,
} from './speech';

describe('desktop speech adapter', () => {
  it('uses documented MAI Voice 2.1 IDs for new defaults', () => {
    expect(DEFAULT_SPEECH_VOICE).toBe('en-US-Harper:MAI-Voice-2.1');
    expect(DEFAULT_COACH_SPEECH_VOICE).toBe('en-US-Sage:MAI-Voice-2.1');
  });

  it('uses fixtures only when forced and reports an unconfigured endpoint as unavailable', async () => {
    const fixture = createSpeechAdapter({ env: {}, forceFixture: true });
    expect(fixture.status()).toEqual({
      backend: 'fixture',
      ready: true,
      voice: DEFAULT_SPEECH_VOICE,
      locale: DEFAULT_SPEECH_LOCALE,
    });

    const unconfigured = createSpeechAdapter({ env: {} });
    expect(unconfigured.status()).toEqual({
      backend: 'unavailable',
      ready: false,
      voice: DEFAULT_SPEECH_VOICE,
      locale: DEFAULT_SPEECH_LOCALE,
    });
    await expect(unconfigured.synthesize('Hello')).rejects.toMatchObject({ code: 'not_configured' });

    const configured = createSpeechAdapter({
      env: {
        INTERVIEW_COACH_SPEECH_ENDPOINT: 'https://eastus.tts.speech.microsoft.com',
        INTERVIEW_COACH_SPEECH_REGION: 'eastus',
      },
      apiKey: 'test-key',
    });
    expect(configured.status()).toEqual({
      backend: 'azure',
      ready: true,
      voice: DEFAULT_SPEECH_VOICE,
      locale: DEFAULT_SPEECH_LOCALE,
    });
    expect(JSON.stringify(configured.status())).not.toContain('eastus');
    expect(createSpeechAdapter({
      env: { INTERVIEW_COACH_SPEECH_ENDPOINT: 'http://speech.example.com' },
    }).status()).toMatchObject({ backend: 'unavailable', ready: false });
  });

  it('escapes SSML text and attributes', () => {
    expect(buildSpeechSsml('Hi <team> & "friends".', 'voice:"test"', 'en-US')).toBe(
      '<speak version="1.0" xml:lang="en-US"><voice name="voice:&quot;test&quot;">Hi &lt;team&gt; &amp; &quot;friends&quot;.</voice></speak>',
    );
  });

  it('applies a faster Coach-only prosody rate without changing interviewer SSML', () => {
    expect(buildSpeechSsml('Your choice & impact.', 'coach-voice', 'en-US', 'coach')).toBe(
      '<speak version="1.0" xml:lang="en-US"><voice name="coach-voice"><prosody rate="110%">Your choice &amp; impact.</prosody></voice></speak>',
    );
    expect(buildSpeechSsml('Question text.', 'interviewer-voice', 'en-US', 'interviewer')).toBe(
      '<speak version="1.0" xml:lang="en-US"><voice name="interviewer-voice">Question text.</voice></speak>',
    );
  });

  it('sends bounded SSML with the Speech API key and returns audio bytes', async () => {
    const audio = new Uint8Array([0x49, 0x44, 0x33, 1, 2]);
    let sdkOptions: {
      endpoint: string;
      region: string | null;
      apiKey: string;
      voice: string;
      locale: string;
      text: string;
      role: 'interviewer' | 'coach';
      timeoutMs: number;
    } | undefined;
    const synthesize = vi.fn(async (options) => {
      sdkOptions = options;
      return audio;
    });
    const adapter = createSpeechAdapter({
      env: {
        INTERVIEW_COACH_SPEECH_ENDPOINT: 'https://eastus.tts.speech.microsoft.com',
        INTERVIEW_COACH_SPEECH_REGION: 'eastus',
        INTERVIEW_COACH_SPEECH_VOICE: 'en-US-Harper:MAI-Voice-2.1',
        INTERVIEW_COACH_SPEECH_LOCALE: 'en-US',
      },
      apiKey: 'test-key',
      synthesize,
    });

    await expect(adapter.synthesize('Tell me about a project.')).resolves.toEqual({
      mimeType: 'audio/mpeg',
      audio,
    });
    expect(sdkOptions).toEqual({
      endpoint: 'https://eastus.tts.speech.microsoft.com/cognitiveservices/v1',
      region: 'eastus',
      apiKey: 'test-key',
      voice: 'en-US-Harper:MAI-Voice-2.1',
      locale: 'en-US',
      text: 'Tell me about a project.',
      role: 'interviewer',
      timeoutMs: 20_000,
    });
    expect(buildSpeechSsml(sdkOptions!.text, sdkOptions!.voice, sdkOptions!.locale))
      .toContain('<voice name="en-US-Harper:MAI-Voice-2.1">');
  });

  it('preserves Coach role through synthesis to SSML', async () => {
    let sdkOptions: { role: 'interviewer' | 'coach' } | undefined;
    const adapter = createSpeechAdapter({
      env: {
        INTERVIEW_COACH_SPEECH_ENDPOINT: 'https://eastus.tts.speech.microsoft.com',
      },
      apiKey: 'test-key',
      synthesize: vi.fn(async (options) => {
        sdkOptions = options;
        return new Uint8Array([1]);
      }),
    });

    await adapter.synthesize('Add one result.', 'coach');

    expect(sdkOptions?.role).toBe('coach');
  });

  it('maps auth, throttling, network, and response-size errors without provider details', async () => {
    for (const [status, code] of [
      [400, 'invalid_request'],
      [401, 'credentials'],
      [404, 'not_found'],
      [429, 'rate_limited'],
      [503, 'unavailable'],
    ] as const) {
      const adapter = createSpeechAdapter({
        env: { INTERVIEW_COACH_SPEECH_ENDPOINT: 'https://eastus.tts.speech.microsoft.com' },
        apiKey: 'test-key',
        synthesize: vi.fn(async () => { throw new SpeechError(code); }),
      });
      await expect(adapter.synthesize('Hello')).rejects.toMatchObject({ code });
    }

    const networkFailure = createSpeechAdapter({
      env: { INTERVIEW_COACH_SPEECH_ENDPOINT: 'https://eastus.tts.speech.microsoft.com' },
      apiKey: 'test-key',
      synthesize: vi.fn(async () => { throw new Error('private network detail'); }),
    });
    await expect(networkFailure.synthesize('Hello')).rejects.toMatchObject({ code: 'unavailable' });

    const oversized = createSpeechAdapter({
      env: { INTERVIEW_COACH_SPEECH_ENDPOINT: 'https://eastus.tts.speech.microsoft.com' },
      apiKey: 'test-key',
      synthesize: vi.fn(async () => new Uint8Array(MAX_SPEECH_AUDIO_BYTES + 1)),
    });
    await expect(oversized.synthesize('Hello')).rejects.toMatchObject({ code: 'response_too_large' });

    expect(speechErrorMessage(new SpeechError('credentials'))).toBe('Save an API key to use Speech.');
    expect(speechErrorMessage(new Error('private network detail'))).toBe('Speech could not be generated.');
  });

  it('returns a small, repeatable WAV fixture and rejects oversized input', async () => {
    const fixture = createSpeechAdapter({ env: {}, forceFixture: true });
    const first = await fixture.synthesize('Hello');
    const second = await fixture.synthesize('Different text');
    expect(first.mimeType).toBe('audio/wav');
    expect(first.audio.byteLength).toBeLessThan(5_000);
    expect(Array.from(first.audio)).toEqual(Array.from(second.audio));
    expect(String.fromCharCode(...first.audio.slice(0, 4))).toBe('RIFF');
    await expect(fixture.synthesize('x'.repeat(4_001))).rejects.toMatchObject({ code: 'invalid_request' });
  });
});
