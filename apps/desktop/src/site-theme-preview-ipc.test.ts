import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerSiteThemePreviewIpc } from './site-theme-preview-ipc.ts';
import { SITE_THEME_PREVIEW_CHANNELS as channels } from './contracts/project.ts';

// The trusted window's own page: watch admits only a top-level senderFrame (B115).
const TOP_FRAME = { url: 'file:///sites-home.html', parent: null };

test('IPC claims are scoped to a trusted sender and tab; closing tabs or destroying windows releases them', () => {
  const handlers = new Map<string, Function>(), removed: string[] = [], deliveries: unknown[] = [];
  let claimed = 0, cleaned = 0;
  const sender = { id: 1, getURL: () => 'file:///sites-home.html', once: (_event: string, cb: () => void) => { destroyed = cb; }, removeListener: () => {}, isDestroyed: () => false, send: (_channel: string, frame: unknown) => deliveries.push(frame) };
  let destroyed = () => {};
  const dispose = registerSiteThemePreviewIpc({
    ipcMain: { handle: (channel, listener) => { handlers.set(channel, listener); }, removeHandler: (channel) => { removed.push(channel); } },
    allowed: ({ sender: source }) => source === sender,
    subscriptions: { watch: ({ siteDir, listener }) => { claimed++; listener({ frame: { siteDir, revision: 'one' } }); return () => { cleaned++; }; } },
  });
  const watch = handlers.get(channels.watch)!;
  watch({ sender, senderFrame: TOP_FRAME }, { siteDir: '/a', subscriptionId: '1' });
  watch({ sender, senderFrame: TOP_FRAME }, { siteDir: '/a', subscriptionId: '1' });
  assert.equal(claimed, 1);
  watch({ sender: { ...sender, id: 2 }, senderFrame: TOP_FRAME }, { siteDir: '/b', subscriptionId: '1' });
  assert.equal(claimed, 1);
  assert.deepEqual(deliveries, [{ siteDir: '/a', revision: 'one' }]);
  handlers.get(channels.unwatch)!({ sender, senderFrame: TOP_FRAME }, { subscriptionId: '1' });
  assert.equal(cleaned, 1);
  watch({ sender, senderFrame: TOP_FRAME }, { siteDir: '/a', subscriptionId: '2' });
  destroyed(); assert.equal(cleaned, 2);
  dispose(); assert.deepEqual(removed, [channels.watch, channels.unwatch]);
});

test('disposing releases every live claim of every sender, unhooks their destroy listeners, and removes both handlers', () => {
  const handlers = new Map<string, Function>(), removed: string[] = [], cleaned: string[] = [], unhooked: number[] = [];
  const makeSender = (id: number) => ({ id, getURL: () => 'file:///sites-home.html', once: () => {}, removeListener: () => { unhooked.push(id); }, isDestroyed: () => false, send: () => {} });
  const first = makeSender(1), second = makeSender(2);
  const dispose = registerSiteThemePreviewIpc({
    ipcMain: { handle: (channel, listener) => { handlers.set(channel, listener); }, removeHandler: (channel) => { removed.push(channel); } },
    allowed: () => true,
    subscriptions: { watch: ({ siteDir }) => () => { cleaned.push(siteDir); } },
  });
  const watch = handlers.get(channels.watch)!;
  watch({ sender: first, senderFrame: TOP_FRAME }, { siteDir: '/a', subscriptionId: 'tab-1' });
  watch({ sender: first, senderFrame: TOP_FRAME }, { siteDir: '/b', subscriptionId: 'tab-2' });
  watch({ sender: second, senderFrame: TOP_FRAME }, { siteDir: '/c', subscriptionId: 'tab-1' });
  dispose();
  assert.deepEqual(cleaned, ['/a', '/b', '/c']);
  assert.deepEqual(unhooked, [1, 2]);
  assert.deepEqual(removed, [channels.watch, channels.unwatch]);
});

