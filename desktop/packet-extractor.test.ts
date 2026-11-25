import { describe, expect, it, vi } from 'vitest';
import {
  extractHtmlText,
  extractPacketText,
  extractPdfDocumentText,
  MAX_PACKET_CHARS,
  MAX_PACKET_FILE_BYTES,
  MAX_PACKET_PAGES,
  type PdfLoadingTaskLike,
  type PdfTaskOpener,
} from './packet-extractor';
import { buildMinimalPdf } from './test-pdf-fixture';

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

  it('bounds shared PDF document text by pages and characters and rejects non-PDF bytes', async () => {
    const pdf = buildMinimalPdf(['Alpha page text', 'Beta page text', 'Gamma page text']);
    await expect(extractPdfDocumentText(pdf, { maxPages: 2 })).resolves.toEqual({
      text: 'Alpha page text\n\nBeta page text',
      truncated: true,
      pageCount: 3,
    });
    await expect(extractPdfDocumentText(pdf, { maxChars: 8 })).resolves.toEqual({
      text: 'Alpha pa',
      truncated: true,
      pageCount: 3,
    });
    await expect(extractPdfDocumentText(new TextEncoder().encode('<html>not a pdf</html>')))
      .rejects.toThrow(/invalid/);
  });

  it('honors caller cancellation while a PDF waits in the queue and while it parses', async () => {
    let destroyCalls = 0;
    let rejectLoad: ((reason: unknown) => void) | undefined;
    const hungOpener: PdfTaskOpener = async () => ({
      promise: new Promise((_resolve, reject) => {
        rejectLoad = reject;
      }),
      destroy: async () => {
        destroyCalls += 1;
        rejectLoad?.(new Error('destroyed'));
      },
    } as unknown as PdfLoadingTaskLike);
    const queuedOpener = vi.fn<PdfTaskOpener>();
    const activeController = new AbortController();
    const queuedController = new AbortController();

    const active = extractPdfDocumentText(buildMinimalPdf(['Active']), {
      signal: activeController.signal,
      openPdfTask: hungOpener,
    });
    const queued = extractPdfDocumentText(buildMinimalPdf(['Queued']), {
      signal: queuedController.signal,
      openPdfTask: queuedOpener,
    });
    const next = extractPdfDocumentText(buildMinimalPdf(['Next document']));

    queuedController.abort(new Error('queued cancelled'));
    await expect(queued).rejects.toThrow('queued cancelled');
    await vi.waitFor(() => expect(rejectLoad).toBeTypeOf('function'));
    activeController.abort(new Error('active cancelled'));
    await expect(active).rejects.toThrow('active cancelled');
    expect(destroyCalls).toBe(1);
    await expect(next).resolves.toEqual({ text: 'Next document', truncated: false, pageCount: 1 });
    expect(queuedOpener).not.toHaveBeenCalled();
  });
});
