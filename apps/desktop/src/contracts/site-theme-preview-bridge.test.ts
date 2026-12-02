import assert from 'node:assert/strict';
import test from 'node:test';
import { createSiteThemePreviewBridge } from './site-theme-preview-bridge.js';
import { SITE_THEME_PREVIEW_CHANNELS as channels } from './project.js';
import type { SiteThemePreviewRefresh } from './project.js';

// Runs under tsx with the other contracts tests: the bridge's './project.js' import is for the
// compiled preload, and plain node type-stripping (the main-process runner) cannot resolve it.

test('concurrent preview subscriptions keep distinct claims and detach independently with explicit options', () => {
  const invokes: unknown[] = [], subscriptions: string[] = [];
  const listeners = new Set<(frame: SiteThemePreviewRefresh) => void>();
  const firstFrames: SiteThemePreviewRefresh[] = [], secondFrames: SiteThemePreviewRefresh[] = [];
  const watch = createSiteThemePreviewBridge({
    invoke: async (request) => { invokes.push(request); },
    subscribe: ({ channel, listener }) => {
      subscriptions.push(channel);
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  }, {});
  const offFirst = watch({ siteDir: '/first', listener: (frame) => firstFrames.push(frame) }, {});
  const offSecond = watch({ siteDir: '/second', listener: (frame) => secondFrames.push(frame) }, {});
  assert.deepEqual(subscriptions, ['runner:sites:theme-preview:event', 'runner:sites:theme-preview:event']);
  const before = { siteDir: '/second', revision: 'r1', path: 'theme.css' };
  listeners.forEach((listener) => listener(before));
  assert.deepEqual(firstFrames, [before]);
  assert.deepEqual(secondFrames, [before]);
  offFirst();
  offFirst();
  assert.equal(listeners.size, 1);
  const after = { siteDir: '/second', revision: 'r2' };
  listeners.forEach((listener) => listener(after));
  assert.deepEqual(firstFrames, [before]);
  assert.deepEqual(secondFrames, [before, after]);
  offSecond();
  assert.equal(listeners.size, 0);
  assert.deepEqual(invokes, [
    { channel: 'runner:sites:theme-preview:watch', input: { siteDir: '/first', subscriptionId: 'theme-preview-1' } },
    { channel: 'runner:sites:theme-preview:watch', input: { siteDir: '/second', subscriptionId: 'theme-preview-2' } },
    { channel: 'runner:sites:theme-preview:unwatch', input: { subscriptionId: 'theme-preview-1' } },
    { channel: 'runner:sites:theme-preview:unwatch', input: { subscriptionId: 'theme-preview-2' } },
  ]);
});

test('preload bridge uses fixed IPC channels, strips Electron event, and tears down its listener and claim', async () => {
  const invokes: unknown[] = [], frames: unknown[] = [];
  let receive!: (frame: { siteDir: string; revision: string }) => void, detached = false;
  const watch = createSiteThemePreviewBridge({
    invoke: async ({ channel, input }, _options = {}) => { invokes.push([channel, input]); },
    subscribe: ({ listener }, _options = {}) => { receive = listener; return () => { detached = true; }; },
  });
  const off = watch({ siteDir: '/a', listener: (frame) => frames.push(frame) });
  const id = (invokes[0] as [string, { subscriptionId: string }])[1].subscriptionId;
  assert.deepEqual(invokes[0], [channels.watch, { siteDir: '/a', subscriptionId: id }]);
  receive({ siteDir: '/a', revision: 'one' }); assert.equal(frames.length, 1);
  off(); off();
  assert.equal(detached, true);
  assert.deepEqual(invokes[1], [channels.unwatch, { subscriptionId: id }]);
  assert.equal(invokes.length, 2);
  receive({ siteDir: '/a', revision: 'late' }); assert.equal(frames.length, 1);
  await Promise.resolve();
});

test('a rejected watch or unwatch claim is swallowed: preview is best-effort and never an unhandled rejection', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const invoked: string[] = [];
    let detached = 0;
    const watch = createSiteThemePreviewBridge({
      invoke: async ({ channel }, _options = {}) => { invoked.push(channel); throw new Error(`${channel} refused`); },
      subscribe: () => () => { detached++; },
    });
    const off = watch({ siteDir: '/a', listener: () => undefined });
    off();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(invoked, [channels.watch, channels.unwatch]);
    assert.equal(detached, 1);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
