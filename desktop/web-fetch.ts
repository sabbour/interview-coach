import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { defineTool, type Tool, type ToolResultObject } from '@github/copilot-sdk';
import { extractPdfDocumentText, PdfExtractTimeoutError, type PdfTaskOpener } from './packet-extractor';

export const WEB_FETCH_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36 Edg/156.0.4314.58 InterviewCoachResearch/0.1.0';
export const WEB_FETCH_ACCEPT = 'text/html, application/xhtml+xml, text/plain, text/markdown;q=0.9, application/pdf;q=0.8';
export const WEB_FETCH_TIMEOUT_MS = 12_000;
export const WEB_FETCH_MAX_BODY_BYTES = 1_000_000;
export const WEB_FETCH_MAX_PDF_BYTES = 5_000_000;
export const WEB_FETCH_PDF_TIMEOUT_MS = 10_000;
export const WEB_FETCH_MAX_TEXT_LENGTH = 20_000;
const MAX_REDIRECTS = 4;
const PDF_CONTENT_TYPES = new Set(['application/pdf', 'application/x-pdf']);
export const SEARCH_BLOCKED_HOSTS = ['glassdoor.com'] as const;

export function isSearchBlockedHost(rawUrl: string) {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, '');
    return SEARCH_BLOCKED_HOSTS.some((domain) =>
      hostname === domain || hostname.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

function isCredentialQueryKey(key: string) {
  return /^(?:token|key|sig|signature|access[_-]?token|api[_-]?key|x-api-key|auth|authorization|password|passwd|secret|client[_-]?secret|session(?:id)?|credential|x-amz-(?:credential|signature|security-token)|x-goog-(?:credential|signature))$/i.test(key);
}

export type PublicFetchErrorCode =
  | 'unsafe_url'
  | 'private_network_blocked'
  | 'dns_failed'
  | 'http_403'
  | 'http_404'
  | `http_${number}`
  | 'timeout'
  | 'fetch_failed'
  | 'body_too_large'
  | 'unsupported_content_type'
  | 'unsupported_content_encoding'
  | 'pdf_unreadable'
  | 'redirect_limit'
  | 'redirect_invalid'
  | 'source_not_allowed'
  | 'invalid_arguments';

export class PublicFetchError extends Error {
  constructor(readonly code: PublicFetchErrorCode) {
    super(code);
    this.name = 'PublicFetchError';
  }
}

export type ResolvedAddress = { address: string; family: number };
export type PublicFetchResponse = {
  statusCode: number;
  headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  body: AsyncIterable<Uint8Array>;
  destroy?: () => void;
};
export type PublicFetchRequest = {
  url: URL;
  address: string;
  family: 4 | 6;
  headers: Readonly<Record<string, string>>;
  signal: AbortSignal;
};
export type PublicFetchDependencies = {
  resolveHost?: (hostname: string) => Promise<readonly ResolvedAddress[]>;
  request?: (request: PublicFetchRequest) => Promise<PublicFetchResponse>;
  timeoutMs?: number;
  maxBodyBytes?: number;
  maxPdfBodyBytes?: number;
  pdfTimeoutMs?: number;
  openPdfTask?: PdfTaskOpener;
};
export type PublicPageResult = {
  requestedUrl: string;
  url: string;
  title: string;
  contentType: string;
  text: string;
  truncated: boolean;
};

function inIpv4Subnet(address: string, network: string, prefix: number) {
  const toNumber = (value: string) => value.split('.')
    .reduce((total, part) => (total * 256) + Number(part), 0);
  const size = 2 ** (32 - prefix);
  return Math.floor(toNumber(address) / size) === Math.floor(toNumber(network) / size);
}

function ipv6ToBigInt(address: string): bigint | null {
  let value = address.toLowerCase().split('%', 1)[0] ?? '';
  if (value.includes('.')) {
    const lastColon = value.lastIndexOf(':');
    const ipv4 = value.slice(lastColon + 1);
    if (isIP(ipv4) !== 4) return null;
    const octets = ipv4.split('.').map(Number);
    value = `${value.slice(0, lastColon)}:${((octets[0]! * 256) + octets[1]!).toString(16)}:${((octets[2]! * 256) + octets[3]!).toString(16)}`;
  }
  const halves = value.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  if (groups.length !== 8 || groups.some((group) => !/^[\da-f]{1,4}$/.test(group))) return null;
  return groups.reduce((result, group) => (result << 16n) | BigInt(`0x${group}`), 0n);
}

function inIpv6Subnet(address: bigint, network: string, prefix: number) {
  const networkValue = ipv6ToBigInt(network);
  if (networkValue === null) return true;
  const shift = BigInt(128 - prefix);
  return (address >> shift) === (networkValue >> shift);
}

export function isPublicIpAddress(address: string) {
  const family = isIP(address);
  if (family === 4) {
    const blockedSubnets: readonly [string, number][] = [
      ['0.0.0.0', 8],
      ['10.0.0.0', 8],
      ['100.64.0.0', 10],
      ['127.0.0.0', 8],
      ['169.254.0.0', 16],
      ['172.16.0.0', 12],
      ['192.0.0.0', 24],
      ['192.0.2.0', 24],
      ['192.88.99.0', 24],
      ['192.168.0.0', 16],
      ['198.18.0.0', 15],
      ['198.51.100.0', 24],
      ['203.0.113.0', 24],
      ['224.0.0.0', 4],
      ['240.0.0.0', 4],
    ];
    return !blockedSubnets.some(([network, prefix]) => inIpv4Subnet(address, network, prefix));
  }
  if (family !== 6) return false;
  const value = ipv6ToBigInt(address);
  if (value === null || (value >> 125n) !== 1n) return false;
  const blockedSubnets: readonly [string, number][] = [
    ['2001::', 23],
    ['2001:db8::', 32],
    ['2002::', 16],
    ['3fff::', 20],
  ];
  return !blockedSubnets.some(([network, prefix]) => inIpv6Subnet(value, network, prefix));
}

export function normalizePublicWebUrl(rawUrl: string) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 2_048) {
    throw new PublicFetchError('unsafe_url');
  }
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new PublicFetchError('unsafe_url');
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password
    || (url.port && url.port !== '443') || url.hostname.includes('%')) {
    throw new PublicFetchError('unsafe_url');
  }
  for (const key of url.searchParams.keys()) {
    if (isCredentialQueryKey(key)) {
      throw new PublicFetchError('unsafe_url');
    }
  }
  url.hash = '';
  return url;
}

