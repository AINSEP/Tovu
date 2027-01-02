/**
 * @file `useSiteWorkspace` rendered from its real module under jsdom (see `dom-hook-harness.ts`),
 * with the bridge injected through its `getBridge` port and the real `useWebviewLoadFailure`. The
 * reducer, actions and subscriptions have direct tests in `use-site-workspace.hooks.test.ts`; this
 * file asserts what the hook composes: the guest `src`, the shown url, the foreign-site attach, and
 * the guest listeners and accelerator subscription following the guest that is actually mounted.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { act } from 'react';

import type { SiteHistoryCommand, SiteRecord } from '../contracts/project.js';
import { installDom, renderHook, settle } from './dom-hook-harness.js';
import type { RunnerInventoryBridge } from './runner-api.js';
import { createWorkspaceActions, initialSiteWorkspaceState, prepareExternalWorkspace, useSiteWorkspace } from './use-site-workspace.hooks.js';

const OWN = { id: '/sites/a', installDir: '/sites/a', port: 4100, status: 'running' } as unknown as SiteRecord;
const FOREIGN = { ...OWN, id: '/outside/b', installDir: '/outside/b', port: 3456, externalUrl: 'https://localhost:3456/admin/' } as SiteRecord;

/** A bridge recording what the hook asks of it; `startSite` stays pending until the test settles it. */
function workspaceBridge() {
  const calls: string[] = [];
  const pending: { resolve: (record: SiteRecord) => void; reject: (error: unknown) => void }[] = [];
  const bridge = {
    startSite: ({ id }: { id: string }, _options = {}) => {
      calls.push(`start:${id}`);
      return new Promise<SiteRecord>((resolve, reject) => { pending.push({ resolve, reject }); });
    },
    onSiteHistory: () => { calls.push('history'); return () => calls.push('history-off'); },
    openSiteExternal: async (input: { siteId: string; view: string }) => { calls.push(`external:${input.siteId}:${input.view}`); },
  } as unknown as RunnerInventoryBridge;
  return { getBridge: () => bridge, calls, next: () => pending.shift()! };
}

test('an own running site shows its admin at once and subscribes to history only while visible', async (t) => {
  const fake = workspaceBridge();
  let hidden = false;
  const hook = renderHook({ t, useHook: () => useSiteWorkspace({ project: OWN, hidden }, { getBridge: fake.getBridge }) });
  const workspace = hook.current();
  assert.equal(workspace.running, true);
  assert.equal(workspace.src, 'http://127.0.0.1:4100/admin/');
  assert.equal(workspace.displayUrl, workspace.src);
  assert.equal(workspace.surface, 'admin');
  assert.deepEqual(workspace.history, { canGoBack: false, canGoForward: false });
  assert.equal(workspace.attachError, null);
  assert.deepEqual(fake.calls, ['history'], 'an own site needs no attach');
  hidden = true;
  hook.rerender();
  assert.deepEqual(fake.calls, ['history', 'history-off']);
  act(() => hook.current().openInBrowser());
  await settle();
  assert.deepEqual(fake.calls.at(-1), 'external:/sites/a:admin');
});

test('a stopped site mounts no guest and shows no url', (t) => {
  const fake = workspaceBridge();
  const hook = renderHook({ t, useHook: () => useSiteWorkspace({ project: { ...OWN, status: 'stopped' }, hidden: false }, { getBridge: fake.getBridge }) });
  assert.equal(hook.current().running, false);
  assert.equal(hook.current().src, '');
  assert.equal(hook.current().displayUrl, '');
});

test('a foreign site mounts only once main has admitted its origin', async (t) => {
  const fake = workspaceBridge();
  const hook = renderHook({ t, useHook: () => useSiteWorkspace({ project: FOREIGN, hidden: false }, { getBridge: fake.getBridge }) });
  assert.equal(hook.current().src, '');
  assert.deepEqual(fake.calls.filter((call) => call.startsWith('start')), ['start:/outside/b']);
  fake.next().resolve({ ...FOREIGN, status: 'running' });
  await settle();
  assert.equal(hook.current().src, FOREIGN.externalUrl);
  assert.equal(hook.current().running, true);
});

test('a refused attach is shown on the tab; a settlement after unmount is dropped', async (t) => {
  const fake = workspaceBridge();
  const hook = renderHook({ t, useHook: () => useSiteWorkspace({ project: FOREIGN, hidden: false }, { getBridge: fake.getBridge }) });
  fake.next().reject(new Error('origin not allowed'));
  await settle();
  assert.equal(hook.current().attachError, 'origin not allowed');
  assert.equal(hook.current().src, '');

  const thrown = renderHook({ t, useHook: () => useSiteWorkspace({ project: { ...FOREIGN, id: '/outside/c' }, hidden: false }, { getBridge: fake.getBridge }) });
  fake.next().reject('plain refusal');
  await settle();
  assert.equal(thrown.current().attachError, 'plain refusal');

  const late = renderHook({ t, useHook: () => useSiteWorkspace({ project: { ...FOREIGN, id: '/outside/d' }, hidden: false }, { getBridge: fake.getBridge }) });
  const lateFail = renderHook({ t, useHook: () => useSiteWorkspace({ project: { ...FOREIGN, id: '/outside/e' }, hidden: false }, { getBridge: fake.getBridge }) });
  const admit = fake.next();
  const refuse = fake.next();
  late.unmount();
  lateFail.unmount();
  admit.resolve({ ...FOREIGN, id: '/outside/d' });
  refuse.reject(new Error('late'));
  await settle();
  assert.equal(late.current().src, '');
  assert.equal(lateFail.current().attachError, null);
});

