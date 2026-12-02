import assert from 'node:assert/strict';
import test from 'node:test';
import { subscribeWorkspaceThemePreview } from './site-theme-preview.hooks.js';
import type { SiteThemePreviewRefresh } from '../contracts/project.js';

test('only matching public site guests reload once; local tool paths use the current live port', async () => {
  let receive!: (frame: SiteThemePreviewRefresh) => void;
  let disposed = false;
  const calls: unknown[] = [], actions: unknown[] = [];
  const off = subscribeWorkspaceThemePreview({
    bridge: { watchSitePreview: ({ siteDir, listener }) => { assert.equal(siteDir, '/a'); receive = listener; return () => { disposed = true; }; } },
    siteDir: '/a', port: 4300, running: true, url: 'http://127.0.0.1:4300/about',
    guest: { reloadIgnoringCache: () => { calls.push('reload'); }, loadURL: async (url, options) => { calls.push([url, options]); } },
    dispatch: (action) => actions.push(action),
  });
  receive({ siteDir: '/b', revision: 'other' }); assert.deepEqual(calls, []);
  receive({ siteDir: '/a', revision: 'saved' }); receive({ siteDir: '/a', revision: 'saved' });
  receive({ siteDir: '/a', revision: 'tool', path: '/new?x=1#body' });
  await Promise.resolve();
  assert.deepEqual(calls, ['reload', ['http://127.0.0.1:4300/new?x=1#body', { extraHeaders: 'pragma: no-cache\n' }]]);
  assert.deepEqual(actions, [{ type: 'soft-load' }, { type: 'soft-load' }]);
  off?.(); assert.equal(disposed, true);
  receive({ siteDir: '/a', revision: 'late' }); assert.equal(calls.length, 2);
});

test('admin, stopped and foreign-origin guests do not subscribe, and every guest failure is contained', async () => {
  for (const url of ['http://127.0.0.1:4300/admin/', 'https://other.test/about', 'http://127.0.0.1:4200/']) {
    const off = subscribeWorkspaceThemePreview({ bridge: { watchSitePreview: () => assert.fail('wrong guest') }, siteDir: '/a', port: 4300, running: true, url, guest: { reloadIgnoringCache: () => assert.fail('wrong guest reload'), loadURL: async () => { assert.fail('wrong guest load'); } }, dispatch: () => {} });
    assert.equal(off, undefined);
  }
  for (const path of [undefined, '/about', '//other.test/', '/%61dmin/', '/%2e%2e/api/', '/x\\y', '/%2fother.test/']) {
    let receive!: (frame: SiteThemePreviewRefresh) => void;
    const off = subscribeWorkspaceThemePreview({
      bridge: { watchSitePreview: ({ listener }) => { receive = listener; return () => {}; } },
      siteDir: '/a', port: 4300, running: true, url: 'http://127.0.0.1:4300/',
      guest: { reloadIgnoringCache: () => { throw new Error('detached'); }, loadURL: () => { throw new Error('detached'); } }, dispatch: () => {},
    });
    assert.doesNotThrow(() => receive({ siteDir: '/a', revision: 'one', path })); off?.();
  }
  let receive!: (frame: SiteThemePreviewRefresh) => void;
  const off = subscribeWorkspaceThemePreview({ bridge: { watchSitePreview: ({ listener }) => { receive = listener; return () => {}; } }, siteDir: '/a', port: 4300, running: true, url: 'http://127.0.0.1:4300/', guest: { reloadIgnoringCache: () => {}, loadURL: () => Promise.reject(new Error('aborted')) }, dispatch: () => {} });
  receive({ siteDir: '/a', revision: 'reject', path: '/about' }); await Promise.resolve(); off?.();
});


test('invalid tool paths never call into a guest; stopped guests never acquire a stream', () => {
  let receive!: (frame: SiteThemePreviewRefresh) => void;
  let calls = 0;
  const guest = { reloadIgnoringCache: () => { calls++; }, loadURL: async () => { calls++; } };
  const bridge = { watchSitePreview: ({ listener }: { listener: (frame: SiteThemePreviewRefresh) => void }) => { receive = listener; return () => {}; } };
  const off = subscribeWorkspaceThemePreview({ bridge, siteDir: '/a', port: 4300, running: true, url: 'http://127.0.0.1:4300/', guest, dispatch: () => {} });
  for (const [index, path] of ['//other.test/', '/%61dmin/', '/%2e%2e/api/', '/x\\y', '/%2fother.test/', '/./admin/', '/api/run', 'https://other.test/'].entries())
    receive({ siteDir: '/a', revision: `invalid-${index}`, path });
  assert.equal(calls, 0); off?.();
  assert.equal(subscribeWorkspaceThemePreview({ bridge: { watchSitePreview: () => assert.fail('stopped subscription') }, siteDir: '/a', port: 4300, running: false, url: 'http://127.0.0.1:4300/', guest, dispatch: () => {} }), undefined);
});

