import { useGuestRenderFailure } from "./guest-recovery.hooks.js";
import type { GuestRenderFailure } from "../contracts/guest-recovery.js";
import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
/**
 * @file One project tab's toolbar: which surface the tab asked for, where its guest actually is,
 * whether it can go back or forward, and how Reload, the view toggle and Cmd+[ / Cmd+] reach the
 * guest.
 *
 * **Reload keeps history.** A healthy guest reloads through `webview.reload()`, which leaves its
 * session history alone. Remounting the `<webview>` (a `reloadNonce` bump, which is its `key`)
 * throws that history away with the process, so it is kept only for the case it was built for:
 * recovering a guest that FAILED or STALLED (`useWebviewLoadFailure`), or one that cannot take an
 * imperative call yet. A soft load still changes `loadResetKey`, so the stall timer re-arms for it
 * exactly as it did when every reload was a remount.
 *
 * **`view` is what was asked for; `liveUrl` is where the guest is.** Back and Forward can cross
 * between the admin and the public site, and `src` must not be rewritten to follow them: changing
 * `src` is itself a navigation, and it would wipe the forward stack the operator just made. So the
 * toggle's highlight and the url text follow `liveUrl`, `src` follows `view`, and choosing the
 * surface `src` already names loads it with `loadURL` because re-setting `src` would do nothing.
 *
 * Every decision is a plain exported function (the reducer, `createWorkspaceActions`,
 * `trackGuestNavigation`, `subscribeSiteHistory`), so `use-site-workspace.hooks.test.ts` covers
 * them with a fake guest. This package has no React renderer; `useSiteWorkspace` only wires them to
 * `useReducer` and two effects.
 */
import { useEffect, useReducer, useRef, useState, type Dispatch } from 'react';
import { useWebviewLoadFailure } from '@jini-ai/ui/live-views';
import { runnerInventoryBridge, type RunnerInventoryBridge } from './runner-api.js';
import type { SiteHistoryCommand, SiteRecord, SiteSurface, SiteSurfaceRequest } from '../contracts/project.js';
import { PROJECT_NOT_OPEN_MESSAGE } from '../contracts/project.js';
import { subscribeWorkspaceThemePreview } from './site-theme-preview.hooks.js';
import { sitePortPresentation } from './site-port.rules.js';
import { adminPagePath, type SiteAdminPage } from './import-site-entry.js';
import { INNER_SCROLLER } from './use-live-views.hooks.js';
import { restoreParkedScroll, type ParkedView } from '@jini-ai/ui/core';

/** Whether the guest's own session history has an entry either side of the current one. */
export interface SiteHistory {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
}

const NO_HISTORY: SiteHistory = { canGoBack: false, canGoForward: false };

/** The slice of Electron's `<webview>` this file drives. A fake of it is what the tests pass. */
export type WorkspaceGuest = Pick<
  HTMLWebViewElement,
  'canGoBack' | 'canGoForward' | 'goBack' | 'goForward' | 'reload' | 'reloadIgnoringCache' | 'loadURL' | 'addEventListener' | 'removeEventListener'
>;

export interface SiteWorkspaceState {
  /** The surface the toggle last asked for. `src` is built from this, and only this. */
  readonly view: SiteSurface;
  /** The `<webview>`'s `key`. Bumping it remounts the guest, which is recovery, not reload. */
  readonly reloadNonce: number;
  /** Imperative loads (`reload()`, `loadURL()`) that kept the guest. Only feeds `loadResetKey`. */
  readonly softLoads: number;
  /** The main frame's url as the guest last reported it; `null` until it reports one. */
  readonly liveUrl: string | null;
  readonly history: SiteHistory;
  /**
   * A released guest's last route (`use-live-views.hooks.ts`): the `src` its next mount opens on,
   * kept as `src` for that guest's whole life so `src` never changes under it (a change would be a
   * navigation). A recovery remount drops it and opens the view's root again.
   */
  readonly restoreUrl: string | null;
}

export const initialSiteWorkspaceState: SiteWorkspaceState = {
  view: 'admin',
  reloadNonce: 0,
  softLoads: 0,
  liveUrl: null,
  history: NO_HISTORY,
  restoreUrl: null,
};

