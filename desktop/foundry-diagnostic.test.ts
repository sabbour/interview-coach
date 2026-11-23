import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { app } from 'electron';
import { WindowsCredentialSecretStore } from './secret-store';
import { diagnosticArguments, runFoundryDiagnostic } from './foundry-diagnostic';

vi.mock('electron', () => ({
  app: { setPath: vi.fn(), whenReady: vi.fn(async () => {}), exit: vi.fn() },
}));

const endpoint = 'https://resource.services.ai.azure.com/api/projects/project';
const deployment = 'private-deployment';
const apiKey = 'private-key';
const text = 'private-output';

describe('opt-in Foundry diagnostic', () => {
  it.each([
    [], ['--approve-one-foundry-request'], ['--dry-run', '--api-key=secret'],
    ['--dry-run', '--endpoint=https://attacker.example'],
    ['--dry-run', '--deployment=a', '--deployment=b'],
    ['--approve-one-foundry-request', `--endpoint=${endpoint}`],
    ['--dry-run', '--approve-one-foundry-request'],
  ].map((args) => ({ args })))('rejects missing approval and invalid arguments: $args', ({ args }) => {
    expect(() => diagnosticArguments(args)).toThrow();
  });

  it('accepts explicit approval with non-secret connection identifiers', () => {
    expect(diagnosticArguments([
      '--approve-one-foundry-request', `--endpoint=${endpoint}`, `--deployment=${deployment}`,
    ])).toEqual({ dryRun: false, endpoint, deployment });
    expect(diagnosticArguments(['--dry-run']).dryRun).toBe(true);
  });

  it.each([
    [[], undefined, 0, 0, null],
    [[{ type: 'message', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text, annotations: [] }] }], undefined, text.length, text.length, null],
    [[], text, 0, 0, text.length],
  ])('compares the raw body and SDK result from one request', async (
    output, output_text, canonicalLength, sdkLength, rawLength,
  ) => {
    const transport = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({
      object: 'response', status: 'completed', output, output_text,
    }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'apim-request-id': '311da66f-2775-4dd5-975a-47fa82e5e834' },
    }));
    const result = await runFoundryDiagnostic({ endpoint, deployment, apiKey, fetch: transport });
    expect(transport).toHaveBeenCalledTimes(1);
    const [url, init] = transport.mock.calls[0];
    expect(String(url)).toBe(`${endpoint}/openai/v1/responses`);
    expect(init?.redirect).toBe('error');
    expect(JSON.parse(String(init?.body))).toEqual({
      model: deployment, store: false, input: 'Synthetic connection test. Reply with ok.', max_output_tokens: 8192,
    });
    expect(result).toMatchObject({
      requestCount: 1, failure: null, http: { status: 200 },
      raw: { outputTextLength: rawLength, canonicalTextLength: canonicalLength },
      parsed: { outputTextLength: sdkLength, canonicalTextLength: canonicalLength },
    });
    for (const secret of [text, apiKey, deployment, endpoint]) expect(JSON.stringify(result)).not.toContain(secret);
  });

  it.each([429, 500])('does not retry HTTP %s or expose provider text', async (status) => {
    const transport = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({
      error: { code: 'private-code', message: text },
    }), { status, headers: { 'content-type': 'application/json', 'x-request-id': apiKey } }));
    const result = await runFoundryDiagnostic({ endpoint, deployment, apiKey, fetch: transport });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      requestCount: 1, failure: 'request_failed', parsed: null, http: { status, requestId: null },
    });
    expect(JSON.stringify(result)).not.toContain(text);
    expect(JSON.stringify(result)).not.toContain(apiKey);
  });

  it('reports malformed JSON and transport errors without their text', async () => {
    const malformed = await runFoundryDiagnostic({
      endpoint, deployment, apiKey, fetch: async () => new Response(text, { status: 200 }),
    });
    expect(malformed).toMatchObject({ requestCount: 1, failure: 'response_decode_failed', raw: null, parsed: null });
    const transport = vi.fn<typeof globalThis.fetch>(async () => { throw new Error(apiKey); });
    const failed = await runFoundryDiagnostic({ endpoint, deployment, apiKey, fetch: transport });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(failed).toMatchObject({ requestCount: 1, failure: 'transport_failed', raw: null, parsed: null });
    expect(JSON.stringify([malformed, failed])).not.toContain(apiKey);
  });

  it('runs the dry-run entry without native credentials or network and removes its temporary profile', async () => {
    const argv = process.argv;
    const credentials = vi.spyOn(WindowsCredentialSecretStore.prototype, 'get')
      .mockRejectedValue(new Error('Native credential access is forbidden in this test.'));
    const network = vi.fn(async () => { throw new Error('Network access is forbidden in this test.'); });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal('fetch', network);
    process.argv = ['electron', 'foundry-diagnostic.mjs', '--dry-run'];
    try {
      await import('./foundry-diagnostic-main');
      await vi.waitFor(() => expect(app.exit).toHaveBeenCalledWith(0));
      expect(credentials).not.toHaveBeenCalled();
      expect(network).not.toHaveBeenCalled();
      expect(JSON.parse(String(log.mock.calls[0][0]))).toMatchObject({
        mode: 'synthetic', requestCount: 1, failure: null,
        raw: { outputTextLength: 2 }, parsed: { outputTextLength: 0 },
      });
      const profile = vi.mocked(app.setPath).mock.calls.find(([name]) => name === 'userData')?.[1];
      expect(profile).toContain('interview-coach-diagnostic-');
      expect(existsSync(profile!)).toBe(false);
    } finally {
      process.argv = argv;
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});
