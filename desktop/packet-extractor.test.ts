import { describe, expect, it } from 'vitest';
import {
  extractHtmlText,
  extractPacketText,
  MAX_PACKET_CHARS,
  MAX_PACKET_FILE_BYTES,
  MAX_PACKET_PAGES,
  type PdfLoadingTaskLike,
  type PdfTaskOpener,
} from './packet-extractor';

function buildMinimalPdf(pages: string[]): Uint8Array {
  const objects: string[] = [];
  const pageObjectNumbers = pages.map((_, index) => 4 + index * 2);

  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjectNumbers.map((n) => `${n} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`,
  );
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  pages.forEach((rawText, index) => {
    const pageObjNum = 4 + index * 2;
    const contentObjNum = pageObjNum + 1;
    const escaped = rawText.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
    objects.push(
      `${pageObjNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjNum} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObjNum} 0 obj\n<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream\nendobj\n`,
    );
  });

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += obj;
  }
  const xrefOffset = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, 'latin1'));
}

describe('packet text extractor', () => {
  it('extracts normalized plain text and structured HTML content', async () => {
    const markdown = await extractPacketText({
      name: 'resume.md',
      bytes: new TextEncoder().encode('# Principal Engineer\r\n\r\n\r\nBuilt   distributed   storage.\u0000'),
    });
    expect(markdown).toEqual({
      text: '# Principal Engineer\n\nBuilt distributed storage.',
      truncated: false,
    });

    const htmlDoc = `<!doctype html><html><head>
      <meta name="description" content="Distributed storage role summary">
      <script type="application/ld+json">${JSON.stringify({
        '@type': 'JobPosting',
        title: 'Staff Storage Engineer',
        skills: ['Rust', 'Consensus'],
      })}</script>
    </head><body><script>evil()</script><p>Own replication reliability.</p></body></html>`;
    const html = await extractPacketText({
      name: 'posting.html',
      bytes: new TextEncoder().encode(htmlDoc),
    });
    expect(html.truncated).toBe(false);
    expect(html.text).toContain('Job title: Staff Storage Engineer');
    expect(html.text).toContain('Skills: Rust; Consensus');
    expect(html.text).toContain('Distributed storage role summary');
    expect(html.text).toContain('Own replication reliability.');
    expect(html.text).not.toContain('evil');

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

  it('extracts text across PDF pages with unpdf and enforces page and character caps', async () => {
    const twoPage = await extractPacketText({
      name: 'candidate-cv.pdf',
      bytes: buildMinimalPdf(['Page one experience', 'Page two systems architecture']),
    });
    expect(twoPage).toEqual({
      text: 'Page one experience\n\nPage two systems architecture',
      truncated: false,
      pageCount: 2,
    });

    const thirtyTwoPages = Array.from({ length: MAX_PACKET_PAGES + 2 }, (_, index) => `Section ${index + 1}`);
    const cappedPages = await extractPacketText({
      name: 'long-packet.pdf',
      bytes: buildMinimalPdf(thirtyTwoPages),
    });
    expect(cappedPages.truncated).toBe(true);
    expect(cappedPages.pageCount).toBe(MAX_PACKET_PAGES + 2);
    expect(cappedPages.text).toContain('Section 1');
    expect(cappedPages.text).toContain(`Section ${MAX_PACKET_PAGES}`);
    expect(cappedPages.text).not.toContain(`Section ${MAX_PACKET_PAGES + 1}`);

    const hugeText = await extractPacketText({
      name: 'notes.txt',
      bytes: new TextEncoder().encode('a'.repeat(MAX_PACKET_CHARS + 500)),
    });
    expect(hugeText.truncated).toBe(true);
    expect(hugeText.text).toHaveLength(MAX_PACKET_CHARS);
  });

  it('returns empty text for non-PDF bytes with a .pdf extension and rejects invalid inputs', async () => {
    const fakePdf = await extractPacketText({
      name: 'scan.pdf',
      bytes: new TextEncoder().encode('not a pdf header'),
    });
    expect(fakePdf).toEqual({ text: '', truncated: false, pageCount: 0 });

    expect(() => extractPacketText({
      name: 'archive.docx',
      bytes: new Uint8Array([1, 2, 3]),
    })).toThrow(/invalid or exceeds/);
    expect(() => extractPacketText({
      name: 'empty.txt',
      bytes: new Uint8Array(0),
    })).toThrow(/invalid or exceeds/);
    expect(() => extractPacketText({
      name: 'oversized.pdf',
      bytes: new Uint8Array(MAX_PACKET_FILE_BYTES + 1),
    })).toThrow(/10 MB/);
  });

  it('destroys PDF loadingTask on document-parse timeout and holds the queue until cleanup settles', async () => {
    let destroyCalls = 0;
    let rejectDocLoad!: (reason?: unknown) => void;
    let resolveDestroy!: () => void;
    let secondStarted = false;

    const slowParseOpener: PdfTaskOpener = async () => ({
      promise: new Promise((_resolve, reject) => {
        rejectDocLoad = reject;
      }),
      destroy: () => {
        destroyCalls += 1;
        return new Promise<void>((resolve) => {
          resolveDestroy = resolve;
        });
      },
    } as unknown as PdfLoadingTaskLike);

    const secondOpener: PdfTaskOpener = async () => {
      secondStarted = true;
      return {
        promise: Promise.resolve({
          numPages: 1,
          getPage: async () => ({
            getTextContent: async () => ({ items: [{ str: 'Second PDF ready', hasEOL: false }] }),
            cleanup: () => {},
          }),
        }),
        destroy: async () => {},
      } as unknown as PdfLoadingTaskLike;
    };

    const first = extractPacketText(
      { name: 'slow-parse.pdf', bytes: buildMinimalPdf(['Slow']) },
      { timeoutMs: 30, cleanupGraceMs: 500, openPdfTask: slowParseOpener },
    );
    const second = extractPacketText(
      { name: 'second.pdf', bytes: buildMinimalPdf(['Second']) },
      { openPdfTask: secondOpener },
    );

    await expect(first).rejects.toThrow('Packet extraction timed out.');
    expect(destroyCalls).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(secondStarted).toBe(false);

    rejectDocLoad(new Error('cancelled'));
    resolveDestroy();

    await expect(second).resolves.toEqual({
      text: 'Second PDF ready',
      truncated: false,
      pageCount: 1,
    });
    expect(secondStarted).toBe(true);
    expect(destroyCalls).toBe(1);
  });

  it('absorbs synchronous destroy throws and releases the extraction queue after cleanupGraceMs', async () => {
    let destroyCalled = false;
    let settleHungPage!: () => void;

    const hungOpener: PdfTaskOpener = async () => ({
      promise: Promise.resolve({
        numPages: 1,
        getPage: () => new Promise<never>((_resolve, reject) => {
          settleHungPage = () => reject(new Error('settled after grace'));
        }),
      }),
      destroy: () => {
        destroyCalled = true;
        throw new Error('synchronous destroy failure');
      },
    } as unknown as PdfLoadingTaskLike);

    const first = extractPacketText(
      { name: 'hung.pdf', bytes: buildMinimalPdf(['Hung']) },
      { timeoutMs: 25, cleanupGraceMs: 35, openPdfTask: hungOpener },
    );
    const second = extractPacketText({
      name: 'next.md',
      bytes: new TextEncoder().encode('Queue recovered after grace period'),
    });

    await expect(first).rejects.toThrow('Packet extraction timed out.');
    expect(destroyCalled).toBe(true);
    await expect(second).resolves.toEqual({
      text: 'Queue recovered after grace period',
      truncated: false,
    });

    settleHungPage();
  });
});
