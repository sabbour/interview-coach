import { EventEmitter } from 'node:events';
import { BrowserWindow as ElectronBrowserWindow } from 'electron';
import type { OnBeforeRequestListenerDetails, OnHeadersReceivedListenerDetails, WebRequest } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EmbeddedResearchBrowser, readBrowserPage } from './browser-page-reader';
import { fetchPublicWebPage, type BrowserPageReader } from './web-fetch';

type BeforeRequest = NonNullable<Parameters<WebRequest['onBeforeRequest']>[0]>;
type HeadersReceived = NonNullable<Parameters<WebRequest['onHeadersReceived']>[0]>;

const startUrl = 'https://public.example/start';
let beforeRequest: BeforeRequest | null;
let headersReceived: HeadersReceived | null;
let onLoad: (page: EventEmitter) => void | Promise<void>;
let panel: EventEmitter & { destroy: () => void };
let reader: BrowserPageReader;
const closePage = vi.fn();
const snapshot = vi.fn();
const loadedPage = vi.fn();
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
    contentView = { addChildView() {}, removeChildView() {} };
    webContents = { send() {}, isDestroyed() { return false; } };
    getContentBounds() { return { width: 480, height: 360 }; }
    loadURL = async () => {};
    isDestroyed() { return false; }
    destroy() { this.emit('closed'); }
  },
  WebContentsView: class {
    webContents = Object.assign(new EventEmitter(), {
      loadURL: async () => { loadedPage(); await onLoad(this.webContents); },
      setWindowOpenHandler() {}, setAudioMuted() {}, setWebRTCIPHandlingPolicy() {},
      executeJavaScriptInIsolatedWorld: snapshot,
      isLoadingMainFrame: () => false,
      isDestroyed: () => false,
      close: closePage,
    });
    setBounds() {}
    setVisible() {}
  },
  session: {
    fromPartition: () => Object.assign(new EventEmitter(), {
      setProxy: async () => {
        if (proxyDelay > 0) await new Promise((resolve) => setTimeout(resolve, proxyDelay));
      },
      setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
      clearStorageData: async () => {}, closeAllConnections: async () => {},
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
  return callback;
}

beforeEach(() => {
  loadedPage.mockClear();
  closePage.mockClear();
  snapshot.mockReset();
  onLoad = () => {};
  proxyDelay = 0;
  const owner = new ElectronBrowserWindow({} as never);
  const host = new EmbeddedResearchBrowser(owner);
  reader = (url, options) => readBrowserPage(url, options, host);
});

describe('isolated research browser', () => {
  it('settles rendered text after load and closes the page contents', async () => {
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
    expect(closePage).toHaveBeenCalledOnce();
  });

  it.each([
    [200, { 'Content-Type': ['application/pdf'] }, { kind: 'file', url: startUrl }],
    [200, { 'Content-Type': ['text/plain'], 'Content-Disposition': ['attachment; filename=notes.txt'] },
      { kind: 'file', url: startUrl }],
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
    expect(closePage).toHaveBeenCalledOnce();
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
    expect(closePage).toHaveBeenCalledOnce();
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
    expect(closePage).toHaveBeenCalledOnce();
  });

  it.each(['close', 'cancel', 'timeout'] as const)('destroys page contents on %s', async (action) => {
    const controller = new AbortController();
    onLoad = () => {
      if (action === 'close') panel.destroy();
      if (action === 'cancel') controller.abort();
    };
    await expect(fetchPublicWebPage(startUrl, { signal: controller.signal }, {
      readBrowserPage: reader, timeoutMs: action === 'timeout' ? 100 : 2_000,
    })).rejects.toMatchObject({ code: action === 'timeout' ? 'timeout' : 'cancelled' });
    expect(loadedPage).toHaveBeenCalledOnce();
    expect(closePage).toHaveBeenCalledOnce();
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
    expect(closePage).toHaveBeenCalledOnce();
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
    expect(closePage).toHaveBeenCalledOnce();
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

  it('serializes complete reads so an earlier view cannot be overwritten', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const secondUrl = 'https://public.example/second';
    let load = 0;
    onLoad = async (page) => {
      const url = ++load === 1 ? startUrl : secondUrl;
      await request(url);
      response(200, { 'content-type': ['text/html'] }, url);
      page.emit('did-finish-load');
      if (load === 1) await firstGate;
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
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(loadedPage).toHaveBeenCalledOnce();
    releaseFirst();

    await expect(first).resolves.toMatchObject({ text: 'First' });
    await expect(second).resolves.toMatchObject({ text: 'Second' });
    expect(closePage).toHaveBeenCalledTimes(2);
  });
});
