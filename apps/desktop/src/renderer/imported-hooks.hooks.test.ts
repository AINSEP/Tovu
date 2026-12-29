/**
 * The three settings/version hooks rendered from their real modules under jsdom. Ports are injected
 * (bridge, action hook, folders hook); no module mocks.
 * The default action hook (Jini's useAsyncAction) is not rendered here: in a dev tree Jini is linked
 * and brings its own React copy, so its hooks see a null dispatcher.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { SiteFolders } from '../contracts/project.js';
import { useAppVersion } from './use-app-version.hooks.js';
import { useSiteFolders, type SiteFoldersSettings } from './use-site-folders.hooks.js';
import { useSiteStorageSettings } from './use-site-storage-settings.hooks.js';
import { assertIncidentCopy } from './shell-incident.test-support.js';

type TestContext = { after: (fn: () => void) => void };

// One jsdom for the whole file: node --test runs each test file in its own process.
const { JSDOM } = createRequire(import.meta.url)('jsdom');
const dom = new JSDOM('<!doctype html><body></body>');
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });

/** Render `useHook` into its own jsdom root; `current()` is the latest return value. */
function renderHook<T>(t: TestContext, useHook: () => T) {
  let latest: T;
  function Probe() { latest = useHook(); return null; }
  const root = createRoot(dom.window.document.body.appendChild(dom.window.document.createElement('div')));
  let mounted = true;
  const unmount = () => { if (mounted) { mounted = false; act(() => root.unmount()); } };
  t.after(unmount);
  act(() => root.render(createElement(Probe)));
  return { current: () => latest!, rerender: () => act(() => root.render(createElement(Probe))), unmount };
}

const settle = () => act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });

/** The action-hook port: the same {saving, error, setError, run} contract as Jini's useAsyncAction. */
function useFakeAction() {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async ({ action, describeError }: { action: () => Promise<void>; describeError: (failure: unknown) => string }) => {
    setSaving(true); setError(null);
    try { await action(); } catch (failure) { setError(describeError(failure)); } finally { setSaving(false); }
  };
  return { saving, error, setError, run } as unknown as ReturnType<NonNullable<Parameters<typeof useSiteFolders>[1]>['useAction'] & {}>;
}

test('useAppVersion: loads the version, keeps a failure message, and waits without a bridge', async (t) => {
  t.mock.method(console, 'error', () => {});
  const ok = renderHook(t, () => useAppVersion({}, { bridge: okBridge }));
  assert.deepEqual(ok.current(), { version: null, error: null });
  await settle();
  assert.deepEqual(ok.current(), { version: '0.1.14', error: null });

  const failing = renderHook(t, () => useAppVersion({}, { bridge: failBridge }));
  await settle();
  assert.equal(failing.current().version, null);
  const failureId = assertIncidentCopy({ copy: failing.current().error, message: 'The app version could not be read.' });

  const thrown = renderHook(t, () => useAppVersion({}, { bridge: stringBridge }));
  await settle();
  assert.equal(thrown.current().version, null);
  const thrownId = assertIncidentCopy({ copy: thrown.current().error, message: 'The app version could not be read.' });
  assert.notEqual(thrownId, failureId, 'distinct failures receive distinct incidents');

  const emptyBridge = {};
  const missing = renderHook(t, () => useAppVersion({}, { bridge: emptyBridge }));
  await settle();
  assert.deepEqual(missing.current(), { version: null, error: null });

  // A reply after unmount is dropped.
  let resolveLate!: (version: string) => void;
  let rejectLate!: (error: Error) => void;
  const lateBridge = { getAppVersion: () => new Promise<string>((resolve) => { resolveLate = resolve; }) };
  const lateFailBridge = { getAppVersion: () => new Promise<string>((_resolve, reject) => { rejectLate = reject; }) };
  const late = renderHook(t, () => useAppVersion({}, { bridge: lateBridge }));
  const lateFail = renderHook(t, () => useAppVersion({}, { bridge: lateFailBridge }));
  late.unmount(); lateFail.unmount();
  resolveLate('9.9.9'); rejectLate(new Error('late'));
  await settle();
  assert.deepEqual(late.current(), { version: null, error: null });
  assert.deepEqual(lateFail.current(), { version: null, error: null });
});
const okBridge = { getAppVersion: async () => '0.1.14' };
const failBridge = { getAppVersion: async (): Promise<string> => { throw new Error('IPC down'); } };
const stringBridge = { getAppVersion: async (): Promise<string> => { throw 'plain'; } };