export type SiteWorkspaceAction =
  | { type: 'select-view'; view: SiteSurface }
  | { type: 'remount' }
  | { type: 'soft-load' }
  /** `url` is `null` for a subframe's in-page navigation: it moves history, not the main url. */
  | { type: 'navigated'; url: string | null; history: SiteHistory }
  | { type: 'guest-changed'; history: SiteHistory }
  /** The guest was released while hidden at `url`; the toggle follows the surface it was on. */
  | { type: 'parked'; url: string };

/**
 * @complexity O(1).
 */
export function siteWorkspaceReducer(state: SiteWorkspaceState, action: SiteWorkspaceAction): SiteWorkspaceState {
  switch (action.type) {
    case 'select-view':
      // Highlight the choice at once; the guest's next `did-navigate` says where it really landed.
      return { ...state, view: action.view, liveUrl: null };
    case 'remount':
      return { ...state, reloadNonce: state.reloadNonce + 1, restoreUrl: null };
    case 'soft-load':
      return { ...state, softLoads: state.softLoads + 1 };
    case 'navigated':
      return { ...state, liveUrl: action.url ?? state.liveUrl, history: action.history };
    case 'guest-changed':
      return { ...state, liveUrl: null, history: action.history };
    case 'parked':
      return { ...state, view: surfaceOfUrl({ url: action.url }), liveUrl: null, restoreUrl: action.url };
  }
  // Typed cases are exhaustive; preserve undefined fallthrough for untyped callers.
  return undefined as never;
}

/**
 * `useWebviewLoadFailure`'s reset key. Any fresh load clears a stale failure and re-arms the stall
 * timer: a remount, a view switch, or a soft load on the guest already mounted.
 */
export function loadResetKey(state: SiteWorkspaceState): string {
  return `${state.reloadNonce}:${state.view}:${state.softLoads}`;
}

/**
 * A surface URL, or blank when no server is running. Trailing slash on `/admin/` on purpose:
 * `/admin` answers 301, a visible flash on every open. `adminPage` (the Import page's new site) puts
 * the admin view on one allowlisted page instead of its root. Pure; no effects or errors.
 * @complexity O(1) time and space.
 */
export function siteSurfaceUrl(
  input: { port: number | null | undefined; view: SiteSurface; status?: SiteRecord['status']; externalUrl?: string; adminPage?: SiteAdminPage },
  _optional: Record<string, never> = {},
): string {
  const page = input.view === 'admin' ? adminPagePath(input) : '';
  if (input.externalUrl) {
    if (input.view === "site") return new URL("/", input.externalUrl).href;
    return page ? new URL(`/admin/${page}`, input.externalUrl).href : input.externalUrl;
  }
  const { origin } = sitePortPresentation(input);
  if (!origin) return '';
  const pathname = input.view === 'site' ? '/' : `/admin/${page}`;
  return `${origin}${pathname}`;
}

/**
 * The guest's `src`: a released tab's pinned route when it is on the site's CURRENT origin (a
 * restart can move the port), else the surface's own url. Blank stays blank: no server, no guest.
 */
export function restoredSrc({ surfaceSrc, restoreUrl }: { surfaceSrc: string; restoreUrl: string | null }, _options = {}): string {
  if (!surfaceSrc || restoreUrl === null) return surfaceSrc;
  try {
    return new URL(restoreUrl).origin === new URL(surfaceSrc).origin ? restoreUrl : surfaceSrc;
  } catch { return surfaceSrc; }
}

/** Which surface a guest url belongs to: the admin by its path, everything else is the site. */
export function surfaceOfUrl({ url }: { url: string }, _options: Record<string, never> = {}): SiteSurface {
  const { pathname } = new URL(url);
  return pathname === '/admin' || pathname.startsWith('/admin/') ? 'admin' : 'site';
}

/** The surface on screen: the guest's own url once it has reported one, the request until then. */
function liveSurface(state: SiteWorkspaceState): SiteSurface {
  return state.liveUrl === null ? state.view : surfaceOfUrl({ url: state.liveUrl });
}

/**
 * Reads the guest's history, or no history when there is no guest or it cannot answer yet —
 * Electron throws from every `<webview>` method until the guest is attached.
 */
