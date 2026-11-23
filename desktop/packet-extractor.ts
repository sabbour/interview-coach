import { getDocumentProxy } from 'unpdf';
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

function withTimeout<T>(operation: (deadline: number) => Promise<T>, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    operation(deadline),
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Packet extraction timed out.')), timeoutMs);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function extractPdfText(bytes: Uint8Array, deadline: number): Promise<PacketExtractReply> {
  if (!hasPdfHeader(bytes)) {
    return { text: '', truncated: false, pageCount: 0 };
  }
  const data = new Uint8Array(bytes.byteLength);
  data.set(bytes);
  const pdf = await getDocumentProxy(data, {
    disableFontFace: true,
    maxImageSize: 1024 * 1024,
  });
  try {
    const totalPages = Number.isInteger(pdf.numPages) && pdf.numPages > 0 ? pdf.numPages : 0;
    const maxPages = Math.min(totalPages, MAX_PACKET_PAGES);
    const pages: string[] = [];
    let collectedLength = 0;
    let stoppedEarly = totalPages > maxPages;

    for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
      if (Date.now() > deadline) throw new Error('Packet extraction timed out.');
      const page = await pdf.getPage(pageNumber);
      try {
        if (Date.now() > deadline) throw new Error('Packet extraction timed out.');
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
    await pdf.loadingTask.destroy().catch(() => {});
  }
}

let extractionQueue: Promise<void> = Promise.resolve();

export function extractPacketText(
  request: PacketExtractRequest,
  options: { timeoutMs?: number } = {},
): Promise<PacketExtractReply> {
  const ext = packetExtension(request.name);
  if (!ext || request.bytes.byteLength === 0 || request.bytes.byteLength > MAX_PACKET_FILE_BYTES) {
    throw new Error('Packet file is invalid or exceeds the 10 MB limit.');
  }
  const timeoutMs = options.timeoutMs ?? PACKET_EXTRACT_TIMEOUT_MS;

  const run = async (): Promise<PacketExtractReply> => withTimeout(async (deadline) => {
    if (ext === 'pdf') {
      return extractPdfText(request.bytes, deadline);
    }
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(request.bytes);
    if (ext === 'html' || ext === 'htm') {
      const extracted = extractHtmlText(decoded, MAX_PACKET_CHARS + 1);
      const clean = normalizePacketText(extracted.text);
      return {
        text: clean.slice(0, MAX_PACKET_CHARS),
        truncated: clean.length > MAX_PACKET_CHARS,
      };
    }
    const clean = normalizePacketText(decoded);
    return {
      text: clean.slice(0, MAX_PACKET_CHARS),
      truncated: clean.length > MAX_PACKET_CHARS,
    };
  }, timeoutMs);

  const scheduled = extractionQueue.then(run, run);
  extractionQueue = scheduled.then(() => undefined, () => undefined);
  return scheduled;
}
