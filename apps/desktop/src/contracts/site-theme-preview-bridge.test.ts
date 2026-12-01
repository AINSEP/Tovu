import assert from 'node:assert/strict';
import test from 'node:test';
import { createSiteThemePreviewBridge } from './site-theme-preview-bridge.js';
import { SITE_THEME_PREVIEW_CHANNELS as channels } from './project.js';

// Runs under tsx with the other contracts tests: the bridge's './project.js' import is for the
// compiled preload, and plain node type-stripping (the main-process runner) cannot resolve it.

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

test('independent preview subscriptions keep unique claims and closing one leaves the other active', async () => {
  type Frame = { siteDir: string; revision: string };
  const listeners = new Set<(frame: Frame) => void>();
  const claims = new Map<string, string | undefined>();
  const invokes: unknown[] = [], received: unknown[] = [];
  const watch = createSiteThemePreviewBridge({
    invoke: async ({ channel, input }) => {
      invokes.push({ channel, input });
      if (channel === channels.watch) claims.set(input.subscriptionId, input.siteDir);
      else {
        assert.equal(channel, channels.unwatch);
        assert.equal(claims.delete(input.subscriptionId), true);
      }
    },
    subscribe: ({ channel, listener }) => {
      assert.equal(channel, channels.event);
      listeners.add(listener);
      return () => { assert.equal(listeners.delete(listener), true); };
    },
  });
  const first = watch({ siteDir: '/a', listener: frame => received.push(['a', frame]) });
  const second = watch({ siteDir: '/b', listener: frame => received.push(['b', frame]) });
  assert.deepEqual([...claims], [['theme-preview-1', '/a'], ['theme-preview-2', '/b']]);
  assert.equal(listeners.size, 2);
  first(); first();
  assert.deepEqual([...claims], [['theme-preview-2', '/b']]);
  assert.equal(listeners.size, 1);
  for (const listener of listeners) listener({ siteDir: '/b', revision: 'changed' });
  assert.deepEqual(received, [['b', { siteDir: '/b', revision: 'changed' }]]);
  second(); second();
  await Promise.resolve();
  assert.equal(listeners.size, 0);
  assert.deepEqual([...claims], []);
  assert.deepEqual(invokes, [
    { channel: channels.watch, input: { siteDir: '/a', subscriptionId: 'theme-preview-1' } },
    { channel: channels.watch, input: { siteDir: '/b', subscriptionId: 'theme-preview-2' } },
    { channel: channels.unwatch, input: { subscriptionId: 'theme-preview-1' } },
    { channel: channels.unwatch, input: { subscriptionId: 'theme-preview-2' } },
  ]);
});
