import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import test, { type TestContext } from 'node:test';
import type { ElectronApplication, Page } from '@playwright/test';
const { clickAppMenuItem, emptyFolder, expectPreloadBridge, guestEval, guestFetch, guestInsertText, guestUrl, launchDesktop,
  listSites, portAnswers, REAL_USER_DATA_DIR, removeScratchTree, retryTransientEvaluate, scratchDir, siteContentDb, stubFolderPicker, takeProblems,
} = await sourceFixtures({});

/** Unit tests exercise source mode without consulting a runner's installed release bundle. */
async function sourceFixtures(_required: Record<string, never>, _optional = {}) {
  const previous = process.env.TOVU_DESKTOP_E2E_APP;
  delete process.env.TOVU_DESKTOP_E2E_APP;
  try { return await import('../../e2e/desktop/_fixtures.js'); }
  finally {
    if (previous === undefined) delete process.env.TOVU_DESKTOP_E2E_APP;
    else process.env.TOVU_DESKTOP_E2E_APP = previous;
  }
}

/** Execute the real evaluate callback; only Electron's process boundary is substituted. */
function application({ runtime }: { runtime: object }, _optional = {}): ElectronApplication {
  return { evaluate: async (fn: (electron: object, input: unknown) => unknown, input: unknown) => fn(runtime, input) } as unknown as ElectronApplication;
}

for (const message of ['Execution context was destroyed', 'Promise was collected']) {
  test(`transient evaluate retries ${message} and returns the successful value`, async () => {
    let calls = 0;
    const result = await retryTransientEvaluate(async () => {
      if (++calls < 3) throw new Error(message);
      return { cursor: 42 };
    });
    assert.deepEqual(result, { cursor: 42 });
    assert.equal(calls, 3);
  });
}

test('transient evaluate stops at the configured attempt limit and preserves the error', async () => {
  let calls = 0;
  const failure = new Error('Promise was collected');
  await assert.rejects(retryTransientEvaluate(async () => { calls++; throw failure; }, { attempts: 2 }), error => error === failure);
  assert.equal(calls, 2);
});

for (const failure of [new Error('permission denied'), 'Execution context was destroyed', null]) {
  test(`evaluate does not retry a non-transient failure ${String(failure)}`, async () => {
    let calls = 0;
    await assert.rejects(retryTransientEvaluate(async () => { calls++; throw failure; }), error => error === failure);
    assert.equal(calls, 1);
  });
}

test('desktop launch refuses real userData and its absent descendants before launching Electron', async () => {
  for (const userDataDir of [REAL_USER_DATA_DIR, path.join(REAL_USER_DATA_DIR, 'coverage-must-not-create', 'profile'),
    path.join(os.homedir(), 'Library', 'Application Support', 'Tovu', 'coverage-must-not-create')]) {
    await assert.rejects(launchDesktop({ userDataDir }), { name: 'Error', message: /e2e isolation failure: userData is inside the real .*\. Refusing to continue\./ });
  }
});

test('scratch folders are distinct, empty, and removable with their read-only contents', () => {
  const first = scratchDir('unit-a'), second = emptyFolder('unit-b');
  try {
    assert.notEqual(first, second);
    assert.deepEqual(fs.readdirSync(first), []);
    assert.deepEqual(fs.readdirSync(second), []);
    fs.writeFileSync(path.join(first, 'immutable'), 'scratch only', { mode: 0o444 });
    removeScratchTree({ root: first });
    assert.equal(fs.existsSync(first), false);
    assert.equal(siteContentDb(second), path.join(second, 'data.nosync', 'content.db'));
  } finally {
    if (fs.existsSync(first)) removeScratchTree({ root: first });
    removeScratchTree({ root: path.dirname(second) });
  }
});

test('guest helpers select the webview rather than the host and preserve focus-before-insert order', async () => {
  const calls: unknown[] = [];
  const guest = { getType: () => 'webview', getURL: () => 'http://127.0.0.1:8123/admin/',
    executeJavaScript: async (code: string) => { calls.push(['script', code]); return { site: 'blue' }; },
    focus: () => { calls.push('focus'); }, insertText: async (value: string) => { calls.push(['text', value]); },
  };
  const app = application({ runtime: { webContents: { getAllWebContents: () => [
    { getType: () => 'window', getURL: () => 'file:///shell.html' }, guest,
  ] } } });
  assert.equal(await guestUrl(app), 'http://127.0.0.1:8123/admin/');
  assert.deepEqual(await guestEval(app, 'readBlueSite()'), { site: 'blue' });
  await guestInsertText(app, 'résumé');
  assert.deepEqual(calls, [['script', 'readBlueSite()'], 'focus', ['text', 'résumé']]);
});

