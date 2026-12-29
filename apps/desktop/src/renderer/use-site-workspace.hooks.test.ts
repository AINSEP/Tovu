/**
 * @file Behavioural tests for `use-site-workspace.hooks.ts`'s plain exports: the project tab
 * toolbar's back, forward and reload decisions, the Cmd+[ / Cmd+] routing, and the failed-load
 * remount that has to survive Reload no longer being a remount. Each is called directly with a fake
 * `<webview>` that records its own calls. `useSiteWorkspace` itself, rendered with its effects
 * (guest attachment and replacement, history subscription cleanup, the foreign-site attach), is
 * tested in `use-site-workspace.hooks.render.test.ts`; the toolbar that uses it in
 * `app/SiteWorkspace.render.test.ts`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createWorkspaceActions,
  prepareExternalWorkspace,
  initialSiteWorkspaceState,
  loadResetKey,
  readHistory,
  restoredSrc,
  siteSurfaceUrl,
  siteWorkspaceReducer,
  stepHistory,
  subscribeSiteHistory,
  surfaceOfUrl,
  trackGuestNavigation,
  type SiteWorkspaceAction,
  type SiteWorkspaceState,
  type WorkspaceGuest,
} from './use-site-workspace.hooks.js';
import type { RunnerInventoryBridge } from './runner-api.js';
import type { SiteHistoryCommand, SiteRecord } from '../contracts/project.js';
import { PROJECT_NOT_OPEN_MESSAGE } from '../contracts/project.js';
import { powerControl, restartControl } from './use-site-power.hooks.js';

type NavigationListener = (event: { url: string; isMainFrame?: boolean }) => void;

test('soft-load retains populated history, the live URL, and the existing guest identity', () => {
  const populated: SiteWorkspaceState = {
    view: 'site', reloadNonce: 4, softLoads: 2, liveUrl: 'http://127.0.0.1:4100/about',
    history: { canGoBack: true, canGoForward: true }, restoreUrl: null,
  };
  assert.deepEqual(siteWorkspaceReducer(populated, { type: 'soft-load' }), {
    view: 'site', reloadNonce: 4, softLoads: 3, liveUrl: 'http://127.0.0.1:4100/about',
    history: { canGoBack: true, canGoForward: true }, restoreUrl: null,
  });
});

interface FakeGuestOptions {
  canGoBack?: boolean;
  canGoForward?: boolean;
  /** Models a guest that is not attached yet: Electron throws from every method until it is. */
  notReady?: boolean;
  /** Models `loadURL` rejecting because a newer navigation aborted it. */
  abortLoad?: boolean;
  /** Models `loadURL` rejecting for any other reason. */
  loadError?: unknown;
}

/** A `<webview>` stand-in that records every imperative call and holds its listeners by event name. */
function fakeGuest(options: FakeGuestOptions = {}) {
  const calls: string[] = [];
  const listeners = new Map<string, NavigationListener>();
  const ready = () => {
    if (options.notReady) throw new Error('The WebView must be attached to the DOM');
  };
  const guest = {
    canGoBack: () => {
      ready();
      return options.canGoBack ?? false;
    },
    canGoForward: () => {
      ready();
      return options.canGoForward ?? false;
    },
    goBack: () => {
      ready();
      calls.push('goBack');
    },
    goForward: () => {
      ready();
      calls.push('goForward');
    },
    reloadIgnoringCache: () => {
      ready();
      calls.push('reloadIgnoringCache');
    },
    reload: () => {
      ready();
      calls.push('reload');
    },
    loadURL: (url: string) => {
      ready();
      calls.push(`loadURL ${url}`);
      if ('loadError' in options) return Promise.reject(options.loadError);
      return options.abortLoad ? Promise.reject(new Error('ERR_ABORTED (-3)')) : Promise.resolve();
    },
    addEventListener: (event: string, listener: NavigationListener) => {
      listeners.set(event, listener);
    },
    removeEventListener: (event: string, listener: NavigationListener) => {
      if (listeners.get(event) === listener) listeners.delete(event);
    },
  };
  const fire = (event: string, payload: { url: string; isMainFrame?: boolean }) => {
    const listener = listeners.get(event);
    assert.ok(listener, `no ${event} listener is attached`);
    listener(payload);
  };
  return { guest: guest as unknown as WorkspaceGuest, calls, listeners, fire, options };
}