export function readHistory({ guest }: { guest: WorkspaceGuest | null }, _options: Record<string, never> = {}): SiteHistory {
  if (guest === null) return NO_HISTORY;
  try {
    return { canGoBack: guest.canGoBack(), canGoForward: guest.canGoForward() };
  } catch {
    return NO_HISTORY;
  }
}

/**
 * Reports every main-frame navigation's url and the history it left behind.
 *
 * Both events, because the admin is a single-page app: its router `pushState`s, which Chromium
 * records as history but reports only as `did-navigate-in-page`. A subframe's in-page navigation
 * is history too, so it refreshes the arrows, but its url is not the page's.
 *
 * @returns the teardown that detaches both listeners.
 */
export function trackGuestNavigation(
  { guest, dispatch }: { guest: WorkspaceGuest; dispatch: Dispatch<SiteWorkspaceAction> },
  _options = {},
): () => void {
  const onNavigate = (event: WebviewDidNavigateEvent) => {
    dispatch({ type: 'navigated', url: event.url, history: readHistory({ guest }) });
  };
  const onNavigateInPage = (event: WebviewDidNavigateInPageEvent) => {
    dispatch({ type: 'navigated', url: event.isMainFrame ? event.url : null, history: readHistory({ guest }) });
  };
  try { guest.addEventListener('did-navigate', onNavigate); } catch { /* Guest not attached. */ }
  try { guest.addEventListener('did-navigate-in-page', onNavigateInPage); } catch { /* Guest not attached. */ }
  return () => {
    try { guest.removeEventListener('did-navigate', onNavigate); } catch { /* Guest already gone. */ }
    try { guest.removeEventListener('did-navigate-in-page', onNavigateInPage); } catch { /* Guest already gone. */ }
  };
}

/**
 * One step back or forward, asked of the guest itself at the moment of the step rather than of the
 * last rendered state.
 *
 * @returns whether the guest was told to move.
 */
export function stepHistory({ guest, command }: { guest: WorkspaceGuest | null; command: SiteHistoryCommand }, _options: Record<string, never> = {}): boolean {
  const history = readHistory({ guest });
  const allowed = command === 'back' ? history.canGoBack : history.canGoForward;
  if (guest === null || !allowed) return false;
  try {
    if (command === 'back') guest.goBack();
    else guest.goForward();
    return true;
  } catch { return false; }
}

/**
 * Routes the app menu's Back/Forward (Cmd+[ / Cmd+]) to this tab. Every open tab stays mounted, so
 * only the one on screen subscribes; with no site tab showing, every tab is hidden and the
 * accelerator does nothing.
 *
 * @returns the unsubscribe, or `undefined` when this tab is hidden or there is no desktop bridge.
 */
export function subscribeSiteHistory(input: {
  bridge: RunnerInventoryBridge | undefined;
  hidden: boolean;
  guest: WorkspaceGuest | null;
}): (() => void) | undefined {
  if (input.hidden || input.bridge === undefined) return undefined;
  return input.bridge.onSiteHistory({ listener: (command) => void stepHistory({ guest: input.guest, command }) });
}

interface WorkspaceActions {
  reload: () => void;
  /** The recovery panels' retry: always a remount, because the guest it replaces failed. */
  recover: () => void;
  goBack: () => void;
  goForward: () => void;
  selectView: (input: { option: SiteSurface }) => void;
  openInBrowser: () => void;
}

/**
 * The toolbar's actions over one render's guest, flags and state.
 *
 * @complexity O(1) per action.
 */