test('prepareExternalWorkspace has nothing to attach for an own site', async () => {
  assert.equal(await prepareExternalWorkspace({ project: { id: OWN.id }, bridge: undefined }), null);
});

test('selecting the current view of a site with no address loads nothing', () => {
  const dispatched: unknown[] = [];
  const actions = createWorkspaceActions({
    guest: null, failed: false, stalled: false,
    state: { ...initialSiteWorkspaceState, view: 'admin', liveUrl: 'http://127.0.0.1:4100/about' },
    dispatch: (action) => void dispatched.push(action),
    bridge: undefined, siteId: OWN.id, port: 0,
  });
  actions.selectView({ option: 'admin' });
  assert.deepEqual(dispatched, [{ type: 'select-view', view: 'admin' }], 'no load and no remount for a portless site');
});

test('a detached guest stays failed until reload changes the reset key', t => {
  const fake = workspaceBridge();
  const hook = renderHook({ t, useHook: () => useSiteWorkspace({ project: OWN, hidden: false }, { getBridge: fake.getBridge }) });
  const window = installDom();
  const guest = Object.assign(window.document.createElement('webview'), {
    canGoBack: () => false, canGoForward: () => false,
  }) as unknown as HTMLWebViewElement;
  act(() => hook.current().guestRef(guest));
  act(() => { guest.dispatchEvent(Object.assign(new window.Event('did-fail-load'), { isMainFrame: true, errorCode: -102 })); });
  assert.equal(hook.current().failed, true);
  act(() => hook.current().guestRef(null));
  hook.rerender();
  assert.equal(hook.current().failed, true, 'detaching the guest must leave recovery available');
  // No replacement node can clear the failure here. Only the new key can.
  act(() => hook.current().reload());
  assert.equal(hook.current().failed, false);
});

test('an attached guest reports its history and navigations into the workspace', (t) => {
  const fake = workspaceBridge();
  const hook = renderHook({ t, useHook: () => useSiteWorkspace({ project: OWN, hidden: false }, { getBridge: fake.getBridge }) });
  const window = installDom();
  let canGoBack = false;
  const guest = Object.assign(window.document.createElement('webview'), {
    canGoBack: () => canGoBack,
    canGoForward: () => false,
  }) as unknown as HTMLWebViewElement;
  act(() => hook.current().guestRef(guest));
  assert.deepEqual(hook.current().history, { canGoBack: false, canGoForward: false });
  canGoBack = true;
  act(() => { guest.dispatchEvent(Object.assign(new window.Event('did-navigate'), { url: 'http://127.0.0.1:4100/admin/posts' })); });
  assert.deepEqual(hook.current().history, { canGoBack: true, canGoForward: false });
  assert.equal(hook.current().displayUrl, 'http://127.0.0.1:4100/admin/posts');
  act(() => hook.current().guestRef(null));
  assert.deepEqual(hook.current().history, { canGoBack: false, canGoForward: false }, 'a detached guest has no history');
});

