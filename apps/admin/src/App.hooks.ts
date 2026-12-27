import { ToolInputError } from "@jini-ai/core";
import { reportAdminBrowserFailure, type AdminBrowserFailureReporter } from "./lib/browser-telemetry";
import { AdminContentEditorContext, completeAdminContentResponse, createAdminContentExecutors } from "./lib/admin-live-content";
import { readAgentScreenContext } from "@jini-ai/admin/shell/lib/agent-screen-context";
import { getAdminDraftIdentity } from "@jini-ai/admin/shell/lib/admin-draft-identity";
import { useAdminBootScope } from "@jini-ai/admin/shell/lib/admin-boot-scope";
import { parsePublishContentToolInput, PUBLISH_CONTENT_CAPABILITY, PUBLISH_CRITERIA_QUERY_PARAM, decodePublishCriteriaFromQuery } from "@tovu/publish-content-ui";
import { isLocalAccessLocked, LOCKED_SESSION_MESSAGE, ensureInitialSession, acceptSession, handleSessionUnauthenticated, signInSession, signOutSession, type AdminSessionOptions, type MeResponse } from "./App.session";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ContextType, type DragEvent } from "react";
import { createFrontendSessionBridge, createFrontendRequestCaller, createFrontendNavigationGuard, type FrontendSessionBridge } from "@jini-ai/chat/react";
import { createAdminShellNavigation } from "@jini-ai/admin/browser/shell-navigation";
import { createDomPageDriver, createDriverPagePort } from "@jini-ai/agentic/dom";
import { toWebMcpTool, type WebMcpRegisterToolOptions, type WebMcpToolRegistration } from "@jini-ai/agentic";
import { registerAdminPageWebMcpTools } from "@jini-ai/agentic/dom/admin-page-tools";
import { directPageAction } from "@tovu/headless";
import { browserAgentSettingsPort, useAdminBrowserAgentSettings } from "./features/webmcp/browser-agent-settings.hooks";
import { adminFrontendTabId, publishAdminPageSurface } from "@jini-ai/admin/shell/lib/admin-frontend-session";
import { prepareAssistantPageBinding } from "./lib/assistant-daemon-activation";

import { buildAdminAgentPages } from "./lib/agent-pages";
import {
  ADMIN_CAPTURE_SCREENSHOT_CAPABILITY_ID,
  captureAdminScreenshotToolResult,
  type RenderElementToCanvas,
} from "@jini-ai/admin/shell/lib/agent-screenshot";
import { renderAdminScreenshotCanvas } from "./lib/agent-screenshot";
import { publishScreenshotCaptured, subscribeToScreenshotCaptured } from "@jini-ai/admin/shell/lib/agent-screenshot-bus";
import { ADMIN_BASE, currentRoutePath, installInternalLinkInterceptor, useRouteLocation } from "@jini-ai/admin/shell/lib/router";
import { aiAssistantApi } from "./features/ai-assistant/api/ai-assistant-api";
import type { AdminUser } from "@jini-ai/core/contracts/site/user-management-react";
import { authApi } from "./features/auth/api/auth-api";
import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { onUnauthenticated } from "./lib/admin-http/request";
import { takePublishCriteriaFromQuery } from "@jini-ai/cms/react/publish-content/publish-criteria-deep-link";
import { requestPublish, unplannedResult } from "./features/publish-content/hooks/publish-request.store";
import { type PublishCriteria, type PublishRequestResult } from "@jini-ai/cms/publish/content/ui";
import { subscribeToSettingsChanges } from "./lib/settings-events";
import { openTabEventSource } from "@jini-ai/admin/shell/lib/tab-event-source";
import { publishAssistantDockState, subscribeToAssistantDockRequests } from "@jini-ai/admin/shell/lib/assistant-dock-bus";
import { isEscapeOwnedByInnerLayer } from "@jini-ai/admin/shell/lib/escape-owned-by-inner-layer";
import { t as translateAssistantDockDictLabel } from "@jini-ai/admin/shell/components/AssistantDock/assistant-dock-i18n";
import { ASSISTANT_DOCK_HOST_FIELDS } from "./app-i18n";
import type { AdminNavGroup } from "@jini-ai/core/contracts/site/nav";
import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { adminBrowserStreamPorts } from "./lib/shell-collaborators";
import { useFabPosition } from "@jini-ai/admin/shell/components/ChatFab/ChatFab.hooks";

/**
 * @file `App`'s state/effects/refs/DOM logic (2026-08-12 extraction, same pattern
 * `ChatFab.hooks.tsx`/`AssistantDock.hooks.tsx` already established — see those two files for the
 * reference shape). `App.tsx` keeps props + JSX only; every `useState`/`useEffect`/`useRef` that
 * used to live directly in `App()` now lives in one of the named hooks below, grouped by the
 * cohesive concern each one owns rather than dumped into a single catch-all hook — the same
 * decomposition `AssistantDock.hooks.tsx` uses for its own three hooks.
 *
 * A verbatim move, not a redesign: no behavior changes, and every comment carried over from
 * `App.tsx` was re-checked against the code it now sits next to rather than copied blind — several
 * referred to JSX "below" in the same file, which stopped being true once that JSX stayed in
 * `App.tsx` while the state/effect moved here. Those are rewritten to name the actual file/element
 * they describe instead of a position that no longer holds.
 *
 * All five hooks below are exposed as injectable seams on `App.tsx`'s `AppProps` (`useSession`,
 * `useDrawer`, `useLinkInterceptor`, `useChatDock`, `useAgentBridge` — see `App.tsx` for the exact
 * prop names and wiring), per `INFO.md`'s Components rule 3: every one of them touches the DOM,
 * a browser API, or IO. `useSession` was the first seamed and is still the highest-value one —
 * every existing test of `App` (`app-plugins-route`, `app-sidebar-rail-storage-key`,
 * `app-agent-page-identity`, `app-route-prototype-keys`) pays the cost of mocking `fetch`/
 * `EventSource` and awaiting the boot screen's exit before it can assert anything, because `App`
 * had no way to skip the real `api.me()` round trip. (An earlier revision of this comment said the
 * other four were extracted but deliberately not seamed, on the reasoning that nothing in that
 * task asked for more and `AssistantDock.hooks.tsx`'s own header made the same call for its three.
 * That call did not survive contact with rule 3 — `AssistantDock.hooks.tsx`'s header was corrected
 * the same day, and this one is corrected here rather than left to disagree with it.)
 */

export interface UseAdminSession {
  lockedMessage?: string | undefined;
  user: AdminUser | null;
  /** `true` until the initial `api.me()` round trip settles (resolved or rejected). */
  checking: boolean;
  /** `undefined` until `/auth/me` has answered (or when it omits the field) — "not known yet",
   *  which `@jini-ai/admin/core`'s `isPanelAccessible` treats as "show every section" rather than "hold none". */
  effectivePermissions?: readonly string[];
  /** `Login`'s `onLogin` — also publishes an unscoped settings refresh, since signing in changes
   *  what this tab is allowed to read, not just who it is (see this function's own inline comment
   *  in the implementation below for the concrete bug that made that necessary). */
  handleLogin: (next: AdminUser) => void;
  logout: () => Promise<void>;
}

