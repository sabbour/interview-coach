import { describe, expect, it, vi } from 'vitest';
import { testResponsesConnection } from './provider-connections';

describe('synthetic cloud connection tests', () => {
  it('uses the API key header and returns no key on failure', async () => {
    const apiKey = 'do-not-return-this-key';
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      expect(new Headers(init?.headers).get('api-key')).toBe(apiKey);
      expect(new Headers(init?.headers).has('authorization')).toBe(false);
      return new Response('private provider response', { status: 401 });
    }) as unknown as typeof globalThis.fetch;

    const result = await testResponsesConnection({
      endpoint: 'https://resource.cognitiveservices.azure.com',
      deployment: 'synthetic-model',
    }, apiKey, fetch);

    expect(result).toMatchObject({ ok: false, error: 'key_required' });
    expect(JSON.stringify(result)).not.toContain(apiKey);
    expect(JSON.stringify(result)).not.toContain('private provider response');
  });

  it('rejects invalid endpoints before it sends a synthetic request', async () => {
    const fetch = vi.fn() as unknown as typeof globalThis.fetch;
    const result = await testResponsesConnection({
      endpoint: 'https://example.net',
      deployment: 'synthetic-model',
    }, 'unused-key', fetch);

    expect(result).toMatchObject({ ok: false, error: 'endpoint_invalid' });
    expect(JSON.stringify(result)).not.toContain('unused-key');
    expect(fetch).not.toHaveBeenCalled();
  });
});