const FOLDERS: SiteFolders = { roots: ['/home'], extraRoots: ['/extra'], home: '/home', databases: 'inSite' };

function foldersBridge(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const bridge = {
    listSiteFolders: async () => FOLDERS,
    addSiteFolder: async () => { calls.push('add'); return { ...FOLDERS, extraRoots: ['/extra', '/added'] }; },
    removeSiteFolder: async ({ root }: { root: string }) => { calls.push(`remove ${root}`); return { ...FOLDERS, extraRoots: [] }; },
    setSitesHome: async () => { calls.push('home'); return { ...FOLDERS, home: '/new-home' }; },
    saveSiteSettings: async (patch: { databases: string }) => { calls.push(`save ${patch.databases}`); return { ...FOLDERS, databases: patch.databases as 'appData' }; },
    rescanSites: async () => { calls.push('rescan'); },
    ...overrides,
  };
  return { bridge, calls };
}

test('useSiteFolders: loads, applies every action result, and keeps a null picker result out', async (t) => {
  const { bridge, calls } = foldersBridge();
  const getBridge = () => bridge as never;
  const hook = renderHook(t, () => useSiteFolders({}, { getBridge, useAction: useFakeAction }));
  assert.equal(hook.current().busy, true);
  await settle();
  assert.deepEqual(hook.current().folders, FOLDERS);
  assert.equal(hook.current().busy, false);

  await act(() => hook.current().addFolder());
  assert.deepEqual(hook.current().folders.extraRoots, ['/extra', '/added']);
  await act(() => hook.current().removeFolder({ root: '/added' }));
  assert.deepEqual(hook.current().folders.extraRoots, []);
  await act(() => hook.current().setHome());
  assert.equal(hook.current().folders.home, '/new-home');
  await act(() => hook.current().saveSettings({ databases: 'appData' }));
  assert.equal(hook.current().folders.databases, 'appData');
  assert.deepEqual(calls, ['add', 'rescan', 'remove /added', 'home', 'save appData']);

  bridge.addSiteFolder = async () => null as never;
  await act(() => hook.current().addFolder());
  assert.equal(hook.current().folders.databases, 'appData', 'a cancelled picker leaves settings intact');
  assert.equal(calls.filter((call) => call === 'rescan').length, 1, 'a cancelled picker does not rescan');
});

