/** Native SDK binding only: fake Electron surfaces, no windows, services or application boot. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { createElectronRenderService, createElectronUrlCapturePool } from '@jini-ai/desktop-host/electron';
import { desktopCaptureOrigins, desktopCaptureWindowFactory, startDesktopCaptureBridge } from './desktop-capture.ts';

test('capture bindings deny popups/permissions/downloads and expose awaited session cleanup', async () => {
  let popup!: () => unknown;
  let permission!: (contents: unknown, permission: string, callback: (allowed: boolean) => void) => void;
  let check!: () => boolean;
  let verifyCertificate!: (request: { hostname: string }, callback: (result: number) => void) => void;
  let webRtc = '';
  let cleared = 0;
  let caches = 0;
  let auth = 0;
  let connections = 0;
  let destroyed = false;
  const nativeSession = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: (handler: typeof permission) => { permission = handler; },
    setPermissionCheckHandler: (handler: typeof check) => { check = handler; },
    setCertificateVerifyProc: (handler: typeof verifyCertificate) => { verifyCertificate = handler; },
    clearStorageData: async () => { cleared++; },
    clearCache: async () => { caches++; },
    clearAuthCache: async () => { auth++; },
    closeAllConnections: async () => { connections++; },
    webRequest: { onBeforeRequest: () => {} },
  });
  const page = Object.assign(new EventEmitter(), {
    session: nativeSession,
    setWindowOpenHandler: (handler: typeof popup) => { popup = handler; },
    setWebRTCIPHandlingPolicy: (policy: string) => { webRtc = policy; },
  });
  const native = { webContents: page, destroy: () => { destroyed = true; } } as unknown as BrowserWindow;
  const factory = desktopCaptureWindowFactory({ createWindow: () => native });
  const bound = factory({}, { show: false, webPreferences: { partition: 'capture-test' } });
  assert.deepEqual(popup(), { action: 'deny' });
  assert.equal(check(), false);
  let allowed = true;
  permission({}, 'camera', result => { allowed = result; });
  assert.equal(allowed, false);
  assert.equal(webRtc, 'disable_non_proxied_udp');
  for (const hostname of ['127.0.0.1', 'localhost', '::1', '[::1]']) {
    let result: number | undefined;
    verifyCertificate({ hostname }, value => { result = value; });
    assert.equal(result, 0, hostname);
  }
  for (const hostname of ['example.com', 'localhost.evil.example', '10.0.0.1', '169.254.169.254']) {
    let result: number | undefined;
    verifyCertificate({ hostname }, value => { result = value; });
    assert.equal(result, -3, hostname);
  }
  let prevented = 0;
  nativeSession.emit('will-download', { preventDefault: () => { prevented++; } });
  page.emit('will-attach-webview', { preventDefault: () => { prevented++; } });
  assert.equal(prevented, 2);
  page.emit('destroyed');
  assert.equal(nativeSession.listenerCount('will-download'), 0);
  await bound.webContents.session.clearStorageData!();
  await bound.webContents.session.clearCache!();
  await bound.webContents.session.clearAuthCache!();
  await bound.webContents.session.closeAllConnections!();
  bound.destroy();
  // Cleanup runs after destruction; reading page.session at that point is invalid in Electron.
  Object.defineProperty(page, 'session', { get() { throw new Error('webContents destroyed'); } });
  bound.webContents.session.webRequest.onBeforeRequest({ listener: null });
  await bound.webContents.session.clearCache!();
  await Promise.resolve();
  assert.equal(destroyed, true);
  assert.equal(cleared, 1);
  assert.equal(caches, 2);
  assert.equal(auth, 1);
  assert.equal(connections, 1);
  assert.equal(nativeSession.listenerCount('will-download'), 0);
});

test('capture factory destroys the hidden window and rethrows when native setup fails', () => {
  for (const failingStep of ['popup', 'webrtc', 'permission-request', 'permission-check', 'certificate', 'download', 'webview']) {
    const failure = new Error(`setup failed: ${failingStep}`);
    let destroyed = 0;
    const setup = (step: string) => { if (step === failingStep) throw failure; };
    const session = {
      setPermissionRequestHandler: () => setup('permission-request'),
      setPermissionCheckHandler: () => setup('permission-check'),
      setCertificateVerifyProc: () => setup('certificate'),
      on: () => setup('download'),
      removeListener: () => {},
    };
    const native = {
      webContents: {
        session,
        setWindowOpenHandler: () => setup('popup'),
        setWebRTCIPHandlingPolicy: () => setup('webrtc'),
        on: () => setup('webview'),
        once: () => {},
      },
      destroy: () => { destroyed++; },
    } as unknown as BrowserWindow;
    const factory = desktopCaptureWindowFactory({ createWindow: () => native });
    assert.throws(() => factory({}), error => error === failure);
    assert.equal(destroyed, 1, failingStep);
  }
});

test('the returned window adapts every Jini call onto the native window and page, with Jini argument shapes', async () => {
  const calls: unknown[][] = [];
  const record = (name: string) => (...args: unknown[]) => { calls.push([name, ...args]); return `${name}-result`; };
  let requestFilter: unknown = 'unset';
  let clearFailure = false;
  const nativeSession = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {}, setCertificateVerifyProc: () => {},
    clearStorageData: () => (clearFailure ? Promise.reject(new Error('session already gone')) : Promise.resolve()),
    webRequest: { onBeforeRequest: (filter: unknown) => { requestFilter = filter; } },
  });
  const page = Object.assign(new EventEmitter(), {
    session: nativeSession,
    setWindowOpenHandler: () => {}, setWebRTCIPHandlingPolicy: () => {},
    loadURL: record('page.loadURL'), printToPDF: record('printToPDF'), capturePage: record('capturePage'),
    getURL: record('getURL'), getTitle: record('getTitle'), executeJavaScript: record('executeJavaScript'),
    debugger: { attach: record('debugger.attach'), sendCommand: record('debugger.sendCommand') },
  });
  const window = Object.assign(new EventEmitter(), {
    webContents: page,
    loadURL: record('window.loadURL'), show: record('show'), hide: record('hide'), focus: record('focus'),
    close: record('close'), isDestroyed: () => false, destroy: record('destroy'),
  });
  const bound = desktopCaptureWindowFactory({ createWindow: () => window as unknown as BrowserWindow })({}, {});
  const contents = bound.webContents;

  // Request filtering: null clears the native filter; a listener receives Jini's object shape.
  contents.session.webRequest.onBeforeRequest({ listener: null });
  assert.equal(requestFilter, null);
  const seen: unknown[] = [];
  contents.session.webRequest.onBeforeRequest({ listener: (args) => seen.push(args) });
  const nativeCallback = () => {};
  // Read through a call so the earlier null assertion does not narrow the variable for the compiler.
  const installedFilter = () => requestFilter as (details: unknown, callback: unknown) => void;
  installedFilter()({ url: 'http://127.0.0.1/' }, nativeCallback);
  assert.deepEqual(seen, [{ details: { url: 'http://127.0.0.1/' }, callback: nativeCallback }]);

  // Load lifecycle: a failed load reports its code and description; a finished one reports nothing.
  const loads: unknown[] = [];
  contents.once({ event: 'did-fail-load', listener: (args?: unknown) => loads.push(args) });
  contents.once({ event: 'did-finish-load', listener: (args?: unknown) => loads.push(args ?? 'finished') });
  page.emit('did-fail-load', 'native-event', -105, 'ERR_NAME_NOT_RESOLVED');
  page.emit('did-finish-load');
  assert.deepEqual(loads, [{ event: 'native-event', errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED' }, 'finished']);
  const navigations: unknown[] = [];
  contents.on({ event: 'will-navigate', listener: (args) => navigations.push(args) });
  page.emit('will-navigate', 'nav-event', 'http://127.0.0.1/next');
  assert.deepEqual(navigations, [{ event: 'nav-event', url: 'http://127.0.0.1/next' }]);

  assert.equal(await contents.loadURL({ url: 'http://127.0.0.1/a' }), 'page.loadURL-result');
  // The optional native members are all present on this shell's adapter, which is what this asserts.
  assert.equal(await contents.printToPDF!({ printBackground: true }), 'printToPDF-result');
  await contents.capturePage!({}, { rect: { x: 0, y: 0, width: 10, height: 20 } });
  await contents.capturePage!({});
  assert.equal(contents.getURL!(), 'getURL-result');
  assert.equal(contents.getTitle!(), 'getTitle-result');
  await contents.executeJavaScript!('document.title');
  contents.debugger!.attach('1.3');
  await contents.debugger!.sendCommand('Page.enable', { a: 1 });
  await bound.loadURL({ url: 'http://127.0.0.1/b' });
  bound.show(); bound.hide(); bound.focus(); bound.close();
  assert.equal(bound.isDestroyed(), false);
  let closed = 0;
  bound.on({ event: 'closed', listener: () => { closed++; } });
  window.emit('closed');
  assert.equal(closed, 1);
  assert.deepEqual(calls, [
    ['page.loadURL', 'http://127.0.0.1/a'],
    ['printToPDF', { printBackground: true }],
    ['capturePage', { x: 0, y: 0, width: 10, height: 20 }],
    ['capturePage', undefined],
    ['getURL'], ['getTitle'],
    ['executeJavaScript', 'document.title'],
    ['debugger.attach', '1.3'],
    ['debugger.sendCommand', 'Page.enable', { a: 1 }],
    ['window.loadURL', 'http://127.0.0.1/b'],
    ['show'], ['hide'], ['focus'], ['close'],
  ]);

  // Cleanup failures propagate to Jini, which must finish cleanup before reusing the partition.
  clearFailure = true;
  await assert.rejects(contents.session.clearStorageData!(), /session already gone/);
  bound.destroy();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.at(-1), ['destroy']);
});

test('the capture bridge refuses a non-loopback URL before any window opens, and sends loopback URLs to the native factory', async () => {
  const { renderBridgeFromEnv } = await import('@jini-ai/desktop-host/render-bridge');
  let windows = 0;
  const bridge = await startDesktopCaptureBridge({ createWindow: () => { windows++; throw new Error('no native window in tests'); }, capturePool: createElectronUrlCapturePool({}) });
  try {
    const client = renderBridgeFromEnv({ env: bridge.env });
    assert.ok(client);
    const request = { viewport: { width: 800, height: 600 }, fullPage: false, maxPageHeightPx: 2000, settleMs: 0 };
    // The refusal crosses the private HTTP bridge as its code (the message stays on the desktop side).
    await assert.rejects(client.captureUrl({ ...request, url: 'https://example.com/' }), { name: 'RenderServiceError', code: 'navigation-blocked' });
    assert.equal(windows, 0);
    await assert.rejects(client.captureUrl({ ...request, url: 'http://127.0.0.1:9/' }));
    assert.equal(windows, 1, 'a loopback page reaches the native window factory');
  } finally {
    bridge.close();
  }
});

/** A window factory over fake Electron surfaces, recording CDP commands and page loads. */
function captureWindow({ colorScheme, failMedia = false }: { colorScheme?: 'light' | 'dark'; failMedia?: boolean } = {}) {
  const commands: unknown[][] = [];
  const loaded: string[] = [];
  let filter: unknown;
  let destroyed = 0;
  const nativeSession = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {}, setCertificateVerifyProc: () => {},
    clearStorageData: async () => {}, clearCache: async () => {}, clearAuthCache: async () => {}, closeAllConnections: async () => {},
    webRequest: { onBeforeRequest: (listener: unknown) => { filter = listener; } },
  });
  const createWindow = () => {
    let closed = false;
    const loadURL = async (url: string) => { loaded.push(url); };
    const page = Object.assign(new EventEmitter(), {
      session: nativeSession, loadURL,
      setWindowOpenHandler: () => {}, setWebRTCIPHandlingPolicy: () => {},
      getURL: () => loaded.at(-1), getTitle: () => 'Draft', executeJavaScript: async () => 600,
      capturePage: async () => ({ toPNG: () => Buffer.from('png') }),
      debugger: {
        attach: (version: string) => { commands.push(['attach', version]); },
        sendCommand: async (method: string, params: unknown) => {
          commands.push([method, params]);
          if (failMedia && method === 'Emulation.setEmulatedMedia') throw new Error('media unavailable');
        },
      },
    });
    return { webContents: page, loadURL, isDestroyed: () => closed,
      destroy: () => { closed = true; destroyed++; page.emit('destroyed'); } } as unknown as BrowserWindow;
  };
  const factory = desktopCaptureWindowFactory({ createWindow }, colorScheme === undefined ? {} : { colorScheme });
  return { factory, commands, loaded, nativeSession, get filter() { return filter; }, get destroyed() { return destroyed; } };
}

