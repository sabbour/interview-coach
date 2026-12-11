import { randomUUID } from 'node:crypto';
import { connect, createServer, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserWindow, WebContentsView } from 'electron';
import {
  abortError, checkWebRedirect, checkWebResponse, headerValue, MAX_WEB_REDIRECTS,
  normalizePublicWebUrl, PublicFetchError, raceWithSignal, resolvePublicAddress, WEB_FETCH_TIMEOUT_MS, webContentType,
  type BrowserPageReader, type PublicPageResult,
} from './web-fetch';

type Snapshot = Pick<PublicPageResult, 'text' | 'title' | 'url' | 'truncated' | 'refs'>;
export type BrowserAction =
  | { kind: 'snapshot' }
  | { kind: 'click'; target: string }
  | { kind: 'scroll'; direction: 'up' | 'down' };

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
  scope?: symbol;
  view: WebContentsView;
  session: Electron.Session;
  controller: AbortController;
  resolve: (result: BrowserResult) => void;
  reject: (error: unknown) => void;
  settled: boolean;
  loaded: boolean;
  navigation: number;
  contentType: string;
  redirects: number;
  requestedUrl: string;
  targetUrl: string;
  pageUrl: string;
  title: string;
  state: BrowserStatusState;
  reason?: string;
  navigationError?: unknown;
  lastSnapshot: Snapshot | null;
  // Set by a real mouse or key input after the read settles. Agent actions and captures clear it.
  userInput: boolean;
  bounds: ResearchBrowserBounds | null;
  release: () => void;
  closeProxy: () => void;
};

const blockedResources = new Set(['media', 'object', 'ping', 'cspReport', 'webSocket']);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

function cleanReason(error: unknown) {
  return error instanceof PublicFetchError ? error.code : 'fetch_failed';
}

// One fixed, phone-like CSS-pixel viewport. Page events never resize the native view.
export const RESEARCH_BROWSER_VIEWPORT = Object.freeze({ width: 412, height: 800 });

async function publicEgressProxy(signal: AbortSignal) {
  const clients = new Set<Socket>();
  const upstreams = new Set<Socket>();
  const server = createServer((client) => {
    clients.add(client);
    let upstream: Socket | null = null;
    client.once('close', () => {
      clients.delete(client);
      upstream?.destroy();
    });
    client.once('error', () => upstream?.destroy());
    let request = '';
    const deny = (status = 502) => {
      client.end(`HTTP/1.1 ${status} Bad Gateway\r\nConnection: close\r\n\r\n`);
    };
    const read = (chunk: Buffer) => {
      request += chunk.toString('latin1');
      const end = request.indexOf('\r\n\r\n');
      if (end < 0) {
        if (request.length > 8_192) deny(431);
        return;
      }
      client.off('data', read);
      const first = request.slice(0, request.indexOf('\r\n'));
      const match = /^CONNECT (\[[^\]]+\]|[^:]+):(\d+) HTTP\/1\.1$/i.exec(first);
      if (!match || match[2] !== '443') {
        deny();
        return;
      }
      const remainder = Buffer.from(request.slice(end + 4), 'latin1');
      void (async () => {
        let target: URL;
        try {
          target = normalizePublicWebUrl(`https://${match[1]}:${match[2]}/`);
        } catch {
          deny();
          return;
        }
        let address: Awaited<ReturnType<typeof resolvePublicAddress>>;
        try {
          address = await resolvePublicAddress(target, signal);
        } catch {
          deny();
          return;
        }
        if (client.destroyed || signal.aborted) return;
        const peer = connect({ host: address.address, port: 443, family: address.family });
        upstream = peer;
        upstreams.add(peer);
        peer.setTimeout(10_000, () => peer.destroy());
        peer.once('error', () => {
          client.destroy();
          peer.destroy();
        });
        peer.once('close', () => {
          upstreams.delete(peer);
          client.destroy();
        });
        peer.once('connect', () => {
          peer.setTimeout(0);
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n', () => {
            if (client.destroyed) {
              peer.destroy();
              return;
            }
            if (remainder.length) peer.write(remainder);
            peer.pipe(client);
            client.pipe(peer);
          });
        });
      })();
    };
    client.on('data', read);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  server.unref();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const socket of clients) socket.destroy();
    for (const socket of upstreams) socket.destroy();
    server.close();
  };
  signal.addEventListener('abort', close, { once: true });
  return {
    address: server.address(),
    close: () => {
      signal.removeEventListener('abort', close);
      close();
    },
  };
}

