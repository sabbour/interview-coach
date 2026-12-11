import { EventEmitter } from 'node:events';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { BrowserWindow as ElectronBrowserWindow } from 'electron';
import type { OnBeforeRequestListenerDetails, OnHeadersReceivedListenerDetails, WebRequest } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EmbeddedResearchBrowser, readBrowserPage, RESEARCH_BROWSER_VIEWPORT, type ResearchBrowserStatus,
} from './browser-page-reader';
import { fetchPublicWebPage, WEB_FETCH_TIMEOUT_MS, type BrowserPageReader } from './web-fetch';

type BeforeRequest = NonNullable<Parameters<WebRequest['onBeforeRequest']>[0]>;
type HeadersReceived = NonNullable<Parameters<WebRequest['onHeadersReceived']>[0]>;

const startUrl = 'https://public.example/start';
let beforeRequest: BeforeRequest | null;
let headersReceived: HeadersReceived | null;
let onLoad: (page: EventEmitter, url: string) => void | Promise<void>;
let contents: EventEmitter;
let openWindow: (details: Pick<Electron.HandlerDetails, 'url' | 'disposition' | 'postBody'>) => unknown;
let panel: EventEmitter & { destroy: () => void };
let reader: BrowserPageReader;
let host: EmbeddedResearchBrowser;
const childViews = new Set<unknown>();
const viewBounds = vi.fn();
const viewVisible = vi.fn();
const stopPage = vi.fn();
const clearStorageData = vi.fn();
const closeAllConnections = vi.fn();
let statuses: ResearchBrowserStatus[] = [];
let onStatus: (status: ResearchBrowserStatus) => void = () => {};
const closePage = vi.fn();
const snapshot = vi.fn();
const isLoadingMainFrame = vi.fn(() => false);
const loadedPage = vi.fn();
const setProxy = vi.fn();
let proxyDelay = 0;

vi.mock('node:dns/promises', () => ({
  lookup: async (hostname: string) => [{
    address: hostname === 'private.example' ? '10.0.0.5' : '1.1.1.1', family: 4,
  }],
}));

vi.mock('electron', () => ({
  screen: {},
  BrowserWindow: class extends EventEmitter {
    constructor() { super(); panel = this; }
    contentView = {
      addChildView(view: unknown) { childViews.add(view); },
      removeChildView(view: unknown) { childViews.delete(view); },
    };
    webContents = { send() {}, isDestroyed() { return false; } };
    getContentBounds() { return { width: 480, height: 360 }; }
    loadURL = async () => {};
    isDestroyed() { return false; }
    destroy() { this.emit('closed'); }
  },
  WebContentsView: class {
    webContents = Object.assign(new EventEmitter(), {
      loadURL: async (url: string) => {
        loadedPage(url);
        contents = this.webContents;
        contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
        await onLoad(this.webContents, url);
      },
      setWindowOpenHandler: (handler: typeof openWindow) => { openWindow = handler; },
      setAudioMuted() {}, setWebRTCIPHandlingPolicy() {},
      getTitle: () => '',
      isLoadingMainFrame,
      debugger: {
        isAttached: () => true,
        sendCommand: async (method: string, params: { expression?: string; contextId?: number } = {}) => {
          if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
          if (method === 'Page.createIsolatedWorld') return { executionContextId: 1001 };
          if (method === 'Runtime.evaluate') {
            expect(params.contextId).toBe(1001);
            return { result: { value: await snapshot(params.expression) } };
          }
          throw new Error(`Unexpected debugger command: ${method}`);
        },
      },
      isDestroyed: () => false,
      close: (options: unknown) => {
        closePage(options);
        this.webContents.emit('destroyed');
      },
      stop: stopPage,
    });
    setBounds(bounds: unknown) { viewBounds(bounds); }
    setVisible(visible: boolean) { viewVisible(visible); }
  },
  session: {
    fromPartition: () => Object.assign(new EventEmitter(), {
      setProxy: async (config: unknown) => {
        setProxy(config);
        if (proxyDelay > 0) await new Promise((resolve) => setTimeout(resolve, proxyDelay));
      },
      setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
      clearStorageData, closeAllConnections,
      webRequest: {
        onBeforeRequest: (fn: BeforeRequest | null) => { beforeRequest = fn; },
        onHeadersReceived: (fn: HeadersReceived | null) => { headersReceived = fn; },
      },
    }),
  },
}));

