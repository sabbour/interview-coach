import { describe, expect, it, vi } from 'vitest';
import { MAX_SPEECH_AUDIO_BYTES } from './contracts';
import {
  DEFAULT_SPEECH_LOCALE,
  DEFAULT_SPEECH_VOICE,
  SpeechError,
  buildSpeechSsml,
  createSpeechAdapter,
  speechErrorMessage,
} from './speech';

describe('desktop speech adapter', () => {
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

  it('sends bounded SSML with the Speech API key and returns audio bytes', async () => {
    let sent: { url: string; headers: Headers; body: string } | undefined;
    const audio = new Uint8Array([0x49, 0x44, 0x33, 1, 2]);
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      sent = {
        url: String(input),
        headers: new Headers(init?.headers),
        body: String(init?.body),
      };
      return new Response(audio, { headers: { 'content-type': 'audio/mpeg' } });
    }) as unknown as typeof globalThis.fetch;
    const adapter = createSpeechAdapter({
      env: {
        INTERVIEW_COACH_SPEECH_ENDPOINT: 'https://eastus.tts.speech.microsoft.com',
        INTERVIEW_COACH_SPEECH_REGION: 'eastus',
        INTERVIEW_COACH_SPEECH_VOICE: 'en-US-Harper:MAI-Voice-2-Preview',
        INTERVIEW_COACH_SPEECH_LOCALE: 'en-US',
      },
      apiKey: 'test-key',
      fetch,
    });

    await expect(adapter.synthesize('Tell me about a project.')).resolves.toEqual({
      mimeType: 'audio/mpeg',
      audio,
    });
    expect(sent?.url).toBe('https://eastus.tts.speech.microsoft.com/cognitiveservices/v1');
    expect(sent?.headers.get('ocp-apim-subscription-key')).toBe('test-key');
    expect(sent?.headers.has('authorization')).toBe(false);
    expect(sent?.headers.get('content-type')).toBe('application/ssml+xml');
    expect(sent?.headers.get('x-microsoft-outputformat')).toBe('audio-24khz-160kbitrate-mono-mp3');
    expect(sent?.headers.get('ocp-apim-subscription-region')).toBe('eastus');
    expect(sent?.body).toContain('<voice name="en-US-Harper:MAI-Voice-2-Preview">');
    expect(sent?.body).not.toContain('test-key');
  });

  it('maps auth, throttling, network, and response-size errors without provider details', async () => {
    for (const [status, code] of [[401, 'credentials'], [429, 'rate_limited'], [503, 'unavailable']] as const) {
      const adapter = createSpeechAdapter({
        env: { INTERVIEW_COACH_SPEECH_ENDPOINT: 'https://eastus.tts.speech.microsoft.com' },
        apiKey: 'test-key',
        fetch: vi.fn(async () => new Response('private response body', { status })) as unknown as typeof globalThis.fetch,
      });
      await expect(adapter.synthesize('Hello')).rejects.toMatchObject({ code });
    }

    const networkFailure = createSpeechAdapter({
      env: { INTERVIEW_COACH_SPEECH_ENDPOINT: 'https://eastus.tts.speech.microsoft.com' },
      apiKey: 'test-key',
      fetch: vi.fn(async () => { throw new Error('private network detail'); }) as unknown as typeof globalThis.fetch,
    });
    await expect(networkFailure.synthesize('Hello')).rejects.toMatchObject({ code: 'unavailable' });

    const redirectFailure = createSpeechAdapter({
      env: { INTERVIEW_COACH_SPEECH_ENDPOINT: 'https://eastus.tts.speech.microsoft.com' },
      apiKey: 'do-not-return-this-key',
      fetch: vi.fn(async (_input, init?: RequestInit) => {
        expect(init?.redirect).toBe('error');
        throw new TypeError('redirect mode is set to error');
      }) as unknown as typeof globalThis.fetch,
    });
    await expect(redirectFailure.synthesize('Hello')).rejects.toMatchObject({ code: 'redirect_rejected' });
    expect(speechErrorMessage(new SpeechError('redirect_rejected'))).not.toContain('do-not-return-this-key');

    const oversized = createSpeechAdapter({
      env: { INTERVIEW_COACH_SPEECH_ENDPOINT: 'https://eastus.tts.speech.microsoft.com' },
      apiKey: 'test-key',
      fetch: vi.fn(async () => new Response(new Uint8Array([1]), {
        headers: { 'content-type': 'audio/mpeg', 'content-length': String(MAX_SPEECH_AUDIO_BYTES + 1) },
      })) as unknown as typeof globalThis.fetch,
    });
    await expect(oversized.synthesize('Hello')).rejects.toMatchObject({ code: 'response_too_large' });

    const streamedOversize = createSpeechAdapter({
      env: { INTERVIEW_COACH_SPEECH_ENDPOINT: 'https://eastus.tts.speech.microsoft.com' },
      apiKey: 'test-key',
      fetch: vi.fn(async () => new Response(new Uint8Array(MAX_SPEECH_AUDIO_BYTES + 1), {
        headers: { 'content-type': 'audio/mpeg' },
      })) as unknown as typeof globalThis.fetch,
    });
    await expect(streamedOversize.synthesize('Hello')).rejects.toMatchObject({ code: 'response_too_large' });

    const wrongFormat = createSpeechAdapter({
      env: { INTERVIEW_COACH_SPEECH_ENDPOINT: 'https://eastus.tts.speech.microsoft.com' },
      apiKey: 'test-key',
      fetch: vi.fn(async () => new Response(new Uint8Array([1]), {
        headers: { 'content-type': 'audio/wav' },
      })) as unknown as typeof globalThis.fetch,
    });
    await expect(wrongFormat.synthesize('Hello')).rejects.toMatchObject({ code: 'unavailable' });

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
