/**
 * @file The Websites grid's stored sort, pins and hidden sites: writes and seeded hook reads,
 * and `useWiredSiteListPrefs` (Jini's `useSiteListPrefs` bound to this store) rendered from its real module with storage injected through its port.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';

import { DEFAULT_SITE_LIST_PREFS, type SiteListPrefs } from '@jini-ai/ui/site-card';
import { renderHook } from './dom-hook-harness.js';
import {
  SITE_LIST_STORAGE_KEY,
  siteListPrefsPort,
  useWiredSiteListPrefs,
  writeSiteListPrefs,
  type SiteListStorage,
} from './use-site-list-prefs.hooks.js';

const CHOSEN: SiteListPrefs = { sort: 'name', pinned: ['/sites/a'], hidden: ['/sites/b'] };

function memoryStorage(seed: string | null = null) {
  const writes: string[] = [];
  let value = seed;
  const storage: SiteListStorage = {
    getItem: ({ key }) => (key === SITE_LIST_STORAGE_KEY ? value : null),
    setItem: ({ key, value: next }) => { assert.equal(key, SITE_LIST_STORAGE_KEY); value = next; writes.push(next); },
  };
  return { storage, writes };
}

const deniedStorage: SiteListStorage = {
  getItem: () => { throw new Error('storage denied'); },
  setItem: () => { throw new Error('storage denied'); },
};

test('nothing stored reads as the defaults', (t) => {
  const { storage } = memoryStorage();
  const hook = renderHook({ t, useHook: () => useWiredSiteListPrefs({}, { storage }) });
  assert.equal(hook.current().prefs, DEFAULT_SITE_LIST_PREFS);
});

test('stored choices read back as saved', (t) => {
  const { storage } = memoryStorage(JSON.stringify(CHOSEN));
  const hook = renderHook({ t, useHook: () => useWiredSiteListPrefs({}, { storage }) });
  assert.deepEqual(hook.current().prefs, CHOSEN);
});

test('damaged JSON and denied storage read as the defaults, so they can never blank the grid', (t) => {
  const { storage } = memoryStorage('{not json');
  const damaged = renderHook({ t, useHook: () => useWiredSiteListPrefs({}, { storage }) });
  assert.equal(damaged.current().prefs, DEFAULT_SITE_LIST_PREFS);
  const denied = renderHook({ t, useHook: () => useWiredSiteListPrefs({}, { storage: deniedStorage }) });
  assert.equal(denied.current().prefs, DEFAULT_SITE_LIST_PREFS);
});

test('valid JSON with bad fields keeps only what is valid', (t) => {
  const stored = JSON.stringify({ sort: 'sideways', pinned: ['/sites/a', 7], hidden: 'all' });
  const { storage } = memoryStorage(stored);
  const hook = renderHook({ t, useHook: () => useWiredSiteListPrefs({}, { storage }) });
  assert.deepEqual(hook.current().prefs, { sort: 'recent', pinned: ['/sites/a'], hidden: [] });
});

test('a write saves JSON under the one key, and denied storage does not throw', () => {
  const memory = memoryStorage();
  writeSiteListPrefs({ storage: memory.storage, prefs: CHOSEN });
  assert.deepEqual(memory.writes, [JSON.stringify(CHOSEN)]);
  assert.doesNotThrow(() => writeSiteListPrefs({ storage: deniedStorage, prefs: CHOSEN }));
});

test('the hook starts from storage, reads it once, and a change updates the screen and storage', (t) => {
  const memory = memoryStorage(JSON.stringify(CHOSEN));
  let reads = 0;
  const counted: SiteListStorage = { ...memory.storage, getItem: ({ key }) => { reads += 1; return memory.storage.getItem({ key }); } };
  const hook = renderHook({ t, useHook: () => useWiredSiteListPrefs({}, { storage: counted }) });
  assert.deepEqual(hook.current().prefs, CHOSEN);
  hook.rerender();
  assert.equal(reads, 1, 'storage is read when the grid mounts, not on every render');

  const next: SiteListPrefs = { ...CHOSEN, pinned: [] };
  act(() => hook.current().onPrefsChange(next));
  assert.equal(hook.current().prefs, next);
  assert.deepEqual(memory.writes, [JSON.stringify(next)]);
});

test('with storage denied a change still applies for this session', (t) => {
  const hook = renderHook({ t, useHook: () => useWiredSiteListPrefs({}, { storage: deniedStorage }) });
  assert.equal(hook.current().prefs, DEFAULT_SITE_LIST_PREFS);
  act(() => hook.current().onPrefsChange(CHOSEN));
  assert.equal(hook.current().prefs, CHOSEN);
});

test('with no storage given the hook uses the window store, and that store really persists', (t) => {
  // Reached through the default parameter, so the `window.localStorage` adapter itself is exercised.
  const first = renderHook({ t, useHook: () => useWiredSiteListPrefs() });
  act(() => first.current().onPrefsChange(CHOSEN));
  assert.equal(window.localStorage.getItem(SITE_LIST_STORAGE_KEY), JSON.stringify(CHOSEN));
  first.unmount();
  const second = renderHook({ t, useHook: () => useWiredSiteListPrefs() });
  assert.deepEqual(second.current().prefs, CHOSEN);
  window.localStorage.removeItem(SITE_LIST_STORAGE_KEY);
});

test('the unseeded preferences port loads the raw saved choices and reads back later saves', async () => {
  const key = 'tovu-runner.site-list';
  const initial = { sort: 'name', pinned: ['/sites/shop'], hidden: ['/sites/blog'], future: 3 };
  const { storage } = memoryStorage(JSON.stringify(initial));
  const port = siteListPrefsPort({ storage });
  assert.deepEqual(await port.load(), initial, 'validation belongs to the consumer of the port');

  const next: SiteListPrefs = { sort: 'recent', pinned: ['/sites/blog'], hidden: [] };
  await port.save({ next });
  assert.equal(storage.getItem({ key }), JSON.stringify(next));
  assert.deepEqual(await port.load(), next);
});