function request(url: string, resourceType: OnBeforeRequestListenerDetails['resourceType'] = 'mainFrame') {
  return new Promise((resolve) => beforeRequest!({ url, resourceType, method: 'GET' } as OnBeforeRequestListenerDetails, resolve));
}

function response(statusCode: number, responseHeaders: Record<string, readonly string[]>, url = startUrl) {
  const callback = vi.fn();
  headersReceived!({ resourceType: 'mainFrame', statusCode, responseHeaders, url } as OnHeadersReceivedListenerDetails, callback);
  if (statusCode === 200 && !callback.mock.calls[0]?.[0]?.cancel) contents.emit('did-navigate', {}, url);
  return callback;
}

beforeEach(() => {
  loadedPage.mockClear();
  closePage.mockClear();
  stopPage.mockClear();
  clearStorageData.mockClear();
  closeAllConnections.mockClear();
  setProxy.mockClear();
  viewBounds.mockClear();
  viewVisible.mockClear();
  childViews.clear();
  snapshot.mockReset();
  isLoadingMainFrame.mockReturnValue(false);
  onLoad = () => {};
  proxyDelay = 0;
  const owner = new ElectronBrowserWindow({} as never);
  statuses = [];
  onStatus = () => {};
  host = new EmbeddedResearchBrowser(owner, (status) => {
    statuses.push(status);
    onStatus(status);
  });
  reader = (url, options) => readBrowserPage(url, options, host);
});