export function createWorkspaceActions(input: {
  guest: WorkspaceGuest | null;
  failed: boolean;
  stalled: boolean;
  state: SiteWorkspaceState;
  dispatch: Dispatch<SiteWorkspaceAction>;
  bridge: RunnerInventoryBridge | undefined;
  siteId: string;
  port: number;
  externalUrl?: string;
  /** Told what to show when Open in browser fails, and `null` when a new attempt starts. */
  reportOpenError?: (message: string | null) => void;
}): WorkspaceActions {
  const { guest, state, dispatch } = input;
  const surface = liveSurface(state);
  const remount = () => dispatch({ type: 'remount' });
  // A guest that is not attached yet throws from `reload()`/`loadURL()`; remounting it is the only
  // load left to try.
  const loadOrRemount = ({ load }: { load: (target: WorkspaceGuest) => void }, _options: Record<string, never> = {}) => {
    if (guest === null) { remount(); return; }
    try {
      load(guest);
    } catch {
      remount();
      return;
    }
    dispatch({ type: 'soft-load' });
  };

  return {
    // Cache bypass covers external theme edits while retaining guest history.
    reload: () => (input.failed || input.stalled ? remount() : loadOrRemount({ load: (target) => target.reloadIgnoringCache() })),
    recover: remount,
    goBack: () => void stepHistory({ guest, command: 'back' }),
    goForward: () => void stepHistory({ guest, command: 'forward' }),
    selectView: ({ option }) => {
      if (option === surface) return;
      dispatch({ type: 'select-view', view: option });
      // A different `src` is the navigation. The same `src` would navigate nowhere, so load it.
      // A restored guest's `src` is its pinned route and does not follow the view, so it loads too.
      if (option !== state.view && state.restoreUrl === null) return;
      // `loadURL` rejects when a newer navigation aborts it, which is ordinary, not a failure.
      const url = siteSurfaceUrl({ port: input.port, view: option, externalUrl: input.externalUrl });
      if (!url) return;
      loadOrRemount({ load: (target) => void target.loadURL(url).catch((error: unknown) => {
        if (!(error instanceof Error && error.message.includes("ERR_ABORTED"))) console.error("[workspace] Could not load the site", formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS));
      }) });
    },
    // An id and a surface, never a url: main rebuilds the url from the registry row. If the project
    // has stopped existing, the next poll takes the tab away; other failures need a diagnostic.
    openInBrowser: () => {
      input.reportOpenError?.(null);
      void input.bridge?.openSiteExternal({ siteId: input.siteId, view: surface }).catch((error: unknown) => {
        if (error instanceof Error && error.message.includes(PROJECT_NOT_OPEN_MESSAGE)) return;
        console.error("[workspace] Could not open the site in a browser", formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS));
        // The same words the site card and attach failures show; the log form keeps only the error class.
        input.reportOpenError?.(`Could not open the site in your browser: ${error instanceof Error ? error.message : String(error)}`);
      });
    },
  };
}

/** A Web-owned server must enter main's exact-origin allowlist before a guest navigates.
 * The existing start IPC attaches when the shared lease is live; it never launches another owner.
 */
export async function prepareExternalWorkspace({ project, bridge }: {
  project: Pick<SiteRecord, 'id' | 'externalUrl'>;
  bridge: Pick<RunnerInventoryBridge, 'startSite'> | undefined;
}, _options = {}): Promise<string | null> {
  if (!project.externalUrl) return null;
  if (!bridge) throw new Error('The desktop bridge is unavailable.');
  const record = await bridge.startSite({ id: project.id });
  const url = siteSurfaceUrl({ port: record.port, status: record.status, view: 'admin', externalUrl: record.externalUrl });
  if (url !== project.externalUrl) throw new Error('The running server changed. Wait for the site list to refresh.');
  return url;
}

interface SiteWorkspace extends WorkspaceActions {
  guestRenderFailure?: GuestRenderFailure;
  /** Running status with a real port; a port-zero record never mounts a guest. */
  running: boolean;
  attachError: string | null;
  /** Why the last Open in browser failed, in words for the toolbar; `null` when it did not. */
  openError: string | null;
  /** The guest's `src`: the requested surface's root. */
  src: string;
  /** The url to show: where the guest is, or where it was sent until it says. */
  displayUrl: string;
  /** The surface on screen, for the toggle's highlight. */
  surface: SiteSurface;
  history: SiteHistory;
  reloadNonce: number;
  failed: boolean;
  stalled: boolean;
  /** Whether the guest's admin has actually finished its FIRST load since the last mount, view
   *  switch, or soft load — `useWebviewLoadFailure`'s own flag, passed through unchanged. `false`
   *  is the window `SiteWorkspace` covers with its own loading state: the guest is mounted and
   *  navigating, but nothing is on screen for the operator to read yet. */
  loaded: boolean;
  guestRef: (node: HTMLWebViewElement | null) => void;
}

/**
 * Per tab, never lifted into `App`: every open project stays mounted at once, so a shared value
 * would move every other tab's guest too.
 */
const guestNavigationKey = (): string => globalThis.crypto.randomUUID();