export function publicWebUrlKey(rawUrl: string) {
  try {
    const url = normalizePublicWebUrl(rawUrl);
    return url.href;
  } catch {
    return null;
  }
}

function hostnameForLookup(url: URL) {
  return url.hostname.startsWith('[') && url.hostname.endsWith(']')
    ? url.hostname.slice(1, -1)
    : url.hostname;
}

async function resolvePublicAddress(
  url: URL,
  resolver: NonNullable<PublicFetchDependencies['resolveHost']>,
  signal: AbortSignal,
): Promise<ResolvedAddress> {
  const hostname = hostnameForLookup(url);
  if (isIP(hostname)) {
    if (!isPublicIpAddress(hostname)) throw new PublicFetchError('private_network_blocked');
    return { address: hostname, family: isIP(hostname) };
  }

  let addresses: readonly ResolvedAddress[];
  try {
    addresses = await raceWithSignal(resolver(hostname), signal);
  } catch (error) {
    if (error instanceof PublicFetchError) throw error;
    if (signal.aborted) throw abortError(signal);
    throw new PublicFetchError('dns_failed');
  }
  if (!addresses.length || addresses.some(({ address }) => !isPublicIpAddress(address))) {
    throw new PublicFetchError(addresses.length ? 'private_network_blocked' : 'dns_failed');
  }
  const selected = addresses[0]!;
  const family = isIP(selected.address);
  if (family !== 4 && family !== 6) throw new PublicFetchError('dns_failed');
  return { address: selected.address, family };
}

function abortError(signal: AbortSignal) {
  return signal.reason instanceof PublicFetchError
    ? signal.reason
    : new PublicFetchError('fetch_failed');
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(abortError(signal));
    };
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