describe('isolated research browser', () => {
  it('settles rendered text after load and keeps the page on screen', async () => {
    onLoad = async (page) => {
      await request(startUrl);
      response(200, { 'Content-Type': ['text/html'] });
      page.emit('did-finish-load');
    };
    snapshot.mockResolvedValue({
      url: startUrl, text: 'Role details', title: 'Rendered title', truncated: false,
    }).mockResolvedValueOnce({ url: startUrl, text: 'Loading…', title: 'Title', truncated: false });
    await expect(fetchPublicWebPage(startUrl, {}, { readBrowserPage: reader }))
      .resolves.toMatchObject({ title: 'Rendered title', text: 'Role details', retrievalMethod: 'browser' });
    expect(closePage).not.toHaveBeenCalled();
    expect(stopPage).not.toHaveBeenCalled();
    expect(clearStorageData).not.toHaveBeenCalled();
    expect(closeAllConnections).not.toHaveBeenCalled();
    expect(childViews.size).toBe(1);
  });

  it('reads an Amazon Jobs page after DOM ready without waiting for its trackers', async () => {
    const url = 'https://www.amazon.jobs/en/jobs/123/principal-technical-product-manager';
    const text = 'Principal Technical Product Manager, Agentic AI';
    isLoadingMainFrame.mockReturnValue(true);
    onLoad = async (page) => {
      await request(url);
      response(200, { 'content-type': ['text/html'] }, url);
      page.emit('dom-ready');
      await request('https://metrics.example/pixel', 'image');
    };
    snapshot.mockResolvedValue({ url, text, title: 'Amazon Jobs', truncated: false });
    await expect(fetchPublicWebPage(url, {}, { readBrowserPage: reader, timeoutMs: 1_500 }))
      .resolves.toMatchObject({ text, retrievalMethod: 'browser' });
    expect(statuses.at(-1)).toMatchObject({ state: 'complete' });
    await expect(host.interact({ kind: 'snapshot' }, 100)).resolves.toMatchObject({ text });
    host.endSetup();
  });

  it.each([
    [200, { 'Content-Type': ['application/pdf'] }, { kind: 'file', url: startUrl }],
    [200, { 'Content-Type': ['text/plain'], 'Content-Disposition': ['attachment; filename=notes.txt'] },
      { kind: 'file', url: startUrl }],
    [200, { 'Content-Type': ['application/json; charset=utf-8'] },
      { kind: 'file', url: startUrl, contentType: 'application/json' }],
    [200, { 'Content-Type': ['application/atom+xml'] },
      { kind: 'file', url: startUrl, contentType: 'application/atom+xml' }],
    [403, { 'Content-Type': ['application/pdf'] }, { code: 'http_403' }],
  ] as const)('uses main-frame headers (HTTP %s) before opening a file or reading text', async (status, headers, expected) => {
    onLoad = async () => {
      await request(startUrl);
      response(status, headers);
    };
    const result = reader(new URL(startUrl), { maxLength: 100, signal: new AbortController().signal });
    if (status === 403) await expect(result).rejects.toMatchObject(expected);
    else await expect(result).resolves.toMatchObject(expected);
    expect(snapshot).not.toHaveBeenCalled();
    expect(closePage).not.toHaveBeenCalled();
  });

  it('blocks private subrequests and fails a private top-level redirect', async () => {
    const target = 'https://private.example/data';
    let subrequest: unknown;
    let redirect: unknown;
    onLoad = async () => {
      await request(startUrl);
      subrequest = await request(target, 'xhr');
      response(302, { location: [target] });
      redirect = await request(target);
    };
    await expect(fetchPublicWebPage(startUrl, {}, { readBrowserPage: reader }))
      .rejects.toMatchObject({ code: 'private_network_blocked' });
    expect(subrequest).toEqual({ cancel: true });
    expect(redirect).toEqual({ cancel: true });
    expect(closePage).not.toHaveBeenCalled();
  });

  it('stops after four redirects', async () => {
    onLoad = async () => {
      for (let hop = 0; hop <= 5; hop += 1) {
        const url = `${startUrl}/${hop}`;
        if (hop !== 0) response(302, { location: [url] });
        await request(url);
      }
    };
    await expect(fetchPublicWebPage(startUrl, {}, { readBrowserPage: reader }))
      .rejects.toMatchObject({ code: 'redirect_limit' });
    expect(closePage).not.toHaveBeenCalled();
  });

  it.each(['close', 'cancel', 'timeout'] as const)('ends the read on %s and destroys contents only on window close', async (action) => {
    const controller = new AbortController();
    onLoad = () => {
      if (action === 'close') panel.destroy();
      if (action === 'cancel') controller.abort();
    };
    await expect(fetchPublicWebPage(startUrl, { signal: controller.signal }, {
      readBrowserPage: reader, timeoutMs: action === 'timeout' ? 100 : 2_000,
    })).rejects.toMatchObject({ code: action === 'timeout' ? 'timeout' : 'cancelled' });
    expect(loadedPage).toHaveBeenCalledOnce();
    expect(closePage).toHaveBeenCalledTimes(action === 'close' ? 1 : 0);
  });

  it('does not turn a loaded blank page into evidence', async () => {
    onLoad = async (page) => {
      await request(startUrl);
      response(200, { 'content-type': ['text/html'] });
      page.emit('did-finish-load');
    };
    snapshot.mockResolvedValue({ url: startUrl, text: '', title: '', truncated: false });
    await expect(fetchPublicWebPage(startUrl, {}, { readBrowserPage: reader, timeoutMs: 550 }))
      .rejects.toMatchObject({ code: 'empty_page' });
    expect(closePage).not.toHaveBeenCalled();
  });

  it('returns the last accepted text as partial at the outer deadline', async () => {
    onLoad = async (page) => {
      await request(startUrl);
      response(200, { 'content-type': ['text/html'] });
      page.emit('did-finish-load');
    };
    let read = 0;
    snapshot.mockImplementation(async () => ({
      url: startUrl,
      text: `Changing source ${read += 1}`,
      title: 'Rendered title',
      truncated: false,
    }));
    await expect(fetchPublicWebPage(startUrl, {}, {
      readBrowserPage: reader,
      timeoutMs: 375,
    })).resolves.toMatchObject({
      text: 'Changing source 1',
      partial: true,
      partialReason: 'deadline',
      retrievalMethod: 'browser',
    });
    expect(closePage).not.toHaveBeenCalled();
  });

  it('includes proxy setup in the browser deadline', async () => {
    proxyDelay = 200;
    await expect(fetchPublicWebPage(startUrl, {}, {
      readBrowserPage: reader,
      timeoutMs: 50,
    })).rejects.toMatchObject({ code: 'timeout' });
    expect(loadedPage).not.toHaveBeenCalled();
    expect(closePage).not.toHaveBeenCalled();
  });

  it('expires each browser read at the default 12-second deadline', async () => {
    vi.useFakeTimers();
    const read = reader(new URL(startUrl), {
      maxLength: 100,
      signal: new AbortController().signal,
    });
    const result = expect(read).rejects.toMatchObject({ code: 'timeout' });
    try {
      await vi.waitFor(() => expect(loadedPage).toHaveBeenCalledOnce());
      await vi.advanceTimersByTimeAsync(WEB_FETCH_TIMEOUT_MS - 1);
      expect(closePage).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await result;
    } finally {
      vi.useRealTimers();
    }
  });

  it('serializes complete reads so an earlier view cannot be overwritten', async () => {
    let firstStarted!: () => void;
    const started = new Promise<void>((resolve) => { firstStarted = resolve; });
    const secondUrl = 'https://public.example/second';
    let load = 0;
    onLoad = async (page) => {
      const url = ++load === 1 ? startUrl : secondUrl;
      await request(url);
      response(200, { 'content-type': ['text/html'] }, url);
      page.emit('did-finish-load');
      if (load === 1) firstStarted();
    };
    snapshot.mockImplementation(async () => ({
      url: load === 1 ? startUrl : secondUrl,
      text: load === 1 ? 'First' : 'Second',
      title: 'Rendered',
      truncated: false,
    }));

    const first = reader(new URL(startUrl), {
      maxLength: 100,
      deadlineMs: 2_000,
      signal: new AbortController().signal,
    });
    const second = reader(new URL(secondUrl), {
      maxLength: 100,
      deadlineMs: 2_000,
      signal: new AbortController().signal,
    });
    await started;
    expect(loadedPage).toHaveBeenCalledOnce();

    await expect(first).resolves.toMatchObject({ text: 'First' });
    await expect(second).resolves.toMatchObject({ text: 'Second' });
    expect(closePage).toHaveBeenCalledOnce();
    expect(childViews.size).toBe(1);
  });

  it('counts queue wait inside each read deadline', async () => {
    const signal = new AbortController().signal;
    const first = reader(new URL(startUrl), { maxLength: 100, deadlineMs: 200, signal });
    const second = reader(new URL('https://public.example/second'), { maxLength: 100, deadlineMs: 100, signal });
    await expect(first).rejects.toMatchObject({ code: 'timeout' });
    await expect(second).rejects.toMatchObject({ code: 'timeout' });
    expect(loadedPage).toHaveBeenCalledOnce();
  });
});