function recorder() {
  const dispatched: SiteWorkspaceAction[] = [];
  return { dispatched, dispatch: (action: SiteWorkspaceAction) => void dispatched.push(action) };
}

function actionsFor(input: {
  guest: WorkspaceGuest | null;
  failed?: boolean;
  stalled?: boolean;
  state?: SiteWorkspaceState;
  dispatch: (action: SiteWorkspaceAction) => void;
  bridge?: RunnerInventoryBridge;
  reportOpenError?: (message: string | null) => void;
}) {
  return createWorkspaceActions({
    reportOpenError: input.reportOpenError,
    guest: input.guest,
    failed: input.failed ?? false,
    stalled: input.stalled ?? false,
    state: input.state ?? initialSiteWorkspaceState,
    dispatch: input.dispatch,
    bridge: input.bridge,
    siteId: 'site-1',
    port: 4100,
  });
}

// ---------------------------------------------------------------------------------------------
// Back / forward enabled state
// ---------------------------------------------------------------------------------------------

test('a guest that is not attached yet reads as no history rather than throwing', () => {
  assert.deepEqual(readHistory({ guest: fakeGuest({ notReady: true, canGoBack: true }).guest }), {
    canGoBack: false,
    canGoForward: false,
  });
  assert.deepEqual(readHistory({ guest: null }), { canGoBack: false, canGoForward: false });
});

test('did-navigate re-reads canGoBack/canGoForward from the guest and reports the new url', () => {
  const fake = fakeGuest();
  const { dispatched, dispatch } = recorder();
  trackGuestNavigation({ guest: fake.guest, dispatch });

  fake.options.canGoBack = true;
  fake.fire('did-navigate', { url: 'http://127.0.0.1:4100/admin/posts' });

  assert.deepEqual(dispatched, [
    { type: 'navigated', url: 'http://127.0.0.1:4100/admin/posts', history: { canGoBack: true, canGoForward: false } },
  ]);
});

test('did-navigate-in-page (the admin router pushState) updates the arrows too', () => {
  const fake = fakeGuest({ canGoBack: true, canGoForward: true });
  const { dispatched, dispatch } = recorder();
  trackGuestNavigation({ guest: fake.guest, dispatch });

  fake.fire('did-navigate-in-page', { url: 'http://127.0.0.1:4100/admin/media', isMainFrame: true });

  assert.deepEqual(dispatched, [
    { type: 'navigated', url: 'http://127.0.0.1:4100/admin/media', history: { canGoBack: true, canGoForward: true } },
  ]);
});

test('an in-page navigation inside a SUBFRAME refreshes the arrows but never replaces the main url', () => {
  const fake = fakeGuest({ canGoBack: true });
  const { dispatched, dispatch } = recorder();
  trackGuestNavigation({ guest: fake.guest, dispatch });

  fake.fire('did-navigate-in-page', { url: 'http://127.0.0.1:4100/preview#frame', isMainFrame: false });

  assert.deepEqual(dispatched, [{ type: 'navigated', url: null, history: { canGoBack: true, canGoForward: false } }]);
  const next = siteWorkspaceReducer({ ...initialSiteWorkspaceState, liveUrl: 'http://127.0.0.1:4100/admin/' }, dispatched[0]!);
  assert.equal(next.liveUrl, 'http://127.0.0.1:4100/admin/');
});

test('the teardown detaches both navigation listeners', () => {
  const fake = fakeGuest();
  const teardown = trackGuestNavigation({ guest: fake.guest, dispatch: recorder().dispatch });
  assert.deepEqual([...fake.listeners.keys()].sort(), ['did-navigate', 'did-navigate-in-page']);
  teardown();
  assert.equal(fake.listeners.size, 0);
});