function defaultResolver(hostname: string) {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

function defaultRequest(request: PublicFetchRequest): Promise<PublicFetchResponse> {
  return new Promise((resolve, reject) => {
    const hostname = hostnameForLookup(request.url);
    const clientRequest = httpsRequest(request.url, {
      method: 'GET',
      headers: request.headers,
      servername: isIP(hostname) ? undefined : hostname,
      maxHeaderSize: 16_384,
      signal: request.signal,
      lookup: (_hostname, options, callback) => {
        if (options.all) {
          callback(null, [{ address: request.address, family: request.family }]);
        } else {
          callback(null, request.address, request.family);
        }
      },
    }, (response) => {
      resolve({
        statusCode: response.statusCode ?? 0,
        headers: response.headers,
        body: response,
        destroy: () => response.destroy(),
      });
    });
    clientRequest.once('error', reject);
    clientRequest.end();
  });
}

function headerValue(
  headers: PublicFetchResponse['headers'],
  key: string,
) {
  const value = headers[key];
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

function isDnsError(error: unknown) {
  return typeof error === 'object' && error !== null
    && ['ENOTFOUND', 'EAI_AGAIN', 'ENODATA', 'EAI_FAIL', 'EBADNAME']
      .includes(String((error as NodeJS.ErrnoException).code));
}

async function readBoundedBody(
  response: PublicFetchResponse,
  maxBodyBytes: number,
  signal: AbortSignal,
) {
  const contentLength = Number(headerValue(response.headers, 'content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBodyBytes) {
    response.destroy?.();
    throw new PublicFetchError('body_too_large');
  }
  const iterator = response.body[Symbol.asyncIterator]();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await raceWithSignal(iterator.next(), signal);
      if (next.done) break;
      const chunk = Buffer.from(next.value);
      total += chunk.byteLength;
      if (total > maxBodyBytes) throw new PublicFetchError('body_too_large');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } catch (error) {
    response.destroy?.();
    throw error;
  }
}

function decodeHtmlEntities(value: string) {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&#(\d+);/g, (entity, number: string) => {
      const codePoint = Number(number);
      return codePoint > 0 && codePoint <= 0x10ffff
        && !(codePoint >= 0xd800 && codePoint <= 0xdfff)
        ? String.fromCodePoint(codePoint)
        : entity;
    })
    .replace(/&#x([\da-f]+);/gi, (entity, number: string) => {
      const codePoint = Number.parseInt(number, 16);
      return codePoint > 0 && codePoint <= 0x10ffff
        && !(codePoint >= 0xd800 && codePoint <= 0xdfff)
        ? String.fromCodePoint(codePoint)
        : entity;
    });
}

function extractHtmlTitle(html: string) {
  const lowered = html.toLowerCase();
  const opening = lowered.indexOf('<title');
  if (opening < 0) return '';
  const afterOpening = html.indexOf('>', opening + 6);
  const closing = lowered.indexOf('</title', afterOpening + 1);
  if (afterOpening < 0 || closing < 0) return '';
  return htmlToText(html.slice(afterOpening + 1, closing)).slice(0, 300);
}

function htmlToText(html: string) {
  const output: string[] = [];
  const ignoredTags = new Set(['head', 'script', 'style', 'noscript', 'svg', 'template']);
  const lineBreakTags = new Set([
    'br', 'hr', 'p', 'div', 'section', 'article', 'header', 'footer',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'tr', 'blockquote',
  ]);
  let ignoredTag: string | null = null;
  let ignoredDepth = 0;
  let cursor = 0;
  while (cursor < html.length) {
    const opening = html.indexOf('<', cursor);
    if (opening < 0) {
      if (ignoredTag === null) output.push(html.slice(cursor));
      break;
    }
    if (ignoredTag === null) output.push(html.slice(cursor, opening));
    if (html.startsWith('<!--', opening)) {
      const end = html.indexOf('-->', opening + 4);
      if (end < 0) break;
      cursor = end + 3;
      continue;
    }
    const closing = html.indexOf('>', opening + 1);
    if (closing < 0) break;
    const tag = html.slice(opening + 1, closing).trim();
    const match = /^\/?\s*([a-z][\w:-]*)/i.exec(tag);
    const name = match?.[1]?.toLowerCase() ?? '';
    const isClosing = tag.startsWith('/');
    if (ignoredTag !== null) {
      if (name === ignoredTag) {
        if (isClosing) ignoredDepth -= 1;
        else ignoredDepth += 1;
        if (ignoredDepth === 0) ignoredTag = null;
      }
    } else if (ignoredTags.has(name) && !isClosing) {
      ignoredTag = name;
      ignoredDepth = 1;
    } else if (lineBreakTags.has(name)) {
      output.push('\n');
    } else {
      output.push(' ');
    }
    cursor = closing + 1;
  }
  return normalizeWebText(decodeHtmlEntities(output.join('')));
}

