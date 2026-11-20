import { lookup as dnsLookup } from 'node:dns/promises';
import https from 'node:https';
import ipaddr from 'ipaddr.js';
import type { PublicPage, PublicReaderAdapter } from '@agent-core';

type Address = { address: string; family: 4 | 6 };
type ReaderResponse = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Uint8Array;
};
type Lookup = (hostname: string, signal: AbortSignal) => Promise<Address[]>;
type Request = (
  url: URL,
  address: Address,
  maxBytes: number,
  signal: AbortSignal,
) => Promise<ReaderResponse>;

function isPublicAddress(address: string) {
  try {
    let parsed = ipaddr.parse(address);
    if (parsed.kind() === 'ipv6') {
      const ipv6 = parsed as ipaddr.IPv6;
      if (ipv6.isIPv4MappedAddress()) parsed = ipv6.toIPv4Address();
    }
    return parsed.range() === 'unicast';
  } catch {
    return false;
  }
}

function normalizeDomain(value: string) {
  const domain = value.trim().toLowerCase().replace(/\.$/, '');
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)
    || /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(domain)) {
    return null;
  }
  return domain;
}

function containedRedirect(host: string, originalHost: string) {
  const next = host.toLowerCase().replace(/\.$/, '');
  const origin = originalHost.toLowerCase().replace(/\.$/, '');
  return next === origin;
}

async function lookupPublic(hostname: string, signal: AbortSignal): Promise<Address[]> {
  if (signal.aborted) throw new Error('Public page request was cancelled.');
  const answers = await dnsLookup(hostname, { all: true, verbatim: true });
  if (!answers.length || answers.some(({ address }) => !isPublicAddress(address))) {
    throw new Error('Public page host is not publicly routable.');
  }
  return answers.map(({ address, family }) => ({ address, family: family as 4 | 6 }));
}

function requestPinned(
  url: URL,
  address: Address,
  maxBytes: number,
  signal: AbortSignal,
): Promise<ReaderResponse> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const request = https.request(url, {
      method: 'GET',
      signal,
      headers: {
        Accept: 'text/html, text/plain;q=0.9',
        'Accept-Encoding': 'identity',
        'User-Agent': 'InterviewCoach/0.1',
      },
      lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
    }, (response) => {
      const length = Number(response.headers['content-length']);
      if (Number.isFinite(length) && length > maxBytes) {
        response.destroy(new Error('Public page is too large.'));
        reject(new Error('Public page is too large.'));
        return;
      }
      response.on('data', (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.byteLength;
        if (size > maxBytes) {
          response.destroy(new Error('Public page is too large.'));
          reject(new Error('Public page is too large.'));
          return;
        }
        chunks.push(buffer);
      });
      response.on('error', reject);
      response.on('end', () => resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks, size),
      }));
    });
    request.setTimeout(8000, () => request.destroy(new Error('Public page request timed out.')));
    request.on('error', reject);
    request.end();
  });
}

function decodeEntities(value: string) {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, code: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    if (code[0] !== '#') return named[code.toLowerCase()] ?? entity;
    const number = code[1]?.toLowerCase() === 'x'
      ? Number.parseInt(code.slice(2), 16)
      : Number.parseInt(code.slice(1), 10);
    return Number.isInteger(number) && number > 0 && number <= 0x10ffff
      ? String.fromCodePoint(number)
      : ' ';
  });
}

function extractText(html: string, maxCharacters: number) {
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? '';
  const body = html
    .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, ' ')
    .replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, ' ')
    .replace(/<(script|style|noscript|template|iframe|object|svg)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/section|\/article|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ');
  const text = decodeEntities(body).replace(/[ \t\f\v]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  return {
    title: decodeEntities(title.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim(),
    text: text.slice(0, maxCharacters),
  };
}

function mediaType(headers: ReaderResponse['headers']) {
  const value = headers['content-type'];
  return (Array.isArray(value) ? value[0] : value)?.split(';', 1)[0].trim().toLowerCase() ?? '';
}

export function createPublicReader(options: { lookup?: Lookup; request?: Request } = {}): PublicReaderAdapter {
  const lookup = options.lookup ?? lookupPublic;
  const request = options.request ?? requestPinned;
  return {
    async read(input): Promise<readonly PublicPage[]> {
      if (!Number.isInteger(input.maxPages) || input.maxPages < 0 || input.maxPages > 6
        || !Number.isInteger(input.maxTotalCharacters)
        || input.maxTotalCharacters < 0
        || input.maxTotalCharacters > 24_000
        || input.links.length > 10) {
        throw new Error('Public reader request is invalid.');
      }
      const pages: PublicPage[] = [];
      const seen = new Set<string>();
      let remaining = input.maxTotalCharacters;

      for (const { url: rawUrl } of input.links) {
        if (pages.length >= input.maxPages || remaining <= 0) break;
        let current: URL;
        try {
          current = new URL(rawUrl);
        } catch {
          continue;
        }
        if (current.protocol !== 'https:' || current.username || current.password
          || (current.port && current.port !== '443')
          || !normalizeDomain(current.hostname)) {
          continue;
        }
        current.hash = '';
        if (seen.has(current.href)) continue;
        seen.add(current.href);
        const originalHost = current.hostname;
        let response: ReaderResponse | null = null;

        for (let redirects = 0; redirects <= 3; redirects += 1) {
          const signal = AbortSignal.timeout(9000);
          const addresses = await lookup(current.hostname, signal);
          if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
            throw new Error('Public page host is not publicly routable.');
          }
          response = await request(current, addresses[0], Math.min(256_000, remaining * 8 + 16_384), signal);
          const location = response.headers.location;
          if (response.status < 300 || response.status >= 400) break;
          if (redirects === 3 || typeof location !== 'string') {
            throw new Error('Public page redirect was rejected.');
          }
          const next = new URL(location, current);
          if (next.protocol !== 'https:' || next.username || next.password
            || (next.port && next.port !== '443')
            || !containedRedirect(next.hostname, originalHost)) {
            throw new Error('Public page redirect was rejected.');
          }
          next.hash = '';
          current = next;
        }

        if (!response || response.status !== 200) continue;
        const type = mediaType(response.headers);
        const encoding = response.headers['content-encoding'];
        if (!['text/html', 'text/plain'].includes(type)
          || (typeof encoding === 'string' && !['', 'identity'].includes(encoding.toLowerCase()))) {
          continue;
        }
        const decoded = new TextDecoder('utf-8', { fatal: false }).decode(response.body);
        const content = type === 'text/html'
          ? extractText(decoded, remaining)
          : { title: '', text: decoded.replace(/\s+/g, ' ').trim().slice(0, remaining) };
        if (!content.text) continue;
        pages.push({
          requestedUrl: rawUrl,
          url: current.href,
          title: content.title || current.hostname,
          locator: current.href,
          text: content.text,
        });
        remaining -= content.text.length;
      }
      return pages;
    },
  };
}
