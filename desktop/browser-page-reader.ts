import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserWindow } from 'electron';
import {
  abortError, checkWebRedirect, checkWebResponse, headerValue, MAX_WEB_REDIRECTS,
  normalizePublicWebUrl, PublicFetchError, raceWithSignal, resolvePublicAddress, webContentType,
  type BrowserPageReader,
} from './web-fetch';

const TOOLBAR_HEIGHT = 64;
const toolbar = `<!doctype html><meta charset="utf-8"><html lang="en"><title>Reading source</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
body { margin: 0; padding: 8px 12px; color: #f3f4ed; background: #15201f;
  font: 14px/1.5 "Segoe UI", sans-serif; }
div { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
#url { color: #b5c5bd; }
[data-error] { color: #f1b5aa; }
</style>
<div role="status"><div id="status">Loading source…</div><div id="url"></div></div></html>`;

type Snapshot = { text: string; title: string; url: string; truncated: boolean };
type BrowserResult = Awaited<ReturnType<BrowserPageReader>>;
const blockedResources = new Set(['image', 'media', 'font', 'object', 'ping', 'cspReport', 'webSocket']);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

export async function readBrowserPage(
  url: URL,
  { signal, maxLength, blockedRedirectHosts }: Parameters<BrowserPageReader>[1],
  parent?: BrowserWindow | null,
): ReturnType<BrowserPageReader> {
  const { BrowserWindow, WebContentsView, screen, session } = await import('electron');
  if (signal.aborted) throw abortError(signal);
  const ses = session.fromPartition(`research-${randomUUID()}`, { cache: false });
  await raceWithSignal(ses.setProxy({ mode: 'direct' }), signal);
  await resolvePublicAddress(url, signal);

  const owner = parent && !parent.isDestroyed() ? parent : undefined;
  const bounds = owner?.getBounds();
  const area = bounds && screen.getDisplayMatching(bounds).workArea;
  const width = Math.min(480, area?.width ?? 480);
  const height = Math.min(390, area?.height ?? 390);
  const right = bounds ? bounds.x + bounds.width + 8 : 0;
  const win = new BrowserWindow({
    width, height, parent: owner, show: false, resizable: false, maximizable: false,
    minimizable: false, skipTaskbar: true, autoHideMenuBar: true,
    title: 'Reading source', backgroundColor: '#15201f',
    ...(bounds && area ? {
      x: right + width <= area.x + area.width ? right : Math.max(area.x, bounds.x - width - 8),
      y: Math.max(area.y, Math.min(bounds.y + 32, area.y + area.height - height)),
    } : {}),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false },
  });
  let page: Electron.WebContents | undefined;
  let closed = false;
  let loaded = false;
  let empty = false;
  let redirects = -1;
  let contentType = '';
  let targetUrl = url.href;
  let fail!: (error: unknown) => void;
  let complete!: (result: BrowserResult) => void;
  const result = new Promise<BrowserResult>((resolve, reject) => {
    complete = resolve;
    fail = reject;
  });
  const display = (status: string, error = false) => {
    if (win.isDestroyed()) return;
    void win.webContents.executeJavaScript(`{
      const status = document.getElementById('status');
      if (status) {
        status.textContent = ${JSON.stringify(status)};
        status.toggleAttribute('data-error', ${error});
        document.getElementById('url').textContent = ${JSON.stringify(targetUrl)};
      }
    }`).catch(() => {});
  };
  const cancel = () => fail(new PublicFetchError('cancelled'));
  win.once('closed', cancel);

  try {
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    ses.on('will-download', (event) => event.preventDefault());
    ses.webRequest.onBeforeRequest((request, callback) => {
      if (closed || blockedResources.has(request.resourceType)
        || !['GET', 'HEAD', 'POST', 'OPTIONS'].includes(request.method)) {
        callback({ cancel: true });
        return;
      }
      const main = request.resourceType === 'mainFrame';
      void (async () => {
        const target = normalizePublicWebUrl(request.url);
        if (main) {
          loaded = false;
          empty = false;
          if (++redirects > MAX_WEB_REDIRECTS) throw new PublicFetchError('redirect_limit');
          if (redirects > 0) checkWebRedirect(target, blockedRedirectHosts);
          targetUrl = target.href;
          display('Loading source…');
        }
        await resolvePublicAddress(target, signal);
      })().then(
        () => callback({ cancel: closed || signal.aborted }),
        (error: unknown) => {
          callback({ cancel: true });
          if (main) fail(error);
        },
      );
    });
    ses.webRequest.onHeadersReceived(({ resourceType, statusCode, responseHeaders, url: responseUrl }, callback) => {
      if (closed || signal.aborted || resourceType !== 'mainFrame') {
        callback({ cancel: closed || signal.aborted });
        return;
      }
      const headers = responseHeaders ?? {};
      try {
        if (redirectStatuses.has(statusCode)) {
          if (!headerValue(headers, 'location')) throw new PublicFetchError('redirect_invalid');
          callback({});
          return;
        }
        checkWebResponse(normalizePublicWebUrl(responseUrl), statusCode, redirects);
        contentType = webContentType(headers);
        if (/^\s*attachment\b/i.test(headerValue(headers, 'content-disposition'))
          || (contentType && !contentType.startsWith('text/') && contentType !== 'application/xhtml+xml')) {
          callback({ cancel: true });
          complete({ kind: 'file', url: responseUrl, contentType, redirects });
          return;
        }
        callback({});
      } catch (error) {
        callback({ cancel: true });
        fail(error);
      }
    });

    const view = new WebContentsView({
      webPreferences: {
        session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
        devTools: false, plugins: false, backgroundThrottling: false, images: false,
      },
    });
    page = view.webContents;
    win.contentView.addChildView(view);
    const size = win.getContentBounds();
    view.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width: size.width, height: size.height - TOOLBAR_HEIGHT });
    page.setWindowOpenHandler(() => ({ action: 'deny' }));
    page.setAudioMuted(true);
    page.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    page.on('before-input-event', (event) => event.preventDefault());
    page.on('before-mouse-event', (event) => event.preventDefault());
    page.on('login', (event, _request, _authInfo, callback) => {
      event.preventDefault();
      callback();
    });
    const guardNavigation = (event: { url: string; isMainFrame: boolean; preventDefault(): void }) => {
      try {
        normalizePublicWebUrl(event.url);
      } catch (error) {
        event.preventDefault();
        if (event.isMainFrame) fail(error);
      }
    };
    page.on('will-frame-navigate', guardNavigation);
    page.on('will-redirect', guardNavigation);
    page.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) fail(new PublicFetchError('fetch_failed'));
    });
    page.on('render-process-gone', () => fail(new PublicFetchError('fetch_failed')));
    page.on('did-finish-load', () => { loaded = true; });

    const read = async (contents: Electron.WebContents) => {
      await win.loadURL(`data:text/html;base64,${Buffer.from(toolbar).toString('base64')}`);
      if (closed || signal.aborted) return;
      display('Loading source…');
      if (owner) win.showInactive();
      void contents.loadURL(url.href).catch(() => {}); // Failure is reported by the main-frame events.
      let previous = '';
      let stable = 0;
      while (!closed && !signal.aborted) {
        await delay(250, undefined, { signal });
        if (closed) return;
        if (!loaded || contents.isLoadingMainFrame()) {
          previous = '';
          stable = 0;
          continue;
        }
        const snapshot: Snapshot = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: `(() => {
          const text = document.body?.innerText.trim() ?? '';
          return { text: text.slice(0, ${maxLength}), title: document.title.trim().slice(0, 300),
            url: location.href, truncated: text.length > ${maxLength} };
        })()` }]);
        if (!loaded || contents.isLoadingMainFrame()) continue;
        targetUrl = normalizePublicWebUrl(snapshot.url).href;
        display(snapshot.title ? `Reading: ${snapshot.title}` : 'Reading source…');
        empty = !snapshot.text;
        const current = JSON.stringify(snapshot);
        stable = current === previous ? stable + 1 : 0;
        previous = current;
        if (!empty && stable >= 2) {
          return complete({ ...snapshot, kind: 'page', contentType: contentType || 'text/html', redirects });
        }
      }
    };
    void read(page).catch(fail);
    return await raceWithSignal(result, signal);
  } catch (error) {
    const failure = empty && error instanceof PublicFetchError && error.code === 'timeout'
      ? new PublicFetchError('empty_page') : error;
    if (failure instanceof PublicFetchError && owner && !signal.aborted && failure.code !== 'cancelled') {
      if (page && !page.isDestroyed()) page.close({ waitForBeforeUnload: false });
      display(failure.code === 'http_403' ? 'Access denied (HTTP 403)' : `Could not read source: ${failure.code}`, true);
      await delay(500, undefined, { signal }).catch(() => {});
    }
    throw failure;
  } finally {
    closed = true;
    if (page && !page.isDestroyed()) page.close({ waitForBeforeUnload: false });
    win.removeListener('closed', cancel);
    if (!win.isDestroyed()) win.destroy();
    ses.webRequest.onBeforeRequest((_request, callback) => callback({ cancel: true }));
    ses.webRequest.onHeadersReceived(null);
    void Promise.allSettled([ses.clearStorageData(), ses.closeAllConnections()]);
  }
}