function normalizeWebText(value: string) {
  const output: string[] = [];
  let pendingSpace = false;
  let pendingNewlines = 0;
  for (const character of value) {
    if (character === '\r') continue;
    if (character === ' ' || character === '\t') {
      if (pendingNewlines === 0) pendingSpace = true;
      continue;
    }
    if (character === '\n') {
      pendingSpace = false;
      pendingNewlines = Math.min(2, pendingNewlines + 1);
      continue;
    }
    if (pendingNewlines > 0) {
      output.push('\n'.repeat(pendingNewlines));
      pendingNewlines = 0;
    } else if (pendingSpace && output.length > 0 && output.at(-1) !== '\n') {
      output.push(' ');
    }
    pendingSpace = false;
    output.push(character);
  }
  return output.join('').trim();
}

function displayUrl(rawUrl: string) {
  try {
    const url = new URL(rawUrl);
    url.username = '';
    url.password = '';
    for (const key of [...url.searchParams.keys()]) {
      if (isCredentialQueryKey(key)) {
        url.searchParams.delete(key);
      }
    }
    url.hash = '';
    return url.href;
  } catch {
    return '[link omitted]';
  }
}

export async function fetchPublicWebPage(
  rawUrl: string,
  options: {
    raw?: boolean;
    maxLength?: number;
    signal?: AbortSignal;
    blockedRedirectHosts?: readonly string[];
  } = {},
  dependencies: PublicFetchDependencies = {},
): Promise<PublicPageResult> {
  const controller = new AbortController();
  const timeoutMs = dependencies.timeoutMs ?? WEB_FETCH_TIMEOUT_MS;
  let timeout = setTimeout(
    () => controller.abort(new PublicFetchError('timeout')),
    timeoutMs,
  );
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  const maxBodyBytes = dependencies.maxBodyBytes ?? WEB_FETCH_MAX_BODY_BYTES;
  const maxLength = Math.max(1, Math.min(
    WEB_FETCH_MAX_TEXT_LENGTH,
    Number.isInteger(options.maxLength) ? options.maxLength! : 12_000,
  ));
  let requestedUrl = '';
  let response: PublicFetchResponse | undefined;
  try {
    let url = normalizePublicWebUrl(rawUrl);
    requestedUrl = url.href;
    const resolver = dependencies.resolveHost ?? defaultResolver;
    const requester = dependencies.request ?? defaultRequest;
    let redirects = 0;

    while (true) {
      const resolved = await resolvePublicAddress(url, resolver, signal);
      response = await raceWithSignal(requester({
        url,
        address: resolved.address,
        family: resolved.family as 4 | 6,
        headers: {
          'User-Agent': WEB_FETCH_USER_AGENT,
          Accept: WEB_FETCH_ACCEPT,
          'Accept-Encoding': 'identity',
        },
        signal,
      }), signal);

      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        if (redirects >= MAX_REDIRECTS) throw new PublicFetchError('redirect_limit');
        const location = headerValue(response.headers, 'location');
        response.destroy?.();
        if (!location) throw new PublicFetchError('redirect_invalid');
        try {
          url = normalizePublicWebUrl(new URL(location, url).href);
        } catch (error) {
          if (error instanceof PublicFetchError) throw error;
          throw new PublicFetchError('redirect_invalid');
        }
        const redirectedHostname = url.hostname.toLowerCase().replace(/\.$/, '');
        if (options.blockedRedirectHosts?.some((domain) =>
          redirectedHostname === domain || redirectedHostname.endsWith(`.${domain}`))) {
          throw new PublicFetchError('source_not_allowed');
        }
        redirects += 1;
        continue;
      }
      if (redirects > 0
        && ['true', '1'].includes((url.searchParams.get('error') ?? '').toLowerCase())) {
        response.destroy?.();
        throw new PublicFetchError('http_404');
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.destroy?.();
        throw new PublicFetchError(`http_${response.statusCode}`);
      }

      const contentType = headerValue(response.headers, 'content-type').split(';', 1)[0]!.trim().toLowerCase();
      const isPdf = PDF_CONTENT_TYPES.has(contentType);
      if (!isPdf && !(contentType.startsWith('text/') || contentType === 'application/xhtml+xml')) {
        response.destroy?.();
        throw new PublicFetchError('unsupported_content_type');
      }
      const encodingHeader = response.headers['content-encoding'];
      const contentEncodings = (typeof encodingHeader === 'string' ? encodingHeader : encodingHeader?.join(',') ?? '')
        .toLowerCase()
        .split(',')
        .map((value: string) => value.trim())
        .filter(Boolean);
      if (contentEncodings.some((value: string) => value !== 'identity')) {
        response.destroy?.();
        throw new PublicFetchError('unsupported_content_encoding');
      }
      if (isPdf) {
        const pdfBytes = await readBoundedBody(
          response,
          dependencies.maxPdfBodyBytes ?? WEB_FETCH_MAX_PDF_BYTES,
          signal,
        );
        const pdfTimeoutMs = dependencies.pdfTimeoutMs ?? WEB_FETCH_PDF_TIMEOUT_MS;
        clearTimeout(timeout);
        timeout = setTimeout(
          () => controller.abort(new PublicFetchError('timeout')),
          pdfTimeoutMs,
        );
        let pdf: Awaited<ReturnType<typeof extractPdfDocumentText>>;
        try {
          pdf = await extractPdfDocumentText(pdfBytes, {
            signal,
            timeoutMs: pdfTimeoutMs,
            maxChars: maxLength,
            openPdfTask: dependencies.openPdfTask,
          });
        } catch (error) {
          if (signal.aborted) throw abortError(signal);
          if (error instanceof PdfExtractTimeoutError) throw new PublicFetchError('timeout');
          throw new PublicFetchError('pdf_unreadable');
        }
        if (!pdf.text) throw new PublicFetchError('pdf_unreadable');
        return {
          requestedUrl: displayUrl(requestedUrl),
          url: displayUrl(url.href),
          title: url.hostname,
          contentType,
          text: pdf.text,
          truncated: pdf.truncated,
        };
      }
      const body = (await readBoundedBody(response, maxBodyBytes, signal)).toString('utf8');
      const title = extractHtmlTitle(body) || url.hostname;
      const text = contentType === 'text/html' || contentType === 'application/xhtml+xml'
        ? options.raw ? body : htmlToText(body)
        : normalizeWebText(body);
      return {
        requestedUrl: displayUrl(requestedUrl),
        url: displayUrl(url.href),
        title,
        contentType,
        text: text.slice(0, maxLength),
        truncated: text.length > maxLength,
      };
    }
  } catch (error) {
    response?.destroy?.();
    if (error instanceof PublicFetchError) throw error;
    if (signal.aborted) throw abortError(signal);
    if (isDnsError(error)) throw new PublicFetchError('dns_failed');
    throw new PublicFetchError('fetch_failed');
  } finally {
    clearTimeout(timeout);
  }
}