test('a replacement guest takes over the navigation listeners and the visible tab\'s accelerator; unmounting detaches both', (t) => {
  const window = installDom();
  const commands = new Set<(command: SiteHistoryCommand) => void>();
  const bridge = {
    onSiteHistory: ({ listener }: { listener: (command: SiteHistoryCommand) => void }, _options = {}) => { commands.add(listener); return () => { commands.delete(listener); }; },
  } as unknown as RunnerInventoryBridge;
  /** A guest with fixed history that records its steps and counts its live navigation listeners. */
  function recordingGuest(history: { canGoBack: boolean; canGoForward: boolean }) {
    // Typed as a plain element: electron is now hoisted to the root install, so playwright-core's
    // `import 'electron'` resolves and electron.d.ts's global `createElement('webview')` returns a
    // WebviewTag, whose 37 listener overloads reject the generic wrapper below.
    const node: HTMLElement = window.document.createElement('webview');
    const add = node.addEventListener.bind(node);
    const remove = node.removeEventListener.bind(node);
    const navigation = new Set<unknown>();
    const steps: string[] = [];
    const isNavigation = (type: string) => type === 'did-navigate' || type === 'did-navigate-in-page';
    Object.assign(node, {
      canGoBack: () => history.canGoBack,
      canGoForward: () => history.canGoForward,
      goBack: () => { steps.push('back'); },
      goForward: () => { steps.push('forward'); },
      addEventListener: (type: string, listener: EventListener, options?: boolean | AddEventListenerOptions) => {
        if (isNavigation(type)) navigation.add(listener);
        add(type, listener, options);
      },
      removeEventListener: (type: string, listener: EventListener, options?: boolean | EventListenerOptions) => {
        if (isNavigation(type)) navigation.delete(listener);
        remove(type, listener, options);
      },
    });
    const navigate = (url: string) => act(() => { node.dispatchEvent(Object.assign(new window.Event('did-navigate'), { url })); });
    return { guest: node as unknown as HTMLWebViewElement, steps, listening: () => navigation.size, navigate };
  }
  const press = (command: SiteHistoryCommand) => act(() => { for (const listener of commands) listener(command); });
  // One stable port, as production's module-level default is: a fresh arrow per render would re-run
  // every effect that depends on it.
  const getBridge = () => bridge;
  const hook = renderHook({ t, useHook: () => useSiteWorkspace({ project: OWN, hidden: false }, { getBridge }) });

  const first = recordingGuest({ canGoBack: true, canGoForward: false });
  act(() => hook.current().guestRef(first.guest));
  assert.deepEqual(hook.current().history, { canGoBack: true, canGoForward: false });
  first.navigate('http://127.0.0.1:4100/admin/posts');
  assert.equal(hook.current().displayUrl, 'http://127.0.0.1:4100/admin/posts');
  press('back');
  assert.deepEqual(first.steps, ['back']);

  const second = recordingGuest({ canGoBack: false, canGoForward: true });
  act(() => hook.current().guestRef(second.guest));
  assert.deepEqual(hook.current().history, { canGoBack: false, canGoForward: true }, 'a new guest starts from its own history');
  assert.equal(hook.current().displayUrl, 'http://127.0.0.1:4100/admin/', 'and from the requested url, not the old guest\'s');
  assert.deepEqual([first.listening(), second.listening()], [0, 3], 'the navigation listeners moved to the new guest');
  assert.equal(commands.size, 1, 'one accelerator subscription, re-pointed rather than accumulated');
  press('forward');
  assert.deepEqual([first.steps, second.steps], [['back'], ['forward']]);

  hook.unmount();
  assert.equal(second.listening(), 0);
  assert.equal(commands.size, 0);
});

test('the default workspace bridge hands the public surface of the current site to the OS browser', async (t) => {
  const window = installDom();
  const fake = workspaceBridge();
  Object.defineProperty(window, 'tovuRunner', { configurable: true, value: fake.getBridge() });
  t.after(() => Reflect.deleteProperty(window, 'tovuRunner'));
  const hook = renderHook({ t, useHook: () => useSiteWorkspace({ project: OWN, hidden: false }) });

  act(() => hook.current().selectView({ option: 'site' }));
  assert.equal(hook.current().src, 'http://127.0.0.1:4100/');
  act(() => hook.current().openInBrowser());
  await settle();
  assert.deepEqual(fake.calls, ['history', 'external:/sites/a:site']);
});

test('a parked route applies its saved scroll and reports an unexpected guest failure once', async (t) => {
  const parked = { url: 'http://127.0.0.1:4100/admin/posts', x: 0, y: 271, innerY: 59 };
  const logs: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { logs.push(args); });
  const fake = workspaceBridge();
  const hook = renderHook({ t, useHook: () => useSiteWorkspace({ project: OWN, hidden: false }, { parked, getBridge: fake.getBridge }) });
  assert.equal(hook.current().src, parked.url);
  const window = installDom();
  const scripts: string[] = [];
  const guest = Object.assign(window.document.createElement('webview'), {
    canGoBack: () => false,
    canGoForward: () => false,
    executeJavaScript: async (script: string) => { scripts.push(script); throw new Error('Scroll evaluation refused'); },
  });
  act(() => hook.current().guestRef(guest as unknown as HTMLWebViewElement));
  assert.deepEqual(scripts, []);
  act(() => { guest.dispatchEvent(new window.Event('did-finish-load')); });
  await settle();
  assert.equal(scripts.length, 1);
  assert.match(scripts[0]!, /window\.scrollTo\(0, 271\)/);
  assert.match(scripts[0]!, /inner\.scrollTop = 59/);
  assert.equal(logs.length, 1);
  assert.equal(logs[0]![0], '[live-views] Could not restore scroll position');
  // This assertion used to enforce the previous logging policy:
  // The log line names only the error class: guest error text is never copied into logs.
  // The shared formatter now redacts credentials while keeping the failure reason.
  assert.match(String(logs[0]![1]), /Error: Scroll evaluation refused/, 'the diagnostic retains the failure reason');
  act(() => { guest.dispatchEvent(new window.Event('did-finish-load')); });
  await settle();
  assert.equal(scripts.length, 1);
  assert.equal(logs.length, 1);
});
