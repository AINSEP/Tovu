/** Bind the product-neutral RenderService to this shell's Electron instance. The private
 * endpoint is inherited by serve and its agent daemon; it never enters preload or site storage.
 */
import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron';
import { createElectronRenderService, type ElectronBrowserWindowFactory, type ElectronWebContentsLike, type ElectronUrlCapturePoolPort } from '@jini-ai/desktop-host/electron';
import { RenderServiceError, type UrlCapturePort } from '@jini-ai/desktop-host';
import { startRenderBridge } from '@jini-ai/desktop-host/render-bridge';

/** Native bindings only; Jini owns rendering, bounds, request policy and destruction.
 * @param optional.colorScheme - Emulates `prefers-color-scheme` on this capture's page, when asked.
 * @complexity O(1), apart from Electron's page work.
 */
export function desktopCaptureWindowFactory({ createWindow }: { createWindow: (options: BrowserWindowConstructorOptions) => BrowserWindow }, { colorScheme }: { colorScheme?: 'light' | 'dark' } = {}): ElectronBrowserWindowFactory {
  return (_required, options = {}) => {
    const window = createWindow({ ...options, webPreferences: { ...options.webPreferences } });
    const denyDownload = (event: Electron.Event) => event.preventDefault();
    let removeDownloadListener = () => {};
    try {
      const page = window.webContents;
      const captureSession = page.session;
      removeDownloadListener = () => captureSession.removeListener('will-download', denyDownload);
      page.setWindowOpenHandler(() => ({ action: 'deny' }));
      page.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      page.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      page.session.setPermissionCheckHandler(() => false);
      // Dev sites use self-signed loopback certificates; other hosts retain Chromium verification.
      captureSession.setCertificateVerifyProc((request, callback) => {
        callback(['127.0.0.1', 'localhost', '::1', '[::1]'].includes(request.hostname) ? 0 : -3);
      });
      captureSession.on('will-download', denyDownload);
      page.once('destroyed', removeDownloadListener);
      // No preload, Electron APIs, popups, saved credentials or the operator's cookie jar.
      page.on('will-attach-webview', event => event.preventDefault());
      const { webContents, beforeLoad } = createCaptureWebContentsAdapter({ captureSession, page, colorScheme });
      return {
        webContents,
        loadURL: async ({ url }) => { await beforeLoad(); return window.loadURL(url); },
        show: () => window.show(), hide: () => window.hide(), focus: () => window.focus(),
        close: () => window.close(), isDestroyed: () => window.isDestroyed(),
        destroy: () => {
          try { window.destroy(); } finally { removeDownloadListener(); }
        },
        on: ({ listener }) => { window.on('closed', listener); },
      };
    } catch (error) {
      // The render lifetime cannot dispose a window until this factory returns it.
      removeDownloadListener();
      window.destroy();
      throw error;
    }
  };
}

function createCaptureWebContentsAdapter({ captureSession, page, colorScheme }: {
  captureSession: BrowserWindow["webContents"]["session"]; page: BrowserWindow["webContents"];
  colorScheme: 'light' | 'dark' | undefined;
}, _options = {}) {
  let attached = false;
  let emulation: Promise<unknown> | undefined;
  // Jini loads about:blank before attach, then navigates via the window, not the page.
  function beforeLoad() {
    if (!attached || !colorScheme) return;
    return emulation ??= page.debugger.sendCommand('Emulation.setEmulatedMedia', {
      media: '', features: [{ name: 'prefers-color-scheme', value: colorScheme }],
    });
  }
  const webContents: ElectronWebContentsLike = {
    session: {
      clearStorageData: () => captureSession.clearStorageData(),
      clearCache: () => captureSession.clearCache(),
      clearAuthCache: () => captureSession.clearAuthCache(),
      closeAllConnections: () => captureSession.closeAllConnections(),
      webRequest: { onBeforeRequest: ({ listener }) => captureSession.webRequest.onBeforeRequest(
        listener === null ? null : (details, callback) => listener({ details, callback }),
      ) },
    },
    loadURL: async ({ url }) => { await beforeLoad(); return page.loadURL(url); },
    once: (({ event, listener }: { event: string; listener: (args?: unknown) => void }) => {
      if (event === 'did-fail-load') page.once(event, (event, errorCode, errorDescription) => listener({ event, errorCode, errorDescription }));
      else page.once('did-finish-load', () => listener());
    }) as ElectronWebContentsLike['once'],
    on: ({ listener }) => { page.on('will-navigate', (event, url) => listener({ event, url })); },
    printToPDF: options => page.printToPDF(options),
    capturePage: (_required, { rect } = {}) => page.capturePage(rect),
    getURL: () => page.getURL(), getTitle: () => page.getTitle(),
    executeJavaScript: expression => page.executeJavaScript(expression),
    debugger: {
      attach: version => { page.debugger.attach(version); attached = true; },
      sendCommand: (method, params) => page.debugger.sendCommand(method, params),
    },
  };
  return { webContents, beforeLoad };
}

function isCaptureLoopback({ url }: { url: URL }, _options = {}): boolean {
  return ['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

/** Read the desktop supervisor at capture time. Attached servers belong to another launcher. */
export function desktopCaptureOrigins({ siteDir, sites }: {
  siteDir: string; sites: Iterable<{ siteDir: string; server: { external?: boolean; origin: string } }>;
}, _options = {}): string[] {
  return [...sites].flatMap(site => {
    if (site.siteDir === siteDir || site.server.external || !URL.canParse(site.server.origin)) return [];
    const url = new URL(site.server.origin);
    return url.origin === site.server.origin && isCaptureLoopback({ url }) ? [url.origin] : [];
  });
}

/** One capability per spawned site; authenticated children may capture only loopback pages.
 * The host supplies the same capture pool to every site's bridge.
 * @returns Environment contract and disposer tied to the server's exit.
 * @complexity O(1) setup, plus bounded native capture work.
 */
export async function startDesktopCaptureBridge({ createWindow, capturePool, allowedLocalOrigins = () => [] }: {
  createWindow: (options: BrowserWindowConstructorOptions) => BrowserWindow;
  capturePool: ElectronUrlCapturePoolPort;
  allowedLocalOrigins?: () => readonly string[];
}, _options = {}) {
  const capture: UrlCapturePort = { async captureUrl(request, options) {
    const url = new URL(request.url);
    if (!isCaptureLoopback({ url })) {
      throw new RenderServiceError({ code: 'navigation-blocked', message: 'Use the loopback URL of a running local site for desktop capture.' });
    }
    // Why per call: the colour scheme belongs to this capture, and a service shared across
    // captures would leak the last one's emulation into the next window.
    const { colorScheme }: typeof request & { colorScheme?: 'light' | 'dark' } = request;
    const service = createElectronRenderService({
      createBrowserWindow: desktopCaptureWindowFactory({ createWindow }, colorScheme === undefined ? {} : { colorScheme }),
      capturePool,
    });
    return service.captureUrl(request, { ...options, allowedOrigins: [url.origin] });
  } };
  const bridge = { capture, allowedLocalOrigins };
  return startRenderBridge(bridge);
}