function errorText(code: PublicFetchErrorCode) {
  switch (code) {
    case 'http_403': return 'The site returned HTTP 403 and denied access. Respect the denial; do not retry or bypass it. Use other sources.';
    case 'http_404': return 'The site returned HTTP 404. Treat this page as unavailable and choose another source.';
    case 'timeout': return 'The page fetch timed out. Use another source; do not treat this as evidence.';
    case 'dns_failed': return 'The page hostname could not be resolved. Use another source.';
    case 'private_network_blocked': return 'The page resolved to a non-public network address and was blocked.';
    case 'unsafe_url': return 'Only public HTTPS URLs without embedded credentials or credential-like query parameters can be fetched.';
    case 'source_not_allowed': return 'Fetch only an exact URL from the user message or from a web_search `urls` list. Links inside a search summary are not fetchable unless they are in `urls`.';
    case 'body_too_large': return 'The page exceeded the response-size limit and was not read.';
    case 'unsupported_content_type': return 'This file type cannot be read. Only bounded HTML, text, or PDF pages can be read. Use another source.';
    case 'unsupported_content_encoding': return 'The site sent a compressed response. Only uncompressed responses can be read. Use another source.';
    case 'pdf_unreadable': return 'The PDF has no readable text, or it is damaged or protected. Use another source.';
    case 'redirect_limit': return 'The page exceeded the redirect limit.';
    case 'redirect_invalid': return 'The page returned an invalid redirect.';
    case 'invalid_arguments': return 'Provide a URL, an optional raw boolean, and an optional positive max_length.';
    default: return 'The page could not be fetched. Use another source.';
  }
}

