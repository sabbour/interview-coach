import { describe, expect, it, vi } from 'vitest';
import {
  MAX_DECISION_RESPONSE_BYTES,
  buildDecisionPayload,
  createDecisionShadowClient,
  normalizeDecisionEndpoint,
} from './decision-shadow';

const reply = {
  model: 'Decision-1',
  answers: {
    coverage: {
      choice: 'covered',
      confidence: 0.9,
      probabilities: { covered: 0.9, missing: 0.1 },
      type: 'choice',
    },
  },
  usage: { input_tokens: 12, output_tokens: 3 },
};

function jsonResponse(value: unknown) {
  return new Response(JSON.stringify(value), {
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Decision shadow client', () => {
  it('normalizes Foundry endpoint paths and rejects unsafe endpoint forms', () => {
    expect(normalizeDecisionEndpoint('https://resource.cognitiveservices.azure.com/openai/v1/').href)
      .toBe('https://resource.cognitiveservices.azure.com/providers/microsoft/v1/systemone');
    expect(normalizeDecisionEndpoint('https://resource.cognitiveservices.azure.com/openai/v1/responses').pathname)
      .toBe('/providers/microsoft/v1/systemone');
    expect(normalizeDecisionEndpoint(
      'https://resource.services.ai.azure.com/api/projects/interview-coach',
    ).pathname).toBe('/api/projects/interview-coach/providers/microsoft/v1/systemone');
    expect(normalizeDecisionEndpoint(
      'https://resource.services.ai.azure.com/api/projects/interview-coach/providers/microsoft',
    ).pathname).toBe('/api/projects/interview-coach/providers/microsoft/v1/systemone');
    expect(normalizeDecisionEndpoint(
      'https://resource.services.ai.azure.com/api/projects/interview-coach/providers/microsoft/v1/systemone',
    ).pathname).toBe('/api/projects/interview-coach/providers/microsoft/v1/systemone');
    expect(() => normalizeDecisionEndpoint('http://resource.cognitiveservices.azure.com')).toThrow('ENDPOINT is invalid');
    expect(() => normalizeDecisionEndpoint('https://resource.cognitiveservices.azure.com?key=secret')).toThrow('ENDPOINT is invalid');
  });

  it('builds the agreed choice request shape', () => {
    expect(buildDecisionPayload('Decision-1', 'Synthetic answer')).toEqual({
      model: 'Decision-1',
      state: 'Synthetic answer',
      questions: {
        coverage: {
          type: 'choice',
          instructions: expect.any(String),
          criteria: { covered: expect.any(String), missing: expect.any(String) },
        },
      },
    });
  });

  it('sends the synthetic state with the exact auth scope and validates the response', async () => {
    let sent: { url: string; headers: Headers; body: Record<string, unknown> } | undefined;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      sent = {
        url: String(input),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      };
      return jsonResponse(reply);
    }) as unknown as typeof globalThis.fetch;
    const client = createDecisionShadowClient({
      endpoint: 'https://resource.cognitiveservices.azure.com/',
      model: 'Decision-1',
      apiKey: 'secret-key',
      fetch,
    });

    await expect(client.classify('Synthetic answer')).resolves.toMatchObject({
      model: 'Decision-1',
      choice: 'covered',
      confidence: 0.9,
    });
    expect(sent?.url).toBe('https://resource.cognitiveservices.azure.com/providers/microsoft/v1/systemone');
    expect(sent?.headers.get('api-key')).toBe('secret-key');
    expect(sent?.headers.has('authorization')).toBe(false);
    expect(sent?.headers.has('x-typesafe-sdk')).toBe(false);
    expect(sent?.body).toMatchObject({
      model: 'Decision-1',
      state: 'Synthetic answer',
      questions: { coverage: { type: 'choice', criteria: { covered: expect.any(String), missing: expect.any(String) } } },
    });
    expect(JSON.stringify(sent?.body)).not.toContain('secret-key');
  });

  it('accepts the provider canonical ID for the configured Decision deployment', async () => {
    const client = createDecisionShadowClient({
      endpoint: 'https://resource.cognitiveservices.azure.com',
      model: 'Decision-1',
      apiKey: 'test-key',
      fetch: vi.fn(async () => jsonResponse({ ...reply, model: 'microsoft-decision-1' })) as unknown as typeof globalThis.fetch,
    });
    await expect(client.classify('Synthetic answer')).resolves.toMatchObject({
      model: 'microsoft-decision-1',
      choice: 'covered',
    });
  });

  it.each([
    { ...reply, extra: true },
    { ...reply, answers: { coverage: { ...reply.answers.coverage, choice: 'partial' } } },
    { ...reply, answers: { coverage: { ...reply.answers.coverage, probabilities: { covered: 0.7 } } } },
    { ...reply, usage: { input_tokens: -1 } },
  ])('rejects malformed or out-of-contract responses', async (invalid) => {
    const client = createDecisionShadowClient({
      endpoint: 'https://resource.cognitiveservices.azure.com',
      model: 'Decision-1',
      apiKey: 'test-key',
      fetch: vi.fn(async () => jsonResponse(invalid)) as unknown as typeof globalThis.fetch,
    });
    await expect(client.classify('Synthetic answer')).rejects.toThrow('response has an invalid shape');
  });

  it('rejects oversized responses and missing credentials without exposing provider bodies', async () => {
    const oversized = createDecisionShadowClient({
      endpoint: 'https://resource.cognitiveservices.azure.com',
      model: 'Decision-1',
      apiKey: 'test-key',
      fetch: vi.fn(async () => new Response('x'.repeat(MAX_DECISION_RESPONSE_BYTES + 1), {
        headers: { 'content-length': String(MAX_DECISION_RESPONSE_BYTES + 1) },
      })) as unknown as typeof globalThis.fetch,
    });
    await expect(oversized.classify('Synthetic answer')).rejects.toThrow('response exceeds the size limit');

    const fetch = vi.fn();
    const unauthenticated = createDecisionShadowClient({
      endpoint: 'https://resource.cognitiveservices.azure.com',
      model: 'Decision-1',
      apiKey: '',
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    await expect(unauthenticated.classify('Synthetic answer')).rejects.toMatchObject({ code: 'key_required' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects redirects without exposing the API key', async () => {
    const key = 'do-not-return-this-key';
    const client = createDecisionShadowClient({
      endpoint: 'https://resource.cognitiveservices.azure.com',
      model: 'Decision-1',
      apiKey: key,
      fetch: vi.fn(async (_input, init?: RequestInit) => {
        expect(init?.redirect).toBe('error');
        expect(new Headers(init?.headers).get('api-key')).toBe(key);
        throw new TypeError('redirect mode is set to error');
      }) as unknown as typeof globalThis.fetch,
    });

    await expect(client.classify('Synthetic answer')).rejects.toMatchObject({
      code: 'redirect_rejected',
      message: 'Decision-1 redirect was rejected.',
    });
  });
});