export class EmbeddedResearchBrowser {
  // The current read. It stays displayed after it settles until close, endSetup, or the next read.
  private active: ActiveRead | null = null;
  // Aborted when practice starts so pending DNS, proxy, and navigation work stops.
  private setup = new AbortController();
  private setupScope: symbol | undefined;
  // One reader per Setup conversation, so research and Setup turns share one browser view.
  private setupReader?: {
    id: string;
    scope: symbol;
    reader: {
      read: BrowserPageReader;
      interact: (action: BrowserAction, maxLength: number, caller?: AbortSignal) => Promise<PublicPageResult>;
    };
  };
  // Receives the page the user settles on after clicks or navigation in a Setup conversation.
  onExplore?: (conversationId: string, page: Snapshot & { url: string }) => void;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly owner: BrowserWindow,
    private readonly onStatus: ((status: ResearchBrowserStatus) => void) | null = (status) => {
      if (!owner.isDestroyed() && !owner.webContents.isDestroyed()) {
        owner.webContents.send('researchBrowser.status', status);
      }
    },
  ) {
    if (onStatus) {
      owner.on('resize', () => this.reposition());
      owner.on('maximize', () => this.reposition());
      owner.on('unmaximize', () => this.reposition());
      owner.once('closed', () => this.dispose());
    }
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

  // Setup owns the browser. Start practice cancels pending reads and removes the view.
  endSetup() {
    this.setupScope = undefined;
    this.setup.abort(new PublicFetchError('browser_unavailable'));
    this.dispose();
  }

  beginSetup() {
    this.setupScope = undefined;
    if (this.setup.signal.aborted) this.setup = new AbortController();
  }

  get setupSignal() {
    return this.setup.signal;
  }

  forSetup(conversationId?: string) {
    const signal = this.setupSignal;
    if (signal.aborted) return undefined;
    const cached = this.setupReader;
    if (conversationId && cached?.id === conversationId && cached.scope === this.setupScope) return cached.reader;
    const scope = Symbol();
    this.setupScope = scope;
    if (this.active && this.active.scope !== scope) this.dispose();
    const read: BrowserPageReader = (url, options) => {
      const queuedAt = Date.now();
      return this.enqueue(() => this.runRead(url, options, signal, queuedAt, scope));
    };
    const reader = {
      read,
      interact: (action: BrowserAction, maxLength: number, caller?: AbortSignal) =>
        this.interact(action, maxLength, caller, scope),
    };
    this.setupReader = conversationId ? { id: conversationId, scope, reader } : undefined;
    return reader;
  }

  private dispose() {
    const active = this.active;
    if (!active) return;
    active.controller.abort(new PublicFetchError('cancelled'));
    this.fail(active, abortError(active.controller.signal));
    this.active = null;
    active.view.setVisible(false);
    if (this.onStatus && !this.owner.isDestroyed()) this.owner.contentView.removeChildView(active.view);
    const releaseSession = () => {
      void Promise.allSettled([active.session.clearStorageData(), active.session.closeAllConnections()]).then(() => {
        active.session.webRequest.onBeforeRequest(null);
        active.session.webRequest.onHeadersReceived(null);
      });
    };
    const contents = active.view.webContents;
    if (contents.isDestroyed()) releaseSession();
    else {
      contents.once('destroyed', releaseSession);
      contents.close({ waitForBeforeUnload: false });
    }
    active.closeProxy();
  }

  read: BrowserPageReader = (url, options) => {
    const setupSignal = this.setup.signal;
    const queuedAt = Date.now();
    return this.enqueue(() => this.runRead(url, options, setupSignal, queuedAt));
  };

  private enqueue<T>(run: () => Promise<T>) {
    const next = this.queue.then(run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async runRead(
    url: URL, options: Parameters<BrowserPageReader>[1], setupSignal: AbortSignal, queuedAt: number, scope?: symbol,
  ): Promise<BrowserResult> {
    if (this.owner.isDestroyed() || setupSignal.aborted) throw new PublicFetchError('browser_unavailable');
    if (options.signal.aborted) throw abortError(options.signal);
    this.assertSetupScope(scope);
    // The deadline starts when the read is queued, so queued reads cannot add up past one deadline.
    const deadline = (options.deadlineMs && options.deadlineMs > 0 ? options.deadlineMs : WEB_FETCH_TIMEOUT_MS)
      - (Date.now() - queuedAt);
    if (deadline <= 0) throw new PublicFetchError('timeout');
    url = normalizePublicWebUrl(url.href);
    this.dispose();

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
    const lifetimeSignal = AbortSignal.any([controller.signal, setupSignal]);
    const proxy = await publicEgressProxy(lifetimeSignal);
    if (scope && scope !== this.setupScope) {
      proxy.close();
      clearTimeout(deadlineTimer);
      throw new PublicFetchError('browser_unavailable');
    }
    if (!proxy.address || typeof proxy.address === 'string') {
      proxy.close();
      throw new PublicFetchError('fetch_failed');
    }
    const { session, WebContentsView } = await import('electron');
    if (scope && scope !== this.setupScope) {
      proxy.close();
      clearTimeout(deadlineTimer);
      throw new PublicFetchError('browser_unavailable');
    }
    const readId = randomUUID();
    const ses = session.fromPartition(`research-${readId}`, { cache: false });
    try {
      const proxyUrl = `127.0.0.1:${proxy.address.port}`;
      await raceWithSignal(ses.setProxy({
        proxyRules: `http=${proxyUrl};https=${proxyUrl}`,
        proxyBypassRules: '<-loopback>',
      }), runtimeSignal);
      await resolvePublicAddress(url, runtimeSignal);
      if (this.owner.isDestroyed()) throw new PublicFetchError('browser_unavailable');
      if (runtimeSignal.aborted) throw abortError(runtimeSignal);
      this.assertSetupScope(scope);
    } catch (error) {
      proxy.close();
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
      scope,
      view,
      session: ses,
      controller,
      resolve,
      reject,
      settled: false,
      loaded: false,
      navigation: 0,
      contentType: '',
      redirects: -1,
      requestedUrl: url.href,
      targetUrl: url.href,
      pageUrl: '',
      title: '',
      state: 'loading',
      lastSnapshot: null,
      userInput: false,
      bounds: null,
      release: () => clearTimeout(deadlineTimer),
      closeProxy: proxy.close,
    };
    this.active = active;
    if (this.onStatus) this.owner.contentView.addChildView(view);
    else view.setBounds({ x: 0, y: 0, ...RESEARCH_BROWSER_VIEWPORT });
    view.setVisible(false);
    const contents = view.webContents;
    contents.setAudioMuted(true);
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    contents.on('login', (event, _request, _authInfo, callback) => {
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
    const rejectNavigation = (error: unknown) => {
      active.navigationError = error;
      this.fail(active, error);
    };
    const publicTarget = (rawUrl: string, checkHost: boolean) => {
      const target = normalizePublicWebUrl(rawUrl);
      if (checkHost) checkWebRedirect(target, options.blockedRedirectHosts);
      return target;
    };
    contents.setWindowOpenHandler(({ url: target, disposition, postBody }) => {
      if (!lifetimeSignal.aborted && !postBody) {
        try {
          publicTarget(target, true);
          setImmediate(() => {
            if (!lifetimeSignal.aborted && !contents.isDestroyed()) void contents.loadURL(target).catch(() => {});
          });
        } catch (error) {
          rejectNavigation(error);
        }
      }
      return { action: 'deny' };
    });
    contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (!isMainFrame || isSameDocument) return;
      active.navigationError = undefined;
      active.redirects = -1;
      active.navigation += 1;
      active.loaded = false;
      active.lastSnapshot = null;
    });
    ses.webRequest.onBeforeRequest((request, callback) => {
      if (lifetimeSignal.aborted || blockedResources.has(request.resourceType)
        || !['GET', 'HEAD', 'POST', 'OPTIONS'].includes(request.method)) {
        callback({ cancel: true });
        return;
      }
      const main = request.resourceType === 'mainFrame';
      void (async () => {
        const target = publicTarget(request.url, main);
        if (main) {
          active.loaded = false;
          active.lastSnapshot = null;
          active.redirects += 1;
          if (active.redirects > MAX_WEB_REDIRECTS) throw new PublicFetchError('redirect_limit');
          active.targetUrl = target.href;
          if (!active.settled) this.status(active, 'loading');
        }
        await resolvePublicAddress(target, lifetimeSignal);
      })().then(
        () => callback({ cancel: lifetimeSignal.aborted }),
        (error: unknown) => {
          callback({ cancel: true });
          if (main) rejectNavigation(error);
        },
      );
    });
    ses.webRequest.onHeadersReceived((details, callback) => {
      if (lifetimeSignal.aborted || details.resourceType !== 'mainFrame') {
        callback({ cancel: lifetimeSignal.aborted });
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
          if (active.settled) {
            rejectNavigation(new PublicFetchError('unsupported_content_type'));
            return;
          }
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
        rejectNavigation(error);
      }
    });

    const guardNavigation = (event: {
      url: string;
      isMainFrame: boolean;
      preventDefault(): void;
    }) => {
      try {
        publicTarget(event.url, event.isMainFrame);
      } catch (error) {
        event.preventDefault();
        if (event.isMainFrame) rejectNavigation(error);
      }
    };
    contents.on('will-frame-navigate', guardNavigation);
    contents.on('will-redirect', guardNavigation);
    contents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) rejectNavigation(new PublicFetchError('fetch_failed'));
    });
    contents.on('render-process-gone', () => rejectNavigation(new PublicFetchError('fetch_failed')));
    const navigated = (pageUrl: string) => {
      try {
        publicTarget(pageUrl, true);
        active.pageUrl = new URL(pageUrl).href;
        active.targetUrl = active.pageUrl;
        this.status(active);
      } catch {
        // An error document is not a source.
        active.pageUrl = '';
      }
    };
    let exploreTimer: ReturnType<typeof setTimeout> | undefined;
    // After the first read settles and the user acts in the page, capture the page once it is quiet.
    const explore = () => {
      if (!active.settled || !active.userInput || !this.onExplore) return;
      clearTimeout(exploreTimer);
      exploreTimer = setTimeout(() => {
        void this.enqueue(() => this.captureExplored(active, options.maxLength)).catch(() => undefined);
      }, 1_200);
    };
    contents.on('did-navigate', (_event, pageUrl) => {
      active.title = contents.getTitle().trim().slice(0, 300);
      navigated(pageUrl);
    });
    contents.on('did-navigate-in-page', (_event, pageUrl, isMainFrame) => {
      if (!isMainFrame) return;
      navigated(pageUrl);
      explore();
    });
    // Agent clicks run in page script and send no input event, so only the user sets userInput.
    contents.on('input-event', (_event, input) => {
      if ((input.type !== 'mouseUp' && input.type !== 'keyUp') || !active.settled) return;
      active.userInput = true;
      explore();
    });
    contents.on('page-title-updated', (_event, title) => {
      active.title = title.trim().slice(0, 300);
      this.status(active);
    });
    const markLoaded = () => {
      if (active.loaded) return;
      active.loaded = true;
      if (!active.settled) this.status(active, 'reading');
      else if (active.pageUrl && !active.navigationError) {
        this.status(active, 'complete');
        explore();
      }
    };
    contents.on('dom-ready', markLoaded);
    contents.on('did-finish-load', markLoaded);

    void this.poll(active, options.maxLength);
    void contents.loadURL(url.href).catch(rejectNavigation);
    return result;
  }

  private status(
    active: ActiveRead,
    state = active.state,
    reason = state === active.state ? active.reason : undefined,
  ) {
    if (this.active !== active) return;
    active.state = state;
    active.reason = reason;
    this.onStatus?.({
      readId: active.id,
      state,
      url: active.settled && active.pageUrl ? active.pageUrl : active.targetUrl,
      ...(active.title ? { title: active.title } : {}),
      ...(reason ? { reason } : {}),
      progress: state === 'loading' || state === 'reading' ? 'indeterminate' : null,
    });
  }

  private async readDom(active: ActiveRead, maxLength: number, action?: BrowserAction): Promise<Snapshot | boolean | undefined> {
    const navigation = active.navigation;
    const pageUrl = active.pageUrl;
    const debug = active.view.webContents.debugger;
    // Electron's isolated-world helper waits for loading to stop, even after dom-ready.
    if (!debug.isAttached()) debug.attach();
    const { frameTree } = await debug.sendCommand('Page.getFrameTree');
    const { executionContextId } = await debug.sendCommand('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id, worldName: 'interview-coach-research',
    });
    if (active.navigation !== navigation || !active.loaded) return;
    const { result, exceptionDetails } = await debug.sendCommand('Runtime.evaluate', {
      contextId: executionContextId,
      returnByValue: true,
      expression: `(() => {
        if (location.href !== ${JSON.stringify(pageUrl)}) return;
        const action = ${JSON.stringify(action ?? { kind: 'snapshot' })};
        if (action.kind === 'scroll') {
          const distance = Math.round(innerHeight * 0.8) * (action.direction === 'up' ? -1 : 1);
          for (let node = document.elementFromPoint(innerWidth / 2, innerHeight / 2); node; node = node.parentElement) {
            if (/^(auto|scroll)$/.test(getComputedStyle(node).overflowY)
              && (distance < 0 ? node.scrollTop > 0 : node.scrollTop + node.clientHeight < node.scrollHeight)) {
              node.scrollBy({ top: distance, behavior: 'instant' });
              return true;
            }
          }
          window.scrollBy({ top: distance, behavior: 'instant' });
          return true;
        }
        const refs = globalThis.researchRefs ??= { prefix: crypto.randomUUID().slice(0, 8), ids: new WeakMap(), count: 0 };
        const controls = [];
        for (const node of document.querySelectorAll('a[href], button, summary, [role="button"], [role="tab"], [role="link"], input[type="button"], input[type="submit"]')) {
          if (!(node instanceof HTMLElement) || node.matches(':disabled, [aria-disabled="true"]')
            || !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
          if (node instanceof HTMLAnchorElement && (node.protocol !== 'https:' || node.hasAttribute('download'))) continue;
          const rect = node.getBoundingClientRect();
          const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
          const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
          if (left >= right || top >= bottom
            || !node.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))) continue;
          const label = (node.getAttribute('aria-label') || node.innerText || node.value || node.title
            || node.querySelector('img')?.alt || '').replace(/\\s+/g, ' ').trim().slice(0, 100);
          if (!label) continue;
          if (!refs.ids.has(node)) refs.ids.set(node, refs.prefix + '-' + ++refs.count);
          controls.push({ node, ref: refs.ids.get(node), label });
          if (controls.length >= 32) break;
        }
        if (action.kind === 'click') {
          const matches = controls.filter(({ ref, label }) => ref === action.target
            || label.toLowerCase() === action.target.toLowerCase());
          if (matches.length !== 1) return false;
          matches[0].node.click();
          return true;
        }
        const text = document.body?.innerText.trim() ?? '';
        let start = 0;
        if (${action?.kind === 'snapshot'} && text.length > ${maxLength}) {
          for (const y of [0.12, 0.35, 0.6, 0.85]) {
            const node = document.caretPositionFromPoint(innerWidth / 2, innerHeight * y)?.offsetNode;
            const excerpt = node?.nodeType === Node.TEXT_NODE ? node.textContent.trim().replace(/\\s+/g, ' ').slice(0, 100) : '';
            const index = excerpt ? text.indexOf(excerpt) : -1;
            if (index >= 0) { start = index; break; }
          }
        }
        return { text: text.slice(start, start + ${maxLength}), title: document.title.trim().slice(0, 300),
          url: location.href, truncated: text.length > ${maxLength},
          refs: controls.map(({ ref, label }) => ({ ref, label })) };
      })()`,
    });
    if (exceptionDetails) throw new PublicFetchError('fetch_failed');
    return result?.value;
  }

  interact(action: BrowserAction, maxLength: number, signal?: AbortSignal, scope?: symbol): Promise<PublicPageResult> {
    const active = this.active;
    if (!active || active.scope !== scope || (scope && scope !== this.setupScope)) {
      return Promise.reject(new PublicFetchError('browser_unavailable'));
    }
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new PublicFetchError('timeout')), 10_000);
    const wait = AbortSignal.any([deadline.signal, active.controller.signal, ...(signal ? [signal] : [])]);
    return raceWithSignal(this.enqueue<PublicPageResult>(async () => {
      if (this.active !== active || this.owner.isDestroyed() || (scope && scope !== this.setupScope)) {
        throw new PublicFetchError('browser_unavailable');
      }
      const capture = async () => {
        if (!active.loaded) return;
        if (!active.pageUrl) throw new PublicFetchError('browser_unavailable');
        const url = active.pageUrl;
        const navigation = active.navigation;
        const snapshot = await raceWithSignal(this.readDom(active, maxLength, { kind: 'snapshot' }), wait).catch((error) => {
          if (active.pageUrl !== url || active.navigation !== navigation) return;
          throw error;
        });
        if (!snapshot || typeof snapshot !== 'object' || snapshot.url !== active.pageUrl
          || active.navigation !== navigation || !active.loaded) return;
        return snapshot;
      };
      try {
        if (wait.aborted) throw abortError(wait);
        let snapshot: Snapshot | undefined;
        while (!(snapshot = await capture())) await delay(150, undefined, { signal: wait });
        if (action.kind !== 'snapshot') {
          active.navigationError = undefined;
          if (!await raceWithSignal(this.readDom(active, maxLength, action), wait)) {
            throw new PublicFetchError('invalid_arguments');
          }
          const before = JSON.stringify(snapshot);
          const started = Date.now();
          let previous = before;
          do {
            await delay(150, undefined, { signal: wait });
            if (active.navigationError) throw active.navigationError;
            snapshot = await capture();
            if (!snapshot) continue;
            const current = JSON.stringify(snapshot);
            // ponytail: a short quiet window for unchanged pages; observe app-specific loads only if needed.
            if (current === previous && (current !== before
              || Date.now() - started >= (action.kind === 'scroll' ? 300 : 1_200))) break;
            previous = current;
          } while (true);
        }
        return {
          ...snapshot,
          url: normalizePublicWebUrl(snapshot.url).href,
          requestedUrl: active.requestedUrl,
          contentType: active.contentType || 'text/html',
          retrievalMethod: 'browser',
        };
      } catch (error) {
        if (wait.aborted) throw abortError(wait);
        throw error;
      } finally {
        // The page now shows the agent's result. Drop user input from before or during the action.
        if (action.kind !== 'snapshot') active.userInput = false;
      }
    }), wait).finally(() => clearTimeout(timer));
  }

  private async captureExplored(active: ActiveRead, maxLength: number) {
    const setup = this.setupReader;
    if (this.active !== active || !active.userInput || !active.loaded || !active.pageUrl || !setup || !active.scope
      || setup.scope !== active.scope || active.scope !== this.setupScope) return;
    // One capture per user input. A later page change needs a new input.
    active.userInput = false;
    const snapshot = await this.readDom(active, maxLength);
    if (this.active !== active || !snapshot || typeof snapshot !== 'object'
      || snapshot.url !== active.pageUrl || !snapshot.text.trim()) return;
    this.onExplore?.(setup.id, { ...snapshot, url: normalizePublicWebUrl(snapshot.url).href });
  }

  private assertSetupScope(scope?: symbol) {
    if (scope && scope !== this.setupScope) throw new PublicFetchError('browser_unavailable');
  }

  private async poll(
    active: ActiveRead,
    maxLength: number,
  ) {
    let previousText = '';
    let previousPage = '';
    let previousNavigation = -1;
    let stable = 0;
    while (!active.settled && !active.controller.signal.aborted) {
      await delay(250).catch(() => undefined);
      if (active.settled || !active.loaded) continue;
      const navigation = active.navigation;
      try {
        const snapshot = await this.readDom(active, maxLength);
        if (active.settled || !active.loaded || active.navigation !== navigation) continue;
        if (!snapshot || typeof snapshot !== 'object' || snapshot.url !== active.pageUrl) continue;
        active.title = snapshot.title;
        active.lastSnapshot = snapshot;
        this.status(active, 'reading');
        if (!snapshot.text) {
          previousText = '';
          stable = 0;
          continue;
        }
        stable = snapshot.text === previousText && snapshot.url === previousPage
          && navigation === previousNavigation ? stable + 1 : 0;
        previousText = snapshot.text;
        previousPage = snapshot.url;
        previousNavigation = navigation;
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
        if (active.navigation !== navigation) continue;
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
    this.status(active, state, state === 'partial' ? 'The page kept changing until the read deadline.' : undefined);
    active.resolve(result);
  }

  private fail(active: ActiveRead, error: unknown) {
    if (!this.beginSettle(active)) return;
    this.status(active, 'error', cleanReason(error));
    active.reject(error instanceof PublicFetchError ? error : new PublicFetchError('fetch_failed'));
  }

  // Extraction and the live page have separate lifetimes.
  private beginSettle(active: ActiveRead) {
    if (active.settled || this.active !== active) return false;
    active.settled = true;
    active.release();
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
