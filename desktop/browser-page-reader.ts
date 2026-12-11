import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserWindow, WebContents, WebContentsView } from 'electron';
import {
  abortError, checkWebRedirect, checkWebResponse, headerValue, MAX_WEB_REDIRECTS,
  normalizePublicWebUrl, PublicFetchError, raceWithSignal, resolvePublicAddress, webContentType,
  type BrowserPageReader,
} from './web-fetch';

type Snapshot = { text: string; title: string; url: string; truncated: boolean };
type BrowserResult = Awaited<ReturnType<BrowserPageReader>>;
type BrowserStatusState = 'loading' | 'reading' | 'complete' | 'partial' | 'error';

export type ResearchBrowserStatus = {
  readId: string;
  state: BrowserStatusState;
  url: string;
  title?: string;
  reason?: string;
  progress: 'indeterminate' | null;
};

export type ResearchBrowserBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
};

type ActiveRead = {
  id: string;
  view: WebContentsView;
  session: Electron.Session;
  controller: AbortController;
  result: Promise<BrowserResult>;
  resolve: (result: BrowserResult) => void;
  reject: (error: unknown) => void;
  settled: boolean;
  loaded: boolean;
  contentType: string;
  redirects: number;
  targetUrl: string;
  lastSnapshot: Snapshot | null;
  bounds: ResearchBrowserBounds | null;
  release: () => void;
};

const blockedResources = new Set(['image', 'media', 'font', 'object', 'ping', 'cspReport', 'webSocket']);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

function cleanReason(error: unknown) {
  return error instanceof PublicFetchError ? error.code : 'fetch_failed';
}

// One fixed, phone-like CSS-pixel viewport. Page events never resize the native view.
export const RESEARCH_BROWSER_VIEWPORT = Object.freeze({ width: 412, height: 800 });