test('the reducer stores what a navigation reported, and a new guest node starts with no history', () => {
  const navigated = siteWorkspaceReducer(initialSiteWorkspaceState, {
    type: 'navigated',
    url: 'http://127.0.0.1:4100/about',
    history: { canGoBack: true, canGoForward: false },
  });
  assert.equal(navigated.liveUrl, 'http://127.0.0.1:4100/about');
  assert.deepEqual(navigated.history, { canGoBack: true, canGoForward: false });

  const remounted = siteWorkspaceReducer(navigated, { type: 'guest-changed', history: { canGoBack: false, canGoForward: false } });
  assert.equal(remounted.liveUrl, null);
  assert.deepEqual(remounted.history, { canGoBack: false, canGoForward: false });
});

test('an action type the reducer does not know (an untyped caller) yields undefined, not the old state', () => {
  const populated = { ...initialSiteWorkspaceState, liveUrl: 'http://127.0.0.1:4100/about', reloadNonce: 4 };
  const unknownAction = { type: 'teleport', url: 'http://127.0.0.1:4100/' } as unknown as SiteWorkspaceAction;

  assert.equal(siteWorkspaceReducer(populated, unknownAction), undefined);
  // The known cases still answer normally on the same state.
  assert.equal(siteWorkspaceReducer(populated, { type: 'remount' }).reloadNonce, 5);
});

// ---------------------------------------------------------------------------------------------
// Back / forward commands
// ---------------------------------------------------------------------------------------------

test('Back calls goBack only when the guest can go back', () => {
  const able = fakeGuest({ canGoBack: true });
  assert.equal(stepHistory({ guest: able.guest, command: 'back' }), true);
  assert.deepEqual(able.calls, ['goBack']);

  const unable = fakeGuest({ canGoBack: false, canGoForward: true });
  assert.equal(stepHistory({ guest: unable.guest, command: 'back' }), false);
  assert.deepEqual(unable.calls, []);
});

test('Forward calls goForward only when the guest can go forward', () => {
  const able = fakeGuest({ canGoForward: true });
  assert.equal(stepHistory({ guest: able.guest, command: 'forward' }), true);
  assert.deepEqual(able.calls, ['goForward']);

  const unable = fakeGuest({ canGoBack: true, canGoForward: false });
  assert.equal(stepHistory({ guest: unable.guest, command: 'forward' }), false);
  assert.deepEqual(unable.calls, []);
});

test('Back and Forward are no-ops with no guest mounted or a guest not attached yet', () => {
  assert.equal(stepHistory({ guest: null, command: 'back' }), false);
  assert.equal(stepHistory({ guest: fakeGuest({ notReady: true, canGoForward: true }).guest, command: 'forward' }), false);
});

test('the toolbar actions route goBack/goForward to the guest', () => {
  const fake = fakeGuest({ canGoBack: true, canGoForward: true });
  const actions = actionsFor({ guest: fake.guest, dispatch: recorder().dispatch });
  actions.goBack();
  actions.goForward();
  assert.deepEqual(fake.calls, ['goBack', 'goForward']);
});

// ---------------------------------------------------------------------------------------------
// Reload keeps history; the remount survives only as failed/stalled recovery
// ---------------------------------------------------------------------------------------------

test('Reload on a healthy guest ignores the HTTP cache and does NOT remount, so history survives', () => {
  const fake = fakeGuest({ canGoBack: true });
  const { dispatched, dispatch } = recorder();
  actionsFor({ guest: fake.guest, dispatch }).reload();

  assert.deepEqual(fake.calls, ['reloadIgnoringCache']);
  assert.deepEqual(dispatched, [{ type: 'soft-load' }]);

  const next = siteWorkspaceReducer(initialSiteWorkspaceState, { type: 'soft-load' });
  assert.equal(next.reloadNonce, initialSiteWorkspaceState.reloadNonce, 'the <webview> key must not change');
  assert.notEqual(
    loadResetKey(next),
    loadResetKey(initialSiteWorkspaceState),
    'the load-failure reset key must change, or a reload that hangs is never caught by the stall timer',
  );
});