test('shared capture partitions release their window and listeners on success and rejected emulation', async () => {
  const capturePool = createElectronUrlCapturePool({});
  const url = 'http://127.0.0.1:4312/draft';
  for (const failMedia of [false, true, false]) {
    const fixture = captureWindow({ colorScheme: 'light', failMedia });
    const service = createElectronRenderService({ createBrowserWindow: fixture.factory, capturePool });
    const work = service.captureUrl({ url, viewport: { width: 800, height: 600 }, fullPage: false, maxPageHeightPx: 8000, settleMs: 0 },
      { allowedOrigins: [new URL(url).origin] });
    if (failMedia) await assert.rejects(work, { code: 'load-failed' });
    else assert.equal((await work).finalUrl, url);
    assert.deepEqual(fixture.loaded, failMedia ? ['about:blank'] : ['about:blank', url]);
    assert.deepEqual(fixture.commands.filter(([method]) => method === 'Emulation.setEmulatedMedia'),
      [['Emulation.setEmulatedMedia', { media: '', features: [{ name: 'prefers-color-scheme', value: 'light' }] }]]);
    assert.equal(fixture.destroyed, 1);
    assert.equal(fixture.nativeSession.listenerCount('will-download'), 0);
    assert.equal(fixture.filter, null);
  }
});