test('IPC ignores untrusted, destroyed or malformed claims and never pushes to a destroyed sender', () => {
  const handlers = new Map<string, Function>(), deliveries: unknown[] = [], detached: string[] = [];
  let destroy!: () => void;
  let destroyed = false, claimed = 0, push!: (required: { frame: { siteDir: string; revision: string } }) => void;
  const sender = { id: 1, getURL: () => 'file:///sites-home.html', once: (_event: string, fn: () => void) => { destroy = fn; }, removeListener: (event: string) => { detached.push(event); }, isDestroyed: () => destroyed, send: (_channel: string, frame: unknown) => deliveries.push(frame) };
  const stranger = { ...sender, id: 2 };
  registerSiteThemePreviewIpc({
    ipcMain: { handle: (channel, listener) => { handlers.set(channel, listener); }, removeHandler: () => {} },
    allowed: ({ sender: source }) => source === sender,
    subscriptions: { watch: ({ listener }) => { claimed++; push = listener; return () => {}; } },
  });
  const watch = handlers.get(channels.watch)!, unwatch = handlers.get(channels.unwatch)!;
  for (const input of [undefined, 'x', {}, { siteDir: '/a' }, { subscriptionId: '1' }, { siteDir: 3, subscriptionId: '1' }, { siteDir: '/a', subscriptionId: 'bad id!' }, { siteDir: '/a', subscriptionId: 7 }]) {
    watch({ sender, senderFrame: TOP_FRAME }, input);
  }
  watch({ sender: stranger, senderFrame: TOP_FRAME }, { siteDir: '/a', subscriptionId: '1' });
  assert.equal(claimed, 0);
  // Unwatching an unknown sender or a malformed id is a no-op, not a throw.
  unwatch({ sender: stranger }, { subscriptionId: '1' });
  unwatch({ sender, senderFrame: TOP_FRAME }, { subscriptionId: '../x' });
  unwatch({ sender }, null);
  watch({ sender, senderFrame: TOP_FRAME }, { siteDir: '/a', subscriptionId: '1' });
  watch({ sender, senderFrame: TOP_FRAME }, { siteDir: '/b', subscriptionId: '2' });
  assert.equal(claimed, 2);
  // One of two claims closed keeps the sender's destroy hook; the last one releases it.
  unwatch({ sender, senderFrame: TOP_FRAME }, { subscriptionId: '1' });
  assert.deepEqual(detached, []);
  destroyed = true;
  push({ frame: { siteDir: '/b', revision: 'late' } });
  assert.deepEqual(deliveries, []);
  watch({ sender, senderFrame: TOP_FRAME }, { siteDir: '/c', subscriptionId: '3' });
  assert.equal(claimed, 2);
  destroy();
  assert.deepEqual(detached, ['destroyed']);
});

test('a non-top-frame preview invocation does not acquire a subscription', () => {
  // Repro: watch with a synthetic event { sender: trusted, senderFrame: { parent: <top> } } — watch() is still called once.
  const handlers = new Map<string, Function>();
  let claimed = 0;
  const sender = { id: 1, getURL: () => 'file:///sites-home.html', once: () => {}, removeListener: () => {}, isDestroyed: () => false, send: () => {} };
  registerSiteThemePreviewIpc({
    ipcMain: { handle: (channel, listener) => { handlers.set(channel, listener); }, removeHandler: () => {} },
    allowed: ({ sender: source }) => source === sender,
    subscriptions: { watch: () => { claimed++; return () => {}; } },
  });
  const subframe = { url: 'file:///sites-home.html', parent: { url: 'file:///sites-home.html', parent: null } };
  handlers.get(channels.watch)!({ sender, senderFrame: subframe }, { siteDir: '/a', subscriptionId: 'frame-1' });
  // A frame torn down mid-flight arrives with no senderFrame at all: unknown origin, same refusal.
  handlers.get(channels.watch)!({ sender, senderFrame: null }, { siteDir: '/a', subscriptionId: 'frame-2' });
  assert.equal(claimed, 0, 'a subframe must not acquire a preview subscription');
});

test('admitted watch and unwatch faults carry references and release their claims', () => {
  const ids = ['ERR-0000-0000-0000-0001', 'ERR-0000-0000-0000-0002'];
  const { reporter, reports } = createRecordingReporter({ ids, iso: '2026-11-28T00:00:00Z' });
  const handlers = new Map<string, Function>();
  const delivered: unknown[] = [];
  let attempts = 0, unhooked = 0;
  const sender = { id: 1, getURL: () => TOP_FRAME.url, once: () => {}, removeListener: () => { unhooked++; },
    isDestroyed: () => false, send: (_channel: string, frame: unknown) => delivered.push(frame) };
  registerSiteThemePreviewIpc({
    ipcMain: { handle: (channel, listener) => { handlers.set(channel, listener); }, removeHandler: () => {} },
    allowed: ({ sender: source }) => source === sender,
    reporter,
    subscriptions: { watch: ({ siteDir, listener }) => {
      if (++attempts === 1) throw new Error('PRIVATE_WATCH');
      listener({ frame: { siteDir, revision: 'one' } });
      return () => { throw new Error('PRIVATE_UNWATCH'); };
    } },
  });
  const event = { sender, senderFrame: TOP_FRAME };
  const input = { siteDir: '/site', subscriptionId: 'same' };
  const watch = handlers.get(channels.watch)!, unwatch = handlers.get(channels.unwatch)!;
  assert.equal(watch({ ...event, senderFrame: null }, input), undefined);
  assert.equal(attempts, 0);
  assert.deepEqual(watch(event, input), { kind: 'desktop-failure', code: 'PREVIEW_WATCH_FAILED', errorId: ids[0] });
  assert.equal(watch(event, input), undefined);
  assert.equal(attempts, 2);
  assert.deepEqual(delivered, [{ siteDir: '/site', revision: 'one' }]);
  assert.deepEqual(unwatch(event, input), { kind: 'desktop-failure', code: 'PREVIEW_UNWATCH_FAILED', errorId: ids[1] });
  assert.equal(unwatch(event, input), undefined);
  assert.equal(unhooked, 2);
  assert.deepEqual(reports.map(report => report.context.incidentId), ids);
});