test('Reload while the load FAILED remounts the guest instead of calling reload()', () => {
  const fake = fakeGuest();
  const { dispatched, dispatch } = recorder();
  // `failed` unmounts the guest in `App.tsx`, so the hook sees no node at all.
  actionsFor({ guest: null, failed: true, dispatch }).reload();
  assert.deepEqual(dispatched, [{ type: 'remount' }]);
  assert.deepEqual(fake.calls, []);
});

test('Reload while the load STALLED remounts, even though the guest is still mounted', () => {
  const fake = fakeGuest();
  const { dispatched, dispatch } = recorder();
  actionsFor({ guest: fake.guest, stalled: true, dispatch }).reload();
  assert.deepEqual(dispatched, [{ type: 'remount' }]);
  assert.deepEqual(fake.calls, [], 'a wedged guest must not be asked to reload itself');
});

test('Reload on a guest that is not attached yet falls back to the remount', () => {
  const { dispatched, dispatch } = recorder();
  actionsFor({ guest: fakeGuest({ notReady: true }).guest, dispatch }).reload();
  assert.deepEqual(dispatched, [{ type: 'remount' }]);
});

test('the recovery panel retry always remounts, and a remount changes the <webview> key', () => {
  const { dispatched, dispatch } = recorder();
  actionsFor({ guest: fakeGuest().guest, dispatch }).recover();
  assert.deepEqual(dispatched, [{ type: 'remount' }]);

  const next = siteWorkspaceReducer(initialSiteWorkspaceState, { type: 'remount' });
  assert.equal(next.reloadNonce, initialSiteWorkspaceState.reloadNonce + 1);
  assert.notEqual(loadResetKey(next), loadResetKey(initialSiteWorkspaceState));
});

// ---------------------------------------------------------------------------------------------
// The Admin / Site toggle after history crosses between the two
// ---------------------------------------------------------------------------------------------

test('surfaceOfUrl reads the admin from its path and everything else as the site', () => {
  assert.equal(surfaceOfUrl({ url: 'http://127.0.0.1:4100/admin/' }), 'admin');
  assert.equal(surfaceOfUrl({ url: 'http://127.0.0.1:4100/admin' }), 'admin');
  assert.equal(surfaceOfUrl({ url: 'http://127.0.0.1:4100/admin/posts?id=1' }), 'admin');
  assert.equal(surfaceOfUrl({ url: 'http://127.0.0.1:4100/' }), 'site');
  assert.equal(surfaceOfUrl({ url: 'http://127.0.0.1:4100/administrators' }), 'site');
  assert.equal(siteSurfaceUrl({ port: 4100, view: 'admin' }), 'http://127.0.0.1:4100/admin/');
  assert.equal(siteSurfaceUrl({ port: 4100, view: 'site' }), 'http://127.0.0.1:4100/');
});

// REGRESSION: fails if siteSurfaceUrl interpolates the raw port without sitePortPresentation.
test('neither surface invents an address for zero, missing or stopped ports', () => {
  for (const view of ['admin', 'site'] as const) {
    for (const port of [0, undefined, null]) {
      assert.equal(siteSurfaceUrl({ port, view }), '');
    }
    assert.equal(siteSurfaceUrl({ port: 4100, view, status: 'stopped' }), '');
  }
});

test('choosing the surface already on screen does nothing', () => {
  const fake = fakeGuest();
  const { dispatched, dispatch } = recorder();
  const state = { ...initialSiteWorkspaceState, view: 'site' as const, liveUrl: 'http://127.0.0.1:4100/admin/posts' };
  actionsFor({ guest: fake.guest, state, dispatch }).selectView({ option: 'admin' });
  assert.deepEqual(dispatched, []);
  assert.deepEqual(fake.calls, []);
});

test('choosing a surface other than the requested one changes src', () => {
  const fake = fakeGuest();
  const { dispatched, dispatch } = recorder();
  actionsFor({ guest: fake.guest, dispatch }).selectView({ option: 'site' });
  assert.deepEqual(dispatched, [{ type: 'select-view', view: 'site' }]);
  assert.deepEqual(fake.calls, [], 'the src change is the navigation; nothing imperative runs');
});