/**
 * Owns the boot-time auth check and the session it resolves to — `App`'s gate on whether to render
 * the boot screen, `Login`, or the real admin shell. Split out as `App`'s one injectable seam (see
 * this file's own header) so a future test can render `App` already authenticated, with no `fetch`
 * mock and no `waitFor` on the boot screen clearing.
 * Initial bootstrap is attempted once; subsequent session invalidations show ordinary login.
 * @complexity O(1) time/space per notification; initial boot uses at most three API requests.
 *
 * @example
 * const { user, checking, handleLogin, logout } = useAdminSession();
 */
export function useAdminSession(_required: Record<string, never> = {}, {
  sessionApi = authApi, location = window.location, history = window.history,
  subscribeUnauthenticated = onUnauthenticated,
  subscribeSettingsChanges = subscribeToSettingsChanges,
}: AdminSessionOptions = {}): UseAdminSession {
  const [user, setUser] = useState<AdminUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [lockedMessage, setLockedMessage] = useState<string>();
  const [effectivePermissions, setEffectivePermissions] = useState<readonly string[] | undefined>(undefined);
  // Ignore a previous session read after logout/relogin; grants must never cross identities.
  const sessionEpoch = useRef(0);
  // Retain the initial read across Strict Mode's effect replay: one bootstrap per page load.
  const initialSession = useRef<Promise<MeResponse> | null>(null);
  const initialReadPending = useRef(true);
  const refs = { sessionEpoch, initialReadPending };
  const setters = { setUser, setEffectivePermissions, setChecking };

  useEffect(() => {
    // The zip launcher's one-time sign-in link (run-from-zip plan S2): `#boot=<token>`. Read and
    // stripped SYNCHRONOUSLY, before either network call below fires — see `takeBootToken`'s own
    // doc for why the fragment must not survive past this line. `null` (no fragment, the ordinary
    // case for other launch paths) checks the current session, then tries guarded local bootstrap.
    sessionEpoch.current += 1;
    const readEpoch = sessionEpoch.current;
    const initial = ensureInitialSession({ initialSession, sessionApi, location, history });

    initial
      .then((r) => {
        if (sessionEpoch.current !== readEpoch) return;
        acceptSession({ r, setUser, setEffectivePermissions });
      })
      .catch((error: unknown) => {
        if (sessionEpoch.current !== readEpoch) return;
        setLockedMessage(isLocalAccessLocked({ error }) ? LOCKED_SESSION_MESSAGE : undefined);
        setUser(null);
        setEffectivePermissions([]);
      })
      .finally(() => {
        if (sessionEpoch.current !== readEpoch) return;
        initialReadPending.current = false;
        setChecking(false);
      });
    return () => { if (sessionEpoch.current === readEpoch) sessionEpoch.current++; };
  }, []);

  /**
   * A 401 from ANY screen's own `request()` call (`lib/api.ts`) means this tab's session is no
   * longer valid — expired, revoked, or the server restarted and dropped in-memory state. Clearing
   * `user` here re-triggers `App.tsx`'s existing `if (!user) return <Login .../>` gate, the same
   * screen the boot check above already shows for a not-yet-authenticated tab. No new UI: a
   * mid-session 401 on a deployed site degrades to the same place a fresh unauthenticated load goes,
   * instead of leaving whichever screen hit the 401 spinning with no explanation (the live bug this
   * fixes, 2026-08-17 — see `onUnauthenticated`'s own doc comment in `lib/api.ts`).
   */
  useEffect(() => {
    const unsubscribe = subscribeUnauthenticated(() => handleSessionUnauthenticated({ refs, setters }));
    // Invalidate outstanding identity/permission reads when the shell unmounts.
    return () => { sessionEpoch.current++; unsubscribe(); };
  }, []);

  /**
   * The settings change feed, open for as long as an operator is signed in.
   *
   * Mounted here rather than inside `SettingsUi` on purpose. The subscribers are the settings
   * slices, but a change can arrive while the operator is on any page, and the panel that would
   * have opened the connection is frequently not mounted — a feed that only runs while you are
   * already looking at Settings would miss precisely the changes worth telling you about.
   *
   * Gated on `user` so it opens only once authenticated: before login the request has no session
   * and would 401, and `EventSource` would then retry that 401 forever.
   */
  useEffect(() => {
    if (!user) return undefined;
    return subscribeSettingsChanges({ workspaceId: WORKSPACE_ID }, { principalId: user.id });
  }, [user]);

  /**
   * Signing in changes what this tab is allowed to READ, not just who it is — so every settings
   * reader already mounted has to re-read.
   *
   * `useWiredAdminLocale()` (called from `App.tsx`, not here) is the visible casualty. It mounts while
   * the login screen is still showing, so its one-shot fetch resolves against a 401 (no session
   * yet), swallows it, and keeps `DEFAULT_LOCALE`. Its effect has no dependency that changes at
   * login, so it never retries: the sidebar stayed English for the whole session no matter what
   * `core.language.locale` said, and an operator who set another language — through the Settings
   * dialog or by asking the assistant — saw the admin ignore it.
   *
   * The bus's unscoped "something moved, re-read" notification is exactly the right signal, and
   * fixes the whole class rather than the locale alone: any settings reader that mounts before
   * authentication has the same 401-at-mount problem. Same reasoning that already gates the change
   * feed above on `user`; this is the read side of it.
   */
  function handleLogin(next: AdminUser) {
    signInSession({ next, sessionApi, refs, setters });
  }

  async function logout() {
    await signOutSession({ sessionApi, refs, setters });
  }

  return { user, checking, handleLogin, logout, effectivePermissions, lockedMessage };
}

/**
 * The admin's own `?publish=<encoded criteria>` deep link (`publish-criteria-tool-webmcp-plan-
 * 2026-09-24.md` §4 S2, the owner's own "PLUS" instruction) — a chat conversation with no admin tab
 * open can't call `requestPublish` itself, so it hands back a link that opens the admin with the
 * Publish dialog pre-filled instead.
 *
 * Called unconditionally in `App()`, same as `useAdminSession` above — deliberately NOT gated on
 * `user`/auth: it can run on the very first render, since `requestPublish` only opens
 * `publish-request.store.ts`'s in-memory request and does nothing else. The store holds that
 * request until `App()`'s render actually reaches the dialog's JSX post-login, so there is no
 * "asked before signed in" race to guard against here.
 *
 * The `useRef` guard is what makes this fire at most once per mount, mirroring `takeBootToken`'s own
 * "read and strip once" contract in `@jini-ai/admin/shell/lib/boot-token-fragment`: `takePublishCriteriaFromQuery`
 * already strips the param on its own first call (valid or not), so a second run would just read an
 * empty query string. The ref exists anyway because Effects in Strict Mode run twice in development,
 * and a second `requestPublish` call would supersede the first's promise for no reason (see
 * `publish-request.store.ts`'s own header on why a superseded request is resolved, not dropped).
 *
 * @param optional.request - The publish-request port; defaults to the store's `requestPublish`. Tests
 *   pass a recorder to count calls.
 * @complexity O(1): one `useEffect`, one `useRef`, no state of its own.
 */
