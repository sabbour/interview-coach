import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { publicWebUrlKey } from './web-fetch';

const searchUrl = 'https://html.duckduckgo.com/html/';

export class LocalSearchError extends Error {
  constructor(readonly code: 'search_blocked' | 'search_rate_limited' | 'search_format_changed' | 'search_unavailable') {
    super(code);
  }
}

function resultUrl(href: string) {
  let url: URL;
  try {
    url = new URL(href, searchUrl);
  } catch {
    return null;
  }
  const wrapper = url.hostname === 'duckduckgo.com' || url.hostname.endsWith('.duckduckgo.com');
  if (!wrapper) return publicWebUrlKey(href);
  if (url.pathname !== '/l/' || url.protocol !== 'https:') return null;
  return publicWebUrlKey(url.searchParams.get('uddg') ?? '');
}

export function parseSearchResults(html: string) {
  const results: { url: string; title: string; snippet?: string }[] = [];
  const pending: DefaultTreeAdapterMap['node'][] = [parse(html)];
  let recognized = false;
  while (pending.length) {
    const node = pending.pop()!;
    if ('attrs' in node) {
      const attr = (name: string) => node.attrs.find((item) => item.name === name)?.value ?? '';
      const classes = attr('class').split(/\s+/);
      if (attr('id') === 'challenge-form' || classes.includes('anomaly-modal') || attr('action').includes('anomaly.js')) {
        throw new LocalSearchError('search_blocked');
      }
      if (classes.includes('no-results') || classes.includes('no-results__message')) recognized = true;
      if (node.tagName === 'a' && (classes.includes('result__a') || classes.includes('result-link'))) {
        const url = resultUrl(attr('href'));
        if (!url) continue;
        recognized = true;
        results.push({ url, title: textContent(node).slice(0, 300) });
      } else if (classes.includes('result__snippet') || classes.includes('result-snippet')) {
        const result = results.at(-1);
        if (result && !result.snippet) result.snippet = textContent(node).slice(0, 2000);
      }
    }
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
    }
  }
  if (!recognized) throw new LocalSearchError('search_format_changed');
  return results;
}

function textContent(node: DefaultTreeAdapterMap['element']) {
  const pending: DefaultTreeAdapterMap['node'][] = [node];
  const parts: string[] = [];
  while (pending.length) {
    const child = pending.pop()!;
    if ('value' in child) parts.push(child.value);
    if ('childNodes' in child) {
      for (let i = child.childNodes.length - 1; i >= 0; i--) pending.push(child.childNodes[i]);
    }
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

export async function searchDuckDuckGo(
  query: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({ q: query, b: '', l: 'us-en' });
  const response = await fetcher(`${searchUrl}?${params}`, {
    method: 'GET',
    headers: { Accept: 'text/html', 'User-Agent': 'InterviewCoachResearch/1.0' },
    signal,
    redirect: 'error',
    credentials: 'omit',
  });
  if (response.status !== 200 || !response.headers.get('content-type')?.toLowerCase().startsWith('text/html')) {
    await response.body?.cancel();
    if (response.status === 429) throw new LocalSearchError('search_rate_limited');
    if ([202, 403].includes(response.status)) throw new LocalSearchError('search_blocked');
    throw new LocalSearchError('search_unavailable');
  }
  if (!response.body) throw new LocalSearchError('search_format_changed');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 512 * 1024) {
      await reader.cancel();
      throw new LocalSearchError('search_format_changed');
    }
    chunks.push(value);
  }
  return parseSearchResults(Buffer.concat(chunks).toString('utf8'));
}