test('after Back crossed to the other surface, choosing the requested one loads it imperatively', async () => {
  // `src` already equals the admin url, so re-setting it would change nothing and navigate nowhere.
  // `abortLoad`: an aborted load must be swallowed, or it surfaces as an unhandled rejection.
  const fake = fakeGuest({ abortLoad: true });
  const { dispatched, dispatch } = recorder();
  const state = { ...initialSiteWorkspaceState, view: 'admin' as const, liveUrl: 'http://127.0.0.1:4100/about' };
  actionsFor({ guest: fake.guest, state, dispatch }).selectView({ option: 'admin' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(fake.calls, ['loadURL http://127.0.0.1:4100/admin/']);
  assert.deepEqual(dispatched, [{ type: 'select-view', view: 'admin' }, { type: 'soft-load' }]);
});

test('an imperative load that fails for any reason but an abort is logged once, whatever was thrown', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const state = { ...initialSiteWorkspaceState, view: 'admin' as const, liveUrl: 'http://127.0.0.1:4100/about' };
  for (const loadError of [new Error('ERR_CONNECTION_REFUSED (-102) password=samplePrivateValue'), 'ERR_ABORTED as a bare string']) {
    actionsFor({ guest: fakeGuest({ loadError }).guest, state, dispatch: recorder().dispatch }).selectView({ option: 'admin' });
    await new Promise((resolve) => setImmediate(resolve));
  }
  const calls = errors.mock.calls.map((call) => call.arguments);
  assert.deepEqual(calls.map(([message]) => message), [
    '[workspace] Could not load the site',
    '[workspace] Could not load the site',
  ], 'each failure logs its operation exactly once');
  assert.match(String(calls[0]?.[1]), /ERR_CONNECTION_REFUSED \(-102\).*password=\[REDACTED:labeled_secret\]/, 'the log keeps the reason and masks the credential');
  assert.doesNotMatch(String(calls[0]?.[1]), /samplePrivateValue/, 'the password is absent from the diagnostic');
  assert.match(String(calls[1]?.[1]), /ERR_ABORTED as a bare string/, 'the thrown string is retained');
});

test('that imperative load falls back to a remount when the guest cannot take it', () => {
  const { dispatched, dispatch } = recorder();
  const state = { ...initialSiteWorkspaceState, view: 'admin' as const, liveUrl: 'http://127.0.0.1:4100/about' };
  actionsFor({ guest: null, state, dispatch }).selectView({ option: 'admin' });
  assert.deepEqual(dispatched, [{ type: 'select-view', view: 'admin' }, { type: 'remount' }]);
});

test('selecting a view highlights it at once, until the guest reports where it landed', () => {
  const state = { ...initialSiteWorkspaceState, liveUrl: 'http://127.0.0.1:4100/admin/posts' };
  const next = siteWorkspaceReducer(state, { type: 'select-view', view: 'site' });
  assert.equal(next.view, 'site');
  assert.equal(next.liveUrl, null);
});

// ---------------------------------------------------------------------------------------------
// Live views: a released guest comes back on its own route (use-live-views.hooks.ts)
// ---------------------------------------------------------------------------------------------

test('a released tab pins its last route as the next src, on the surface it was on, until a recovery remount', () => {
  const parked = siteWorkspaceReducer(initialSiteWorkspaceState, { type: 'parked', url: 'http://127.0.0.1:4100/about' });
  assert.equal(parked.restoreUrl, 'http://127.0.0.1:4100/about');
  assert.equal(parked.view, 'site', 'the toggle follows the surface the guest was released on');
  assert.equal(siteWorkspaceReducer(parked, { type: 'soft-load' }).restoreUrl, 'http://127.0.0.1:4100/about', 'a reload keeps the pinned src');
  assert.equal(siteWorkspaceReducer(parked, { type: 'select-view', view: 'admin' }).restoreUrl, 'http://127.0.0.1:4100/about', 'a view switch must not change src under the guest');
  assert.equal(siteWorkspaceReducer(parked, { type: 'remount' }).restoreUrl, null, 'recovery opens the view root again');
});

test('a pinned route opens only on the site\'s current origin', () => {
  const admin = 'http://127.0.0.1:4100/admin/';
  assert.equal(restoredSrc({ surfaceSrc: admin, restoreUrl: 'http://127.0.0.1:4100/admin/posts' }), 'http://127.0.0.1:4100/admin/posts');
  assert.equal(restoredSrc({ surfaceSrc: admin, restoreUrl: 'http://127.0.0.1:4999/admin/posts' }), admin, 'the site restarted on another port');
  assert.equal(restoredSrc({ surfaceSrc: admin, restoreUrl: 'not a url' }), admin);
  assert.equal(restoredSrc({ surfaceSrc: admin, restoreUrl: null }), admin);
  assert.equal(restoredSrc({ surfaceSrc: '', restoreUrl: 'http://127.0.0.1:4100/admin/posts' }), '', 'a stopped site mounts no guest');
});

test('on a restored guest the view toggle loads the other surface imperatively, because src no longer follows the view', async () => {
  const fake = fakeGuest();
  const { dispatched, dispatch } = recorder();
  const state = { ...initialSiteWorkspaceState, view: 'admin' as const, restoreUrl: 'http://127.0.0.1:4100/admin/posts', liveUrl: 'http://127.0.0.1:4100/admin/posts' };
  actionsFor({ guest: fake.guest, state, dispatch }).selectView({ option: 'site' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(fake.calls, ['loadURL http://127.0.0.1:4100/']);
  assert.deepEqual(dispatched, [{ type: 'select-view', view: 'site' }, { type: 'soft-load' }]);
});

test('Open in browser sends the surface on screen, not the one last requested', async () => {
  const sent: Array<{ siteId: string; view: string }> = [];
  const bridge = {
    openSiteExternal: (input: { siteId: string; view: string }) => {
      sent.push(input);
      // Rejects the way a project removed since the last poll does; that must not escape.
      return Promise.reject(new Error('unknown site'));
    },
  } as unknown as RunnerInventoryBridge;
  const state = { ...initialSiteWorkspaceState, view: 'admin' as const, liveUrl: 'http://127.0.0.1:4100/about' };
  actionsFor({ guest: null, state, dispatch: recorder().dispatch, bridge }).openInBrowser();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, [{ siteId: 'site-1', view: 'site' }]);
});

test('Open in browser treats the IPC not-open message as an expected refusal', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const bridge = {
    openSiteExternal: async () => { throw new Error(`Error invoking remote method: ${PROJECT_NOT_OPEN_MESSAGE}`); },
  } as unknown as RunnerInventoryBridge;
  const shown: Array<string | null> = [];
  actionsFor({ guest: null, dispatch: recorder().dispatch, bridge, reportOpenError: (message) => shown.push(message) }).openInBrowser();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(errors.mock.callCount(), 0, 'the expected IPC refusal stays quiet');
  assert.deepEqual(shown, [null], 'nothing to tell the operator');
});

test('Open in browser tells the operator why it failed', async (t) => {
  t.mock.method(console, 'error', () => {});
  const bridge = {
    openSiteExternal: async () => { throw new Error('no browser is set as default'); },
  } as unknown as RunnerInventoryBridge;
  const shown: Array<string | null> = [];
  actionsFor({ guest: null, dispatch: recorder().dispatch, bridge, reportOpenError: (message) => shown.push(message) }).openInBrowser();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shown.length, 2);
  assert.match(String(shown[1]), /Could not open the site in your browser: .*no browser is set as default/);
});