export function usePublishCriteriaDeepLink(
  _required: Record<string, never> = {},
  { request = requestPublish }: { request?: (criteria: PublishCriteria) => unknown } = {},
): void {
  const handledRef = useRef(false);
  // The ref keeps this once per mount even if `request` changes identity.
  useEffect(() => {
    if (handledRef.current) return;
    handledRef.current = true;
    const criteria = takePublishCriteriaFromQuery({ location: window.location, history: window.history, parameter: PUBLISH_CRITERIA_QUERY_PARAM, decode: decodePublishCriteriaFromQuery });
    if (criteria !== null) void request(criteria);
  }, [request]);
}

/**
 * Whether the ADMIN assistant is enabled server-side (`TOVU_ADMIN_ASSISTANT=off`,
 * `admin-assistant-enabled.ts`) — gates whether `App.tsx` mounts `AssistantDock`/`ChatFab` at all.
 * Off is a real disable, not a hidden widget: every endpoint the dock calls 404s in that state, so
 * rendering it anyway would show a permanently broken chat surface instead of nothing.
 *
 * Reuses the SAME `GET .../assistant/settings` endpoint and `api.getAssistantSettings()` function
 * the "AI Assistant" panel's own `use-ai-assistant.hooks.ts` already calls, reading the sibling
 * `adminAssistantEnabled` field that route's own doc explains piggy-backing onto that response
 * — no new endpoint. `assistant-settings` is one of exactly two admin-assistant server modules
 * mounted UNCONDITIONALLY (`apps/website/src/server/runtime/composition/app.ts`'s module-mounting comment), so this GET stays reachable
 * and answers correctly with the flag off, unlike the four gated modules the dock itself would
 * otherwise call.
 *
 * Defaults to `true` (rendered) until the fetch settles, and fails open on a rejected fetch —
 * mirroring both the server's own "default ON, absent the var" posture
 * (`admin-assistant-enabled.ts`'s header) and this admin's existing fail-open convention for
 * degraded reads (`useAdminLocale` falls back to English the same way rather than blanking the
 * sidebar). This means the (rare, operator-chosen) OFF case can briefly mount the dock before
 * hiding it once the fetch resolves — accepted deliberately: no conversation has started in that
 * window, so nothing is lost, and the far more common ON/default case never delays the dock's
 * first paint waiting on a network round trip.
 *
 * Gated on `user`, mirroring `useAdminSession`'s own settings-change-feed effect: a pre-login
 * request would 401, and this value plays no role before `App.tsx`'s `<Login>` gate clears.
 *
 * Deliberately NOT folded into `useAdminSession` above despite the obvious similarity. That hook's
 * existing regression coverage (`app-session-unauthenticated-kickback.unit.test.tsx`) counts raw
 * `fetch` mock invocations by call ORDER to test 401/403 handling; a second fetch fired from inside
 * that same hook would shift every one of those counts and make the suite racy for reasons entirely
 * unrelated to what it tests. A sibling hook, called separately from `App()`, costs nothing and
 * leaves that suite untouched.
 *
 * @param input.user - `useAdminSession()`'s current session, or `null` before login.
 * @returns `true` unless the server has confirmed the flag is off.
 */