describe('research browser panel lifecycle', () => {
  const loadPage = async (page: EventEmitter) => {
    await request(startUrl);
    response(200, { 'content-type': ['text/html'] });
    page.emit('did-finish-load');
  };

  it('lets the user interact and follow public links in the same live view after the read', async () => {
    const nextUrl = 'https://careers.example/role';
    const inPage = `${nextUrl}#interview`;
    onLoad = async (page, url) => {
      expect(await request(url)).toEqual({ cancel: false });
      response(200, { 'content-type': ['text/html'] }, url);
      page.emit('did-finish-load');
    };
    snapshot.mockResolvedValue({ url: startUrl, text: 'Role details', title: 'Rendered title', truncated: false });
    await expect(fetchPublicWebPage(startUrl, {}, { readBrowserPage: reader }))
      .resolves.toMatchObject({ text: 'Role details' });

    const last = statuses.at(-1)!;
    expect(last).toMatchObject({ state: 'complete', url: startUrl, title: 'Rendered title' });
    expect(host.isActive(last.readId)).toBe(true);
    expect(host.setBounds(last.readId, { x: 4, y: 8, width: 412, height: 800, visible: true })).toBe(true);
    expect(viewVisible).toHaveBeenLastCalledWith(true);
    expect(childViews.size).toBe(1);
    expect(closePage).not.toHaveBeenCalled();
    const preventDefault = vi.fn();
    contents.emit('before-input-event', { preventDefault });
    contents.emit('before-mouse-event', { preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
    for (const resource of ['xhr', 'image', 'font'] as const) {
      expect(await request(`${startUrl}/after-read`, resource)).toEqual({ cancel: false });
    }
    expect(await request(`${startUrl}/movie`, 'media')).toEqual({ cancel: true });
    expect(await request('https://private.example/data', 'xhr')).toEqual({ cancel: true });

    expect(openWindow({ url: 'http://public.example/', disposition: 'foreground-tab' })).toEqual({ action: 'deny' });
    expect(loadedPage).toHaveBeenCalledOnce();
    expect(openWindow({ url: nextUrl, disposition: 'foreground-tab' })).toEqual({ action: 'deny' });
    await vi.waitFor(() => expect(statuses.at(-1)?.url).toBe(nextUrl));
    expect(openWindow({ url: nextUrl, disposition: 'new-window' })).toEqual({ action: 'deny' });
    contents.emit('did-navigate-in-page', {}, inPage, true);
    contents.emit('page-title-updated', {}, 'Interview guide');
    expect(statuses.at(-1)).toMatchObject({ readId: last.readId, state: 'complete', url: inPage, title: 'Interview guide' });
    snapshot.mockResolvedValue({ url: inPage, text: 'Interview details', title: 'Interview guide', truncated: false });
    await expect(host.interact({ kind: 'snapshot' }, 200))
      .resolves.toMatchObject({ url: nextUrl, text: 'Interview details' });
    expect(await request('https://private.example/next')).toEqual({ cancel: true });
    expect(setProxy).toHaveBeenCalledWith({
      proxyRules: expect.stringMatching(/^http=127\.0\.0\.1:\d+;https=127\.0\.0\.1:\d+$/),
      proxyBypassRules: '<-loopback>',
    });
    const proxyPort = Number((setProxy.mock.calls[0]![0] as { proxyRules: string })
      .proxyRules.match(/127\.0\.0\.1:(\d+)/)?.[1]);
    const socket = createConnection({ host: '127.0.0.1', port: proxyPort });
    const data = once(socket, 'data');
    socket.write('CONNECT private.example:443 HTTP/1.1\r\n\r\n');
    await expect(data).resolves.toEqual([expect.any(Buffer)]);
    socket.destroy();
    expect((await data)[0].toString()).toContain('502 Bad Gateway');
    expect(childViews.size).toBe(1);

    expect(host.close(last.readId)).toBe(true);
    expect(closePage).toHaveBeenCalledOnce();
    expect(childViews.size).toBe(0);
    expect(viewVisible).toHaveBeenLastCalledWith(false);
    expect(host.isActive(last.readId)).toBe(false);
  });

  it('returns fresh refs and text after clicking, scrolling, and navigating', async () => {
    const nextUrl = 'https://careers.example/role';
    onLoad = loadPage;
    let page = { url: startUrl, text: 'Open role', refs: [{ ref: 'first-1', label: 'Read more' }] };
    snapshot.mockImplementation(async (code: string) => {
      const action = JSON.parse(code.match(/const action = (.+);/)![1]);
      if (action.kind === 'click' && action.target === 'first-1') {
        page = { ...page, text: 'First expanded detail.', refs: [{ ref: 'first-2', label: 'View role' }] };
        return true;
      }
      if (action.kind === 'click' && action.target === 'View role') {
        contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
        expect(await request(nextUrl)).toEqual({ cancel: false });
        response(200, { 'content-type': ['text/html'] }, nextUrl);
        contents.emit('did-finish-load');
        page = { url: nextUrl, text: 'Interview details.', refs: [] };
        return true;
      }
      if (action.kind === 'scroll' && action.direction === 'down') {
        page = { ...page, text: 'Newly visible details.', refs: [{ ref: 'next-1', label: 'Next' }] };
        return true;
      }
      return action.kind === 'snapshot' ? { ...page, title: 'Rendered', truncated: false } : false;
    });
    await expect(fetchPublicWebPage(startUrl, {}, { readBrowserPage: reader })).resolves.toMatchObject(page);
    await expect(host.interact({ kind: 'click', target: 'first-1' }, 200))
      .resolves.toMatchObject({ url: startUrl, text: 'First expanded detail.' });
    await expect(host.interact({ kind: 'click', target: 'View role' }, 200))
      .resolves.toMatchObject({ url: nextUrl, text: 'Interview details.' });
    await expect(host.interact({ kind: 'scroll', direction: 'down' }, 200))
      .resolves.toMatchObject({ text: 'Newly visible details.', refs: [{ ref: 'next-1', label: 'Next' }] });
    await expect(host.interact({ kind: 'snapshot' }, 200)).resolves.toMatchObject(page);
  });

  it.each([
    ['complete', { text: 'Role details' }, 2_000],
    ['partial', { changing: true }, 375],
    ['error', { text: '' }, 550],
  ] as const)('keeps one fixed 412x800 view through loading, reading, and %s', async (final, page, timeoutMs) => {
    onLoad = loadPage;
    let read = 0;
    snapshot.mockImplementation(async () => ({
      url: startUrl,
      text: 'changing' in page ? `Changing ${read += 1}` : page.text,
      title: 'Rendered title',
      truncated: false,
    }));
    let size = 100;
    onStatus = (status) => {
      size += 137;
      host.setBounds(status.readId, { x: 10, y: 20, width: size, height: size * 2, visible: true });
      panel.emit('resize');
    };
    await fetchPublicWebPage(startUrl, {}, { readBrowserPage: reader, timeoutMs }).catch(() => undefined);

    expect(new Set(statuses.map((status) => status.state))).toEqual(new Set(['loading', 'reading', final]));
    expect(viewBounds.mock.calls.length).toBeGreaterThan(3);
    for (const [bounds] of viewBounds.mock.calls) {
      expect(bounds).toEqual({ x: 10, y: 20, ...RESEARCH_BROWSER_VIEWPORT });
    }
    expect(RESEARCH_BROWSER_VIEWPORT).toEqual({ width: 412, height: 800 });
    expect(childViews.size).toBe(1);
  });

  it('removes the Setup view and stops all browser work when practice starts', async () => {
    onLoad = loadPage;
    snapshot.mockResolvedValue({ url: startUrl, text: 'Role details', title: 'Rendered title', truncated: false });
    await fetchPublicWebPage(startUrl, {}, { readBrowserPage: reader });
    host.setBounds(statuses.at(-1)!.readId, { x: 0, y: 0, width: 412, height: 800, visible: true });
    expect(childViews.size).toBe(1);

    host.endSetup();
    expect(childViews.size).toBe(0);
    expect(closePage).toHaveBeenCalledOnce();
    expect(viewVisible).toHaveBeenLastCalledWith(false);
    await vi.waitFor(() => expect(beforeRequest).toBeNull());
    expect(clearStorageData).toHaveBeenCalledOnce();
    expect(closeAllConnections).toHaveBeenCalledOnce();
    await expect(host.interact({ kind: 'snapshot' }, 200)).rejects.toMatchObject({ code: 'browser_unavailable' });

    loadedPage.mockClear();
    await expect(fetchPublicWebPage('https://public.example/next', {}, { readBrowserPage: reader }))
      .rejects.toMatchObject({ code: 'browser_unavailable' });
    expect(loadedPage).not.toHaveBeenCalled();
    expect(childViews.size).toBe(0);
  });

  it('cancels a pending navigation when practice starts', async () => {
    let navigating!: () => void;
    const started = new Promise<void>((resolve) => { navigating = resolve; });
    onLoad = () => {
      navigating();
      return new Promise<void>(() => {});
    };
    const pending = fetchPublicWebPage(startUrl, {}, { readBrowserPage: reader });
    await started;
    expect(childViews.size).toBe(1);

    host.endSetup();
    await expect(pending).rejects.toMatchObject({ code: 'browser_unavailable' });
    expect(childViews.size).toBe(0);
    expect(closePage).toHaveBeenCalledOnce();

    host.beginSetup();
    onLoad = loadPage;
    snapshot.mockResolvedValue({ url: startUrl, text: 'Next setup', title: 'Next', truncated: false });
    await expect(fetchPublicWebPage(startUrl, {}, { readBrowserPage: reader }))
      .resolves.toMatchObject({ text: 'Next setup' });
  });

  it('does not let an old tool session interact with a different session or reopen after Clear Setup', async () => {
    onLoad = loadPage;
    snapshot.mockResolvedValue({ url: startUrl, text: 'Role details', title: 'Title', truncated: false });
    const setup = host.forSetup()!;
    const research = host.forSetup()!;
    await fetchPublicWebPage(startUrl, {}, { readBrowserPage: research.read });
    await expect(setup.interact({ kind: 'snapshot' }, 100)).rejects.toMatchObject({ code: 'browser_unavailable' });
    await expect(research.interact({ kind: 'snapshot' }, 100)).resolves.toMatchObject({ text: 'Role details' });

    host.endSetup();
    expect(host.forSetup()).toBeUndefined();
    host.beginSetup();
    await expect(fetchPublicWebPage(startUrl, {}, { readBrowserPage: research.read }))
      .rejects.toMatchObject({ code: 'browser_unavailable' });
    expect(loadedPage).toHaveBeenCalledOnce();
  });

  it('does not let a stale scoped read replace a newer browser scope', async () => {
    proxyDelay = 50;
    const stale = host.forSetup()!;
    const staleRead = fetchPublicWebPage(startUrl, {}, { readBrowserPage: stale.read });
    await vi.waitFor(() => expect(setProxy).toHaveBeenCalledOnce());

    onLoad = loadPage;
    snapshot.mockResolvedValue({
      url: startUrl,
      text: 'Current role details',
      title: 'Current role',
      truncated: false,
    });
    const current = host.forSetup()!;
    const currentRead = fetchPublicWebPage(startUrl, {}, { readBrowserPage: current.read });

    await expect(staleRead).rejects.toMatchObject({ code: 'browser_unavailable' });
    await expect(currentRead).resolves.toMatchObject({ text: 'Current role details' });
    expect(loadedPage).toHaveBeenCalledOnce();
    expect(childViews.size).toBe(1);
    await expect(current.interact({ kind: 'snapshot' }, 100))
      .resolves.toMatchObject({ text: 'Current role details' });
  });

  it('keeps one browser per Setup conversation and captures only pages the user acts on', async () => {
    onLoad = loadPage;
    snapshot.mockResolvedValue({ url: startUrl, text: 'Role details', title: 'Role', truncated: false });
    const explored = vi.fn();
    host.onExplore = explored;
    const setup = host.forSetup('conv-1')!;
    await fetchPublicWebPage(startUrl, {}, { readBrowserPage: setup.read });
    expect(host.forSetup('conv-1')).toBe(setup);
    expect(childViews.size).toBe(1);

    contents.emit('did-navigate-in-page', {}, startUrl, true);
    await new Promise((resolve) => setTimeout(resolve, 1_400));
    expect(explored).not.toHaveBeenCalled();

    snapshot.mockResolvedValue({ url: startUrl, text: 'Prep details', title: 'PM-T Interview Prep', truncated: false });
    contents.emit('input-event', {}, { type: 'mouseUp' });
    await vi.waitFor(() => expect(explored).toHaveBeenCalledWith('conv-1', expect.objectContaining({
      url: startUrl, title: 'PM-T Interview Prep', text: 'Prep details',
    })), { timeout: 3_000 });

    let page = { url: startUrl, text: 'Prep details', refs: [{ ref: 'agent-1', label: 'Next' }] };
    snapshot.mockImplementation(async (code: string) => {
      const action = JSON.parse(code.match(/const action = (.+);/)![1]);
      if (action.kind === 'click') {
        page = { ...page, text: 'Agent page' };
        contents.emit('did-navigate-in-page', {}, startUrl, true);
        return true;
      }
      return { ...page, title: 'Prep', truncated: false };
    });
    contents.emit('did-navigate-in-page', {}, startUrl, true);
    await new Promise((resolve) => setTimeout(resolve, 1_400));
    contents.emit('input-event', {}, { type: 'mouseUp' });
    await expect(setup.interact({ kind: 'click', target: 'agent-1' }, 200)).resolves.toMatchObject({ text: 'Agent page' });
    await new Promise((resolve) => setTimeout(resolve, 1_400));
    expect(explored).toHaveBeenCalledOnce();

    contents.emit('input-event', {}, { type: 'keyUp' });
    await vi.waitFor(() => expect(explored).toHaveBeenLastCalledWith('conv-1', expect.objectContaining({
      text: 'Agent page',
    })), { timeout: 3_000 });
    expect(explored).toHaveBeenCalledTimes(2);

    expect(host.forSetup('conv-2')).not.toBe(setup);
    expect(childViews.size).toBe(0);
    await expect(setup.interact({ kind: 'snapshot' }, 100)).rejects.toMatchObject({ code: 'browser_unavailable' });
  });
});