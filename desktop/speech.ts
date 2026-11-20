import type {
  SpeechStatusReply,
  SpeechSynthesizeReply,
} from './contracts';
import { MAX_SPEECH_AUDIO_BYTES, MAX_SPEECH_TEXT_LENGTH } from './contracts';

export const DEFAULT_SPEECH_VOICE = 'en-US-Harper:MAI-Voice-2-Preview';
export const DEFAULT_SPEECH_LOCALE = 'en-US';
const SPEECH_TIMEOUT_MS = 20_000;
const OUTPUT_FORMAT = 'audio-24khz-160kbitrate-mono-mp3';

export type SpeechAdapter = {
  status: () => SpeechStatusReply;
  synthesize: (text: string) => Promise<SpeechSynthesizeReply>;
};

type SpeechEnvironment = Record<string, string | undefined>;
type SpeechFetch = typeof globalThis.fetch;
type SpeechConfig = {
  backend: SpeechStatusReply['backend'];
  endpoint: string | null;
  voice: string;
  locale: string;
  region: string | null;
};

export type SpeechErrorCode =
  | 'invalid_request'
  | 'not_configured'
  | 'credentials'
  | 'rate_limited'
  | 'response_too_large'
  | 'timeout'
  | 'redirect_rejected'
  | 'unavailable';

export class SpeechError extends Error {
  constructor(readonly code: SpeechErrorCode) {
    super(code);
    this.name = 'SpeechError';
  }
}

function validSpeechText(text: string) {
  return Boolean(text.trim())
    && text.length <= MAX_SPEECH_TEXT_LENGTH
    && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text);
}

function safeVoice(value: string | undefined) {
  return value && /^[A-Za-z0-9:._-]{1,120}$/.test(value)
    ? value
    : DEFAULT_SPEECH_VOICE;
}

function safeLocale(value: string | undefined) {
  return value && /^[a-z]{2}-[A-Z]{2}$/.test(value)
    ? value
    : DEFAULT_SPEECH_LOCALE;
}

function safeRegion(value: string | undefined) {
  if (!value) return null;
  return /^[a-z0-9-]{1,63}$/i.test(value) ? value : null;
}

function allowedSpeechHost(hostname: string) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return ['tts.speech.microsoft.com', 'cognitiveservices.azure.com'].some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
}

function speechEndpoint(value: string | undefined) {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:'
      || !url.hostname
      || url.username
      || url.password
      || !allowedSpeechHost(url.hostname)
      || (url.port && url.port !== '443')
      || url.search
      || url.hash
      || !['', '/','/cognitiveservices/v1', '/cognitiveservices/v1/'].includes(url.pathname)) {
      return null;
    }
    url.pathname = '/cognitiveservices/v1';
    return url.href;
  } catch {
    return null;
  }
}

export function normalizeSpeechEndpoint(value: string) {
  const endpoint = speechEndpoint(value);
  if (!endpoint) throw new TypeError('Speech endpoint is invalid.');
  return endpoint;
}

export function readSpeechConfig(
  env: SpeechEnvironment = process.env,
  forceFixture = false,
): SpeechConfig {
  const voice = safeVoice(env.INTERVIEW_COACH_SPEECH_VOICE);
  const locale = safeLocale(env.INTERVIEW_COACH_SPEECH_LOCALE);
  const region = safeRegion(env.INTERVIEW_COACH_SPEECH_REGION?.trim());
  if (forceFixture) {
    return { backend: 'fixture', endpoint: null, voice, locale, region };
  }
  if (!env.INTERVIEW_COACH_SPEECH_ENDPOINT?.trim()) {
    return { backend: 'unavailable', endpoint: null, voice, locale, region: null };
  }

  const endpoint = speechEndpoint(env.INTERVIEW_COACH_SPEECH_ENDPOINT);
  if (!endpoint || (env.INTERVIEW_COACH_SPEECH_REGION && !region)) {
    return { backend: 'unavailable', endpoint: null, voice, locale, region: null };
  }
  return { backend: 'azure', endpoint, voice, locale, region };
}

export function speechStatus(config: SpeechConfig): SpeechStatusReply {
  return {
    backend: config.backend,
    ready: config.backend !== 'unavailable',
    voice: config.voice,
    locale: config.locale,
  };
}

export function escapeXml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;',
  })[character]!);
}

export function buildSpeechSsml(text: string, voice: string, locale: string) {
  return `<speak version="1.0" xml:lang="${escapeXml(locale)}"><voice name="${escapeXml(voice)}">${escapeXml(text)}</voice></speak>`;
}

function fixtureWav() {
  const sampleCount = 2_400;
  const dataLength = sampleCount * 2;
  const wav = Buffer.alloc(44 + dataLength);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + dataLength, 4);
  wav.write('WAVE', 8);
  wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(24_000, 24);
  wav.writeUInt32LE(48_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataLength, 40);
  return new Uint8Array(wav);
}