test('useSiteFolders: a missing bridge or method and a failed load surface readable errors', async (t) => {
  const noBridge = () => undefined;
  const none = renderHook(t, () => useSiteFolders({}, { getBridge: noBridge, useAction: useFakeAction }));
  await settle();
  assert.equal(none.current().error, 'Sites folders settings are unavailable in this desktop version.');
  assert.equal(none.current().busy, false, 'an older preload is not left loading');
  for (const [action, message] of [
    ['addFolder', 'Sites folders settings are unavailable in this desktop version.'],
    ['removeFolder', 'Sites folders settings are unavailable in this desktop version.'],
    ['setHome', 'Sites home settings are unavailable in this desktop version.'],
    ['saveSettings', 'Sites settings are unavailable in this desktop version.'],
  ] as const) {
    const run = none.current()[action] as (arg: never) => Promise<void>;
    await act(() => run((action === 'removeFolder' ? { root: '/x' } : { databases: 'inSite' }) as never));
    assert.equal(none.current().error, message);
  }
  act(() => none.current().clearError());
  assert.equal(none.current().error, null);

  const { bridge } = foldersBridge({ listSiteFolders: async () => { throw new Error("Error invoking remote method 'runner:sites:folders': Error: disk gone"); } });
  const getFailing = () => bridge as never;
  const failed = renderHook(t, () => useSiteFolders({}, { getBridge: getFailing, useAction: useFakeAction }));
  await settle();
  assert.equal(failed.current().error, 'disk gone');

  // Replies that land after unmount are dropped (both the success and the failure path).
  let resolveList!: (folders: SiteFolders) => void;
  let rejectList!: (error: Error) => void;
  const pendingOk = foldersBridge({ listSiteFolders: () => new Promise<SiteFolders>((resolve) => { resolveList = resolve; }) });
  const pendingFail = foldersBridge({ listSiteFolders: () => new Promise<SiteFolders>((_resolve, reject) => { rejectList = reject; }) });
  const getOk = () => pendingOk.bridge as never;
  const getFail = () => pendingFail.bridge as never;
  const a = renderHook(t, () => useSiteFolders({}, { getBridge: getOk, useAction: useFakeAction }));
  const b = renderHook(t, () => useSiteFolders({}, { getBridge: getFail, useAction: useFakeAction }));
  a.unmount(); b.unmount();
  resolveList(FOLDERS); rejectList(new Error('late'));
  await settle();
  assert.deepEqual(a.current().folders, { roots: [], extraRoots: [] });
  assert.equal(b.current().error, null);
});

test('useSiteStorageSettings: placement follows the folders, the dialog clears errors, saves send placement', async (t) => {
  const calls: unknown[] = [];
  let folders: SiteFolders = { roots: [], extraRoots: ['/a', '/b'], home: '/h', databases: 'appData', warning: { provider: 'iCloud', message: 'synced', localHome: '/l' } };
  const settings = (): SiteFoldersSettings => ({
    folders, busy: false, error: 'boom',
    clearError: () => { calls.push('clear'); },
    addFolder: async () => {}, removeFolder: async () => {},
    setHome: async () => { calls.push('home'); },
    saveSettings: async (patch) => { calls.push(patch); },
  });
  const hook = renderHook(t, () => useSiteStorageSettings({}, { useFolders: settings }));
  assert.equal(hook.current().folders.home, '/h');
  assert.deepEqual(hook.current().folders.extraRoots, ['/a', '/b']);
  assert.equal(hook.current().databases, 'appData');
  assert.equal(hook.current().warningError, 'boom', 'a provider warning shows the error while the dialog is closed');

  act(() => hook.current().show());
  assert.equal(hook.current().open, true);
  assert.equal(hook.current().warningError, null);
  act(() => hook.current().close());
  assert.equal(hook.current().open, false);

  act(() => hook.current().setDatabases('inSite'));
  await act(() => hook.current().save());
  await act(() => hook.current().useAppData());
  await act(() => hook.current().chooseHome());
  await act(() => hook.current().chooseHome());
  assert.deepEqual(calls, ['clear', 'clear', { databases: 'inSite' }, { databases: 'appData' }, 'home', 'home']);

  folders = { roots: [], extraRoots: [] };
  hook.rerender();
  assert.equal(hook.current().folders.home, undefined);
  assert.deepEqual(hook.current().folders.extraRoots, []);
  assert.equal(hook.current().databases, 'inSite');
  assert.equal(hook.current().warningError, null);
});

