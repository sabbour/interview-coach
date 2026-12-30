import { describe, expect, it, vi } from 'vitest';
import { parseSearchResults, searchDuckDuckGo } from './local-web-search';

describe('DuckDuckGo HTML search', () => {
  it('reads HTML and Lite links without authorizing redirectors, credentials, or insecure destinations', () => {
    const results = parseSearchResults(`
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fjobs%3Fid%3D2&amp;rut=xyz">
        Jobs &amp; <b>teams</b></a>
      <a class="result__snippet">See <strong>open roles</strong>.</a>
      <a class="result-link" href="https://jobs.example.org/hiring">Hiring</a>
      <table><tr><td class="result-snippet">Process &amp; timing.</td></tr></table>
      <a class="result-link" href="http://unsafe.example/">Insecure</a>
      <a class="result__a" href="https://duckduckgo.com/l/?uddg=javascript%3Aalert(1)">Unsafe</a>
      <a class="result__a" href="https://example.org/private?access_token=fixture">Credentials</a>
      <a href="https://example.net/">Not a result</a>`);
    expect(results).toEqual([
      { title: 'Jobs & teams', url: 'https://example.com/jobs?id=2', snippet: 'See open roles.' },
      { title: 'Hiring', url: 'https://jobs.example.org/hiring', snippet: 'Process & timing.' },
    ]);
    expect(parseSearchResults('<div class="no-results__message">No matches</div>')).toEqual([]);
  });

  it.each([
    [429, 'Slow down', 'search_rate_limited'],
    [403, 'Forbidden', 'search_blocked'],
    [202, 'Challenge', 'search_blocked'],
    [200, '<form id="challenge-form"></form>', 'search_blocked'],
    [200, '<div class="new-layout">Changed</div>', 'search_format_changed'],
    [200, 'x'.repeat(512 * 1024 + 1), 'search_format_changed'],
  ] as const)('stops on HTTP %i (case %#)', async (status, html, code) => {
    const fetcher = vi.fn(async () => new Response(html, { status, headers: { 'content-type': 'text/html' } }));
    await expect(searchDuckDuckGo('public careers', fetcher, AbortSignal.timeout(1_000)))
      .rejects.toMatchObject({ code });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
