import type { DesktopSiteOpen } from "../contracts/project.js";
import { renderHook } from './dom-hook-harness.js';
/**
 * @file `useProjectTabs` rendered from its real module under jsdom. Moved from
 * `App.hooks.render.test.ts` with the split.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { settle } from './app-hooks.test-support.js';
import { useDesktopOpenSite, useProjectTabs } from './use-project-tabs.hooks.js';

test('useProjectTabs: opening adds once and selects, remembers an admin page, and closing picks a neighbour', (t) => {
  const hook = renderHook({ t, useHook: () => useProjectTabs() });
  act(() => hook.current().openProjectTab({ id: 'a' }));
  act(() => hook.current().openProjectTab({ id: 'b' }, { adminPage: { page: 'import' } }));
  act(() => hook.current().openProjectTab({ id: 'c' }));
  act(() => hook.current().openProjectTab({ id: 'a' }));
  assert.deepEqual(hook.current().openTabs, ['a', 'b', 'c']);
  assert.equal(hook.current().activeTab, 'a');
  const pages = hook.current().adminPages;
  assert.deepEqual(pages, { b: { page: 'import' } });
  act(() => hook.current().openProjectTab({ id: 'b' }, { adminPage: { page: 'import' } }));
  assert.equal(hook.current().adminPages, pages, 'reopening on the same page keeps the same record');
  act(() => hook.current().closeProjectTab({ id: 'c' }));
  assert.equal(hook.current().adminPages, pages, 'closing a tab with no page leaves the pages untouched');
  assert.equal(hook.current().activeTab, 'b', 'reopening b selected it');
  act(() => hook.current().closeProjectTab({ id: 'b' }));
  assert.deepEqual(hook.current().openTabs, ['a']);
  assert.equal(hook.current().activeTab, 'a');
  assert.deepEqual(hook.current().adminPages, {});
});

test('useProjectTabs: closing a tab that is not selected keeps the selection where it is', (t) => {
  const hook = renderHook({ t, useHook: () => useProjectTabs() });
  act(() => hook.current().openProjectTab({ id: 'a' }));
  act(() => hook.current().openProjectTab({ id: 'b' }));
  act(() => hook.current().closeProjectTab({ id: 'a' }));
  assert.deepEqual([hook.current().openTabs, hook.current().activeTab], [['b'], 'b']);
  act(() => hook.current().closeProjectTab({ id: 'b' }));
  assert.deepEqual([hook.current().openTabs, hook.current().activeTab], [[], null], 'the last tab closed returns to the sites home tab');
});

test('useProjectTabs: closing the selected middle tab selects its right neighbour, then the left one when none is to its right', (t) => {
  const hook = renderHook({ t, useHook: () => useProjectTabs() });
  for (const id of ['a', 'b', 'c']) act(() => hook.current().openProjectTab({ id: id }));
  act(() => hook.current().setActiveTab('b'));
  act(() => hook.current().closeProjectTab({ id: 'b' }));
  assert.deepEqual([hook.current().openTabs, hook.current().activeTab], [['a', 'c'], 'c']);
  act(() => hook.current().closeProjectTab({ id: 'c' }));
  assert.deepEqual([hook.current().openTabs, hook.current().activeTab], [['a'], 'a']);
});

test('useProjectTabs: reopening a tab without a page keeps the admin page it was sent to', (t) => {
  const hook = renderHook({ t, useHook: () => useProjectTabs() });
  act(() => hook.current().openProjectTab({ id: 'a' }, { adminPage: { page: 'import' } }));
  act(() => hook.current().openProjectTab({ id: 'b' }));
  assert.deepEqual([hook.current().adminPages, hook.current().activeTab], [{ a: { page: 'import' } }, 'b']);
  act(() => hook.current().openProjectTab({ id: 'a' }));
  assert.deepEqual([hook.current().adminPages, hook.current().activeTab], [{ a: { page: 'import' } }, 'a'], 'reopening without a page keeps where the tab was sent');
});

test('useProjectTabs reports complete open lists initially and after changes, including hidden tabs', (t) => {
  const reports: string[][] = [];
  const getBridge = () => ({ reportOpenSiteTabs: async ({ siteIds }: { siteIds: readonly string[] }) => { reports.push([...siteIds]); } });
  const hook = renderHook({ t, useHook: () => useProjectTabs({}, { getBridge }) });
  act(() => hook.current().openProjectTab({ id: 'a' }));
  act(() => hook.current().openProjectTab({ id: 'b' }));
  act(() => hook.current().setActiveTab(null));
  act(() => hook.current().openProjectTab({ id: 'a' }));
  act(() => hook.current().closeProjectTab({ id: 'a' }));
  assert.deepEqual(reports, [[], ['a'], ['a', 'b'], ['b']]);
});

test('a refused presence report does not prevent the next complete report', async (t) => {
  const failure = new Error('main was restarting');
  const logged = t.mock.method(console, 'error', () => {});
  const calls: { siteIds: readonly string[] }[] = [];
  const getBridge = () => ({ reportOpenSiteTabs: async (input: { siteIds: readonly string[] }) => {
    calls.push(input);
    if (input.siteIds.length === 1) throw failure;
  } });
  const hook = renderHook({ t, useHook: () => useProjectTabs({}, { getBridge }) });
  act(() => hook.current().openProjectTab({ id: 'catalog' }));
  await settle();
  assert.deepEqual(hook.current().openTabs, ['catalog']);
  act(() => hook.current().openProjectTab({ id: 'orders' }));
  await settle();
  assert.deepEqual(calls, [{ siteIds: [] }, { siteIds: ['catalog'] }, { siteIds: ['catalog', 'orders'] }]);
  assert.deepEqual(logged.mock.calls.map(({ arguments: args }) => args), [['[tovu-desktop] report open site tabs:', failure]]);
  assert.equal(hook.current().activeTab, 'orders');
});

test('desktop site_open uses the same tab owner and unsubscribes on unmount', (t) => {
  let open: ((input: DesktopSiteOpen) => void) | undefined;
  const getBridge = () => ({ onDesktopOpenSite: ({ listener }: { listener: (input: DesktopSiteOpen) => void }) => {
    open = listener;
    return () => { open = undefined; };
  } });
  let shown = 0;
  const hook = renderHook({ t, useHook: () => {
    const tabs = useProjectTabs();
    useDesktopOpenSite({ openProjectTab: tabs.openProjectTab, showProjects: () => { shown++; } }, { getBridge });
    return tabs;
  } });
  act(() => hook.current().openProjectTab({ id: 'one' }));
  act(() => open?.({ id: 'two', view: 'site' }));
  assert.deepEqual(hook.current().surfaceRequests, { two: { view: 'site' } });
  act(() => open?.({ id: 'one' }));
  assert.deepEqual(hook.current().openTabs, ['one', 'two']);
  assert.equal(hook.current().activeTab, 'one');
  assert.equal(shown, 2);
  hook.unmount();
  assert.equal(open, undefined);
});
