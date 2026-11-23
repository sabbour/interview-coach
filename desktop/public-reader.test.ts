import { describe, expect, it, vi } from 'vitest';
import { containedRedirect, createPublicReader, extractHtmlText } from './public-reader';

const publicAddress = [{ address: '93.184.216.34', family: 4 as const }];
const html = (body: string) => ({
  status: 200,
  headers: { 'content-type': 'text/html; charset=utf-8' },
  body: new TextEncoder().encode(body),
});

describe('bounded public reader', () => {
  it('follows approved HTTPS redirects and extracts inert text', async () => {
    const request = vi.fn(async (url: URL) => url.pathname === '/start'
      ? { status: 302, headers: { location: 'https://careers.example.com/role' }, body: new Uint8Array() }
      : html('<html><title>Role</title><script>secret()</script><p>Build reliable systems.</p></html>'));
    const reader = createPublicReader({
      lookup: async () => publicAddress,
      request,
    });

    const pages = await reader.read({
      links: [{ url: 'https://careers.example.com/start' }],
      maxPages: 2,
      maxTotalCharacters: 1000,
    });

    expect(request).toHaveBeenCalledTimes(2);
    expect(pages).toEqual([{
      requestedUrl: 'https://careers.example.com/start',
      url: 'https://careers.example.com/role',
      title: 'Role',
      locator: 'https://careers.example.com/role',
      text: 'Build reliable systems.',
    }]);
  });

  it('blocks private DNS results before making a request', async () => {
    const request = vi.fn();
    const reader = createPublicReader({
      lookup: async () => [{ address: '127.0.0.1', family: 4 as const }],
      request,
    });

    await expect(reader.read({
      links: [{ url: 'https://example.com/role' }],
      maxPages: 1,
      maxTotalCharacters: 1000,
    })).rejects.toThrow(/publicly routable/);
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects redirects outside the approved host boundary', async () => {
    const request = vi.fn(async () => ({
      status: 302,
      headers: { location: 'https://attacker.example.net/page' },
      body: new Uint8Array(),
    }));
    const reader = createPublicReader({ lookup: async () => publicAddress, request });

    await expect(reader.read({
      links: [{ url: 'https://careers.example.com/start' }],
      maxPages: 1,
      maxTotalCharacters: 1000,
    })).rejects.toThrow(/redirect was rejected/);
  });

  it('allows same-registrable-domain redirects across subdomains and blocks cross-tenant public suffixes', async () => {
    expect(containedRedirect('jobs.microsoft.com', 'careers.microsoft.com')).toBe(true);
    expect(containedRedirect('jobs.contoso.co.uk', 'www.contoso.co.uk')).toBe(true);
    expect(containedRedirect('other.co.uk', 'www.contoso.co.uk')).toBe(false);
    expect(containedRedirect('attacker.github.io', 'company.github.io')).toBe(false);

    const request = vi.fn(async (url: URL) => url.hostname === 'www.contoso.com'
      ? { status: 302, headers: { location: 'https://jobs.contoso.com/roles/42' }, body: new Uint8Array() }
      : html('<html><title>Principal Engineer</title><p>Design distributed systems.</p></html>'));
    const reader = createPublicReader({ lookup: async () => publicAddress, request });

    const pages = await reader.read({
      links: [{ url: 'https://www.contoso.com/jobs/42' }],
      maxPages: 1,
      maxTotalCharacters: 1000,
    });
    expect(pages).toHaveLength(1);
    expect(pages[0]?.url).toBe('https://jobs.contoso.com/roles/42');
  });

  it('extracts meta descriptions and JobPosting JSON-LD from client-rendered shells without duplicating body text', () => {
    const bundleScripts = Array.from({ length: 12 }, (_, i) => `<script src="/chunk-${i}.js"></script>`).join('');
    const shell = `<!doctype html><html><head>${bundleScripts}
      <meta property="og:title" content="Senior Infrastructure Engineer" />
      <meta name="description" content="Operate multi-region Kubernetes clusters." />
      <script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@graph': [{
          '@type': 'JobPosting',
          title: 'Senior Infrastructure Engineer',
          hiringOrganization: { '@type': 'Organization', name: 'Contoso Cloud' },
          description: '<p>Lead cluster reliability and upgrades.</p>',
          qualifications: ['5+ years Go or Rust', 'Production Kubernetes'],
        }],
      })}</script>
    </head><body><div id="app"></div></body></html>`;
    const extracted = extractHtmlText(shell, 4000);
    expect(extracted.title).toBe('Senior Infrastructure Engineer');
    expect(extracted.text).toContain('Job title: Senior Infrastructure Engineer');
    expect(extracted.text).toContain('Company: Contoso Cloud');
    expect(extracted.text).toContain('Lead cluster reliability and upgrades.');
    expect(extracted.text).toContain('Qualifications: 5+ years Go or Rust; Production Kubernetes');
    expect(extracted.text).toContain('Operate multi-region Kubernetes clusters.');
  });

  it('isolates non-security link failures so later valid links in the same batch still resolve', async () => {
    const request = vi.fn(async (url: URL) => {
      if (url.pathname === '/broken') throw new Error('socket hang up');
      if (url.pathname === '/missing') return { status: 404, headers: { 'content-type': 'text/html' }, body: new Uint8Array() };
      return html('<html><title>Staff SRE</title><p>Own incident response.</p></html>');
    });
    const reader = createPublicReader({ lookup: async () => publicAddress, request });

    const pages = await reader.read({
      links: [
        { url: 'https://careers.example.com/broken' },
        { url: 'https://careers.example.com/missing' },
        { url: 'https://careers.example.com/sre' },
      ],
      maxPages: 3,
      maxTotalCharacters: 2000,
    });
    expect(pages.map((page) => page.url)).toEqual(['https://careers.example.com/sre']);
  });
});