test('guest helpers report a missing webview without invoking a host window', async () => {
  const app = application({ runtime: { webContents: { getAllWebContents: () => [{ getType: () => 'window' }] } } });
  assert.equal(await guestUrl(app), null);
  await assert.rejects(guestEval(app, 'read()'), { name: 'Error', message: 'no <webview> guest' });
  await assert.rejects(guestInsertText(app, 'text'), { name: 'Error', message: 'no <webview> guest' });
});

test('guest fetch uses the guest session credentials and safely quotes the URL', async () => {
  const url = '/api/items?label="quoted"&next=\\path';
  const calls: unknown[] = [];
  const app = application({ runtime: { webContents: { getAllWebContents: () => [{
    getType: () => 'webview', executeJavaScript: (source: string) => vm.runInNewContext(source, {
      fetch: async (input: string, init: unknown) => {
        calls.push([input, JSON.parse(JSON.stringify(init))]);
        return { status: 207, json: async () => ({ item: 'blue' }) };
      },
    }),
  }] } } });
  assert.deepEqual(JSON.parse(JSON.stringify(await guestFetch(app, url))), { status: 207, body: { item: 'blue' } });
  assert.deepEqual(calls, [[url, { credentials: 'include' }]]);
});

test('guest fetch preserves an HTTP status with a non-JSON response', async () => {
  const app = application({ runtime: { webContents: { getAllWebContents: () => [{
    getType: () => 'webview', executeJavaScript: (source: string) => vm.runInNewContext(source, {
      fetch: async (url: string, init: { credentials: string }) => {
        assert.equal(url, '/missing'); assert.equal(init.credentials, 'include');
        return { status: 404, json: async () => { throw new SyntaxError('HTML response'); } };
      },
    }),
  }] } } });
  assert.deepEqual(JSON.parse(JSON.stringify(await guestFetch(app, '/missing'))), { status: 404, body: null });
});

test('folder picker stub handles selection and cancellation without stale paths', async () => {
  const dialog = { showOpenDialog: async (): Promise<{ canceled: boolean; filePaths: string[] }> => ({ canceled: false, filePaths: ['stale'] }) };
  const app = application({ runtime: { dialog } });
  await stubFolderPicker(app, '/scratch/chosen');
  assert.deepEqual(await dialog.showOpenDialog(), { canceled: false, filePaths: ['/scratch/chosen'] });
  await stubFolderPicker(app, null);
  assert.deepEqual(await dialog.showOpenDialog(), { canceled: true, filePaths: [] });
});

test('application menu search traverses unrelated entries and invokes only the matching nested item', async () => {
  const focused = { webContents: { id: 9 } }, calls: unknown[] = [];
  const item = ({ label }: { label: string }, _optional = {}) => ({ label, click: (...args: unknown[]) => calls.push([label, ...args]) });
  const items = [item({ label: 'Unrelated' }), { ...item({ label: 'File' }), submenu: { items: [item({ label: 'Other' }), item({ label: 'Open Site' })] } }, item({ label: 'Last' })];
  const app = application({ runtime: { Menu: { getApplicationMenu: () => ({ items }) }, BrowserWindow: { getAllWindows: () => [focused] } } });
  await clickAppMenuItem(app, 'Open Site');
  assert.deepEqual(calls, [['Open Site', undefined, focused, focused.webContents]]);
  await assert.rejects(clickAppMenuItem(app, 'Missing'), { name: 'Error', message: 'application menu item "Missing" not found' });
  assert.equal(calls.length, 1);
});

test('application menu search reports an absent menu', async () => {
  const app = application({ runtime: { Menu: { getApplicationMenu: () => null } } });
  await assert.rejects(clickAppMenuItem(app, 'Open'), { name: 'Error', message: 'application menu item "Open" not found' });
});

test('application menu item receives undefined window and contents when no window is open', async () => {
  const calls: unknown[][] = [];
  const app = application({ runtime: { Menu: { getApplicationMenu: () => ({ items: [
    { label: 'Open', click: (...args: unknown[]) => calls.push(args) },
  ] }) }, BrowserWindow: { getAllWindows: () => [] } } });
  await clickAppMenuItem(app, 'Open');
  assert.deepEqual(calls, [[undefined, undefined, undefined]]);
});