async function readAudio(response: Response) {
  const announcedLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(announcedLength) && announcedLength > MAX_SPEECH_AUDIO_BYTES) {
    throw new SpeechError('response_too_large');
  }
  if (!response.body) throw new SpeechError('unavailable');

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_SPEECH_AUDIO_BYTES) {
        await reader.cancel();
        throw new SpeechError('response_too_large');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  if (!total) throw new SpeechError('unavailable');
  return new Uint8Array(Buffer.concat(chunks, total));
}

export function speechErrorMessage(error: unknown) {
  if (!(error instanceof SpeechError)) return 'Speech could not be generated.';
  switch (error.code) {
    case 'invalid_request': return 'The speech request is invalid.';
    case 'not_configured': return 'Set a Speech endpoint to use MAI Voice 2.';
    case 'credentials': return 'Save an API key to use Speech.';
    case 'rate_limited': return 'Speech is busy. Try again shortly.';
    case 'response_too_large': return 'The speech response is too large.';
    case 'timeout': return 'Speech took too long. Try again.';
    case 'redirect_rejected': return 'Speech redirect was rejected.';
    case 'unavailable': return 'Speech could not be generated.';
  }
}

class FixtureSpeechAdapter implements SpeechAdapter {
  constructor(private readonly voice: string, private readonly locale: string) {}

  status() {
    return speechStatus({ backend: 'fixture', endpoint: null, voice: this.voice, locale: this.locale, region: null });
  }

  async synthesize(text: string): Promise<SpeechSynthesizeReply> {
    if (!validSpeechText(text)) throw new SpeechError('invalid_request');
    return { mimeType: 'audio/wav', audio: fixtureWav() };
  }
}

class UnavailableSpeechAdapter implements SpeechAdapter {
  constructor(
    private readonly voice: string,
    private readonly locale: string,
    private readonly errorCode: 'not_configured' | 'credentials' = 'not_configured',
  ) {}

  status() {
    return speechStatus({ backend: 'unavailable', endpoint: null, voice: this.voice, locale: this.locale, region: null });
  }

  async synthesize(): Promise<SpeechSynthesizeReply> {
    throw new SpeechError(this.errorCode);
  }
}

class AzureSpeechAdapter implements SpeechAdapter {
  constructor(
    private readonly config: SpeechConfig,
    private readonly apiKey: string,
    private readonly fetchImpl: SpeechFetch,
  ) {}

  status() {
    return speechStatus(this.config);
  }

  async synthesize(text: string): Promise<SpeechSynthesizeReply> {
    if (!validSpeechText(text)) throw new SpeechError('invalid_request');
    if (!this.apiKey) throw new SpeechError('credentials');

    const headers = new Headers({
      'Ocp-Apim-Subscription-Key': this.apiKey,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': OUTPUT_FORMAT,
    });
    if (this.config.region) headers.set('Ocp-Apim-Subscription-Region', this.config.region);

    let response: Response;
    try {
      response = await this.fetchImpl(this.config.endpoint!, {
        method: 'POST',
        redirect: 'error',
        headers,
        body: buildSpeechSsml(text, this.config.voice, this.config.locale),
        signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'TimeoutError') {
        throw new SpeechError('timeout');
      }
      const cause = error && typeof error === 'object' ? (error as { cause?: unknown }).cause : undefined;
      if ([error, cause].some((value) => value instanceof Error && /redirect/i.test(value.message))) {
        throw new SpeechError('redirect_rejected');
      }
      throw new SpeechError('unavailable');
    }
    if (response.status === 401 || response.status === 403) throw new SpeechError('credentials');
    if (response.status === 429) throw new SpeechError('rate_limited');
    if (!response.ok) throw new SpeechError('unavailable');
    const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    if (contentType !== 'audio/mpeg') {
      throw new SpeechError('unavailable');
    }
    return { mimeType: 'audio/mpeg', audio: await readAudio(response) };
  }
}

export function createSpeechAdapter(options: {
  env?: SpeechEnvironment;
  forceFixture?: boolean;
  apiKey?: string;
  fetch?: SpeechFetch;
} = {}): SpeechAdapter {
  const config = readSpeechConfig(options.env, options.forceFixture);
  if (config.backend === 'fixture') return new FixtureSpeechAdapter(config.voice, config.locale);
  if (config.backend === 'unavailable') return new UnavailableSpeechAdapter(config.voice, config.locale);
  if (!options.apiKey) return new UnavailableSpeechAdapter(config.voice, config.locale, 'credentials');
  return new AzureSpeechAdapter(
    config,
    options.apiKey,
    options.fetch ?? globalThis.fetch,
  );
}
