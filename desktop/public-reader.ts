import { lookup as dnsLookup } from 'node:dns/promises';
import https from 'node:https';
import ipaddr from 'ipaddr.js';
import { getDomain } from 'tldts';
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

export function normalizeDomain(value: string) {
  const domain = value.trim().toLowerCase().replace(/\.$/, '');
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)
    || /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(domain)) {
    return null;
  }
  return domain;
}

export function registrableDomain(hostname: string) {
  const normalized = normalizeDomain(hostname);
  if (!normalized) return null;
  return getDomain(normalized, { allowPrivateDomains: true }) ?? null;
}

export function containedRedirect(host: string, originalHost: string) {
  const next = normalizeDomain(host);
  const origin = normalizeDomain(originalHost);
  if (!next || !origin) return false;
  if (next === origin) return true;
  const nextTenant = registrableDomain(next);
  const originTenant = registrableDomain(origin);
  return Boolean(nextTenant && originTenant && nextTenant === originTenant);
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

function stripHtmlFragment(value: string, maxCharacters: number) {
  const decoded = decodeEntities(value);
  const plain = decodeEntities(
    decoded
      .replace(/<(script|style|noscript|template|iframe|object|svg)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/section|\/article|\/tr)\b[^>]*>/gi, '\n')
      .replace(/<[^>]*>/g, ' '),
  );
  return plain.replace(/[ \t\f\v]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, maxCharacters);
}

function readMetaValues(headHtml: string) {
  const meta: Record<string, string> = {};
  const tagPattern = /<meta\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  let count = 0;
  while ((match = tagPattern.exec(headHtml)) !== null && count < 80) {
    count += 1;
    const tag = match[0];
    const keyMatch = tag.match(/\b(?:name|property)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const contentMatch = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const key = (keyMatch?.[1] ?? keyMatch?.[2] ?? keyMatch?.[3] ?? '').trim().toLowerCase();
    const rawContent = contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? '';
    if (!key || !rawContent || meta[key]) continue;
    const clean = stripHtmlFragment(rawContent, 2_000);
    if (clean) meta[key] = clean;
  }
  return {
    title: meta['og:title'] ?? meta['twitter:title'] ?? '',
    description: meta.description ?? meta['og:description'] ?? meta['twitter:description'] ?? '',
  };
}

function textList(value: unknown, maxCharacters: number): string {
  if (typeof value === 'string') return stripHtmlFragment(value, maxCharacters);
  if (!Array.isArray(value)) return '';
  const items = value
    .slice(0, 30)
    .map((item) => typeof item === 'string' ? stripHtmlFragment(item, 500) : '')
    .filter(Boolean);
  return items.join('; ').slice(0, maxCharacters);
}

function isJobPostingType(value: unknown): boolean {
  if (typeof value === 'string') return /(?:^|\/)JobPosting$/i.test(value.trim());
  return Array.isArray(value) && value.some((entry) => typeof entry === 'string' && /(?:^|\/)JobPosting$/i.test(entry.trim()));
}

function extractJobPostings(html: string) {
  const scriptPattern = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  const ldJsonType = /\btype\s*=\s*(?:"\s*application\/ld\+json\s*"|'\s*application\/ld\+json\s*'|application\/ld\+json(?=[\s/>]|$))/i;
  const postings: { title: string; blocks: string[] }[] = [];
  let match: RegExpExecArray | null;
  let totalTags = 0;
  let scriptsRead = 0;
  let totalBytes = 0;

  while ((match = scriptPattern.exec(html)) !== null && totalTags < 80 && scriptsRead < 8 && postings.length < 2) {
    totalTags += 1;
    if (!ldJsonType.test(match[1] ?? '')) continue;
    scriptsRead += 1;
    const rawJson = match[2]?.trim() ?? '';
    if (!rawJson || rawJson.length > 131_072) continue;
    totalBytes += rawJson.length;
    if (totalBytes > 262_144) break;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      continue;
    }

    const queue: { node: unknown; depth: number }[] = [{ node: parsed, depth: 0 }];
    let visited = 0;
    while (queue.length > 0 && visited < 60 && postings.length < 2) {
      const current = queue.shift()!;
      visited += 1;
      const { node, depth } = current;
      if (!node || typeof node !== 'object' || depth > 5) continue;
      if (Array.isArray(node)) {
        for (const child of node.slice(0, 25)) queue.push({ node: child, depth: depth + 1 });
        continue;
      }
      const record = node as Record<string, unknown>;
      if (isJobPostingType(record['@type'])) {
        const title = textList(record.title, 300);
        const org = record.hiringOrganization && typeof record.hiringOrganization === 'object' && !Array.isArray(record.hiringOrganization)
          ? textList((record.hiringOrganization as Record<string, unknown>).name, 200)
          : '';
        const description = textList(record.description, 8_000);
        const responsibilities = textList(record.responsibilities, 3_000);
        const qualifications = textList(record.qualifications, 3_000);
        const skills = textList(record.skills, 2_000);
        const experience = textList(record.experienceRequirements, 2_000);
        const blocks = [
          title ? `Job title: ${title}` : '',
          org ? `Company: ${org}` : '',
          description,
          responsibilities ? `Responsibilities: ${responsibilities}` : '',
          qualifications ? `Qualifications: ${qualifications}` : '',
          skills ? `Skills: ${skills}` : '',
          experience ? `Experience: ${experience}` : '',
        ].filter(Boolean);
        if (blocks.length) postings.push({ title, blocks });
      }
      if (Array.isArray(record['@graph'])) {
        for (const child of record['@graph'].slice(0, 25)) queue.push({ node: child, depth: depth + 1 });
      }
    }
  }
  return postings;
}

