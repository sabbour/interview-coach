import { describe, expect, it, vi } from 'vitest';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import {
  createPublicWebFetchTool,
  fetchPublicWebPage,
  isPublicIpAddress,
  PublicFetchError,
  WEB_FETCH_ACCEPT,
  WEB_FETCH_USER_AGENT,
  type BrowserPageReader,
  type PublicFetchDependencies,
  type PublicFetchRequest,
  type PublicFetchResponse,
} from './web-fetch';
import type { PdfLoadingTaskLike, PdfTaskOpener } from './packet-extractor';
import { buildMinimalPdf } from './test-pdf-fixture';

function response(
  statusCode: number,
  headers: PublicFetchResponse['headers'] = {},
  chunks: readonly (string | Uint8Array)[] = [],
): PublicFetchResponse {
  return {
    statusCode,
    headers,
    body: (async function* () {
      for (const chunk of chunks) yield typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    })(),
  };
}

function dependencies(
  request: PublicFetchDependencies['request'],
  resolveHost: NonNullable<PublicFetchDependencies['resolveHost']> = async () => [
    { address: '1.1.1.1', family: 4 },
  ],
  extra: Partial<PublicFetchDependencies> = {},
): PublicFetchDependencies {
  return {
    request, resolveHost,
    readBrowserPage: async (url) => ({ kind: 'file', url: url.href, contentType: '', redirects: 0 }),
    ...extra,
  };
}