// ---------------------------------------------------------------------------------------------
// Cmd+[ / Cmd+] routing
// ---------------------------------------------------------------------------------------------

function fakeHistoryBridge() {
  const subscribers: Array<(command: SiteHistoryCommand) => void> = [];
  let unsubscribed = 0;
  const bridge = {
    onSiteHistory: ({ listener }: { listener: (command: SiteHistoryCommand) => void }, _options = {}) => {
      subscribers.push(listener);
      return () => {
        unsubscribed += 1;
      };
    },
  } as unknown as RunnerInventoryBridge;
  return { bridge, subscribers, unsubscribedCount: () => unsubscribed };
}

test('a HIDDEN tab does not subscribe to the accelerator, so only the active tab moves', () => {
  const fake = fakeHistoryBridge();
  assert.equal(subscribeSiteHistory({ bridge: fake.bridge, hidden: true, guest: fakeGuest({ canGoBack: true }).guest }), undefined);
  assert.equal(fake.subscribers.length, 0);
});

test('the visible tab steps its own guest back and forward on the accelerator', () => {
  const fake = fakeHistoryBridge();
  const guest = fakeGuest({ canGoBack: true, canGoForward: true });
  const teardown = subscribeSiteHistory({ bridge: fake.bridge, hidden: false, guest: guest.guest });
  assert.equal(fake.subscribers.length, 1);

  fake.subscribers[0]!('back');
  fake.subscribers[0]!('forward');
  assert.deepEqual(guest.calls, ['goBack', 'goForward']);

  assert.ok(teardown);
  teardown();
  assert.equal(fake.unsubscribedCount(), 1);
});

