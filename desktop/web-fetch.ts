import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import { brotliDecompress, gunzip, inflate } from 'node:zlib';
import { defineTool, type Tool, type ToolResultObject } from '@microsoft/copilot-sdk';
import { extractPdfDocumentText, PdfExtractTimeoutError, type PdfTaskOpener } from './packet-extractor';

export const WEB_FETCH_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36 Edg/156.0.4314.58 InterviewCoachResearch/0.1.0';
export const WEB_FETCH_ACCEPT = 'text/html, application/xhtml+xml, text/plain, text/markdown;q=0.9, application/json;q=0.9, application/xml;q=0.9, application/pdf;q=0.8';
export const WEB_FETCH_TIMEOUT_MS = 12_000;
export const WEB_FETCH_MAX_BODY_BYTES = 1_000_000;
export const WEB_FETCH_MAX_PDF_BYTES = 5_000_000;
export const WEB_FETCH_PDF_TIMEOUT_MS = 10_000;
export const WEB_FETCH_MAX_TEXT_LENGTH = 20_000;
export const MAX_WEB_REDIRECTS = 4;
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
  | 'cancelled'
  | 'empty_page'
  | 'browser_unavailable'
  | 'browser_action_limit'
  | 'fetch_failed'
  | 'body_too_large'
  | 'unsupported_content_type'
  | 'unsupported_content_encoding'
  | 'invalid_content_encoding'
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
  readBrowserPage?: BrowserPageReader;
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
  partial?: boolean;
  partialReason?: 'deadline';
  retrievalMethod: 'browser' | 'direct';
  refs?: BrowserRef[];
};

type BrowserRef = { ref: string; label: string };

export type BrowserPageReader = (
  url: URL,
  options: {
    maxLength: number;
    signal: AbortSignal;
    deadlineMs?: number;
    blockedRedirectHosts?: readonly string[];
  },
) => Promise<{ url: string; contentType: string; redirects: number } & (
  | {
      kind: 'page';
      title: string;
      text: string;
      truncated: boolean;
      refs?: BrowserRef[];
      partial?: boolean;
      partialReason?: 'deadline';
    }
  | { kind: 'file' }
)>;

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

const UNRESERVED_ESCAPE = /^[A-Za-z0-9\-._~!$'()*,;:@]$/;

function canonicalEscapes(value: string) {
  return value.replace(/%([0-9a-f]{2})/gi, (escape, hex: string) => {
    const char = String.fromCharCode(Number.parseInt(hex, 16));
    return UNRESERVED_ESCAPE.test(char) ? char : `%${hex.toUpperCase()}`;
  });
}

// Search results, citations, and model-typed URLs differ only in safe percent-encoding
// and tracking parameters, so provenance compares this canonical form.
export function publicWebUrlKey(rawUrl: string) {
  try {
    const url = normalizePublicWebUrl(rawUrl);
    for (const key of [...url.searchParams.keys()]) {
      if (/^utm_/i.test(key)) url.searchParams.delete(key);
    }
    if (url.search === '?') url.search = '';
    url.pathname = canonicalEscapes(url.pathname);
    url.search = canonicalEscapes(url.search);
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

export async function resolvePublicAddress(
  url: URL,
  signal: AbortSignal,
  resolver: NonNullable<PublicFetchDependencies['resolveHost']> = defaultResolver,
): Promise<ResolvedAddress> {
  if (signal.aborted) throw abortError(signal);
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

export function abortError(signal: AbortSignal) {
  return signal.reason instanceof PublicFetchError
    ? signal.reason
    : new PublicFetchError('cancelled');
}

export function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => {});
    return Promise.reject(abortError(signal));
  }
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
      agent: false,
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

export function headerValue(
  headers: PublicFetchResponse['headers'],
  key: string,
) {
  const value = headers[key] ?? headers[Object.keys(headers).find((name) => name.toLowerCase() === key) ?? ''];
  return typeof value === 'string' ? value : value?.[0] ?? '';
}

export function webContentType(headers: PublicFetchResponse['headers']) {
  return headerValue(headers, 'content-type').split(';', 1)[0].trim().toLowerCase();
}

export function checkWebRedirect(url: URL, blockedHosts?: readonly string[]) {
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (blockedHosts?.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))) {
    throw new PublicFetchError('source_not_allowed');
  }
}

export function checkWebResponse(url: URL, status: number, redirects: number) {
  if (status < 200 || status >= 300) throw new PublicFetchError(`http_${status}`);
  if (redirects > 0 && ['true', '1'].includes((url.searchParams.get('error') ?? '').toLowerCase())) {
    throw new PublicFetchError('http_404');
  }
}

const decompressors = new Map([
  ['gzip', promisify(gunzip)],
  ['deflate', promisify(inflate)],
  ['br', promisify(brotliDecompress)],
]);