test('loopback probe treats an HTTP error as an answer and bounds the request to three seconds', async t => {
  const signal = new AbortController().signal, calls: unknown[] = [];
  t.mock.method(AbortSignal, 'timeout', (milliseconds: number) => { assert.equal(milliseconds, 3000); return signal; });
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push([url, init]); return new Response(null, { status: 503 });
  });
  assert.equal(await portAnswers(8765), true);
  assert.deepEqual(calls, [['http://127.0.0.1:8765/', { signal }]]);
});

for (const failure of [new Error('connection refused'), 'connection closed']) {
  test(`loopback probe returns false for transport failure ${String(failure)}`, async t => {
    t.mock.method(AbortSignal, 'timeout', () => new AbortController().signal);
    t.mock.method(globalThis, 'fetch', async () => { throw failure; });
    assert.equal(await portAnswers(8765), false);
  });
}

function rendererPage({ t, runner }: { t: TestContext; runner?: unknown }, _optional = {}): Page {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { tovuRunner: runner } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  return { evaluate: async (fn: () => unknown) => fn() } as unknown as Page;
}

test('renderer site list comes from the preload bridge without dropping record fields', async t => {
  const rows = [{ id: 'blue', displayName: 'Blue', status: 'running', port: 8123, installDir: '/scratch/blue', deleteErasesFiles: false }];
  let reads = 0;
  const page = rendererPage({ t, runner: { listSites: async () => { reads++; return rows; } } });
  await expectPreloadBridge(page);
  assert.deepEqual(await listSites(page), rows);
  assert.equal(reads, 1);
});

test('preload bridge check rejects an absent runner with an actionable error', async t => {
  const page = rendererPage({ t });
  await assert.rejects(expectPreloadBridge(page), /window.tovuRunner is missing: stale or broken preload/);
});

test('preload bridge check rejects a runner whose listSites is not callable', async t => {
  const page = rendererPage({ t, runner: { listSites: 'stale bridge' } });
  await assert.rejects(expectPreloadBridge(page), /toBe\(expected\)/);
});

test('problem reads advance a cursor without losing findings appended after the read', async t => {
  const state = globalThis as typeof globalThis & { __journeyProblems?: string[]; __journeyProblemsTaken?: number };
  const before = { problems: state.__journeyProblems, taken: state.__journeyProblemsTaken };
  t.after(() => {
    if (before.problems === undefined) delete state.__journeyProblems; else state.__journeyProblems = before.problems;
    if (before.taken === undefined) delete state.__journeyProblemsTaken; else state.__journeyProblemsTaken = before.taken;
  });
  delete state.__journeyProblems; delete state.__journeyProblemsTaken;
  const app = application({ runtime: {} });
  assert.deepEqual(await takeProblems(app), []);
  state.__journeyProblems = ['crash A', 'load B'];
  assert.deepEqual(await takeProblems(app), ['crash A', 'load B']);
  state.__journeyProblems.push('crash C');
  assert.deepEqual(await takeProblems(app), ['crash C']);
  assert.deepEqual(await takeProblems(app), []);
  assert.deepEqual(state.__journeyProblems, ['crash A', 'load B', 'crash C']);
});

test('lost evaluate replies during problem read and acknowledgement neither drop nor repeat findings', async t => {
  const state = globalThis as typeof globalThis & { __journeyProblems?: string[]; __journeyProblemsTaken?: number };
  const before = { problems: state.__journeyProblems, taken: state.__journeyProblemsTaken };
  t.after(() => {
    if (before.problems === undefined) delete state.__journeyProblems; else state.__journeyProblems = before.problems;
    if (before.taken === undefined) delete state.__journeyProblemsTaken; else state.__journeyProblemsTaken = before.taken;
  });
  state.__journeyProblems = ['first']; delete state.__journeyProblemsTaken;
  let calls = 0;
  const app = { evaluate: async (fn: (runtime: object, input: unknown) => unknown, input: unknown) => {
    const result = fn({}, input);
    const call = ++calls;
    if (call === 1) state.__journeyProblems!.push('second');
    if (call === 2) state.__journeyProblems!.push('third');
    if (call === 1 || call === 3) throw new Error('Execution context was destroyed');
    return result;
  } } as unknown as ElectronApplication;
  assert.deepEqual(await takeProblems(app), ['first', 'second']);
  assert.deepEqual(await takeProblems(app), ['third']);
  assert.equal(calls, 6);
  assert.deepEqual(await takeProblems(app), []);
});