test('useSiteStorageSettings: adding or removing a folder keeps the unsaved placement choice; reopening the dialog discards it', async (t) => {
  let folders: SiteFolders = { roots: [], extraRoots: ['/a'], home: '/h', databases: 'inSite' };
  const settings = (): SiteFoldersSettings => ({
    folders, busy: false, error: null, clearError: () => {},
    addFolder: async () => {}, removeFolder: async () => {}, setHome: async () => {}, saveSettings: async () => {},
  });
  const hook = renderHook(t, () => useSiteStorageSettings({}, { useFolders: settings }));
  act(() => hook.current().show());
  act(() => hook.current().setDatabases('appData'));
  assert.equal(hook.current().databases, 'appData');

  // A folder add or remove hands back a new folders object with the placement unchanged.
  folders = { ...folders, extraRoots: ['/a', '/b'] };
  hook.rerender();
  assert.equal(hook.current().databases, 'appData', 'a folder added while the choice is unsaved must not reset it');
  folders = { ...folders, extraRoots: ['/b'] };
  hook.rerender();
  assert.equal(hook.current().databases, 'appData', 'a folder removed while the choice is unsaved must not reset it');

  act(() => hook.current().close());
  act(() => hook.current().show());
  assert.equal(hook.current().databases, 'inSite', 'a cancelled choice does not come back when the dialog is reopened');
});

test('useSiteFolders: busy while a folder is added; a failed automatic scan keeps the added folder and shows its exact remedy', async (t) => {
  const message = 'Sites discovery timed out. Disconnect unavailable volumes or choose smaller sites folders and try again.';
  const added: SiteFolders = { ...FOLDERS, extraRoots: ['/extra', '/added'] };
  let finishAdd!: (folders: SiteFolders) => void;
  const { bridge } = foldersBridge({
    addSiteFolder: () => new Promise<SiteFolders>((resolve) => { finishAdd = resolve; }),
    rescanSites: async () => { throw new Error(message); },
  });
  const getBridge = () => bridge as never;
  const hook = renderHook(t, () => useSiteFolders({}, { getBridge, useAction: useFakeAction }));
  await settle();
  let adding!: Promise<void>;
  act(() => { adding = hook.current().addFolder(); });
  assert.equal(hook.current().busy, true);
  await act(async () => { finishAdd(added); await adding; });
  // Admission was validated before saving; the rescan after it can still fail if the disk changes,
  // so the saved root stays and the operator can retry or remove it.
  assert.deepEqual(hook.current().folders, added);
  assert.equal(hook.current().error, message);
  assert.equal(hook.current().busy, false);
});

test("useSiteFolders: a refused add, remove or save keeps the saved folders and shows main's exact message", async (t) => {
  const { bridge } = foldersBridge({
    addSiteFolder: async () => { throw new Error('EACCES: permission denied, realpath /external'); },
    removeSiteFolder: async () => { throw new Error('Could not save sites folders settings.'); },
  });
  const getBridge = () => bridge as never;
  const hook = renderHook(t, () => useSiteFolders({}, { getBridge, useAction: useFakeAction }));
  await settle();
  await act(() => hook.current().addFolder());
  assert.equal(hook.current().error, 'EACCES: permission denied, realpath /external');
  assert.deepEqual(hook.current().folders, FOLDERS);
  assert.equal(hook.current().busy, false);
  await act(() => hook.current().removeFolder({ root: '/extra' }));
  assert.equal(hook.current().error, 'Could not save sites folders settings.');
  assert.deepEqual(hook.current().folders, FOLDERS);

  await act(() => hook.current().saveSettings({ databases: 'appData' }));
  assert.equal(hook.current().folders.databases, 'appData');
  bridge.saveSiteSettings = async () => { throw new Error('TOVU_SITE_ROOTS overrides this setting.'); };
  await act(() => hook.current().saveSettings({ databases: 'inSite' }));
  assert.equal(hook.current().error, 'TOVU_SITE_ROOTS overrides this setting.');
  assert.equal(hook.current().folders.databases, 'appData', 'a refused save keeps the last saved placement');
});