export type PublicWebFetchToolContext = {
  allowedUrls: ReadonlySet<string>;
  getProvenance?: (url: string) => { searchQuery?: string; searchAttempt?: number } | undefined;
  onSuccess?: (result: PublicPageResult) => string | undefined;
  onFailure?: (url: string, code: PublicFetchErrorCode) => void;
  onRead?: (url: string, requestedUrl: string) => void;
  fetchPage?: typeof fetchPublicWebPage;
};

export function createPublicWebFetchTool(
  context: PublicWebFetchToolContext | (() => PublicWebFetchToolContext | undefined),
): Tool<{ url: string; raw?: boolean; max_length?: number }> {
  return defineTool('web_fetch', {
    description: 'Read one public HTML, text, or PDF page from a URL supplied by the user or returned by web_search. Returns bounded text and source provenance. Respect 403 responses; do not bypass them.',
    overridesBuiltInTool: true,
    skipPermission: true,
    defer: 'never',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string', description: 'Public HTTPS URL supplied by the user or returned by web_search.' },
        raw: { type: 'boolean', description: 'Return bounded raw text instead of extracting readable HTML text. PDFs always return extracted text.' },
        max_length: { type: 'integer', minimum: 1, maximum: WEB_FETCH_MAX_TEXT_LENGTH },
      },
      required: ['url'],
    },
    handler: async (args, invocation): Promise<ToolResultObject> => {
      const activeContext = typeof context === 'function' ? context() : context;
      if (!activeContext) {
        return {
          resultType: 'failure',
          textResultForLlm: JSON.stringify({ errorCode: 'fetch_failed', message: errorText('fetch_failed') }),
          error: 'fetch_failed',
        };
      }
      if (!args || typeof args !== 'object'
        || typeof args.url !== 'string'
        || (args.raw !== undefined && typeof args.raw !== 'boolean')
        || (args.max_length !== undefined
          && (!Number.isInteger(args.max_length) || args.max_length < 1))) {
        return {
          resultType: 'failure',
          textResultForLlm: JSON.stringify({ errorCode: 'invalid_arguments', message: errorText('invalid_arguments') }),
          error: 'invalid_arguments',
        };
      }
      let normalizedUrl: URL;
      try {
        normalizedUrl = normalizePublicWebUrl(args.url);
      } catch {
        activeContext.onFailure?.(displayUrl(args.url), 'unsafe_url');
        return {
          resultType: 'failure',
          textResultForLlm: JSON.stringify({
            errorCode: 'unsafe_url',
            url: displayUrl(args.url),
            message: errorText('unsafe_url'),
          }),
          error: 'unsafe_url',
        };
      }
      const url = normalizedUrl.href;
      const isAllowed = activeContext.allowedUrls.has(url)
        || [...activeContext.allowedUrls].some((candidate) => publicWebUrlKey(candidate) === url);
      if (!isAllowed) {
        activeContext.onFailure?.(displayUrl(url), 'source_not_allowed');
        return {
          resultType: 'failure',
          textResultForLlm: JSON.stringify({
            errorCode: 'source_not_allowed',
            url: displayUrl(url),
            message: errorText('source_not_allowed'),
          }),
          error: 'source_not_allowed',
        };
      }
      try {
        const result = await (activeContext.fetchPage ?? fetchPublicWebPage)(url, {
          raw: args.raw,
          maxLength: args.max_length,
          signal: invocation.signal,
        });
        const sourceId = activeContext.onSuccess?.(result);
        activeContext.onRead?.(result.url, result.requestedUrl);
        return {
          resultType: 'success',
          textResultForLlm: JSON.stringify({
            ...(sourceId ? { sourceId } : {}),
            title: result.title,
            requestedUrl: result.requestedUrl,
            url: result.url,
            contentType: result.contentType,
            text: result.text,
            truncated: result.truncated,
            ...(activeContext.getProvenance?.(url) ?? {}),
          }),
        };
      } catch (error) {
        const code = error instanceof PublicFetchError ? error.code : 'fetch_failed';
        activeContext.onFailure?.(displayUrl(url), code);
        return {
          resultType: 'failure',
          textResultForLlm: JSON.stringify({
            errorCode: code,
            url: displayUrl(url),
            message: errorText(code),
          }),
          error: code,
        };
      }
    },
  });
}
