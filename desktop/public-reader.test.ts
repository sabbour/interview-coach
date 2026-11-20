import { describe, expect, it, vi } from 'vitest';
import { createPublicReader } from './public-reader';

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
});
