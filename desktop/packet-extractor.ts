import { getResolvedPDFJS } from 'unpdf';
import {
  MAX_PACKET_CHARS,
  MAX_PACKET_FILE_BYTES,
  MAX_PACKET_PAGES,
  type PacketExtractReply,
  type PacketExtractRequest,
} from './contracts';

export {
  MAX_PACKET_CHARS,
  MAX_PACKET_FILE_BYTES,
  MAX_PACKET_PAGES,
  type PacketExtractReply,
  type PacketExtractRequest,
};
export const PACKET_EXTRACT_TIMEOUT_MS = 15_000;
export const PACKET_CLEANUP_GRACE_MS = 1_000;

type PdfJSModule = Awaited<ReturnType<typeof getResolvedPDFJS>>;
export type PdfLoadingTaskLike = ReturnType<PdfJSModule['getDocument']>;
export type PdfTaskOpener = (
  data: Uint8Array,
  options?: Record<string, unknown>,
) => Promise<PdfLoadingTaskLike>;

export type PacketExtractOptions = {
  timeoutMs?: number;
  cleanupGraceMs?: number;
  openPdfTask?: PdfTaskOpener;
};

export type PdfTextOptions = PacketExtractOptions & {
  signal?: AbortSignal;
  maxPages?: number;
  maxChars?: number;
};

export class PdfExtractTimeoutError extends Error {
  constructor() {
    super('Packet extraction timed out.');
    this.name = 'PdfExtractTimeoutError';
  }
}

const defaultOpenPdfTask: PdfTaskOpener = async (data, options = {}) => {
  const { getDocument } = await getResolvedPDFJS();
  return getDocument({
    data,
    useSystemFonts: true,
    ...options,
  });
};

const SUPPORTED_PACKET_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'html', 'htm', 'pdf']);

function packetExtension(filename: string): string | null {
  const trimmed = filename.trim();
  const dotIndex = trimmed.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === trimmed.length - 1) return null;
  const ext = trimmed.slice(dotIndex + 1).toLowerCase();
  return SUPPORTED_PACKET_EXTENSIONS.has(ext) ? ext : null;
}

function normalizePacketText(value: string) {
  return value
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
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
  const postings = extractJobPostings(html.slice(0, 1_048_576));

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

export function hasPdfHeader(bytes: Uint8Array) {
  const probe = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.byteLength, 1024)));
  return probe.includes('%PDF-');
}

async function extractPdfText(
  bytes: Uint8Array,
  deadline: number,
  signal: AbortSignal,
  openPdfTask: PdfTaskOpener = defaultOpenPdfTask,
  limits: { maxPages: number; maxChars: number } = { maxPages: MAX_PACKET_PAGES, maxChars: MAX_PACKET_CHARS },
): Promise<PacketExtractReply> {
  if (!hasPdfHeader(bytes)) {
    return { text: '', truncated: false, pageCount: 0 };
  }
  if (signal.aborted || Date.now() > deadline) {
    throw new PdfExtractTimeoutError();
  }
  const data = new Uint8Array(bytes.byteLength);
  data.set(bytes);
  const loadingTask = await openPdfTask(data, {
    disableFontFace: true,
    maxImageSize: 1024 * 1024,
  });
  let destroyPromise: Promise<void> | null = null;
  const destroyTask = () => {
    destroyPromise ??= Promise.resolve()
      .then(() => loadingTask.destroy())
      .then(() => undefined, () => undefined);
    return destroyPromise;
  };
  const onAbort = () => {
    void destroyTask();
  };
  if (signal.aborted) {
    await destroyTask();
    throw new PdfExtractTimeoutError();
  }
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const pdf = await loadingTask.promise;
    const totalPages = Number.isInteger(pdf.numPages) && pdf.numPages > 0 ? pdf.numPages : 0;
    const maxPages = Math.min(totalPages, limits.maxPages);
    const pages: string[] = [];
    let collectedLength = 0;
    let stoppedEarly = totalPages > maxPages;

    for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
      if (signal.aborted || Date.now() > deadline) throw new PdfExtractTimeoutError();
      const page = await pdf.getPage(pageNumber);
      try {
        if (signal.aborted || Date.now() > deadline) throw new PdfExtractTimeoutError();
        const content = await page.getTextContent();
        const pageText = content.items
          .flatMap((item) => ('str' in item && typeof item.str === 'string'
            ? [item.str + (item.hasEOL ? '\n' : '')]
            : []))
          .join('');
        const normalizedPage = normalizePacketText(pageText);
        if (normalizedPage) {
          pages.push(normalizedPage);
          collectedLength += normalizedPage.length + 2;
        }
      } finally {
        page.cleanup();
      }
      if (collectedLength > limits.maxChars) {
        stoppedEarly = true;
        break;
      }
    }

    const merged = normalizePacketText(pages.join('\n\n'));
    const truncated = stoppedEarly || merged.length > limits.maxChars;
    return {
      text: merged.slice(0, limits.maxChars),
      truncated,
      pageCount: totalPages,
    };
  } finally {
    signal.removeEventListener('abort', onAbort);
    await destroyTask();
  }
}