describe('app-owned public web fetch', () => {
  it('uses the app-identifying User-Agent and revalidates every HTTPS redirect', async () => {
    const seen: PublicFetchRequest[] = [];
    const resolved: string[] = [];
    const result = await fetchPublicWebPage('https://example.test/first', {}, dependencies(
      async (request) => {
        seen.push(request);
        if (request.url.hostname === 'example.test') {
          return response(302, { location: 'https://other.example/second' });
        }
        return response(200, { 'content-type': 'text/plain; charset=utf-8' }, ['Useful evidence']);
      },
      async (hostname) => {
        resolved.push(hostname);
        return [{ address: hostname === 'example.test' ? '1.1.1.1' : '8.8.8.8', family: 4 }];
      },
    ));

    expect(WEB_FETCH_USER_AGENT).toContain('InterviewCoachResearch/0.1.0');
    expect(seen).toHaveLength(2);
    expect(seen.map(({ address }) => address)).toEqual(['1.1.1.1', '8.8.8.8']);
    expect(resolved).toEqual(['example.test', 'other.example']);
    expect(seen[0]?.headers['User-Agent']).toBe(WEB_FETCH_USER_AGENT);
    expect(seen[1]?.headers['User-Agent']).toBe(WEB_FETCH_USER_AGENT);
    expect(Object.keys(seen[1]!.headers).some((key) => /authorization|cookie/i.test(key))).toBe(false);
    expect(result).toMatchObject({
      requestedUrl: 'https://example.test/first',
      url: 'https://other.example/second',
      title: 'other.example',
      contentType: 'text/plain',
      text: 'Useful evidence',
      truncated: false,
    });
  });

  it('blocks configured hosts during redirects', async () => {
    await expect(fetchPublicWebPage(
      'https://example.test/redirect',
      { blockedRedirectHosts: ['glassdoor.com'] },
      dependencies(async (request) => request.url.hostname === 'example.test'
        ? response(302, { location: 'https://www.glassdoor.com/Interview/page' })
        : response(200, { 'content-type': 'text/html' }, ['unused'])),
    )).rejects.toMatchObject({ code: 'source_not_allowed' });
  });

  it.each([
    [403, 'http_403'],
    [404, 'http_404'],
  ] as const)('returns an explicit error for HTTP %s', async (status, code) => {
    await expect(fetchPublicWebPage('https://example.test/page', {}, dependencies(
      async () => response(status),
    ))).rejects.toMatchObject({ code });
  });

  it('reads rendered content with the browser and never requests ordinary HTML through Node', async () => {
    const request = vi.fn();
    const readBrowserPage = vi.fn<BrowserPageReader>(async (url) => ({
      kind: 'page', url: `${url.origin}/final`, contentType: 'text/html', redirects: 1,
      title: 'Rendered job', text: 'Rendered role details', truncated: false,
    }));
    await expect(fetchPublicWebPage('https://example.test/root', { maxLength: 8 }, {
      request, readBrowserPage,
    })).resolves.toMatchObject({
      url: 'https://example.test/final', retrievalMethod: 'browser', text: 'Rendered', truncated: true,
    });

    expect(readBrowserPage).toHaveBeenCalledOnce();
    expect(request).not.toHaveBeenCalled();
    await expect(fetchPublicWebPage('https://example.test/root', {}, { request }))
      .rejects.toMatchObject({ code: 'browser_unavailable' });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ['application/json; charset=utf-8', '{"jobs":["Principal Technical Product Manager"]}'],
    ['application/problem+json', '{"title":"Jobs feed"}'],
    ['application/xml', '<jobs>Product manager</jobs>'],
    ['application/atom+xml', '<feed>Product manager</feed>'],
    ['text/plain', 'Product manager'],
  ])('reads bounded %s with public provenance', async (contentType, body) => {
    const url = 'https://www.amazon.jobs/en/search.json?base_query=product+manager';
    const request = vi.fn(async () => response(200, {
      'content-type': contentType, 'content-encoding': 'gzip',
    }, [gzipSync(body)]));
    await expect(fetchPublicWebPage(url, { maxLength: 10 }, dependencies(request))).resolves.toMatchObject({
      requestedUrl: url, url, contentType: contentType.split(';')[0], retrievalMethod: 'direct',
      text: body.slice(0, 10), truncated: true,
    });
    await expect(fetchPublicWebPage(url, {}, dependencies(request, undefined, { maxBodyBytes: 8 })))
      .rejects.toMatchObject({ code: 'body_too_large' });
  });

  it('returns a distinct timeout code when a request does not complete', async () => {
    await expect(fetchPublicWebPage(
      'https://example.test/slow',
      {},
      dependencies(
        ({ signal }) => new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
        undefined,
        { timeoutMs: 10 },
      ),
    )).rejects.toMatchObject({ code: 'timeout' });
  });

  it('rejects DNS failures and any hostname with a private DNS answer', async () => {
    await expect(fetchPublicWebPage('https://missing.example/page', {}, dependencies(
      async () => response(200),
      async () => { throw Object.assign(new Error('lookup failed'), { code: 'ENOTFOUND' }); },
    ))).rejects.toMatchObject({ code: 'dns_failed' });
    await expect(fetchPublicWebPage('https://rebound.example/page', {}, dependencies(
      async () => response(200),
      async () => [
        { address: '1.1.1.1', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
    ))).rejects.toMatchObject({ code: 'private_network_blocked' });
    await expect(fetchPublicWebPage('https://127.0.0.1/', {}, dependencies(
      vi.fn(async () => response(200)),
    ))).rejects.toMatchObject({ code: 'private_network_blocked' });
  });

  it('rejects unsafe schemes, embedded credentials, and credential-like URL parameters', async () => {
    for (const url of [
      'http://example.test/page',
      'file:///etc/passwd',
      'https://user:pass@example.test/page',
      'https://example.test/page?access_token=secret',
      'https://example.test/page?X-Amz-Signature=secret',
    ]) {
      await expect(fetchPublicWebPage(url, {}, dependencies(
        vi.fn(async () => response(200)),
      ))).rejects.toMatchObject({ code: 'unsafe_url' });
    }
  });

  it('classifies non-public IPv4 and IPv6 destinations', () => {
    expect(isPublicIpAddress('127.0.0.1')).toBe(false);
    expect(isPublicIpAddress('169.254.169.254')).toBe(false);
    expect(isPublicIpAddress('::1')).toBe(false);
    expect(isPublicIpAddress('fc00::1')).toBe(false);
    expect(isPublicIpAddress('fe80::1')).toBe(false);
    expect(isPublicIpAddress('::ffff:127.0.0.1')).toBe(false);
    expect(isPublicIpAddress('2001:4860:4860::8888')).toBe(true);
  });

  it('revalidates redirect destinations and blocks a redirect to a private address', async () => {
    const request = vi.fn(async () => response(302, { location: 'https://private.example/metadata' }));
    await expect(fetchPublicWebPage('https://example.test/page', {}, dependencies(
      request,
      async (hostname) => [{
        address: hostname === 'example.test' ? '1.1.1.1' : '10.0.0.4',
        family: 4,
      }],
    ))).rejects.toMatchObject({ code: 'private_network_blocked' });
    expect(request).toHaveBeenCalledOnce();

    await expect(fetchPublicWebPage('https://example.test/page', {}, dependencies(
      async () => response(302, { location: 'http://example.test/cleartext' }),
    ))).rejects.toMatchObject({ code: 'unsafe_url' });
  });

  it('treats a post-redirect error page as an unavailable source', async () => {
    await expect(fetchPublicWebPage('https://example.test/missing-job', {}, dependencies(
      async (request) => request.url.searchParams.get('error')
        ? response(200, { 'content-type': 'text/html' }, ['<title>Job board</title>'])
        : response(302, { location: '/?error=true' }),
    ))).rejects.toMatchObject({ code: 'http_404' });
  });

  it('rejects a response that exceeds the byte limit and truncates output to max_length', async () => {
    await expect(fetchPublicWebPage('https://example.test/large', {}, dependencies(
      async () => response(200, { 'content-type': 'text/plain' }, ['12345']),
      undefined,
      { maxBodyBytes: 4 },
    ))).rejects.toMatchObject({ code: 'body_too_large' });

    await expect(fetchPublicWebPage(
      'https://example.test/text',
      { maxLength: 4 },
      dependencies(async () => response(200, { 'content-type': 'text/plain' }, ['123456'])),
    )).resolves.toMatchObject({ text: '1234', truncated: true });
  });

  it('reads a public PDF with its own byte bound and sends no cookies after a redirect', async () => {
    const pdf = buildMinimalPdf(['Teacher interview answers', 'Classroom management examples']);
    const seen: PublicFetchRequest[] = [];
    const request = async (next: PublicFetchRequest) => {
      seen.push(next);
      if (next.url.pathname === '/start') {
        return response(302, { location: '/files/guide.pdf', 'set-cookie': ['session=abc; Path=/'] });
      }
      return response(200, { 'content-type': 'application/pdf', 'set-cookie': 'track=1' }, [
        pdf.subarray(0, 100),
        pdf.subarray(100),
      ]);
    };

    const result = await fetchPublicWebPage(
      'https://school.example/start',
      {},
      dependencies(request, undefined, { maxBodyBytes: 64 }),
    );
    expect(WEB_FETCH_ACCEPT).toContain('application/pdf');
    expect(seen.map(({ headers }) => headers.Accept)).toEqual([WEB_FETCH_ACCEPT, WEB_FETCH_ACCEPT]);
    expect(seen[0]?.headers['Accept-Encoding']).toBe('gzip, deflate, br');
    expect(Object.keys(seen[1]!.headers).some((key) => /authorization|cookie/i.test(key))).toBe(false);
    expect(result).toEqual({
      requestedUrl: 'https://school.example/start',
      url: 'https://school.example/files/guide.pdf',
      title: 'school.example',
      contentType: 'application/pdf',
      text: 'Teacher interview answers\n\nClassroom management examples',
      truncated: false,
      retrievalMethod: 'direct',
    });

    await expect(fetchPublicWebPage(
      'https://school.example/start',
      { maxLength: 10 },
      dependencies(request),
    )).resolves.toMatchObject({ text: 'Teacher in', truncated: true });
    await expect(fetchPublicWebPage(
      'https://school.example/start',
      {},
      dependencies(request, undefined, { maxPdfBodyBytes: pdf.byteLength - 1 }),
    )).rejects.toMatchObject({ code: 'body_too_large' });
  });

  it.each([
    ['image/png', undefined, 'unsupported_content_type'],
    ['application/octet-stream', undefined, 'unsupported_content_type'],
    ['text/html', 'gzip', 'unsupported_content_type'],
    ['application/pdf', 'zip', 'unsupported_content_encoding'],
    ['application/pdf', 'identity, br', 'invalid_content_encoding'],
  ] as const)('rejects %s with encoding %s as %s without parsing it', async (contentType, encoding, code) => {
    const openPdfTask = vi.fn<PdfTaskOpener>();
    await expect(fetchPublicWebPage('https://example.test/file', {}, dependencies(
      async () => response(200, {
        'content-type': contentType,
        ...(encoding ? { 'content-encoding': encoding } : {}),
      }, [buildMinimalPdf(['Hidden'])]),
      undefined,
      { openPdfTask },
    ))).rejects.toMatchObject({ code });
    expect(openPdfTask).not.toHaveBeenCalled();
  });

  it.each([
    ['gzip', gzipSync],
    ['deflate', deflateSync],
    ['br', brotliCompressSync],
    ['gzip, br', (bytes: Buffer) => brotliCompressSync(gzipSync(bytes))],
  ] as const)('decodes %s in the direct PDF handoff', async (encoding, compress) => {
    const request = vi.fn(async (_input: PublicFetchRequest) => response(200, {
      'content-type': 'application/pdf', 'content-encoding': encoding,
    }, [compress(Buffer.from(buildMinimalPdf(['Public PDF text'])))]));
    await expect(fetchPublicWebPage('https://school.example/start', {}, dependencies(
      request, undefined, {
        readBrowserPage: async () => ({
          kind: 'file', url: 'https://school.example/download', contentType: 'application/pdf', redirects: 1,
        }),
      },
    ))).resolves.toMatchObject({ retrievalMethod: 'direct', text: 'Public PDF text' });
    expect(request.mock.calls).toHaveLength(1);
    expect(request.mock.calls[0][0].url.pathname).toBe('/download');
  });

  it('bounds both compressed and decompressed file bytes', async () => {
    const bytes = gzipSync(Buffer.from('a'.repeat(1_000)));
    const request = async () => response(200, {
      'content-type': 'text/plain', 'content-encoding': 'gzip',
    }, [bytes]);
    for (const maxBodyBytes of [bytes.length - 1, bytes.length]) {
      await expect(fetchPublicWebPage('https://example.test/file', {}, dependencies(
        request, undefined, { maxBodyBytes },
      ))).rejects.toMatchObject({ code: 'body_too_large' });
    }
  });

  it('does not retry a browser 403 through Node', async () => {
    const request = vi.fn();
    await expect(fetchPublicWebPage('https://example.test/denied', {}, {
      request,
      readBrowserPage: async () => { throw new PublicFetchError('http_403'); },
    })).rejects.toMatchObject({ code: 'http_403' });
    expect(request).not.toHaveBeenCalled();
  });

  it('reports a PDF response without a PDF header as unreadable', async () => {
    const openPdfTask = vi.fn<PdfTaskOpener>();
    await expect(fetchPublicWebPage('https://example.test/fake.pdf', {}, dependencies(
      async () => response(200, { 'content-type': 'application/pdf' }, ['<html>Not a PDF</html>']),
      undefined,
      { openPdfTask },
    ))).rejects.toMatchObject({ code: 'pdf_unreadable' });
    expect(openPdfTask).not.toHaveBeenCalled();
  });

  it('stops a slow PDF parse with a timeout and destroys the parser task', async () => {
    let destroyCalls = 0;
    let rejectLoad: ((reason: unknown) => void) | undefined;
    const openPdfTask: PdfTaskOpener = async () => ({
      promise: new Promise((_resolve, reject) => {
        rejectLoad = reject;
      }),
      destroy: async () => {
        destroyCalls += 1;
        rejectLoad?.(new Error('destroyed'));
      },
    } as unknown as PdfLoadingTaskLike);

    await expect(fetchPublicWebPage('https://example.test/slow.pdf', {}, dependencies(
      async () => response(200, { 'content-type': 'application/pdf' }, [buildMinimalPdf(['Slow'])]),
      undefined,
      { pdfTimeoutMs: 20, openPdfTask },
    ))).rejects.toMatchObject({ code: 'timeout' });
    expect(destroyCalls).toBe(1);
  });

  it('preserves successful sources when another allowed source returns 403', async () => {
    const successfulUrl = 'https://example.test/good';
    const deniedUrl = 'https://example.test/denied';
    const sources: string[] = [];
    const fetchPage = vi.fn(async (url: string) => {
      if (url === deniedUrl) throw new PublicFetchError('http_403');
      return {
        requestedUrl: url,
        url,
        title: 'Good source',
        contentType: 'text/plain',
        text: 'Evidence remains usable.',
        truncated: false,
        retrievalMethod: 'browser' as const,
      };
    });
    const tool = createPublicWebFetchTool({
      allowedUrls: new Set([successfulUrl, deniedUrl]),
      fetchPage,
      onSuccess: (page) => {
        sources.push(page.url);
        return `source-${sources.length}`;
      },
    });
    const invoke = (url: string) => tool.handler!({ url }, {
      signal: new AbortController().signal,
    } as never);

    const success = await invoke(successfulUrl);
    const denied = await invoke(deniedUrl);
    expect(success).toMatchObject({ resultType: 'success' });
    expect(JSON.parse((success as { textResultForLlm: string }).textResultForLlm)).toMatchObject({
      sourceId: 'source-1',
      title: 'Good source',
      url: successfulUrl,
    });
    expect(denied).toMatchObject({ resultType: 'failure', error: 'http_403' });
    expect(JSON.parse((denied as { textResultForLlm: string }).textResultForLlm)).toMatchObject({
      errorCode: 'http_403',
      message: expect.stringContaining('do not retry or bypass'),
    });
    expect(sources).toEqual([successfulUrl]);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('does not fetch an arbitrary URL that was not selected as a source', async () => {
    const fetchPage = vi.fn();
    const tool = createPublicWebFetchTool({
      allowedUrls: new Set(['https://example.test/selected']),
      fetchPage,
    });
    const result = await tool.handler!({ url: 'https://example.test/other' }, {
      signal: new AbortController().signal,
    } as never);
    expect(result).toMatchObject({ resultType: 'failure', error: 'source_not_allowed' });
    expect(fetchPage).not.toHaveBeenCalled();
  });
});
