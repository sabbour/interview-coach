import { describe, expect, it, vi } from 'vitest';
import type { ResponsesRequest } from '@agent-core';
import { createFoundryAdapters } from './foundry';

const request: ResponsesRequest = {
  operation: 'prepare',
  roleId: 'interviewer',
  roleVersion: 'role-v1',
  skillId: 'prepare',
  skillVersion: 'skill-v1',
  promptVersion: 'prompt-v1',
  schemaVersion: 'schema-v1',
  bundleVersion: 'bundle-v1',
  bundleRevision: 'a'.repeat(64),
  correlation: {
    operation: 'prepare',
    interviewId: 'interview-1',
    requestId: 'request-1',
    bundleRevision: 'a'.repeat(64),
    evidenceRevision: `sha256:${'b'.repeat(64)}`,
  },
  instructions: 'Editable role instructions',
  input: '{"role":"Product manager"}',
  text: {
    format: {
      type: 'json_schema',
      name: 'prepare_output',
      strict: true,
      schema: { type: 'object', properties: { questions: { type: 'array' } } },
    },
  },
  maxOutputTokens: 800,
  store: false,
};

describe('Foundry Responses adapter', () => {
  it('reinforces exact answer quotes for Coach observations', async () => {
    let body: Record<string, unknown> | undefined;
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({
        status: 'completed',
        output_text: '{}',
        model: 'test-deployment',
      }));
    }) as unknown as typeof globalThis.fetch;
    const adapters = createFoundryAdapters({
      endpoint: 'https://resource.cognitiveservices.azure.com',
      deployment: 'test-deployment',
      apiKey: 'test-key',
      fetch,
    });

    await adapters.responses.create({ ...request, operation: 'observe' });

    const input = body?.input as { role: string; content: string }[];
    expect(input[0].content).toContain('copy a short contiguous quote exactly');
    expect(input[0].content).toContain('Preserve its original case and punctuation');
    expect(input[0].content).toContain('set quote to null');
  });

  it('sends strict, non-stored requests and keeps credentials out of the body', async () => {
    let sent: { url: string; headers: Headers; body: Record<string, unknown> } | undefined;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      sent = {
        url: String(input),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      };
      return new Response(JSON.stringify({
        status: 'completed',
        output_text: '{"questions":[]}',
        model: 'test-deployment',
      }));
    }) as unknown as typeof globalThis.fetch;
    const adapters = createFoundryAdapters({
      endpoint: 'https://resource.cognitiveservices.azure.com',
      deployment: 'test-deployment',
      apiKey: 'test-key',
      fetch,
    });

    await expect(adapters.responses.create(request)).resolves.toEqual({
      outputText: '{"questions":[]}',
      providerVersion: 'test-deployment',
    });
    expect(sent?.url).toBe('https://resource.cognitiveservices.azure.com/openai/v1/responses');
    expect(sent?.headers.get('api-key')).toBe('test-key');
    expect(sent?.headers.has('authorization')).toBe(false);
    expect(sent?.body).toMatchObject({
      model: 'test-deployment',
      store: false,
      text: { format: { type: 'json_schema', strict: true } },
    });
    expect(JSON.stringify(sent?.body)).not.toContain('test-key');
  });

  it('requires a completed web search and returns only approved HTTPS source URLs', async () => {
    let body: Record<string, unknown> | undefined;
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({
        status: 'completed',
        output: [{
          type: 'web_search_call',
          status: 'completed',
          action: {
            type: 'search',
            sources: [
              { url: 'https://careers.example.com/jobs/1' },
              { url: 'https://other.example.net/jobs/2' },
              { url: 'http://careers.example.com/jobs/3' },
            ],
          },
        }],
      }));
    }) as unknown as typeof globalThis.fetch;
    const adapters = createFoundryAdapters({
      endpoint: 'https://resource.cognitiveservices.azure.com/openai/v1',
      deployment: 'test-deployment',
      apiKey: 'test-key',
      fetch,
    });

    const urls = await adapters.discovery!.discover({
      publicContext: { company: 'Example', role: 'Engineer' },
      approvedDomains: ['example.com'],
      maxResults: 5,
    });

    expect(urls).toEqual(['https://careers.example.com/jobs/1']);
    expect(body).toMatchObject({
      store: false,
      tool_choice: 'required',
      include: ['web_search_call.action.sources'],
      tools: [{ type: 'web_search', filters: { allowed_domains: ['example.com'] } }],
    });
  });

  it('fails safely when public search has no completed web_search_call', async () => {
    const adapters = createFoundryAdapters({
      endpoint: 'https://resource.cognitiveservices.azure.com',
      deployment: 'test-deployment',
      apiKey: 'test-key',
      fetch: vi.fn(async () => new Response(JSON.stringify({ status: 'completed', output: [] }))) as unknown as typeof globalThis.fetch,
    });

    await expect(adapters.discovery!.discover({
      publicContext: { company: 'Example', role: 'Engineer' },
      approvedDomains: ['example.com'],
      maxResults: 5,
    })).rejects.toMatchObject({ code: 'provider_unavailable' });
  });

  it('rejects redirects without exposing the API key', async () => {
    const apiKey = 'do-not-return-this-key';
    const adapters = createFoundryAdapters({
      endpoint: 'https://resource.cognitiveservices.azure.com',
      deployment: 'test-deployment',
      apiKey,
      fetch: vi.fn(async (_input, init?: RequestInit) => {
        expect(init?.redirect).toBe('error');
        expect(new Headers(init?.headers).get('api-key')).toBe(apiKey);
        throw new TypeError('redirect mode is set to error');
      }) as unknown as typeof globalThis.fetch,
    });

    await expect(adapters.responses.create(request)).rejects.toMatchObject({
      code: 'provider_unavailable',
      message: 'Redirect rejected.',
    });
  });
});