export function useSiteWorkspace({ project, hidden }: { project: SiteRecord; hidden: boolean }, { adminPage, parked, surfaceRequest, getBridge = runnerInventoryBridge }: {
  adminPage?: SiteAdminPage;
  surfaceRequest?: SiteSurfaceRequest;
  /** This tab's last release (`useLiveViews`): the route and scroll its next guest comes back to. */
  parked?: ParkedView;
  /** The bridge port; defaults to the preload's `window.tovuRunner`. */
  getBridge?: () => RunnerInventoryBridge | undefined;
} = {}): SiteWorkspace {
  const [state, dispatch] = useReducer(siteWorkspaceReducer, initialSiteWorkspaceState);
  const [attachedUrl, setAttachedUrl] = useState<string | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setAttachedUrl(null); setAttachError(null);
    if (project.externalUrl) void prepareExternalWorkspace({ project, bridge: getBridge() }).then(
      (url) => { if (active) setAttachedUrl(url); },
      (error: unknown) => { if (active) setAttachError(error instanceof Error ? error.message : String(error)); },
    );
    return () => { active = false; };
  }, [project.id, project.externalUrl, getBridge]);
  const { failed, stalled, loaded, guest, guestRef } = useWebviewLoadFailure<HTMLWebViewElement>({ resetKey: loadResetKey(state) });
  const guestRenderFailure = useGuestRenderFailure({ guest, newKey: guestNavigationKey });

  // A new guest node (a remount, or the guest appearing at all) has its own, empty history.
  useEffect(() => {
    dispatch({ type: 'guest-changed', history: readHistory({ guest }) });
    return guest === null ? undefined : trackGuestNavigation({ guest, dispatch });
  }, [guest]);

  useEffect(() => subscribeSiteHistory({ bridge: getBridge(), hidden, guest }), [hidden, guest, getBridge]);

  // A release arrives as a new `parked` record while this tab has no guest; pin its route.
  useEffect(() => { if (parked) dispatch({ type: 'parked', url: parked.url }); }, [parked]);

  const surfaceSrc = project.externalUrl && attachedUrl !== project.externalUrl ? "" : siteSurfaceUrl({ port: project.port, view: state.view, status: project.status, externalUrl: project.externalUrl, adminPage });
  const src = restoredSrc({ surfaceSrc, restoreUrl: state.restoreUrl });
  // Only a guest that mounted ON the pinned route gets its scroll back; a recovery remount does not.
  const restoring = state.restoreUrl !== null && src === state.restoreUrl;
  useEffect(() => restoreParkedScroll({ guest, parked: restoring ? parked : undefined, innerScroller: INNER_SCROLLER }, {
    report: ({ error }) => console.error("[live-views] Could not restore scroll position", formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)),
  }), [guest, parked, restoring]);
  useEffect(() => subscribeWorkspaceThemePreview({
    bridge: getBridge(), siteDir: project.installDir, port: project.port,
    running: src !== '', url: state.liveUrl ?? src, guest, dispatch,
  }), [project.installDir, project.port, src, state.liveUrl, guest, getBridge]);

  const actions = createWorkspaceActions({
    guest,
    failed,
    stalled,
    state,
    dispatch,
    bridge: getBridge(),
    siteId: project.id,
    port: project.port,
    externalUrl: project.externalUrl,
    reportOpenError: setOpenError,
  });
  useRequestedSiteSurface({ request: surfaceRequest, selectView: actions.selectView });
  return {
    ...actions,
    guestRenderFailure,
    running: src !== '',
    attachError,
    openError,
    src,
    // A stopped tab can still remember the last guest URL until its ref effect runs. Hide it now.
    displayUrl: src ? state.liveUrl ?? src : '',
    surface: liveSurface(state),
    history: state.history,
    reloadNonce: state.reloadNonce,
    failed,
    stalled,
    loaded,
    guestRef,
  };
}

/** Each Open request chooses the view once. Toolbar and history may move independently afterward. */
function useRequestedSiteSurface({ request, selectView }: {
  request: SiteSurfaceRequest | undefined; selectView: WorkspaceActions["selectView"];
}, _optional = {}): void {
  const handled = useRef<SiteSurfaceRequest | undefined>(undefined);
  useEffect(() => {
    if (!request || handled.current === request) return;
    handled.current = request;
    selectView({ option: request.view });
  }, [request, selectView]);
}