test('delivery checks the actual guest URL even before React observes its navigation', () => {
  let url = 'http://127.0.0.1:4300/about';
  let receive!: (frame: SiteThemePreviewRefresh) => void;
  let calls = 0;
  const off = subscribeWorkspaceThemePreview({
    bridge: { watchSitePreview: ({ listener }) => { receive = listener; return () => {}; } },
    siteDir: '/a', port: 4300, running: true, url,
    guest: { getURL: () => url, reloadIgnoringCache: () => { calls++; }, loadURL: async () => { calls++; } }, dispatch: () => {},
  });
  url = 'http://127.0.0.1:4300/admin/'; receive({ siteDir: '/a', revision: 'admin' });
  url = 'http://127.0.0.1:4200/'; receive({ siteDir: '/a', revision: 'another-site' });
  assert.equal(calls, 0);
  url = 'http://127.0.0.1:4300/about'; receive({ siteDir: '/a', revision: 'own-site' });
  assert.equal(calls, 1); off?.();
});

test('a malformed escape in a tool path, or an unparseable guest URL, is refused rather than navigated', () => {
  let receive!: (frame: SiteThemePreviewRefresh) => void;
  const calls: unknown[] = [];
  let liveUrl = 'http://127.0.0.1:4300/';
  const off = subscribeWorkspaceThemePreview({
    bridge: { watchSitePreview: ({ listener }) => { receive = listener; return () => {}; } },
    siteDir: '/a', port: 4300, running: true, url: 'http://127.0.0.1:4300/',
    guest: { reloadIgnoringCache: () => { calls.push('reload'); }, loadURL: async (url) => { calls.push(url); }, getURL: () => liveUrl },
    dispatch: (action) => calls.push(action),
  });
  // `decodeURIComponent('/%E0%A4%A')` throws: a path that cannot be decoded is never public.
  receive({ siteDir: '/a', revision: 'bad-escape', path: '/%E0%A4%A' });
  assert.deepEqual(calls, []);
  // The guest has navigated somewhere `new URL` cannot parse: leave it alone.
  liveUrl = 'not a url';
  receive({ siteDir: '/a', revision: 'after-navigation' });
  assert.deepEqual(calls, []);
  off?.();
  assert.equal(subscribeWorkspaceThemePreview({
    bridge: { watchSitePreview: () => assert.fail('an unparseable tab URL must not subscribe') },
    siteDir: '/a', port: 4300, running: true, url: '::not a url::',
    guest: { reloadIgnoringCache: () => {}, loadURL: async () => {} }, dispatch: () => {},
  }), undefined);
});

test('an aborted preview navigation stays quiet and a later load failure is reported on the same subscription', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const listeners = new Set<(frame: SiteThemePreviewRefresh) => void>();
  const requests: unknown[] = [], actions: unknown[] = [];
  let failure = new Error('ERR_ABORTED (-3)');
  const off = subscribeWorkspaceThemePreview({
    bridge: { watchSitePreview: ({ siteDir, listener }) => {
      assert.equal(siteDir, '/sites/shop');
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    } },
    siteDir: '/sites/shop', port: 4300, running: true, url: 'http://127.0.0.1:4300/about',
    guest: {
      reloadIgnoringCache: () => assert.fail('a tool path must navigate'),
      loadURL: async (url, options) => { requests.push([url, options]); throw failure; },
    },
    dispatch: (action) => actions.push(action),
  });
  t.after(() => off?.());
  assert.equal(listeners.size, 1);
  for (const listener of listeners) listener({ siteDir: '/sites/shop', revision: 'aborted', path: '/menu' });
  await Promise.resolve();
  assert.deepEqual(requests, [['http://127.0.0.1:4300/menu', { extraHeaders: 'pragma: no-cache\n' }]]);
  assert.deepEqual(logged.mock.calls.map((call) => call.arguments), []);

  failure = new Error('ERR_CONNECTION_REFUSED (-102)');
  for (const listener of listeners) listener({ siteDir: '/sites/shop', revision: 'refused', path: '/contact' });
  await Promise.resolve();
  assert.deepEqual(requests, [
    ['http://127.0.0.1:4300/menu', { extraHeaders: 'pragma: no-cache\n' }],
    ['http://127.0.0.1:4300/contact', { extraHeaders: 'pragma: no-cache\n' }],
  ]);
  assert.deepEqual(actions, [{ type: 'soft-load' }, { type: 'soft-load' }]);
  assert.deepEqual(logged.mock.calls.map((call) => call.arguments), [
    ['[theme-preview] Could not refresh the page', 'Error'],
  ]);
});