export function useAdminAssistantAvailability({ user }: { user: AdminUser | null }, _options: Record<string, never> = {}): boolean {
  const [enabled, setEnabled] = useState(true);

  useEffect(() => {
    if (!user) return undefined;
    let cancelled = false;
    aiAssistantApi
      .getAssistantSettings()
      .then((response) => {
        if (!cancelled) setEnabled(response.adminAssistantEnabled ?? true);
      })
      .catch(() => {
        // Fail open — see this function's own doc comment.
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  return enabled;
}

export interface UseLogoutConfirm {
  /** Whether the "are you sure you want to log out?" dialog is open. */
  open: boolean;
  /** Opens the dialog — wired to the sidebar's logout button's own click, which no longer logs out
   *  directly (see `App.tsx`'s `SidebarLogoutButton`). */
  request: () => void;
  /** Closes the dialog without logging out — wired to `ConfirmDialog`'s `onCancel` (Escape,
   *  backdrop click, and the Cancel button all route through this one prop). */
  cancel: () => void;
  /** Disables both dialog actions while the real `logout()` call is in flight, same `pending`
   *  convention every other `ConfirmDialog` caller in this app uses (e.g. `Roles.tsx`'s
   *  `RoleDeleteDialog`). */
  pending: boolean;
  /** Calls the real `logout` this hook was given, then closes the dialog. */
  confirm: () => Promise<void>;
}

/**
 * Confirmation-modal state around the `logout` action `useAdminSession` already provides —
 * deliberately its OWN hook rather than a field added to `UseAdminSession` itself. It is not one of
 * `App.tsx`'s five injectable seams (see that file's own `AppProps` doc): it touches no DOM or
 * browser API of its own, only `setState` and whatever `logout` implementation the caller already
 * resolved (real or a test's fake), so `app-session-seam.unit.test.tsx`'s existing `UseAdminSession`
 * fixture — a full object literal, not a partial — stays exactly as it was.
 *
 * The owner's own words for why this exists at all: people can click "Log out" by accident, so it
 * should ask first, the same way every other destructive action in this app (delete role, delete
 * page, …) already does via `@jini-ai/admin/react`'s `ConfirmDialog` rather than `window.confirm`.
 *
 * @param input.logout - The real (or faked) `logout` from `useAdminSession()`.
 * @example
 * const { logout } = useSession();
 * const logoutConfirm = useLogoutConfirm({ logout });
 */
export function useLogoutConfirm({ logout }: { logout: () => Promise<void> }, _options: Record<string, never> = {}): UseLogoutConfirm {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);

  async function confirm() {
    setPending(true);
    try {
      await logout();
    } finally {
      // Still reached even after a successful logout: `logout()` clears `user`, which makes
      // `App.tsx` render `<Login>` instead of the shell this dialog lives in — this dialog
      // unmounts along with it, so resetting this state here is a no-op then, not a bug. It only
      // does real work on a FAILED logout (`useAdminSession.logout` already swallows the request
      // error and clears `user` regardless — see that function's own comment — so today this
      // branch is unreachable in practice; kept anyway so a future `logout` that can actually
      // reject leaves the dialog usable instead of stuck `pending` forever).
      setPending(false);
      setOpen(false);
    }
  }

  return { open, pending, request: () => setOpen(true), cancel: () => setOpen(false), confirm };
}

interface UseSidebarDrawer {
  /** Off-canvas sidebar drawer, mobile only (`styles.css`'s `@media (max-width: 900px)`; inert at
   *  desktop widths since `.cms-nav` stays in-flow there regardless of this state). */
  sidebarOpen: boolean;
  setSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

/**
 * Owns the mobile off-canvas sidebar drawer's open state, plus the two effects that keep it honest:
 * auto-close on navigation, and Escape-to-dismiss while open.
 *
 * @param input.routePath - `useRouteLocation()`'s current value (`App.tsx` still owns the hook
 *   call and the derived `route`, since `parseRoute`/`agentPageId` are routing/rendering concerns
 *   these tests import directly — see this file's own header on what stayed out of this move).
 * @example
 * const { sidebarOpen, setSidebarOpen } = useSidebarDrawer({ routePath });
 */
export function useSidebarDrawer({ routePath }: { routePath: string }): UseSidebarDrawer {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Auto-close the mobile drawer on navigation — every `.cms-item` click is itself a route
  // change, so without this the drawer would stay open (covering the page it just navigated to)
  // until the user separately dismissed it.
  useEffect(() => setSidebarOpen(false), [routePath]);

  // Escape-to-dismiss for the drawer (frontend-accessibility: "keyboard-dismissible"). Scoped to
  // only listen while open, so this never fights other Escape handlers (e.g. a dialog) elsewhere
  // in the app.
  useEffect(() => {
    if (!sidebarOpen) return undefined;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setSidebarOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [sidebarOpen]);

  return { sidebarOpen, setSidebarOpen };
}

/**
 * Plain `<a href="/admin/...">` links stay plain anchors and become SPA navigations here — see
 * `installInternalLinkInterceptor` for why this is a document listener and not a `<Link>`. Its own
 * hook (rather than folded into `useSidebarDrawer`) because it has nothing to do with the drawer —
 * it is app-wide routing infrastructure that happens to have been declared next to the sidebar
 * effects in `App.tsx` before this extraction, not because the two are related.
 */
export function useInternalLinkInterceptor(): void {
  useEffect(() => installInternalLinkInterceptor(), []);
}

/**
 * `App.tsx`'s `dockT` translator, minus the fallback chain itself — kept here rather than as an
 * inline closure in `App.tsx` per this codebase's standing rule against derived logic living in a
 * `.tsx` file (see `App.tsx`'s `AssistantChrome` for the same reasoning applied to JSX branches).
 * `createAdminShellTranslators` binds this label to the shell locale (`({ key }) => translateAssistantDockLabel({ locale,
 * key })`) so every existing call site keeps calling `dockT({ key })` with no `locale` argument to
 * thread through by hand. Delegates to the Jini dock `t` (ADMIN_COMMON_I18N-falling-back,
 * via `createDictionaryTranslator`) rather than duplicating `ASSISTANT_DOCK_DICT[locale]?.[key] ??
 * key` inline — same fix as `AssistantDock.hooks.tsx`'s `useAssistantDockChrome`, which had an
 * independent copy of the same no-fallback lookup.
 */
function translateAssistantDockLabel({ locale, key }: { locale: string; key: string }, _options: Record<string, never> = {}): string {
  return translateAssistantDockDictLabel({ locale, key, ...ASSISTANT_DOCK_HOST_FIELDS });
}

/** Let the desktop layout constrain the rendered position while preserving the saved drag position. */
export function useSidebarAwareFabPosition(options: Parameters<typeof useFabPosition>[0]) {
  const fab = useFabPosition(options);
  const style = { ...fab.style, "--admin-chat-fab-right": `${fab.style.right}px` };
  return { ...fab, style };
}

/**
 * The clearance `ChatFab` needs to avoid overlapping the assistant dock/sheet — pure derived state
 * from `useChatDockLayout`'s own output, factored out for the same "no derived logic in `.tsx`"
 * reason as {@link translateAssistantDockLabel} above. Bottom clearance only applies in sheet mode
 * (a *bottom* sheet), right clearance only at desktop widths (the docked panel sits beside
 * `.jini-admin-content`, not below it) — see `UseChatDockLayout.isSheetMode`'s own doc for why the two
 * are mutually exclusive rather than both potentially nonzero.
 *
 * @example
 * const { avoidBottomPx, avoidRightPx } = resolveChatFabClearance({ isSheetMode, chatOpen, sheetHeightPx, dockWidthPx });
 */
export function resolveChatFabClearance(params: {
  isSheetMode: boolean;
  chatOpen: boolean;
  sheetHeightPx: number;
  dockWidthPx: number;
  /** Settings → User Interface (default `true`). Off, the FAB stays visible over the open dock and
   *  keeps its own spot (by default the dock's bottom-right corner), where the composer footer
   *  leaves room for it (`styles/assistant.css`), so it reads as the dock's own close button
   *  instead of jumping out over the page. On, it is hidden while open and clearance is moot. */
  fabHidesWhileOpen?: boolean;
}): { avoidBottomPx: number; avoidRightPx: number } {
  const { isSheetMode, chatOpen, sheetHeightPx, dockWidthPx, fabHidesWhileOpen = true } = params;
  if (!fabHidesWhileOpen) return { avoidBottomPx: 0, avoidRightPx: 0 };
  return {
    avoidBottomPx: isSheetMode && chatOpen ? sheetHeightPx : 0,
    avoidRightPx: !isSheetMode && chatOpen ? dockWidthPx : 0,
  };
}

export interface UseChatDockLayout {
  chatOpen: boolean;
  setChatOpen: React.Dispatch<React.SetStateAction<boolean>>;
  /** Default↔full-height toggle for the mobile bottom sheet at ≤640px (`styles.css`'s
   *  `.is-expanded`). Session-only (not persisted like the sidebar rail) — a per-conversation
   *  reading preference, not a durable layout choice the way the rail collapse is. */
  sheetExpanded: boolean;
  setSheetExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  /** Tracks the same breakpoint as `styles.css`'s `@media (max-width: 640px)` — needed in JS so
   *  `App.tsx`'s `avoidBottomPx`/`avoidRightPx` props on `<ChatFab>` only measure/hold clearance
   *  for a *bottom* sheet, never for the desktop docked panel (which sits beside `.jini-admin-content`,
   *  not below it, so 0 clearance is correct there regardless of the dock's own height). */
  isSheetMode: boolean;
  /** The mobile sheet's actual rendered height in px, or `0` when not applicable — feeds `App.tsx`'s
   *  `<ChatFab avoidBottomPx>`. */
  sheetHeightPx: number;
  /** The desktop dock's actual rendered width in px, or `0` when not applicable — feeds `App.tsx`'s
   *  `<ChatFab avoidRightPx>`. */
  dockWidthPx: number;
  /** Ref for `App.tsx`'s `<aside>` dock/sheet wrapper — measured by the resize observers below and
   *  used as the programmatic focus target when the dock opens. */
  chatDockRef: React.RefObject<HTMLElement | null>;
  /** Ref for `App.tsx`'s `<ChatFab>` button — the programmatic focus target when the dock closes. */
  chatFabRef: React.RefObject<HTMLButtonElement | null>;
  /**
   * SPEC-053: `App.tsx`'s `<aside onDropCapture={...}>` handler (the SAME dock wrapper `chatDockRef`
   * measures). Forwards the raw drop event to whatever {@link publishDropCapture} last recorded —
   * `AssistantDock`'s `useFolderDrop().handleDropCapture` — and does nothing until something has been
   * published, so a drop before `AssistantDock` mounts falls through to `ChatPane`'s own bubble-phase
   * attachment handling. Stable identity for the life of the hook.
   */
  handleDockDropCapture: (event: DragEvent<HTMLElement>) => void;
  /**
   * SPEC-053: `AssistantDock`'s `onFolderDropCaptureReady` — records its folder-drop handler for
   * {@link handleDockDropCapture} to forward to. Held in a plain data ref inside this hook, not state:
   * publishing a handler must not re-render anything. Lives here (not a second, standalone hook)
   * because it is a handle onto this one dock's wrapper, owned by the hook that owns the wrapper —
   * the same reasoning as `chatDockRef`. Stable identity for the life of the hook.
   */
  publishDropCapture: (handler: (event: DragEvent<HTMLElement>) => void) => void;
}

/** Per browser tab, so a reload brings the dock back as it was while a new tab starts closed. */
const CHAT_DOCK_SESSION_KEY = "tovu.admin.chatDockOpen";

function readChatDockOpen(): boolean {
  return orFallbackSync({
    work: () => window.sessionStorage.getItem(CHAT_DOCK_SESSION_KEY) === "1",
    fallback: false,
    step: "Read whether the chat dock is open",
  });
}

function rememberChatDockOpen({ open }: { open: boolean }): void {
  orFallbackSync({
    work: () => window.sessionStorage.setItem(CHAT_DOCK_SESSION_KEY, open ? "1" : "0"),
    fallback: undefined,
    step: "Remember whether the chat dock is open",
  });
}

/**
 * Owns every piece of state behind the assistant dock's chrome (MSG-06/MSG-09): open/closed,
 * mobile-sheet vs. desktop-docked mode, the sheet's expand/collapse toggle, the measured
 * clearances `ChatFab` needs to avoid overlapping the dock, and focus management on open/close.
 * One hook rather than several smaller ones because every piece here reads or reacts to at least
 * one of the others (e.g. the resize observers are gated on `chatOpen` AND `isSheetMode` together)
 * — splitting further would just re-thread the same handful of values back together as parameters.
 *
 * @example
 * const { chatOpen, setChatOpen, sheetExpanded, setSheetExpanded, isSheetMode, sheetHeightPx,
 *   dockWidthPx, chatDockRef, chatFabRef } = useChatDockLayout();
 */
export function useChatDockLayout(): UseChatDockLayout {
  const [chatOpen, setChatOpen] = useState(readChatDockOpen);
  useEffect(() => rememberChatDockOpen({ open: chatOpen }), [chatOpen]);
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const chatDockRef = useRef<HTMLElement | null>(null);
  const chatFabRef = useRef<HTMLButtonElement | null>(null);
  const dropCaptureRef = useRef<((event: DragEvent<HTMLElement>) => void) | null>(null);
  const handleDockDropCapture = useCallback((event: DragEvent<HTMLElement>) => dropCaptureRef.current?.(event), []);
  const publishDropCapture = useCallback((handler: (event: DragEvent<HTMLElement>) => void) => {
    dropCaptureRef.current = handler;
  }, []);

  const [isSheetMode, setIsSheetMode] = useState(() => window.matchMedia("(max-width: 640px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 640px)");
    function onChange(e: MediaQueryListEvent) {
      setIsSheetMode(e.matches);
    }
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Measures the sheet's actual rendered height (not a guessed `58vh`/`92vh` in px) so
  // `ChatFab`'s `avoidBottomPx` tracks reality — including mid-transition, since `ResizeObserver`
  // fires on every frame of the `height` CSS transition between default and expanded.
  const [sheetHeightPx, setSheetHeightPx] = useState(0);
  // The desktop counterpart: measures the docked panel's actual rendered WIDTH, for the same
  // reason and by the same means. The FAB offsets from the right edge and the desktop dock is
  // pinned to the right edge, so with the dock open the FAB landed squarely on the composer's send
  // button and swallowed its clicks — Playwright caught it as "chat-fab intercepts pointer
  // events". Measured rather than hard-coded to the dock's 380px, so a future width change (or a
  // themed/resized dock) cannot silently re-open the same overlap.
  const [dockWidthPx, setDockWidthPx] = useState(0);
  useEffect(() => {
    if (!isSheetMode || !chatOpen) setSheetHeightPx(0);
    if (isSheetMode || !chatOpen) setDockWidthPx(0);
    if (!chatOpen) return undefined;
    const el = chatDockRef.current;
    if (!el) return undefined;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      if (isSheetMode) setSheetHeightPx(entry.contentRect.height);
      else setDockWidthPx(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [isSheetMode, chatOpen]);

  // Escape-to-dismiss for the sheet — same pattern as `useSidebarDrawer`'s own Escape handler.
  // Harmless at desktop widths too (closing the docked panel via Escape is a reasonable universal
  // affordance, not sheet-specific), so this is not gated on `isSheetMode`.
  useEffect(() => {
    if (!chatOpen) return undefined;
    function onKeyDown(e: KeyboardEvent) {
      // The composer consumes Escape to dismiss its palette; keep the containing dock open.
      // An open modal (a confirm dialog) or menu (Chats, gear) owns its Escape too: one press closes only it.
      if (e.key === "Escape" && !isEscapeOwnedByInnerLayer({ key: e.key, defaultPrevented: e.defaultPrevented, root: document, orFallbackSync })) setChatOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [chatOpen]);

  /**
   * The dock's half of `lib/assistant-dock-bus.ts` — a section that cannot reach `setChatOpen`
   * (`renderRoute` passes no props) can still ask for the dock, and any control that mirrors its
   * state stays honest when the FAB is what toggled it.
   *
   * Both directions are wired here, in the hook that owns the boolean, so every open still runs
   * the same focus/escape/sheet-sizing effects above rather than a second, divergent path.
   */
  useEffect(() => subscribeToAssistantDockRequests({ listener: setChatOpen }), []);
  useEffect(() => publishAssistantDockState({ open: chatOpen }), [chatOpen]);

  // Focus into the dock on open, back to the FAB on close (MSG-06). `tabIndex={-1}` on `App.tsx`'s
  // `<aside>` makes it a valid programmatic focus target without adding it to the normal Tab
  // sequence. Keyed off the open/closed *transition*, not `chatOpen` alone, so this does not fight
  // the user's own focus once the dock has been open for a while.
  // Starts from the restored state: a dock reopened by a reload does not take the keyboard focus.
  const chatWasOpen = useRef(chatOpen);
  useEffect(() => {
    // Only an open/closed transition moves focus: into the dock on open, back to the FAB on close.
    if (chatOpen !== chatWasOpen.current) (chatOpen ? chatDockRef : chatFabRef).current?.focus();
    chatWasOpen.current = chatOpen;
  }, [chatOpen]);

  return {
    chatOpen,
    setChatOpen,
    sheetExpanded,
    setSheetExpanded,
    isSheetMode,
    sheetHeightPx,
    dockWidthPx,
    chatDockRef,
    chatFabRef,
    handleDockDropCapture,
    publishDropCapture,
  };
}

interface UseAgentPageBridge {
  /**
   * State, not a `useRef`, and attached as a callback ref on `App.tsx`'s `<main ref={setContentEl}>`
   * — because the effect below that builds the page driver needs to run *when this node appears*,
   * and a ref being populated is not a dependency change.
   *
   * The concrete failure that forced this (caught live, not in review): `useAdminSession`'s
   * `api.me()` resolves `setUser` in a `.then` and `setChecking(false)` in a `.finally`, which are
   * separate microtasks and therefore separate renders. On the first of them `user` is set but the
   * layout is still showing the boot screen, so `<main>` is not mounted — a `useRef` would read
   * `null`, the effect would bail, and the render that actually mounts `<main>` would not re-run
   * it, because nothing in its dependency list changed. Page control would then be silently dead
   * for the whole session with no error anywhere.
   */
  contentEl: HTMLElement | null;
  setContentEl: React.Dispatch<React.SetStateAction<HTMLElement | null>>;
  agentBridge: FrontendSessionBridge | null;
}

/**
 * Owns agent-driven control of this tab: the DOM page driver scoped to `App.tsx`'s `<main>`, and
 * the frontend-session bridge that relays each `page.*` invocation the daemon sends down the
 * frontend-session SSE stream (proxied by `apps/website/src/server/runtime/composition/modules/assistant.ts`, already past
 * `ToolExecutor`'s authorization/timeout/audit on the way in — this side only executes what
 * arrives).
 *
 * Scoped to `contentEl`, never `document`. Scanning the whole page would make any markup
 * anywhere — including rendered post content an author or a commenter wrote — into an
 * authorization decision, which is the opposite of an explicit allowlist. The chat pane itself
 * sits outside this subtree on purpose, so a page verb cannot reach into the assistant's own UI.
 *
 * No `currentPage`: the driver reads `data-agent-page` off the live DOM on every call, so a
 * navigation actually changes what elements report themselves as belonging to. Pinning it here
 * would freeze it at whatever was mounted when this effect ran.
 *
 * Outlives every route change — the connection belongs to the tab, not to a view. `contentEl` is
 * stable across navigations (`App.tsx` reuses the same `<main>`; only its children swap), so this
 * does not reconnect on every section change.
 *
 * @example
 * const { contentEl, setContentEl, agentBridge } = useAgentPageBridge();
 */
/**
 * Plan §2's cap on how long `admin.publish_content` waits for the dialog's FIRST plan before
 * answering early with {@link unplannedResult}. Comfortably under
 * `DEFAULT_FRONTEND_CAPABILITY_TIMEOUT_MS` (30s — `@jini-ai/daemon`'s `frontend-capability-tools.ts`,
 * the relay's own per-call timeout), so a slow plan still gets an ANSWER rather than the whole relay
 * call failing with no answer at all. `requestPublishFn`'s own promise is not cancelled when this
 * timer wins the race — the dialog keeps planning in the background and the operator sees the real
 * result on screen regardless of which branch answered the model.
 */
const PUBLISH_CONTENT_FIRST_PLAN_TIMEOUT_MS = 20_000;

/**
 * Races `requestPublishFn(criteria)` against {@link PUBLISH_CONTENT_FIRST_PLAN_TIMEOUT_MS}. Never
 * rejects on the timeout side; the real promise, if it wins, propagates its own rejection (there
 * isn't one today — {@link requestPublish} never rejects — but this stays correct if that changes).
 *
 * @complexity O(1); one timer, cleared once either side settles first.
 */
function withFirstPlanTimeout({ publishing }: { publishing: Promise<PublishRequestResult> }, _options: Record<string, never> = {}): Promise<PublishRequestResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<PublishRequestResult>((resolve) => {
    timer = setTimeout(() => resolve(unplannedResult({}, { nextStep: "Still working out what would change; the dialog will show it." })), PUBLISH_CONTENT_FIRST_PLAN_TIMEOUT_MS);
  });
  return Promise.race([publishing, timedOut]).finally(() => clearTimeout(timer));
}

/**
 * Builds the `executors` map `createFrontendSessionBridge` claims under the `"admin."` prefix — the
 * host-extension seam `frontend-session-bridge.ts`'s own module doc describes ("Product capabilities,
 * keyed by id prefix... This is how a consumer exposes verbs the engine has never heard of"), used
 * here for the first time by a Tovu-native verb rather than a Jini one. See `@jini-ai/admin/shell/lib/agent-screenshot`'s
 * module doc for why `admin.capture_screenshot` lives outside `page.*`/`chat.*`.
 *
 * A plain function, not inlined into {@link useAgentPageBridge}'s effect, so it is directly
 * unit-testable with no `EventSource`/React involved — see `app-hooks-admin-capability-executors.unit.test.tsx`.
 *
 * @param input.contentEl - The element to capture. `null` is handled by
 * {@link captureAdminScreenshotToolResult} itself (reported as a text failure, not thrown).
 * @param options.renderElementToCanvas - Test seam; defaults to the real `html2canvas`-backed adapter.
 * @param options.requestPublishFn - Test seam for `admin.publish_content` (plan §4 S3); defaults to the real
 * module-level {@link requestPublish} store call. Named distinctly from that import — a default
 * parameter initializer sharing its own parameter's name would read the not-yet-initialized
 * parameter, not the outer import.
 * @throws Rejects (never throws synchronously) for a capability id under this prefix this module does
 * not recognize — mirrors `frontend-session-bridge.ts`'s own "nothing on this page serves ..." wording
 * for an unclaimed id, since `serveLocally` there always awaits this. Also rejects, by field name,
 * when `admin.publish_content`'s own input fails {@link parsePublishContentToolInput} — see plan §3:
 * nothing upstream of this validates a relayed chat call's shape.
 * @complexity O(1) to build; the returned handler's cost is `captureAdminScreenshotToolResult`'s or
 * `requestPublishFn`'s own.
 */
export function buildAdminCapabilityExecutors(
  { contentEl }: { contentEl: HTMLElement | null },
  { renderElementToCanvas = renderAdminScreenshotCanvas, requestPublishFn = requestPublish }: {
    renderElementToCanvas?: RenderElementToCanvas;
    requestPublishFn?: (criteria: PublishCriteria) => Promise<PublishRequestResult>;
  } = {},
): Record<string, (capabilityId: string, input: Record<string, unknown>) => Promise<unknown>> {
  return {
    "admin.": async (capabilityId: string, input: Record<string, unknown>) => {
      if (capabilityId === PUBLISH_CONTENT_CAPABILITY.id) {
        return withFirstPlanTimeout({ publishing: requestPublishFn(parsePublishContentToolInput({ input })) });
      }
      if (capabilityId !== ADMIN_CAPTURE_SCREENSHOT_CAPABILITY_ID) {
        throw new Error(`no admin capability serves "${capabilityId}"`);
      }
      const result = await captureAdminScreenshotToolResult({ element: contentEl, renderElementToCanvas });
      // Announce on success only: a failure (no content area attached, capture error, over budget)
      // never actually showed the operator's screen to anyone, so nothing needs announcing — see
      // `agent-screenshot-bus.ts`'s own module doc for why every REAL capture must be, though.
      if (result.content.some((block) => block.type === "image")) publishScreenshotCaptured();
      return result;
    },
  };
}

/**
 * Routes a `createFrontendSessionBridge` `onError` call to the right console level.
 *
 * The bridge fans every non-tool-call failure through one callback: a malformed frame, a failed
 * response POST, and — for every stream hiccup, not just fatal ones — the `EventSource`'s own
 * native `error` `Event`, whose `target` is the source itself. `settings-events.ts`'s identical
 * `readyState` check is why: the browser retries a dropped connection on its own while
 * `readyState` is still `CONNECTING`/`OPEN`, so logging every one of those as an error meant
 * nearly every admin page logged one on load (a dev daemon restart, a sleeping laptop, an ordinary
 * network blip). Only a stream that has actually given up (`CLOSED`) is worth a warning; a real
 * `Error` (the other three cases above) still means something broke and stays at error level.
 *
 * @param input.error - Whatever the bridge's `onError` was called with.
 * @complexity O(1).
 */
export function logFrontendSessionError({ error }: { error: unknown }, _options: Record<string, never> = {}): void {
  if (error instanceof Event) {
    const source = error.target as { readyState?: unknown } | null;
    if (source?.readyState === EventSource.CLOSED) {
      // Native Events stringify to "[object Event]" in desktop logs. Keep the actionable fact.
      console.warn("[admin] frontend session stream closed; reopen the admin to reconnect");
    }
    return;
  }
  console.error("[admin] frontend session", error);
}

/** The minimal shape this file needs from the WebMCP host surface (`document.modelContext`, or the
 *  older `navigator.modelContext` location — see `@jini-ai/agentic`'s `Jini packages/agentic/src/core/webmcp.ts` module doc for
 *  why both are checked) — just `registerTool`, matching what `toWebMcpTool`'s
 *  {@link WebMcpToolRegistration} expects as `registerTool`'s second positional argument. */
interface AdminWebMcpModelContext {
  registerTool: (tool: WebMcpToolRegistration, options?: WebMcpRegisterToolOptions) => unknown;
}

/**
 * Feature-detects the WebMCP host surface. `document.modelContext` first, `navigator.modelContext`
 * as a fallback for the pre-2026-07-21 location some builds still serve during Chrome's origin
 * trial — neither is a standard DOM global, so both reads go through an `unknown` cast rather than
 * an ambient type declaration this repo does not otherwise carry.
 *
 * @complexity O(1).
 */
function resolveWebMcpModelContext(): AdminWebMcpModelContext | undefined {
  const doc = document as unknown as { modelContext?: AdminWebMcpModelContext };
  const nav = navigator as unknown as { modelContext?: AdminWebMcpModelContext };
  if (typeof doc.modelContext?.registerTool === "function") return doc.modelContext;
  if (typeof nav.modelContext?.registerTool === "function") return nav.modelContext;
  return undefined;
}

/**
 * Registers `admin.publish_content` (plan §4 S5, "WebMCP on" — the owner's 09-22 decision) as a
 * page-native WebMCP tool, when this browser exposes the host surface. A no-op, not a throw, when
 * it doesn't — every browser today outside Chrome's 149-156 origin trial — because WebMCP is a
 * *discovery* layer over the always-on relay {@link buildAdminCapabilityExecutors} already serves,
 * not a replacement for it; the chat path keeps working with no WebMCP host present.
 *
 * Adapts Jini's object-shaped WebMCP `execute` callback to `executors["admin."]`, so a WebMCP call
 * and a chat-relayed call run the exact same code — one implementation of `admin.publish_content`
 * behind both doors. The gate that stops either door from actually publishing lives in plan §3 (no
 * agent handle on the Publish button, session-only overwrite unchanged server-side), not here — see
 * `AssistantDock.tsx`'s own `agentControl={{ webmcp: true }}` comment.
 *
 * @param input.executors - {@link buildAdminCapabilityExecutors}'s own return value; `executors["admin."]`
 * is always present (that function always returns exactly that one key).
 * @param input.signal - Threaded into `toWebMcpTool`'s `registerOptions.signal` — WebMCP's only
 * unregistration mechanism. The caller's effect cleanup aborts it to unregister on unmount/re-run.
 * @param options.modelContext - Test seam; defaults to {@link resolveWebMcpModelContext}'s real lookup.
 * @complexity O(1).
 */
export function registerAdminWebMcpTool(
  { executors, signal }: {
    executors: Record<string, (capabilityId: string, input: Record<string, unknown>) => Promise<unknown>>;
    signal: AbortSignal;
  },
  { modelContext = resolveWebMcpModelContext(), reportFailure = reportAdminBrowserFailure }: {
    modelContext?: AdminWebMcpModelContext | undefined;
    reportFailure?: AdminBrowserFailureReporter;
  } = {},
): void {
  if (!modelContext || signal.aborted || !browserAgentSettingsPort.getEnabled({})) return;
  const registration = toWebMcpTool({
    capability: PUBLISH_CONTENT_CAPABILITY,
    execute: async ({ id, args }) => {
      if (signal.aborted || !browserAgentSettingsPort.getEnabled({})) {
        throw new ToolInputError({ message: "WebMCP admin access is disabled or closed" });
      }
      // Jini validates input and checks confirmation before calling this dispatcher.
      const execute = executors["admin."];
      if (!execute) throw new Error("WebMCP admin executor is missing");
      return await execute.call(executors, id, args);
    },
  }, {
    signal,
    reporter: {
      record: ({ error }) => reportFailure({ error, operation: "admin.webmcp.publish.execute", capabilityId: PUBLISH_CONTENT_CAPABILITY.id }),
    },
  });
  const onFailure = (error: unknown): void => {
    if (signal.aborted) return;
    reportFailure({ error, operation: "admin.webmcp.publish.register", capabilityId: PUBLISH_CONTENT_CAPABILITY.id });
  };
  try {
    void Promise.resolve(modelContext.registerTool(registration, registration.registerOptions)).catch(onFailure);
  } catch (error) {
    onFailure(error);
  }
}

type AdminPageBridgePorts = {
  pageDriver: ReturnType<typeof createDomPageDriver>;
  editorSlot: ContextType<typeof AdminContentEditorContext>;
  principalId: string | null;
  executors: ReturnType<typeof buildAdminCapabilityExecutors>;
  createBridge: typeof createFrontendSessionBridge;
  openStream: typeof openTabEventSource;
  setAgentBridge: (bridge: FrontendSessionBridge | null) => void;
};

function attachAdminPageBridge(
  { pageDriver, editorSlot, principalId, executors, createBridge, openStream, setAgentBridge }: AdminPageBridgePorts,
  _optional = {},
): () => void {
  const pageNavigation = createFrontendNavigationGuard({});
  const stopNavigation = createAdminShellNavigation({ location: window.location, window, document }).subscribe({
    base: ADMIN_BASE, onChange: pageNavigation.noteNavigation,
  });
  let readBinding = (): string | undefined => undefined;
  const contentExecutors = editorSlot && principalId ? createAdminContentExecutors({
    readEditor: () => editorSlot.current,
    readScreen: () => readAgentScreenContext(),
    readPath: () => currentRoutePath({}),
    isAttached: () => readBinding() !== undefined && getAdminDraftIdentity({}) === principalId,
    readBinding: () => readBinding(),
  }) : undefined;
  const bridge = createBridge({ baseUrl: "", fetch,
    headers: () => ({ "x-frontend-tab-id": adminFrontendTabId }),
    // EventSource cannot send custom headers; its authenticated stream carries the same tab id.
    openStream: ({ url }) => openStream({ url: `${url}&tabId=${encodeURIComponent(adminFrontendTabId)}` }, { ports: adminBrowserStreamPorts() }),
  }, {
    page: createDriverPagePort({ driver: pageDriver }),
    preparePageInput: pageNavigation.preparePageInput,
    onBeforeResponse: ({ action, output }) => pageNavigation.onBeforeResponse({
      action, output: completeAdminContentResponse({ capabilityId: action.capabilityId, output }),
    }),
    executors: { ...executors, ...contentExecutors },
    onError: (error) => logFrontendSessionError({ error }),
  });
  // `ready` reports only first attachment. Dock wake/send uses rebind for the current one;
  // a parked or failed stream remains closed until that explicit activation succeeds.
  bridge.ready.catch((error: unknown) => console.error("[admin] page control never attached", error));
  readBinding = () => bridge.bindToken();
  setAgentBridge(bridge);

  return () => {
    readBinding = () => undefined;
    stopNavigation();
    bridge.close();
    // React runs cleanup before the next setup, which then publishes the new bridge.
    setAgentBridge(null);
  };
}

function registerAdminBrowserTools(
  { pageDriver, agentBridge, executors, reportFailure }: Pick<AdminPageBridgePorts, "pageDriver" | "executors"> & {
    agentBridge: FrontendSessionBridge;
    reportFailure: AdminBrowserFailureReporter;
  },
  _optional = {},
): () => void {
  // Plan §4 S5: expose the SAME admin dispatcher and page driver as the assistant relay.
  // Its own AbortController, not bridge.close()'s lifetime: these are unrelated surfaces
  // (daemon-relayed SSE vs. page-native WebMCP). Opting out unregisters browser tools while
  // keeping the assistant attached. Abort is the draft's only unregister mechanism.
  const webMcpController = new AbortController();
  registerAdminWebMcpTool({ executors, signal: webMcpController.signal }, { reportFailure });
  const requestPageAction = createFrontendRequestCaller({
    path: "/api/frontend-sessions/request", fetch,
    bindToken: () => agentBridge.bindToken(), onSurface: emission => publishAdminPageSurface({ emission }),
  }, { headers: () => ({ "x-frontend-tab-id": adminFrontendTabId }) });
  registerAdminPageWebMcpTools({
    driver: pageDriver, signal: webMcpController.signal, directPageAction,
    isEnabled: () => browserAgentSettingsPort.getEnabled({}),
    // Jini supplies the name from its static PAGE_CAPABILITIES manifest.
    onError: ({ name, error }) => reportFailure({ error, operation: "admin.webmcp.page.register", capabilityId: name }),
  }, {
    requestPageAction: async (request, _options = {}) => {
      if (!agentBridge.bindToken()) await prepareAssistantPageBinding({ bridge: agentBridge, signal: request.signal });
      else await agentBridge.rebind({ signal: request.signal }, {});
      return requestPageAction(request);
    },
  });
  return () => webMcpController.abort();
}

export function useAgentPageBridge(
  { createBridge = createFrontendSessionBridge, openStream = openTabEventSource }: {
    createBridge?: typeof createFrontendSessionBridge; openStream?: typeof openTabEventSource;
  } = {},
  { reportFailure = reportAdminBrowserFailure }: { reportFailure?: AdminBrowserFailureReporter } = {},
): UseAgentPageBridge {
  const [contentEl, setContentEl] = useState<HTMLElement | null>(null);
  const [agentBridge, setAgentBridge] = useState<FrontendSessionBridge | null>(null);
  const { enabled: webMcpEnabled } = useAdminBrowserAgentSettings({});
  const routeLocation = useRouteLocation();
  const editorSlot = useContext(AdminContentEditorContext);
  const { principalId, checking } = useAdminBootScope({});
  // Rebuilding the page inventory would tear down the driver and its SSE connection.
  const agentPages = useMemo(() => buildAdminAgentPages(), []);
  const pageDriver = useMemo(() => contentEl ? createDomPageDriver({ root: contentEl, pages: agentPages }) : null, [contentEl, agentPages]);
  const executors = useMemo(() => buildAdminCapabilityExecutors({ contentEl }), [contentEl]);

  useEffect(() => {
    if (!pageDriver) return undefined;
    return attachAdminPageBridge({
      pageDriver, editorSlot, principalId: checking ? null : principalId, executors, createBridge, openStream, setAgentBridge,
    });
  }, [pageDriver, executors, createBridge, openStream, editorSlot, principalId, checking]);

  useEffect(() => {
    if (!pageDriver || !webMcpEnabled || !agentBridge) return undefined;
    return registerAdminBrowserTools({ pageDriver, agentBridge, executors, reportFailure });
  }, [pageDriver, executors, webMcpEnabled, agentBridge, routeLocation, reportFailure]);

  return { contentEl, setContentEl, agentBridge };
}

interface UseScreenshotAnnouncement {
  /** Whether `admin.capture_screenshot` has captured this admin's screen since the last dismissal. */
  announced: boolean;
  /** Clears `announced` — wired to the `<Toast>`'s `onDismiss` in `App.tsx`. */
  dismiss: () => void;
}

/**
 * The on-screen half of `admin.capture_screenshot`'s consent decision — see
 * `agent-screenshot-bus.ts`'s own module doc for why a capture is announced rather than silent or
 * settings-gated.
 *
 * Extracted out of `App()`'s body for the same "grouped by cohesive concern" reasoning as this
 * file's other hooks (see the file header), even though this one is not itself one of `App.tsx`'s
 * five DI-seamed hooks: subscribing to an in-memory pub/sub module touches no DOM, browser API, or
 * IO (rule 3's own criterion), so there is nothing here a test would need to fake in place of.
 *
 * @example
 * const { announced, dismiss } = useScreenshotAnnouncement();
 */
export function useScreenshotAnnouncement(): UseScreenshotAnnouncement {
  const [announced, setAnnounced] = useState(false);
  useEffect(() => subscribeToScreenshotCaptured({ listener: () => setAnnounced(true) }), []);
  return { announced, dismiss: () => setAnnounced(false) };
}

/**
 * Which nav groups get a collapse toggle: every LABELLED section (CONTENT, PEOPLE, MARKETING,
 * OPERATIONS, STUDIO, ADMINISTRATION). Derived from the nav rather than hardcoded so a section
 * added to `panels.tsx` later is collapsible the day it appears — a hardcoded list would silently
 * leave exactly one heading behaving differently from its neighbours, which reads as a bug rather
 * than a choice.
 *
 * `filter(Boolean)` drops the ungrouped top row (Overview / AI Assistant), which has no label and
 * therefore no heading to click. It is sliced off separately in `App.tsx`'s render anyway; this
 * keeps the array honest on its own terms rather than relying on that.
 *
 * @param navGroups - The (already-translated) nav groups `App.tsx` renders `<Sidebar.Nav>` from.
 * @complexity Time/space: O(navGroups.length) per recompute.
 */
export function useCollapsibleNavGroupLabels({ navGroups }: { navGroups: readonly AdminNavGroup[] }, _options: Record<string, never> = {}): readonly string[] {
  return navGroups.map((group) => group.label).filter((label): label is string => Boolean(label));
}

/** Bind the shell copy to its active navigation locale. */
export function createAdminShellTranslators({ locale, translateDashboard }: {
  locale: string; translateDashboard: typeof import("./features/dashboard/dashboard-i18n").t;
}, _options = {}) {
  /** Same `navLocale`, reused for the assistant dock's mobile-sheet chrome and `ChatFab`'s
   *  "assistant" label below — both live here rather than inside `AssistantDock.tsx`/`ChatFab.tsx`
   *  themselves (see the `<aside>`'s own comment for why), so this is that chrome's translation. */
  const dockT = ({ key }: { key: string }, _options: Record<string, never> = {}): string => translateAssistantDockLabel({ locale, key });

  /** The Publish dialog's own copy lives in `dashboard-i18n.ts`'s `DASHBOARD_DICT` — it is the
   *  Dashboard's dialog, wherever it mounts — never `tApp`/`dockT`, which would silently regress
   *  every locale but English for this one dialog (both resolve against `app-i18n.ts`'s different
   *  dictionary, which has no entries for this copy). */
  const dashboardT = ({ key }: { key: string }, _options: Record<string, never> = {}): string => translateDashboard({ locale, key });

  return { dockT, dashboardT };
}
