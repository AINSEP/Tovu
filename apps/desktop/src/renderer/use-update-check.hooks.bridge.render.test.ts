import { renderHook } from './dom-hook-harness.js';
/**
 * @file `useUpdateCheck` rendered from its real module under jsdom, bridge injected (no module
 * mocks). The controller's own rules (one check at a time, `onDone` on success and failure) are
 * tested in `@jini-ai/desktop-host`; this pins the Tovu binding: the row is unavailable on a stale
 * preload, an inline `onDone` that changes every render neither rebuilds the controller nor is
 * called stale, and a broken channel is logged under Tovu's own prefix.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { deferred, settle } from './app-hooks.test-support.js';
import { installDom } from './dom-hook-harness.js';
import type { RunnerInventoryBridge } from './runner-api.js';
import { useUpdateCheck } from './use-update-check.hooks.js';
import { assertIncidentLog } from './shell-incident.test-support.js';

test('useUpdateCheck: a preload without the method leaves the row unavailable and a click does nothing', async (t) => {
  let done = 0;
  const hook = renderHook({ t, useHook: () => useUpdateCheck({ onDone: () => { done++; } }, { bridge: {} }) });
  assert.equal(hook.current().available, false);
  await act(() => hook.current().checkForUpdates());
  assert.equal(done, 0);
});

test('useUpdateCheck: reads Checking… until main answers, survives a re-render with a fresh onDone, and calls the latest one', async (t) => {
  const reply = deferred<void>();
  let calls = 0;
  const bridge = { checkForUpdates: () => { calls++; return reply.promise; } };
  const done: string[] = [];
  let label = 'first';
  const hook = renderHook({ t, useHook: () => useUpdateCheck({ onDone: () => { done.push(label); } }, { bridge }) });
  assert.deepEqual({ available: hook.current().available, checking: hook.current().checking }, { available: true, checking: false });
  let pending!: Promise<void>;
  act(() => { pending = hook.current().checkForUpdates(); });
  assert.equal(hook.current().checking, true);
  label = 'latest';
  hook.rerender();
  assert.equal(hook.current().checking, true, 'a fresh inline onDone does not rebuild the controller and drop the running check');
  await act(() => hook.current().checkForUpdates());
  assert.equal(calls, 1, 'one check at a time');
  reply.resolve();
  await act(async () => { await pending; });
  assert.equal(hook.current().checking, false);
  assert.deepEqual(done, ['latest']);
});

test('useUpdateCheck: a broken IPC channel is logged with the desktop prefix and still closes the menu', async (t) => {
  const logged: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { logged.push(args); });
  let done = 0;
  const secret = ['update', 'bridge', 'test'].join('-');
  const bridge = { checkForUpdates: async () => { throw new Error(`channel closed password=${secret}`); } };
  const hook = renderHook({ t, useHook: () => useUpdateCheck({ onDone: () => { done++; } }, { bridge }) });
  await act(() => hook.current().checkForUpdates());
  await settle();
  assert.equal(logged.length, 1);
  const { diagnostic } = assertIncidentLog({ args: logged[0],
    message: '[tovu-desktop] [incident] Start update check failed', cause: 'channel closed' });
  assert.equal(diagnostic.includes(secret), false, 'credentials must not reach the local log');
  assert.equal(done, 1);
  assert.equal(hook.current().checking, false);
});

test('the default preload binding checks for updates and closes the settings menu after it answers', async (t) => {
  const window = installDom();
  const reply = deferred<void>();
  const events: string[] = [];
  const bridge = {
    checkForUpdates: () => { events.push('check'); return reply.promise; },
  } satisfies Pick<RunnerInventoryBridge, 'checkForUpdates'>;
  Object.defineProperty(window, 'tovuRunner', { configurable: true, value: bridge });
  t.after(() => Reflect.deleteProperty(window, 'tovuRunner'));

  const hook = renderHook({ t, useHook: () => useUpdateCheck({ onDone: () => events.push('close') }) });
  assert.equal(hook.current().available, true);
  let pending!: Promise<void>;
  act(() => { pending = hook.current().checkForUpdates(); });
  assert.equal(hook.current().checking, true);
  assert.deepEqual(events, ['check']);
  await act(async () => { reply.resolve(); await pending; });
  assert.equal(hook.current().checking, false);
  assert.deepEqual(events, ['check', 'close']);
});