test('a requested colour scheme is emulated over CDP before the page loads, once per capture', async () => {
  const { factory, commands, loaded } = captureWindow({ colorScheme: 'dark' });
  const bound = factory({});
  bound.webContents.debugger!.attach('1.3');
  await bound.webContents.loadURL({ url: 'http://127.0.0.1/draft' });
  assert.deepEqual(commands, [
    ['attach', '1.3'],
    ['Emulation.setEmulatedMedia', { media: '', features: [{ name: 'prefers-color-scheme', value: 'dark' }] }],
  ]);
  assert.deepEqual(loaded, ['http://127.0.0.1/draft']);
});

test('no colour scheme is emulated when the capture does not ask for one', async () => {
  const { factory, commands, loaded } = captureWindow();
  const bound = factory({});
  bound.webContents.debugger!.attach('1.3');
  await bound.webContents.loadURL({ url: 'http://127.0.0.1/' });
  assert.deepEqual(commands, [['attach', '1.3']]);
  assert.deepEqual(loaded, ['http://127.0.0.1/']);
});

test('a failed webContents lookup destroys the unreturned capture window without masking the cause', () => {
  const failure = new Error('WebContents is not available');
  const events: string[] = [];
  const native = {
    get webContents() { events.push('read webContents'); throw failure; },
    destroy() { events.push('destroy window'); },
  } as unknown as BrowserWindow;
  const factory = desktopCaptureWindowFactory({ createWindow: () => native });
  assert.throws(() => factory({}), (error: unknown) => error === failure);
  assert.deepEqual(events, ['read webContents', 'destroy window']);
});

test('the desktop grant follows live owned peers only', () => {
  const sites = new Map([
    ['self', { siteDir: 'self', server: { origin: 'http://127.0.0.1:4001', external: false } }],
    ['other', { siteDir: 'other', server: { origin: 'http://127.0.0.1:4002', external: true } }],
    ['remote', { siteDir: 'remote', server: { origin: 'http://localhost.example:4004', external: false } }],
  ]);
  const read = () => desktopCaptureOrigins({ siteDir: 'self', sites: sites.values() });
  assert.deepEqual(read(), []);
  sites.set('peer', { siteDir: 'peer', server: { origin: 'http://127.0.0.1:4003', external: false } });
  assert.deepEqual(read(), ['http://127.0.0.1:4003']);
  sites.delete('peer');
  assert.deepEqual(read(), []);
});