export function extractHtmlText(html: string, maxCharacters: number) {
  const rawTitle = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? '';
  const headSlice = html.slice(0, 163_840);
  const headMatch = headSlice.match(/<head\b[^>]*>([\s\S]*?)<\/head\s*>/i)?.[1] ?? headSlice.slice(0, 32_768);
  const meta = readMetaValues(headMatch);
  const postings = extractJobPostings(html.slice(0, 524_288));

  const body = html
    .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, ' ')
    .replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, ' ')
    .replace(/<(script|style|noscript|template|iframe|object|svg)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/section|\/article|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ');
  const bodyText = decodeEntities(body).replace(/[ \t\f\v]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  const structuredBlocks: string[] = [];
  for (const posting of postings) {
    for (const block of posting.blocks) {
      if (!bodyText.includes(block) && !structuredBlocks.includes(block)) {
        structuredBlocks.push(block);
      }
    }
  }
  if (meta.description
    && !bodyText.includes(meta.description)
    && !structuredBlocks.some((block) => block.includes(meta.description))) {
    structuredBlocks.push(meta.description);
  }

  const combined = [...structuredBlocks, bodyText].filter(Boolean).join('\n\n').trim();
  const title = stripHtmlFragment(rawTitle, 300) || meta.title || postings[0]?.title || '';
  return {
    title,
    text: combined.slice(0, maxCharacters),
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
        if (input.signal?.aborted) throw new Error('Public page request was cancelled.');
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
        try {
          for (let redirects = 0; redirects <= 3; redirects += 1) {
            const timeoutSignal = AbortSignal.timeout(9000);
            const signal = input.signal
              ? AbortSignal.any([timeoutSignal, input.signal])
              : timeoutSignal;
            const addresses = await lookup(current.hostname, signal);
            if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
              throw new Error('Public page host is not publicly routable.');
            }
            response = await request(current, addresses[0], Math.min(384_000, remaining * 12 + 65_536), signal);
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
        } catch (error) {
          if (input.signal?.aborted) {
            throw new Error('Public page request was cancelled.');
          }
          if (error instanceof Error
            && (error.message === 'Public page host is not publicly routable.'
              || error.message === 'Public page redirect was rejected.')) {
            throw error;
          }
          continue;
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
          ? extractHtmlText(decoded, remaining)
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