async function decodeBody(response: PublicFetchResponse, limit: number, signal: AbortSignal) {
  const encoding = response.headers['content-encoding'];
  const encodings = (typeof encoding === 'string' ? encoding : encoding?.join(',') ?? '')
    .toLowerCase().split(',').map((value) => value.trim()).filter((value) => value !== 'identity');
  if (encoding !== undefined && encodings.some((value) => !decompressors.has(value))) {
    throw new PublicFetchError('unsupported_content_encoding');
  }
  let body = await readBoundedBody(response, limit, signal);
  if (encoding === undefined) return body;
  for (const value of encodings.reverse()) {
    try {
      body = await raceWithSignal(decompressors.get(value)!(body, { maxOutputLength: limit }), signal);
    } catch (error) {
      if (signal.aborted) throw abortError(signal);
      throw new PublicFetchError((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
        ? 'body_too_large' : 'invalid_content_encoding');
    }
  }
  return body;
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
    maxLength?: number;
    signal?: AbortSignal;
    blockedRedirectHosts?: readonly string[];
  } = {},
  dependencies: PublicFetchDependencies = {},
): Promise<PublicPageResult> {
  const deadlineController = new AbortController();
  const timeoutMs = dependencies.timeoutMs ?? WEB_FETCH_TIMEOUT_MS;
  const deadlineAt = Date.now() + timeoutMs;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const callerController = new AbortController();
  const callerSignal = options.signal ?? callerController.signal;
  const signal = AbortSignal.any([deadlineController.signal, callerSignal]);
  const maxBodyBytes = dependencies.maxBodyBytes ?? WEB_FETCH_MAX_BODY_BYTES;
  const maxLength = Math.max(1, Math.min(
    WEB_FETCH_MAX_TEXT_LENGTH,
    Number.isInteger(options.maxLength) ? options.maxLength! : 12_000,
  ));
  let response: PublicFetchResponse | undefined;
  try {
    let url = normalizePublicWebUrl(rawUrl);
    const requestedUrl = url.href;
    if (callerSignal.aborted) throw abortError(callerSignal);
    if (!dependencies.readBrowserPage) throw new PublicFetchError('browser_unavailable');
    const browser = await dependencies.readBrowserPage(url, {
      maxLength,
      signal: callerSignal,
      deadlineMs: timeoutMs,
      blockedRedirectHosts: options.blockedRedirectHosts,
    });
    url = normalizePublicWebUrl(browser.url);
    if (callerSignal.aborted) throw abortError(callerSignal);
    if (browser.kind === 'page') {
      if (!browser.text.trim()) throw new PublicFetchError('empty_page');
      return {
        requestedUrl: displayUrl(requestedUrl),
        url: displayUrl(url.href),
        title: browser.title || url.hostname,
        contentType: browser.contentType,
        text: browser.text.slice(0, maxLength),
        truncated: browser.truncated || browser.text.length > maxLength,
        ...(browser.refs ? { refs: browser.refs } : {}),
        ...(browser.partial ? { partial: true } : {}),
        ...(browser.partialReason ? { partialReason: browser.partialReason } : {}),
        retrievalMethod: 'browser',
      };
    }

    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) throw new PublicFetchError('timeout');
    timeout = setTimeout(
      () => deadlineController.abort(new PublicFetchError('timeout')),
      remainingMs,
    );
    const resolver = dependencies.resolveHost ?? defaultResolver;
    const requester = dependencies.request ?? defaultRequest;
    let redirects = browser.redirects;

    while (true) {
      const resolved = await resolvePublicAddress(url, signal, resolver);
      response = await raceWithSignal(requester({
        url,
        address: resolved.address,
        family: resolved.family as 4 | 6,
        headers: {
          'User-Agent': WEB_FETCH_USER_AGENT,
          Accept: WEB_FETCH_ACCEPT,
          'Accept-Encoding': 'gzip, deflate, br',
        },
        signal,
      }), signal);

      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        if (redirects >= MAX_WEB_REDIRECTS) throw new PublicFetchError('redirect_limit');
        const location = headerValue(response.headers, 'location');
        response.destroy?.();
        if (!location) throw new PublicFetchError('redirect_invalid');
        try {
          url = normalizePublicWebUrl(new URL(location, url).href);
        } catch (error) {
          if (error instanceof PublicFetchError) throw error;
          throw new PublicFetchError('redirect_invalid');
        }
        checkWebRedirect(url, options.blockedRedirectHosts);
        redirects += 1;
        continue;
      }
      checkWebResponse(url, response.statusCode, redirects);
      const contentType = webContentType(response.headers);
      const isPdf = PDF_CONTENT_TYPES.has(contentType);
      const isText = (contentType.startsWith('text/') && contentType !== 'text/html')
        || contentType === 'application/json' || contentType === 'application/xml'
        || /^[^/\s]+\/[^/\s]+\+(?:json|xml)$/.test(contentType);
      if (!isPdf && !isText) {
        throw new PublicFetchError('unsupported_content_type');
      }
      const body = await decodeBody(response, isPdf
        ? dependencies.maxPdfBodyBytes ?? WEB_FETCH_MAX_PDF_BYTES : maxBodyBytes, signal);
      if (isPdf) {
        const pdfTimeoutMs = dependencies.pdfTimeoutMs ?? WEB_FETCH_PDF_TIMEOUT_MS;
        let pdf: Awaited<ReturnType<typeof extractPdfDocumentText>>;
        try {
          pdf = await extractPdfDocumentText(body, {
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
          retrievalMethod: 'direct',
        };
      }
      const text = normalizeWebText(body.toString('utf8'));
      if (!text) throw new PublicFetchError('empty_page');
      return {
        requestedUrl: displayUrl(requestedUrl),
        url: displayUrl(url.href),
        title: url.hostname,
        contentType,
        text: text.slice(0, maxLength),
        truncated: text.length > maxLength,
        retrievalMethod: 'direct',
      };
    }
  } catch (error) {
    response?.destroy?.();
    if (error instanceof PublicFetchError) throw error;
    if (signal.aborted) throw abortError(signal);
    if (isDnsError(error)) throw new PublicFetchError('dns_failed');
    throw new PublicFetchError('fetch_failed');
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export function errorText(code: PublicFetchErrorCode) {
  switch (code) {
    case 'http_403': return 'The site returned HTTP 403 and denied access. Respect the denial; do not retry or bypass it. Use other sources.';
    case 'http_404': return 'The site returned HTTP 404. Treat this page as unavailable and choose another source.';
    case 'timeout': return 'The page fetch timed out. Use another source; do not treat this as evidence.';
    case 'cancelled': return 'The page read was cancelled.';
    case 'empty_page': return 'The page has no readable text. Use another source.';
    case 'browser_unavailable': return 'The research browser is unavailable.';
    case 'browser_action_limit': return 'The browser action limit for this turn was reached. Use the sources already read.';
    case 'dns_failed': return 'The page hostname could not be resolved. Use another source.';
    case 'private_network_blocked': return 'The page resolved to a non-public network address and was blocked.';
    case 'unsafe_url': return 'Only public HTTPS URLs without embedded credentials or credential-like query parameters can be fetched.';
    case 'source_not_allowed': return 'Open only an exact URL supplied by the user, returned in a web_search `urls` list, or already read in the browser.';
    case 'body_too_large': return 'The page exceeded the response-size limit and was not read.';
    case 'unsupported_content_type': return 'This file type cannot be read. Only bounded HTML, text, or PDF pages can be read. Use another source.';
    case 'unsupported_content_encoding': return 'The file uses an unsupported compression format.';
    case 'invalid_content_encoding': return 'The compressed file could not be decoded.';
    case 'pdf_unreadable': return 'The PDF has no readable text, or it is damaged or protected. Use another source.';
    case 'redirect_limit': return 'The page exceeded the redirect limit.';
    case 'redirect_invalid': return 'The page returned an invalid redirect.';
    case 'invalid_arguments': return 'Provide a URL and an optional positive max_length.';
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

export function publicPageToolResult(result: PublicPageResult, context: PublicWebFetchToolContext): ToolResultObject {
  const sourceId = result.text.trim() ? context.onSuccess?.(result) : undefined;
  if (result.text.trim()) context.onRead?.(result.url, result.requestedUrl);
  return {
    resultType: 'success',
    textResultForLlm: JSON.stringify({
      ...(sourceId ? { sourceId } : {}),
      ...result,
      ...(context.getProvenance?.(result.requestedUrl) ?? {}),
    }),
  };
}

export function createPublicWebFetchTool(
  context: PublicWebFetchToolContext | (() => PublicWebFetchToolContext | undefined),
  name: 'web_fetch' | 'browser_open' = 'web_fetch',
): Tool<{ url: string; max_length?: number }> {
  return defineTool(name, {
    description: 'Read public HTML, text, or PDF from an allowed URL. Returns bounded text, source provenance, and interactive browser refs. Respect 403 responses; do not bypass them.',
    ...(name === 'web_fetch' ? { overridesBuiltInTool: true } : {}),
    skipPermission: true,
    defer: 'never',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string', description: 'Public HTTPS URL supplied by the user or returned by web_search.' },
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
      const urlKey = publicWebUrlKey(url);
      const isAllowed = activeContext.allowedUrls.has(url)
        || [...activeContext.allowedUrls].some((candidate) => publicWebUrlKey(candidate) === urlKey);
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
          maxLength: args.max_length,
          signal: invocation.signal,
        });
        return publicPageToolResult(result, activeContext);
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
