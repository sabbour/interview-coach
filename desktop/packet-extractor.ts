import { getResolvedPDFJS } from 'unpdf';
import {
  MAX_PACKET_CHARS,
  MAX_PACKET_FILE_BYTES,
  MAX_PACKET_PAGES,
  type PacketExtractReply,
  type PacketExtractRequest,
} from './contracts';
import { extractHtmlText } from './public-reader';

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

function hasPdfHeader(bytes: Uint8Array) {
  const probe = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.byteLength, 1024)));
  return probe.includes('%PDF-');
}

async function extractPdfText(
  bytes: Uint8Array,
  deadline: number,
  signal: AbortSignal,
  openPdfTask: PdfTaskOpener = defaultOpenPdfTask,
): Promise<PacketExtractReply> {
  if (!hasPdfHeader(bytes)) {
    return { text: '', truncated: false, pageCount: 0 };
  }
  if (signal.aborted || Date.now() > deadline) {
    throw new Error('Packet extraction timed out.');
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
    throw new Error('Packet extraction timed out.');
  }
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const pdf = await loadingTask.promise;
    const totalPages = Number.isInteger(pdf.numPages) && pdf.numPages > 0 ? pdf.numPages : 0;
    const maxPages = Math.min(totalPages, MAX_PACKET_PAGES);
    const pages: string[] = [];
    let collectedLength = 0;
    let stoppedEarly = totalPages > maxPages;

    for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
      if (signal.aborted || Date.now() > deadline) throw new Error('Packet extraction timed out.');
      const page = await pdf.getPage(pageNumber);
      try {
        if (signal.aborted || Date.now() > deadline) throw new Error('Packet extraction timed out.');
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
      if (collectedLength > MAX_PACKET_CHARS) {
        stoppedEarly = true;
        break;
      }
    }

    const merged = normalizePacketText(pages.join('\n\n'));
    const truncated = stoppedEarly || merged.length > MAX_PACKET_CHARS;
    return {
      text: merged.slice(0, MAX_PACKET_CHARS),
      truncated,
      pageCount: totalPages,
    };
  } finally {
    signal.removeEventListener('abort', onAbort);
    await destroyTask();
  }
}

let extractionQueue: Promise<void> = Promise.resolve();

export function extractPacketText(
  request: PacketExtractRequest,
  options: PacketExtractOptions = {},
): Promise<PacketExtractReply> {
  const ext = packetExtension(request.name);
  if (!ext || request.bytes.byteLength === 0 || request.bytes.byteLength > MAX_PACKET_FILE_BYTES) {
    throw new Error('Packet file is invalid or exceeds the 10 MB limit.');
  }
  const timeoutMs = options.timeoutMs ?? PACKET_EXTRACT_TIMEOUT_MS;
  const cleanupGraceMs = options.cleanupGraceMs ?? PACKET_CLEANUP_GRACE_MS;

  const prevQueue = extractionQueue;
  let releaseQueue!: () => void;
  extractionQueue = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });

  return prevQueue.then(() => {
    const controller = new AbortController();
    const deadline = Date.now() + timeoutMs;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;

    const underlying = (async (): Promise<PacketExtractReply> => {
      if (ext === 'pdf') {
        return extractPdfText(request.bytes, deadline, controller.signal, options.openPdfTask);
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
    })();
    const settledUnderlying = underlying.then(() => undefined, () => undefined);

    const raceResult = Promise.race([
      underlying,
      new Promise<PacketExtractReply>((_resolve, reject) => {
        timeoutTimer = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new Error('Packet extraction timed out.'));
        }, timeoutMs);
      }),
    ]).finally(() => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
    });

    const finalizeQueue = async () => {
      if (!timedOut) {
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
  });
}