test('the accelerator is a no-op on a visible tab whose guest is not mounted', () => {
  const fake = fakeHistoryBridge();
  subscribeSiteHistory({ bridge: fake.bridge, hidden: false, guest: null });
  assert.doesNotThrow(() => fake.subscribers[0]!('back'));
});

test('with no desktop bridge there is nothing to subscribe to', () => {
  assert.equal(subscribeSiteHistory({ bridge: undefined, hidden: false, guest: fakeGuest().guest }), undefined);
});

test('history steps and navigation listener setup/teardown contain every detached guest exception', () => {
  const guest = {
    canGoBack: () => true, canGoForward: () => true,
    goBack: () => { throw new Error('detached'); }, goForward: () => { throw new Error('detached'); },
    addEventListener: () => { throw new Error('detached'); }, removeEventListener: () => { throw new Error('detached'); },
  } as unknown as WorkspaceGuest;
  assert.doesNotThrow(() => stepHistory({ guest, command: 'back' }));
  assert.doesNotThrow(() => stepHistory({ guest, command: 'forward' }));
  let dispose = () => {};
  assert.doesNotThrow(() => { dispose = trackGuestNavigation({ guest, dispatch: () => {} }); });
  assert.doesNotThrow(dispose);
});


test('shared running websites retain their HTTPS origin for both admin and public surfaces', () => {
  const externalUrl = 'https://localhost:3456/admin/';
  assert.equal(siteSurfaceUrl({ port: 3456, view: 'admin', status: 'running', externalUrl }), externalUrl);
  assert.equal(siteSurfaceUrl({ port: 3456, view: 'site', status: 'running', externalUrl }), 'https://localhost:3456/');
});


test('a foreign workspace waits for main to attach before using its URL', async () => {
  const project = { id: '/outside/site', externalUrl: 'https://localhost:3456/admin/' };
  const calls: string[] = [];
  const bridge = { startSite: async ({ id }: { id: string }, _options = {}) => { calls.push(id); return { ...project, port: 3456, status: 'running' } as import('../contracts/project.js').SiteRecord; } };
  assert.equal(await prepareExternalWorkspace({ project, bridge }), project.externalUrl);
  assert.deepEqual(calls, [project.id]);
  await assert.rejects(prepareExternalWorkspace({ project, bridge: undefined }), { message: 'The desktop bridge is unavailable.' });
  await assert.rejects(prepareExternalWorkspace({ project, bridge: { startSite: async () => ({ ...project, externalUrl: undefined, port: 4567, status: 'running' } as import('../contracts/project.js').SiteRecord) } }), { message: 'The running server changed. Wait for the site list to refresh.' });
});

test('foreign running sites have no stop action and cannot restart the owning app', () => {
  const project = { id: '/outside/site', displayName: 'Site', externalUrl: 'https://localhost:3456/admin/' } as SiteRecord;
  assert.equal(powerControl({ status: 'running' }, { external: true }), null);
  assert.equal(restartControl({ project, status: 'running', restarting: false }).disabled, true);
});