test('useSiteStorageSettings over the real useSiteFolders: an action failure stays in the open dialog, and closing clears it', async (t) => {
  const { bridge } = foldersBridge({
    listSiteFolders: async () => ({ roots: [], extraRoots: [] }),
    addSiteFolder: async () => { throw new Error("Error invoking remote method 'runner:sites:folders:add': Error: Choose a smaller folder."); },
  });
  const getBridge = () => bridge as never;
  const useFolders: typeof useSiteFolders = (required = {}) => useSiteFolders(required, { getBridge, useAction: useFakeAction });
  const hook = renderHook(t, () => useSiteStorageSettings({}, { useFolders }));
  await settle();
  act(() => hook.current().show());
  await act(() => hook.current().addFolder());
  // Electron's IPC wrapper is stripped: the operator reads main's own sentence.
  assert.equal(hook.current().error, 'Choose a smaller folder.');
  assert.equal(hook.current().warningError, null, 'with no provider warning the failure belongs to the open dialog alone');
  // Closing is a real hook action, not an unmount that would accidentally hide stale state.
  act(() => hook.current().close());
  assert.equal(hook.current().open, false);
  assert.equal(hook.current().error, null);
  act(() => hook.current().show());
  assert.equal(hook.current().error, null);
});

test('useSiteStorageSettings over the real useSiteFolders: a failed warning fix keeps the dialog closed and shows its failure on the warning', async (t) => {
  const warning = { provider: 'OneDrive', message: 'Sync warning', localHome: '/local' };
  for (const [action, message] of [['useAppData', 'Settings write failed.'], ['chooseHome', 'Folder change failed.']] as const) {
    const { bridge } = foldersBridge({
      listSiteFolders: async () => ({ home: '/sync', roots: ['/sync'], extraRoots: [], warning }),
      saveSiteSettings: async () => { throw new Error('Settings write failed.'); },
      setSitesHome: async () => { throw new Error('Folder change failed.'); },
    });
    const getBridge = () => bridge as never;
    const useFolders: typeof useSiteFolders = (required = {}) => useSiteFolders(required, { getBridge, useAction: useFakeAction });
    const hook = renderHook(t, () => useSiteStorageSettings({}, { useFolders }));
    await settle();
    await act(() => hook.current()[action]());
    assert.equal(hook.current().open, false, `${action} never opens the dialog`);
    assert.equal(hook.current().warningError, message);
    act(() => hook.current().show());
    assert.equal(hook.current().warningError, null);
    assert.equal(hook.current().error, null);
  }
});

test('default Storage settings use the preload and keep a picker result visible when discovery fails', async (t) => {
  const original = Object.getOwnPropertyDescriptor(window, 'tovuRunner');
  const root = '/sites/new-source';
  const persisted: SiteFolders = { roots: ['/home', root], extraRoots: [root], home: '/home', databases: 'inSite' };
  const calls: unknown[] = [];
  const bridge = {
    listSiteFolders: async () => FOLDERS,
    addSiteFolder: async () => { calls.push('picked'); return persisted; },
    rescanSites: async () => { calls.push('rescanned'); throw new Error('The drive disconnected during discovery.'); },
    saveSiteSettings: async (patch: { databases: string }) => {
      calls.push(patch);
      return { ...persisted, databases: 'appData' as const };
    },
  };
  Object.defineProperty(window, 'tovuRunner', { value: bridge, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(window, 'tovuRunner', original);
    else Reflect.deleteProperty(window, 'tovuRunner');
  });
  const hook = renderHook(t, () => useSiteStorageSettings());
  await settle();
  assert.equal(hook.current().folders.home, '/home');
  assert.deepEqual(hook.current().folders.extraRoots, ['/extra']);
  act(() => hook.current().show());
  await act(() => hook.current().addFolder());
  assert.deepEqual(hook.current().folders, persisted);
  assert.deepEqual(hook.current().folders.extraRoots, [root]);
  assert.equal(hook.current().error, 'The drive disconnected during discovery.');
  assert.equal(hook.current().busy, false);

  act(() => hook.current().setDatabases('appData'));
  await act(() => hook.current().save());
  assert.deepEqual(calls, ['picked', 'rescanned', { databases: 'appData' }]);
  assert.equal(hook.current().folders.databases, 'appData');
  assert.equal(hook.current().error, null);
});