export class EmbeddedResearchBrowser {
  // The current read. It stays displayed after it settles until close, endSetup, or the next read.
  private active: ActiveRead | null = null;
  // Aborted when practice starts so pending DNS, proxy, and navigation work stops.
  private setup = new AbortController();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly owner: BrowserWindow,
    private readonly onStatus: (status: ResearchBrowserStatus) => void = (status) => {
      if (!owner.isDestroyed() && !owner.webContents.isDestroyed()) {
        owner.webContents.send('researchBrowser.status', status);
      }
    },
  ) {
    owner.on('resize', () => this.reposition());
    owner.on('maximize', () => this.reposition());
    owner.on('unmaximize', () => this.reposition());
    owner.once('closed', () => this.dispose());
  }

  isActive(readId: string) {
    return this.active?.id === readId;
  }

  setBounds(readId: string, bounds: ResearchBrowserBounds) {
    const active = this.active;
    if (!active || active.id !== readId) return false;
    active.bounds = {
      x: Number(bounds.x),
      y: Number(bounds.y),
      width: Number(bounds.width),
      height: Number(bounds.height),
      visible: Boolean(bounds.visible),
    };
    this.applyBounds(active);
    return true;
  }

  close(readId: string) {
    if (!this.isActive(readId)) return false;
    this.dispose();
    return true;
  }

  closeActive(reason = 'cancelled') {
    const active = this.active;
    if (!active || active.settled) return;
    active.controller.abort(new PublicFetchError(reason === 'cancelled' ? 'cancelled' : 'fetch_failed'));
    this.fail(active, abortError(active.controller.signal));
  }

  // Setup owns the browser. Start practice cancels pending reads and removes the view.
  endSetup() {
    this.setup.abort(new PublicFetchError('browser_unavailable'));
    this.dispose();
  }

  beginSetup() {
    if (this.setup.signal.aborted) this.setup = new AbortController();
  }

  private dispose() {
    const active = this.active;
    if (!active) return;
    this.closeActive('cancelled');
    this.active = null;
    active.view.setVisible(false);
    if (!active.view.webContents.isDestroyed()) {
      active.view.webContents.close({ waitForBeforeUnload: false });
    }
    this.owner.contentView.removeChildView(active.view);
    active.session.webRequest.onBeforeRequest(null);
    active.session.webRequest.onHeadersReceived(null);
  }

  read: BrowserPageReader = (url, options) => {
    const read = this.queue.then(() => this.runRead(url, options));
    this.queue = read.catch(() => undefined);
    return read;
  };

  private runRead: BrowserPageReader = async (url, options) => {
    const setupSignal = this.setup.signal;
    if (this.owner.isDestroyed() || setupSignal.aborted) throw new PublicFetchError('browser_unavailable');
    if (options.signal.aborted) throw abortError(options.signal);
    this.dispose();

    const deadline = options.deadlineMs && options.deadlineMs > 0
      ? options.deadlineMs
      : 12_000;
    const deadlineController = new AbortController();
    const controller = new AbortController();
    let active: ActiveRead | null = null;
    const deadlineTimer = setTimeout(() => {
      if (active?.lastSnapshot?.text.trim()) {
        this.complete(active, {
          kind: 'page',
          ...active.lastSnapshot,
          contentType: active.contentType || 'text/html',
          redirects: active.redirects,
          partial: true,
          partialReason: 'deadline',
        }, 'partial');
        return;
      }
      if (active) {
        this.fail(active, new PublicFetchError(active.loaded ? 'empty_page' : 'timeout'));
        return;
      }
      deadlineController.abort(new PublicFetchError('timeout'));
    }, deadline);
    const runtimeSignal = AbortSignal.any([
      options.signal,
      controller.signal,
      deadlineController.signal,
      setupSignal,
    ]);
    const { session, WebContentsView } = await import('electron');
    const readId = randomUUID();
    const ses = session.fromPartition(`research-${readId}`, { cache: false });
    try {
      await raceWithSignal(ses.setProxy({ mode: 'direct' }), runtimeSignal);
      await resolvePublicAddress(url, runtimeSignal);
      if (runtimeSignal.aborted) throw abortError(runtimeSignal);
    } catch (error) {
      clearTimeout(deadlineTimer);
      throw error;
    }
    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false,
        plugins: false,
        backgroundThrottling: false,
        images: false,
      },
    });
    let resolve!: (result: BrowserResult) => void;
    let reject!: (error: unknown) => void;
    const result = new Promise<BrowserResult>((nextResolve, nextReject) => {
      resolve = nextResolve;
      reject = nextReject;
    });
    active = {
      id: readId,
      view,
      session: ses,
      controller,
      result,
      resolve,
      reject,
      settled: false,
      loaded: false,
      contentType: '',
      redirects: -1,
      targetUrl: url.href,
      lastSnapshot: null,
      bounds: null,
      release: () => clearTimeout(deadlineTimer),
    };
    this.active = active;
    this.owner.contentView.addChildView(view);
    view.setVisible(false);
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.webContents.setAudioMuted(true);
    view.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    view.webContents.on('before-input-event', (event) => event.preventDefault());
    view.webContents.on('before-mouse-event', (event) => event.preventDefault());
    view.webContents.on('login', (event, _request, _authInfo, callback) => {
      event.preventDefault();
      callback();
    });
    this.status(active, 'loading');

    const cleanupCaller = () => this.fail(active!, abortError(options.signal));
    options.signal.addEventListener('abort', cleanupCaller, { once: true });
    const cleanupSetup = () => this.fail(active!, abortError(setupSignal));
    setupSignal.addEventListener('abort', cleanupSetup, { once: true });
    active.release = () => {
      clearTimeout(deadlineTimer);
      options.signal.removeEventListener('abort', cleanupCaller);
      setupSignal.removeEventListener('abort', cleanupSetup);
    };

    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    ses.on('will-download', (event) => event.preventDefault());
    ses.webRequest.onBeforeRequest((request, callback) => {
      if (active.settled || blockedResources.has(request.resourceType)
        || !['GET', 'HEAD', 'POST', 'OPTIONS'].includes(request.method)) {
        callback({ cancel: true });
        return;
      }
      const main = request.resourceType === 'mainFrame';
      void (async () => {
        const target = normalizePublicWebUrl(request.url);
        if (main) {
          active.loaded = false;
          active.lastSnapshot = null;
          active.redirects += 1;
          if (active.redirects > MAX_WEB_REDIRECTS) throw new PublicFetchError('redirect_limit');
          if (active.redirects > 0) checkWebRedirect(target, options.blockedRedirectHosts);
          active.targetUrl = target.href;
          this.status(active, 'loading');
        }
        await resolvePublicAddress(target, runtimeSignal);
      })().then(
        () => callback({ cancel: active.settled || runtimeSignal.aborted }),
        (error: unknown) => {
          callback({ cancel: true });
          if (main) this.fail(active, error);
        },
      );
    });
    ses.webRequest.onHeadersReceived((details, callback) => {
      if (active.settled || runtimeSignal.aborted || details.resourceType !== 'mainFrame') {
        callback({ cancel: active.settled || runtimeSignal.aborted });
        return;
      }
      try {
        if (redirectStatuses.has(details.statusCode)) {
          if (!headerValue(details.responseHeaders ?? {}, 'location')) {
            throw new PublicFetchError('redirect_invalid');
          }
          callback({});
          return;
        }
        checkWebResponse(normalizePublicWebUrl(details.url), details.statusCode, active.redirects);
        active.contentType = webContentType(details.responseHeaders ?? {});
        if (/^\s*attachment\b/i.test(headerValue(details.responseHeaders ?? {}, 'content-disposition'))
          || (active.contentType
            && !active.contentType.startsWith('text/')
            && active.contentType !== 'application/xhtml+xml')) {
          callback({ cancel: true });
          this.complete(active, {
            kind: 'file',
            url: details.url,
            contentType: active.contentType,
            redirects: active.redirects,
          }, 'complete');
          return;
        }
        callback({});
      } catch (error) {
        callback({ cancel: true });
        this.fail(active, error);
      }
    });

    const guardNavigation = (event: {
      url: string;
      isMainFrame: boolean;
      preventDefault(): void;
    }) => {
      try {
        normalizePublicWebUrl(event.url);
      } catch (error) {
        event.preventDefault();
        if (event.isMainFrame) this.fail(active, error);
      }
    };
    view.webContents.on('will-frame-navigate', guardNavigation);
    view.webContents.on('will-redirect', guardNavigation);
    view.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) this.fail(active, new PublicFetchError('fetch_failed'));
    });
    view.webContents.on('render-process-gone', () => this.fail(active, new PublicFetchError('fetch_failed')));
    view.webContents.on('did-finish-load', () => {
      active.loaded = true;
      this.status(active, 'reading');
    });

    void this.poll(active, view.webContents, options.maxLength);
    void view.webContents.loadURL(url.href).catch((error) => {
      this.fail(active, error);
    });
    return result;
  };

  private status(
    active: ActiveRead,
    state: BrowserStatusState,
    reason?: string,
  ) {
    if (active.settled) return;
    this.onStatus({
      readId: active.id,
      state,
      url: active.targetUrl,
      ...(active.lastSnapshot?.title ? { title: active.lastSnapshot.title } : {}),
      ...(reason ? { reason } : {}),
      progress: state === 'loading' || state === 'reading' ? 'indeterminate' : null,
    });
  }

  private async poll(
    active: ActiveRead,
    contents: WebContents,
    maxLength: number,
  ) {
    let previousText = '';
    let stable = 0;
    while (!active.settled && !active.controller.signal.aborted) {
      await delay(250).catch(() => undefined);
      if (active.settled || !active.loaded || contents.isLoadingMainFrame()) {
        previousText = '';
        stable = 0;
        continue;
      }
      try {
        const snapshot = await contents.executeJavaScriptInIsolatedWorld(1001, [{
          code: `(() => {
            const text = document.body?.innerText.trim() ?? '';
            return { text: text.slice(0, ${maxLength}), title: document.title.trim().slice(0, 300),
              url: location.href, truncated: text.length > ${maxLength} };
          })()`,
        }]) as Snapshot;
        if (active.settled || !active.loaded || contents.isLoadingMainFrame()) continue;
        snapshot.url = normalizePublicWebUrl(snapshot.url).href;
        if (snapshot.url !== active.targetUrl) continue;
        active.targetUrl = snapshot.url;
        active.lastSnapshot = snapshot;
        this.status(active, 'reading');
        if (!snapshot.text) {
          previousText = '';
          stable = 0;
          continue;
        }
        stable = snapshot.text === previousText ? stable + 1 : 0;
        previousText = snapshot.text;
        if (stable >= 2) {
          this.complete(active, {
            kind: 'page',
            ...snapshot,
            contentType: active.contentType || 'text/html',
            redirects: active.redirects,
            partial: false,
          }, 'complete');
          return;
        }
      } catch (error) {
        this.fail(active, error);
        return;
      }
    }
  }

  private complete(
    active: ActiveRead,
    result: BrowserResult,
    state: 'complete' | 'partial',
  ) {
    if (!this.beginSettle(active)) return;
    this.onStatus({
      readId: active.id,
      state,
      url: result.url,
      ...(result.kind === 'page' && result.title ? { title: result.title } : {}),
      ...(state === 'partial' ? { reason: 'The page kept changing until the read deadline.' } : {}),
      progress: null,
    });
    active.resolve(result);
  }

  private fail(active: ActiveRead, error: unknown) {
    if (!this.beginSettle(active)) return;
    const reason = cleanReason(error);
    this.onStatus({
      readId: active.id,
      state: 'error',
      url: active.targetUrl,
      ...(active.lastSnapshot?.title ? { title: active.lastSnapshot.title } : {}),
      reason,
      progress: null,
    });
    active.reject(error instanceof PublicFetchError ? error : new PublicFetchError('fetch_failed'));
  }

  // Settling ends extraction only. The request handlers keep cancelling all traffic, and the
  // loaded page stays visible until dispose().
  private beginSettle(active: ActiveRead) {
    if (active.settled || this.active !== active) return false;
    active.settled = true;
    active.release();
    if (!active.view.webContents.isDestroyed()) active.view.webContents.stop();
    void Promise.allSettled([
      active.session.clearStorageData(),
      active.session.closeAllConnections(),
    ]);
    return true;
  }

  private reposition() {
    if (this.active) this.applyBounds(this.active);
  }

  private applyBounds(active: ActiveRead) {
    const requested = active.bounds;
    if (!requested) return;
    const content = this.owner.getContentBounds();
    const x = Math.max(0, Math.min(content.width - 1, Math.floor(requested.x)));
    const y = Math.max(0, Math.min(content.height - 1, Math.floor(requested.y)));
    active.view.setBounds({ x, y, ...RESEARCH_BROWSER_VIEWPORT });
    active.view.setVisible(requested.visible && Number.isFinite(x + y));
  }
}

export async function readBrowserPage(
  url: URL,
  options: Parameters<BrowserPageReader>[1],
  suppliedHost?: EmbeddedResearchBrowser,
): ReturnType<BrowserPageReader> {
  let host = suppliedHost;
  if (!host) {
    const { BrowserWindow } = await import('electron');
    const owner = BrowserWindow.getFocusedWindow?.() ?? BrowserWindow.getAllWindows?.()[0];
    if (!owner) throw new PublicFetchError('browser_unavailable');
    host = new EmbeddedResearchBrowser(owner);
  }
  return host.read(url, options);
}