let extractionQueue: Promise<void> = Promise.resolve();

function cancellationReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('Packet extraction was cancelled.');
}

function runExclusiveExtraction<T>(
  work: (deadline: number, signal: AbortSignal) => Promise<T>,
  options: { timeoutMs: number; cleanupGraceMs: number; signal?: AbortSignal },
): Promise<T> {
  const { timeoutMs, cleanupGraceMs, signal: outerSignal } = options;
  const prevQueue = extractionQueue;
  let releaseQueue!: () => void;
  extractionQueue = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });

  const runTurn = (): Promise<T> => {
    const controller = new AbortController();
    const deadline = Date.now() + timeoutMs;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let onOuterAbort: (() => void) | undefined;
    let interrupted = false;

    const underlying = (async () => work(deadline, controller.signal))();
    const settledUnderlying = underlying.then(() => undefined, () => undefined);

    const raceResult = Promise.race([
      underlying,
      new Promise<T>((_resolve, reject) => {
        const interrupt = (reason: Error) => {
          interrupted = true;
          controller.abort();
          reject(reason);
        };
        timeoutTimer = setTimeout(() => interrupt(new PdfExtractTimeoutError()), timeoutMs);
        if (outerSignal) {
          onOuterAbort = () => interrupt(cancellationReason(outerSignal));
          outerSignal.addEventListener('abort', onOuterAbort, { once: true });
        }
      }),
    ]).finally(() => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (onOuterAbort) outerSignal?.removeEventListener('abort', onOuterAbort);
    });

    const finalizeQueue = async () => {
      if (!interrupted) {
        await settledUnderlying;
        releaseQueue();
        return;
      }
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          settledUnderlying,
          new Promise<void>((resolve) => {
            graceTimer = setTimeout(resolve, cleanupGraceMs);
          }),
        ]);
      } finally {
        if (graceTimer) clearTimeout(graceTimer);
        releaseQueue();
      }
    };
    void raceResult.then(finalizeQueue, finalizeQueue);

    return raceResult;
  };

  if (!outerSignal) return prevQueue.then(runTurn);
  if (outerSignal.aborted) {
    void prevQueue.then(releaseQueue);
    return Promise.reject(cancellationReason(outerSignal));
  }
  return new Promise<T>((resolve, reject) => {
    const onWaitAbort = () => reject(cancellationReason(outerSignal));
    outerSignal.addEventListener('abort', onWaitAbort, { once: true });
    void prevQueue.then(() => {
      outerSignal.removeEventListener('abort', onWaitAbort);
      if (outerSignal.aborted) {
        releaseQueue();
        reject(cancellationReason(outerSignal));
        return;
      }
      runTurn().then(resolve, reject);
    });
  });
}

export function extractPacketText(
  request: PacketExtractRequest,
  options: PacketExtractOptions = {},
): Promise<PacketExtractReply> {
  const ext = packetExtension(request.name);
  if (!ext || request.bytes.byteLength === 0 || request.bytes.byteLength > MAX_PACKET_FILE_BYTES) {
    throw new Error('Packet file is invalid or exceeds the 10 MB limit.');
  }
  return runExclusiveExtraction(async (deadline, signal): Promise<PacketExtractReply> => {
    if (ext === 'pdf') {
      return extractPdfText(request.bytes, deadline, signal, options.openPdfTask);
    }
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(request.bytes);
    const rawText = ext === 'html' || ext === 'htm'
      ? extractHtmlText(decoded, MAX_PACKET_CHARS + 1).text
      : decoded;
    const clean = normalizePacketText(rawText);
    return {
      text: clean.slice(0, MAX_PACKET_CHARS),
      truncated: clean.length > MAX_PACKET_CHARS,
    };
  }, {
    timeoutMs: options.timeoutMs ?? PACKET_EXTRACT_TIMEOUT_MS,
    cleanupGraceMs: options.cleanupGraceMs ?? PACKET_CLEANUP_GRACE_MS,
  });
}

// Shares the packet PDF parser, queue, and cleanup so web PDFs and uploaded packets never parse at the same time.
export function extractPdfDocumentText(
  bytes: Uint8Array,
  options: PdfTextOptions = {},
): Promise<PacketExtractReply> {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_PACKET_FILE_BYTES || !hasPdfHeader(bytes)) {
    return Promise.reject(new Error('PDF data is invalid or exceeds the 10 MB limit.'));
  }
  const bounded = (value: number | undefined, max: number) =>
    Number.isInteger(value) && value! > 0 ? Math.min(value!, max) : max;
  const limits = {
    maxPages: bounded(options.maxPages, MAX_PACKET_PAGES),
    maxChars: bounded(options.maxChars, MAX_PACKET_CHARS),
  };
  return runExclusiveExtraction(
    (deadline, signal) => extractPdfText(bytes, deadline, signal, options.openPdfTask, limits),
    {
      timeoutMs: options.timeoutMs ?? PACKET_EXTRACT_TIMEOUT_MS,
      cleanupGraceMs: options.cleanupGraceMs ?? PACKET_CLEANUP_GRACE_MS,
      signal: options.signal,
    },
  );
}
