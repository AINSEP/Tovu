import { useAdminThemeBoundary } from "./admin-themes/use-admin-theme.hooks";
import { useApplyConversationDeepLink } from "@jini-ai/admin/shell/hooks/use-conversation-deep-link";
import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { siteUpdateNoticeSlot } from "./integrations/jini-admin/site-update-notice";
import { useTovuSiteUpdateStatus } from "./integrations/jini-admin/site-update-notice.hooks";
import { useCmsSidebarLabelTooltips } from "@jini-ai/admin/shell/hooks/use-cms-sidebar-label-tooltips.hooks";
import { SitesSidebarNav } from "@jini-ai/admin/shell/components/SitesSidebarNav";
import { useSitesSidebarNav } from "@jini-ai/admin/shell/hooks/use-sites-sidebar-nav.hooks";
import { defaultSitesPort, useHostSitesSnapshot } from "./features/sites/hooks/sites-dependencies.hooks";
import { useAdminDocumentLocale } from "@jini-ai/admin/shell/hooks/use-admin-document-locale.hooks";
import { useAdminAppearance } from "./hooks/use-admin-appearance.hooks";
import { useAdminThemeDocument } from "./admin-themes/use-admin-theme.hooks";
import { AdminModulesProvider } from "./integrations/jini-admin/AdminModulesProvider";
import { useAdminModules, useModuleProviderContent } from "./integrations/jini-admin/modules.hooks";
import { ChartRegistryProvider } from "./integrations/chart-providers/ChartRegistryProvider";
import { AdminBootScopeContext } from "@jini-ai/admin/shell/lib/admin-boot-scope";
import type { AdminUser } from "@jini-ai/core/contracts/site/user-management-react";
import { useMemo, type ReactNode } from "react";
import { ChatDockAside, ShellMain, ShellOverlays, ShellSkipLink, type DockT } from "./App.chrome";
import type { FrontendSessionBridge } from "@jini-ai/chat/react";
import { matchRoute, resolveAgentPageId, type AdminRoute } from "@jini-ai/admin/core";
import { isPanelAccessible, withoutInaccessiblePanels } from "@jini-ai/core/admin-runtime";
import { ConfirmDialog, ConfirmDialogDefaultsProvider, Sidebar, useBrowserTelemetryFeed, useSidebar } from "@jini-ai/admin/react";
import { Toast } from "@jini-ai/ui";
import { KitProvider } from "@jini-ai/ui-kit/react";
import { tovuAgentAttrs, tovuKit } from "./integrations/jini-admin/kit";
import { ADMIN_BASE, useRouteLocation } from "@jini-ai/admin/shell/lib/router";
import { useDesktopViewRelease } from "@jini-ai/admin/shell/hooks/use-desktop-view-release.hooks";
import { resolveAddonsRoute } from "@jini-ai/admin/shell/lib/addons-routes";
import { resolveImportExportRoute } from "@jini-ai/admin/shell/lib/import-export-routes";
import { ADDONS_ROUTE_POLICY, IMPORT_EXPORT_ROUTE_POLICY } from "./lib/addons-routes";
import { SIDEBAR_TOOLTIP_ITEMS, sidebarOwnsTitle } from "./lib/shell-collaborators";
import { IntegrationsRedirect } from "@jini-ai/admin/screens/integrations/IntegrationsRedirect";
import { useAddonsRedirect } from "./lib/use-addons-redirect.hooks";
import { getNav } from "./nav";
import { Login } from "./features/auth";
import { Placeholder } from "./components/Placeholder";
import { ADMIN_PANELS } from "./panels";
import { translateAdminNavGroups } from "@jini-ai/admin/shell/lib/admin-nav-i18n";
import { translateAdminNavLabel } from "./lib/admin-nav-i18n";
import { t as tApp } from "./app-i18n";
import { ScrollJumpButtons } from "@jini-ai/ui/admin-widgets";
import type { UseAdminLocaleHook } from "@jini-ai/admin/react/kit";
import { resolveAdminLayoutClassName } from "@jini-ai/admin/shell/hooks/use-interface-preferences.hooks";
import { useInterfacePreferences } from "./hooks/use-interface-preferences.hooks";
import { useDrawerActiveItemCentring } from "@jini-ai/admin/shell/hooks/use-drawer-active-item-centring.hooks";
import { useAgentScreenRoute } from "@jini-ai/admin/shell/hooks/use-agent-screen-context.hooks";
import { adminTelemetry } from "./lib/browser-telemetry";
import { useSidebarEmptyClickToggle } from "@jini-ai/admin/shell/hooks/use-sidebar-empty-click-toggle.hooks";
import { AssistantDock } from "./components/AssistantDock/AssistantDock";
import { DockHeaderTip } from "@jini-ai/admin/shell/components/AssistantDock/DockHeaderTip";
import { ChatFab } from "@jini-ai/admin/shell/components/ChatFab/ChatFab";
import { FAB_POSITION_STORAGE_KEY } from "./lib/chat-fab-storage-key";
import { useListTableCellLabels } from "@jini-ai/admin/shell/hooks/use-list-table-cell-labels.hooks";
import { useDockAutoRail } from "@jini-ai/admin/shell/hooks/use-dock-auto-rail.hooks";
import { PublishContentDialog } from "./features/publish-content/PublishContentDialog";
import { closePublishRequest, usePublishRequest } from "./features/publish-content/hooks/publish-request.store";
import { t as translateDashboard } from "./features/dashboard/dashboard-i18n";
import {
  resolveChatFabClearance,
  createAdminShellTranslators,
  useAdminAssistantAvailability,
  useAdminSession,
  useAgentPageBridge,
  useChatDockLayout,
  useCollapsibleNavGroupLabels,
  useDefaultSectionRedirect,
  useInternalLinkInterceptor,
  useLogoutConfirm,
  usePublishCriteriaDeepLink,
  useScreenshotAnnouncement,
  useSidebarDrawer,
  type UseLogoutConfirm,
} from "./App.hooks";
import {
  resolveSiteSectionRouteGate,
  useSiteSectionAvailability,
  useSidebarSiteSection,
  withoutSiteSection,
  type SiteSectionAvailability,
} from "./site-section-availability.hooks";

/**
 * A resolved route, plus Tovu's legacy sections and URL migration metadata — see `parseRoute`.
 */
interface Route extends AdminRoute {
  /** Replacement URL for a retired Tovu route, executed before mounting its screen. */
  redirectPath?: string;
  /**
   * Set only by the legacy `/section/:id` branch when `id` does not match a registered panel.
   * Distinguishes "a stored URL naming a section that no longer exists" (render `Placeholder`,
   * `unknownSectionId` set) from "an unrecognized bare segment" (`matchRoute` already returns
   * `panelId: null` for that, and it means fall through to the dashboard) — the same distinction
   * `App.tsx` used to make via a separate `"section"` variant in its own `Route` union.
   */
  unknownSectionId?: string;
}

/** Panel id -> panel, for O(1) render dispatch. Built once; `ADMIN_PANELS` is a module constant. */
const PANELS_BY_ID = new Map(ADMIN_PANELS.map((panel) => [panel.id, panel] as const));

/**
 * The `localStorage` key Tovu has always persisted the desktop sidebar rail collapse under.
 * `@jini-ai/admin/react`'s `Sidebar` defaults `railStorageKey` to its own package key
 * (`jini-admin-sidebar-rail-collapsed`) — letting that default stand here would strand every
 * operator's saved rail preference behind a key nothing ever wrote to, springing every collapsed
 * rail back open on the next deploy. Passed straight through to `Sidebar` below.
 */
const SIDEBAR_RAIL_STORAGE_KEY = "tovu-admin-sidebar-rail-collapsed";

/** `AdminModulesProvider`'s input while the session's permissions are not known yet. */
const NO_PERMISSIONS: readonly string[] = [];

/**
 * Parses a *route path* (base already stripped by `router.ts`) into a `Route`.
 *
 * Delegates to `@jini-ai/admin/core`'s `matchRoute` against `panels.tsx`'s `ADMIN_PANELS`.
 * Tovu's `/assistant` alias and Add-ons URLs are canonicalized first; Jini still matches their
 * stable panel IDs. Another Tovu-specific shape the generic matcher was never given a branch for is:
 * legacy `/section/:id` URLs, which — unlike a modern bare `/settings` segment — accept an
 * *arbitrary* id. `matchRoute` matches over an array (`panels.find(p => p.id === segment)`), so
 * the historic `Object.hasOwn` hazard this file used to guard against (`/admin/constructor` etc.
 * resolving to `Object.prototype` members via `in`) cannot recur here by construction — there is
 * no plain-object key lookup left to walk a prototype chain.
 *
 * `section/` is still accepted as a leading segment. Not for new URLs — nothing generates it any
 * more — but `router.ts`'s legacy-hash redirect strips it, and this is the second line of defence
 * for a stored URL that reaches the parser without going through that redirect.
 *
 * @returns The canonical panel/query plus a replacement URL for a retired Tovu path; no I/O.
 * @complexity O(n + p·r·s) time and O(n + s) space: n URL characters, p registered panels,
 * r patterns per panel, s path segments. Legacy/alias rewrites add only a bounded parsing pass.
 */
export function parseRoute({ routePath }: { routePath: string }, _options: Record<string, never> = {}): Route {
  // Everything before the first `?` (the query is `matchRoute`'s to read). A replace rather than
  // `split("?")[0]`, whose `?? ""` fallback for an index that always exists could never fire.
  const rawPath = routePath.split("?", 1)[0];
  const parts = rawPath.split("/").filter(Boolean);

  // Stored assistant links must reach the registered page without mounting Dashboard first.
  // Keep the original query bytes; serializing URLSearchParams would change encodings/order.
  if (rawPath === "/assistant" || rawPath === "/assistant/") {
    const redirectPath = `/ai-assistant${routePath.slice(rawPath.length)}`;
    return { ...parseRoute({ routePath: redirectPath }), redirectPath };
  }

  if (parts[0] === "section" && parts[1]) {
    const id = parts[1];
    if (!PANELS_BY_ID.has(id)) {
      return { panelId: null, view: null, params: {}, query: new URLSearchParams(), unknownSectionId: id };
    }
    // A known id resolves exactly like the modern bare-segment path. Anything past the id is
    // ignored, matching the single inline branch this replaces (`/section/settings/foo` never
    // looked past `settings` either). The query is kept: `/section/sites?tab=import` must still
    // reach the moved-tab resolver below, not the Sites gate.
    return parseRoute({ routePath: `/${id}${routePath.slice(rawPath.length)}` });
  }

  // Sites' old Export/Import tabs first: their new home is not under Add-ons, and the redirect has to
  // win before `renderRoute`'s Sites gate would send the route to the dashboard.
  const moved = resolveImportExportRoute({ routePath, policy: IMPORT_EXPORT_ROUTE_POLICY }) ?? resolveAddonsRoute({ routePath, policy: ADDONS_ROUTE_POLICY });
  return { ...matchRoute({ routePath: moved.matchPath, panels: ADMIN_PANELS }), redirectPath: moved.redirectPath };
}

/**
 * Which panel id is "current" for this route — feeds the sidebar highlight directly, and (via
 * {@link agentPageId}'s fallback) the page id an agent is told when no per-route override applies.
 * Deliberately not always {@link agentPageId}'s answer; see that function's own comment for the
 * routes (`widget-regions`, `jini-media`) where the two diverge.
 */
function currentPanelId(route: Route): string {
  return route.unknownSectionId ?? route.panelId ?? "dashboard";
}

/**
 * The page id this route reports to an agent through `data-agent-page`.
 *
 * Deliberately a separate question from {@link currentPanelId}, which is what it used to share
 * before the split. The two answer different questions and only *usually* agree: the sidebar wants
 * the nav row to light up, and an agent wants the id it can pass back to `page.navigate`. Widget
 * regions is where they genuinely diverge — `agent-pages.ts` publishes `widget-regions`, and the
 * sidebar has no such row, so it highlights `widgets`. Sharing one function meant
 * `page.navigate("widget-regions")` landed on the right screen and then reported `after:
 * "widgets"`, i.e. told the agent it had arrived somewhere it had not asked for. An agent's only
 * correction for that is to navigate again. `panels.tsx`'s `widgets` entry carries this exact case
 * forward as a per-route `agentPageId`, which `resolveAgentPageId` reads.
 *
 * Jini Media similarly reports `jini-media` at `/media/new` while the sidebar highlights `media`,
 * so an agent can return to the comparison page without landing on the legacy renderer.
 * Everything else still falls through to the panel id on purpose: a detail route reports its list
 * page (`/posts/abc` → `posts`), which is the nearest id an agent can actually act on.
 *
 * Values here must stay keys of `ADMIN_AGENT_PAGE_PATHS` wherever a published page exists for the
 * route, or the id an agent reads back is one `page.navigate` will refuse.
 */
export function agentPageId(route: Route): string {
  if (route.unknownSectionId !== undefined) return route.unknownSectionId;
  return resolveAgentPageId({ panels: ADMIN_PANELS, panelId: route.panelId ?? "dashboard", view: route.view }) ?? "dashboard";
}

/** What {@link renderRoute} needs to decide whether the operator may see the routed panel. */
interface RouteAccess {
  /** The session's `effectivePermissions`; `undefined` while not known (see `@jini-ai/admin/core`'s `isPanelAccessible`). */
  readonly permissions: readonly string[] | undefined;
  readonly locale: string;
}

/**
 * What replaces the panel when this deployment or operator may not show it, or `undefined` when the
 * route proceeds to its panel (`null` is a real answer: hold the screen while availability loads).
 */
function gatedRouteElement({ route, siteSection, access }: { route: Route; siteSection: SiteSectionAvailability; access: RouteAccess }, _options: Record<string, never> = {}): ReactNode | undefined {
  // The Sites section does not exist on every deployment — see `resolveSiteSectionRouteGate`. The
  // gate sits HERE rather than inside `panels.tsx`'s own `sites` render thunk so the panel manifest
  // stays a pure declaration of what this admin can show, and so "which sections this deployment
  // has" is answered in the one place that already owns routing.
  const gate = resolveSiteSectionRouteGate({ panelId: route.panelId, availability: siteSection });
  if (gate === "redirect") return <UnavailableSectionRedirect />;
  if (gate === "hold") return null;
  // A panel the operator holds none of the permissions for: say so, rather than mount a screen
  // whose first read the server answers 403. Same "routing owns visibility" placement as the
  // Sites gate above; the decision itself is `@jini-ai/admin/core`'s `isPanelAccessible`
  // (the dashboard fallback, `panelId: null`, declares nothing and is always allowed).
  if (!isPanelAccessible({ panel: PANELS_BY_ID.get(route.panelId ?? "dashboard") ?? {}, permissions: access.permissions })) {
    return <NoAccess locale={access.locale} />;
  }
  return undefined;
}

/**
 * The screen for this route: `Placeholder` for a legacy `/section/:id` naming an id that no longer
 * exists (see `Route.unknownSectionId`), otherwise the matched panel's own render — each panel does
 * its own small `view` switch (see `panels.tsx`), which is what lets a panel own its URL space
 * without a shared dispatch to edit.
 */
function renderRoute({ route, siteSection, access, useAdminLocaleHook }: { route: Route; siteSection: SiteSectionAvailability; access: RouteAccess; useAdminLocaleHook: UseAdminLocaleHook }, _options: Record<string, never> = {}): ReactNode {
  // Replace the old URL before mounting its screen; the canonical route retains the same gate.
  if (route.redirectPath) return <IntegrationsRedirect routePath={route.redirectPath} useIntegrationsRedirectHook={useAddonsRedirect} />;
  if (route.unknownSectionId !== undefined) {
    return <Placeholder sectionId={route.unknownSectionId} useAdminLocaleHook={useAdminLocaleHook} />;
  }
  const gated = gatedRouteElement({ route, siteSection, access });
  if (gated !== undefined) return gated;
  // Non-null by construction, so there is no `panel ? … : null` fallback: `parseRoute` (via
  // `matchRoute` over this same `ADMIN_PANELS`) only ever yields a registered panel id, the root's
  // `"dashboard"`, or `null` (mapped to `"dashboard"` here) — and `panels.tsx` registers
  // `dashboard`. The legacy `/section/:id` branch returns early above for an unregistered id.
  const panel = PANELS_BY_ID.get(route.panelId ?? "dashboard");
  if (!panel) throw new Error(`admin panel is missing for ${route.panelId ?? "dashboard"}`);
  return panel.render({ view: route.view, params: route.params, query: route.query, Placeholder, useAdminLocaleHook });
}

/**
 * The screen for a section the operator has no permission to use (direct URL or a stale link — the
 * nav no longer lists it). Presentational only; `renderRoute` decides when it shows.
 */
function NoAccess(props: { locale: string }) {
  return (
    <div className="page">
      <div className="page-header">
        <div className="page-header-text">
          <h1 className="page-title">{tApp({ locale: props.locale, key: "You don't have access to this" })}</h1>
          <p className="page-description">{tApp({ locale: props.locale, key: "Ask the site owner if you need this section." })}</p>
        </div>
      </div>
    </div>
  );
}

/**
 * The screen for a route whose section this deployment does not have: no markup at all, just the
 * redirect to the default section. Same shape as `features/workspace/WorkspaceRedirect.tsx` — the
 * effect lives in `App.hooks.ts`'s `useDefaultSectionRedirect`, so this component carries no logic
 * of its own.
 */
function UnavailableSectionRedirect({
  useDefaultSectionRedirectHook = useDefaultSectionRedirect }: {
  useDefaultSectionRedirectHook?: typeof useDefaultSectionRedirect; } = {}) {
  useDefaultSectionRedirectHook();
  return null;
}

/**
 * Tovu's own log-out control, rendered inside `<Sidebar.Footer>`.
 *
 * `@jini-ai/admin/react`'s `Sidebar` no longer renders a log-out button itself — the compound
 * component's whole premise is that "who logs out and how" is a host decision, not a package one
 * (see the package's own file header). This is that decision: same markup, class names
 * (`.cms-logout`, styled by `styles.css`, unchanged by this port), and icon the package used to
 * render internally. `useSidebar().railTooltipProps` is what wires this button into the same
 * rail-mode tooltip behavior every nav item gets — it must be called from inside a `<Sidebar>`,
 * which is why this is a separate component rather than inline JSX in `App`.
 */
function SidebarLogoutButton({
  useSidebarHook = useSidebar, ...props }: { onLogout: () => void; locale: string;
  useSidebarHook?: typeof useSidebar; }) {
  const { railTooltipProps } = useSidebarHook();
  const logOutLabel = translateAdminNavLabel({ locale: props.locale, key: "Log out" });
  return (
    <button className="cms-logout" onClick={props.onLogout} {...railTooltipProps(logOutLabel)}>
      <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth={1.5}>
        <path d="M7 15H4a1.5 1.5 0 01-1.5-1.5v-9A1.5 1.5 0 014 3h3M11.5 12L15 9l-3.5-3M15 9H7" />
      </svg>
      <span>{logOutLabel}</span>
    </button>
  );
}

function SidebarLabelTooltips({
  useCmsSidebarLabelTooltipsHook = useCmsSidebarLabelTooltips }: {
  useCmsSidebarLabelTooltipsHook?: typeof useCmsSidebarLabelTooltips; } = {}) {
  useCmsSidebarLabelTooltipsHook(SIDEBAR_TOOLTIP_ITEMS, { ownsTitle: sidebarOwnsTitle });
  return null;
}

/**
 * Click on blank sidebar space toggles the desktop rail — see `useSidebarEmptyClickToggle`. A
 * separate component for the same reason as `SidebarLogoutButton`: `useSidebar()` only works
 * inside `<Sidebar>`.
 */
function SidebarEmptyClickToggle({
  useSidebarHook = useSidebar,
  useSidebarEmptyClickToggleHook = useSidebarEmptyClickToggle }: {
  useSidebarHook?: typeof useSidebar;
  useSidebarEmptyClickToggleHook?: typeof useSidebarEmptyClickToggle; } = {}) {
  const { toggleRail } = useSidebarHook();
  useSidebarEmptyClickToggleHook({ toggleRail });
  return null;
}

/**
 * The "are you sure you want to log out?" confirmation (owner-requested, 2026-08-31 — someone can
 * click "Log out" by accident, and the sidebar button used to sign them out immediately with no way
 * back). `onLogout` above now opens this instead of logging out directly — see `useLogoutConfirm`'s
 * own doc comment in `App.hooks.ts`.
 *
 * Reuses `@jini-ai/admin/react`'s `ConfirmDialog`, the same component every other destructive
 * action in this app already confirms through (`Roles.tsx`'s `RoleDeleteDialog`, `Media.tsx`'s
 * permanent-delete dialog, `ThemeExplore.tsx`'s theme-delete dialog, …) rather than a bespoke modal
 * or `window.confirm` — a native dialog would block the whole tab and look like a browser artifact,
 * not part of the product (see `ConfirmDialog.tsx`'s own file header). It gets real focus trapping
 * and Escape-to-cancel for free from the native `<dialog>` element it's built on, and focus lands on
 * Cancel — never Confirm — on open, so a fast Enter after a slow read-through can't accidentally
 * log someone out (`ConfirmDialog.hooks.tsx`'s own comment gives the identical reasoning).
 *
 * `confirmLabel` reuses `admin-nav-i18n.ts`'s existing "Log out" translation (the sidebar button's
 * own label) rather than a second copy of the same English string in the new `app-i18n.ts` — see
 * that file's own header for why the title/body live there instead. `cancelLabel` is left unset,
 * matching every other `ConfirmDialog` caller in this app (none override it — see this component's
 * own commit for the survey): its translated "Cancel" comes from the `ConfirmDialogDefaultsProvider`
 * `App` mounts around its whole tree (see that provider's own call site below), not a per-dialog
 * prop — `ConfirmDialog`'s own built-in English "Cancel" is only ever a fallback for a host that
 * mounts no provider at all.
 */
function LogoutConfirmDialog(props: { logoutConfirm: UseLogoutConfirm; locale: string }) {
  const { logoutConfirm, locale } = props;
  return (
    <ConfirmDialog
      open={logoutConfirm.open}
      title={tApp({ locale: locale, key: "Log out?" })}
      body={<p>{tApp({ locale: locale, key: "Are you sure you want to log out?" })}</p>}
      confirmLabel={translateAdminNavLabel({ locale: locale, key: "Log out" })}
      pending={logoutConfirm.pending}
      onConfirm={logoutConfirm.confirm}
      onCancel={logoutConfirm.cancel}
    />
  );
}

/**
 * The assistant dock/sheet chrome and its `ChatFab` trigger — split out of `App` for the same
 * "independent branches scored in their own scope" reasoning `SidebarLogoutButton`/
 * `LogoutConfirmDialog` above already are, and `Media.tsx`'s `MediaToolbar`/`MediaPurgeDialog`
 * document in full: the `enabled` gate, the sheet-expand toggle's icon/label ternaries, and the
 * FAB clearance math were four of `App`'s own independent branches (`enabled` alone was the
 * `adminAssistantEnabled ? (...) : null` ternary this file's own comments used to sit around).
 * Returns `null` internally rather than `App` deciding whether to render this at all, so `App`
 * itself carries no conditional for it — always rendered, `enabled` decides.
 *
 * The FAB clearance math (`resolveChatFabClearance`, `App.hooks.ts`) is pure derived state, not
 * JSX — kept out of this component's own body for the same reason it was never inline JSX-prop
 * ternaries here.
 */
function AssistantChrome({
  useAdminThemeBoundaryHook = useAdminThemeBoundary, ...props }: {
  /** `TOVU_ADMIN_ASSISTANT=off` (`useAdminAssistantAvailability`'s own doc): the chat surface
   *  itself, not rendered at all in that state — every endpoint it calls 404s off, so mounting it
   *  anyway would show a permanently broken dock instead of nothing. Distinct from the
   *  `ai-assistant` operator control panel (`panels.tsx`), which stays reachable regardless. */
  enabled: boolean;
  /** `useChatDockLayout`'s result, handed over whole — including SPEC-053's `handleDockDropCapture`
   *  (the `<aside>`'s capture-phase drop handler) and `publishDropCapture` (handed to `AssistantDock`
   *  as its `onFolderDropCaptureReady`). */
  dock: ReturnType<typeof useChatDockLayout>;
  agentBridge: FrontendSessionBridge | null;
  /** The signed-in admin's id — scopes the assistant's remembered last conversation. */
  principalId: string;
  /** Bound translator — see `App`'s own `dockT` for where this comes from. */
  dockT: DockT;
  locale: string;
  /** Settings → User Interface, via `useInterfacePreferences` (`resolveChatFabClearance` reads it). */
  hideFabWhileOpen: boolean;
  /** The parsed route query for the AI Assistant panel, null elsewhere: a `conversation` param on another route is ignored. */
  query: URLSearchParams | null;
  useConversationDeepLink: typeof useApplyConversationDeepLink;
  useAdminThemeBoundaryHook?: typeof useAdminThemeBoundary;
}): ReactNode {
  const themeBoundary = useAdminThemeBoundaryHook({}, {});
  if (!props.enabled) return null;

  const { dock, agentBridge, principalId, dockT, locale } = props;
  const { chatOpen, setChatOpen, isSheetMode, sheetHeightPx, dockWidthPx, chatFabRef } = dock;
  const { avoidBottomPx, avoidRightPx } = resolveChatFabClearance({
    isSheetMode,
    chatOpen,
    sheetHeightPx,
    dockWidthPx,
    fabHidesWhileOpen: props.hideFabWhileOpen,
  });

  return (
    <>
      <ChatDockAside dock={dock} themeBoundary={themeBoundary} agentBridge={agentBridge} principalId={principalId} dockT={dockT} locale={locale}
        query={props.query} useConversationDeepLink={props.useConversationDeepLink} />
      <ChatFab
        ref={chatFabRef}
        open={chatOpen}
        onToggle={() => setChatOpen((current) => !current)}
        label={dockT({ key: "assistant" })}
        locale={locale}
        avoidBottomPx={avoidBottomPx}
        avoidRightPx={avoidRightPx}
        positionStorageKey={FAB_POSITION_STORAGE_KEY}
      />
    </>
  );
}

export interface AppProps {
  /**
   * The host's one admin locale hook (`useHostAdminLocale`), required: `main.tsx` passes the same
   * function it puts in `adminKit.hooks.useAdminLocale`. It reaches the shell locale, the early Login
   * mount, the route registry (loading copy, Placeholder, module mounts) and the module scope.
   */
  useAdminLocaleHook: UseAdminLocaleHook;
  /**
   * Injectable seam for the boot-time auth check — defaults to the real {@link useAdminSession}.
   * Every existing test of `App` pays for mocking `fetch`/`EventSource` and awaiting the boot
   * screen's exit before it can assert anything about routing or the shell, because there was no
   * way to skip the real `api.me()` round trip. A fake here lets a future test render `App`
   * already authenticated instead.
   */
  useSession?: typeof useAdminSession;
  /** Injectable seam for the mobile drawer's open state — defaults to the real
   *  {@link useSidebarDrawer}. Touches `document` (its Escape-key listener) and `localStorage`
   *  indirectly through the effects it owns, so INFO.md's Components rule 3 applies. */
  useDrawer?: typeof useSidebarDrawer;
  /** Injectable seam for the app-wide SPA-link interceptor — defaults to the real
   *  {@link useInternalLinkInterceptor}. Attaches a real `document` click listener, so rule 3
   *  applies even though this hook has no return value to fake. */
  useLinkInterceptor?: typeof useInternalLinkInterceptor;
  /** Injectable seam for the assistant dock/sheet chrome — defaults to the real
   *  {@link useChatDockLayout}. Touches `window.matchMedia`, two `ResizeObserver`s, `document`
   *  keydown/focus, and `lib/assistant-dock-bus.ts`'s pub/sub, so rule 3 applies. */
  useChatDock?: typeof useChatDockLayout;
  /** Injectable seam for the agent page-control bridge — defaults to the real
   *  {@link useAgentPageBridge}. Constructs an `EventSource`-backed session bridge and a DOM page
   *  driver scoped to the live `<main>` node, so rule 3 applies. */
  useAgentBridge?: typeof useAgentPageBridge;
}

/**
 * Resolves each of `App`'s five injectable-seam props to its real implementation when a caller
 * passes none. The same `??`-avoidance idiom `MenuEditor.tsx`'s `orEmpty`,
 * `CollectionEntryEditor.tsx`'s `resolveCollectionEntryEditorHook`, and
 * `AssistantDock.tsx`'s own resolver group use (2026-08-14, applied here per the DI migration
 * sweep's own follow-up audit — this file's debt-list entry already attributed +6 cyclomatic to
 * exactly this shape): ESLint's cyclomatic-complexity rule counts a default parameter value inside
 * a function's OWN body as one of that function's own branches — a call out to a separately-scoped
 * resolver does not.
 */

function resolveDrawerHook({ override }: { override: typeof useSidebarDrawer | undefined }, _options: Record<string, never> = {}): typeof useSidebarDrawer {
  return override ?? useSidebarDrawer;
}
function resolveLinkInterceptorHook({ override }: { override: typeof useInternalLinkInterceptor | undefined }, _options: Record<string, never> = {}
): typeof useInternalLinkInterceptor {
  return override ?? useInternalLinkInterceptor;
}
function resolveChatDockHook({ override }: { override: typeof useChatDockLayout | undefined }, _options: Record<string, never> = {}): typeof useChatDockLayout {
  return override ?? useChatDockLayout;
}
function resolveAgentBridgeHook({ override }: { override: typeof useAgentPageBridge | undefined }, _options: Record<string, never> = {}): typeof useAgentPageBridge {
  return override ?? useAgentPageBridge;
}

/** Keep the session owner mounted while every reader observes the same boot/identity boundary. */
export function App({
  useSession = useAdminSession, ...props }: AppProps) {
  // No `AppProps = {}` default on the parameter itself (2026-08-14 — the sixth branch this file's
  // debt-list note flagged as untried): every real call site is JSX (`<App />`), and JSX's own
  // `createElement`/`jsx` runtime always constructs an actual props object — `{}` when no
  // attributes are given, never `undefined` — so `App` is never invoked with zero arguments the way
  // a plain function call could be. `AppProps`' five fields are all optional, so `{}` satisfies the
  // type and this compiles the same as before for every existing call site.

  const session = useSession();
  return <AdminBootScopeContext.Provider value={{ principalId: session.user?.id ?? null, checking: session.checking }}>
    {/* The drawer centring, dock auto-rail and table-label hooks are required shell inputs bound
        here, at the host call site, so AdminShell never silently imports a default implementation. */}
    <AdminShell
      {...props}
      session={session}
      useDrawerCentring={useDrawerActiveItemCentring}
      useDockRail={useDockAutoRail}
      useTableLabels={useListTableCellLabels}
    />
  </AdminBootScopeContext.Provider>;
}

/** Availability flags the shell reads before the `checking`/`!user` early returns: called unconditionally for the rules of hooks. */
function useShellAvailability({ user, logout }: { user: AdminUser | null; logout: () => Promise<void> }, _options = {}) {
  // Confirmation-modal state around `logout` above — see `useLogoutConfirm`'s own doc comment
  // (`App.hooks.ts`) for why this is its own hook rather than a `useSession()` field. Called
  // unconditionally here, ahead of the `checking`/`!user` early returns below (rules of hooks),
  // same reasoning `useAdminAssistantAvailability` just below already documents for itself.
  const logoutConfirm = useLogoutConfirm({ logout });
  // `TOVU_ADMIN_ASSISTANT=off` — see `useAdminAssistantAvailability`'s own doc for why this is a
  // separate hook rather than a `useSession()` field, and why it is called unconditionally here
  // (before the `checking`/`!user` early returns below) even though it only fetches once `user` is
  // set: React's rules of hooks forbid calling it conditionally.
  const adminAssistantEnabled = useAdminAssistantAvailability({ user });
  // `TOVU_ENABLE_SITE_SWITCHER` — whether this deployment has a Sites section at all. Called
  // unconditionally here for the same rules-of-hooks reason as the line above, and read TWICE
  // below (the nav filter and the route gate) from this one value, so the sidebar and the router
  // can never disagree about whether the section exists. See `useSiteSectionAvailability`. The one
  // exception is the pending window: the sidebar keeps the last confirmed answer so the Sites row
  // does not arrive late and shift the rows under it, while the route gate still holds.
  const siteSection = useSiteSectionAvailability({ user });
  const sidebarSiteSection = useSidebarSiteSection(siteSection);
  return { logoutConfirm, adminAssistantEnabled, siteSection, sidebarSiteSection };
}

function useShellRoute({ user, checking }: { user: AdminUser | null; checking: boolean }, _options = {}) {
  const routePath = useRouteLocation();
  useDesktopViewRelease({ routePath, signedIn: Boolean(user) && !checking });
  const route = useMemo(() => parseRoute({ routePath }), [routePath]);
  // Tells the assistant which screen each message is sent from; an editor adds its open entry.
  useAgentScreenRoute({ path: routePath, section: agentPageId(route), view: route.view });
  // The admin's own page views (route template only) and errors, relayed by the server.
  useBrowserTelemetryFeed({ signedIn: Boolean(user), routePath, params: route.params, base: ADMIN_BASE, telemetry: adminTelemetry });
  return { routePath, route };
}

/** Drawer, link interceptor, and the assistant dock layout with the rail it folds the nav into. */
function useShellDockChrome(
  { routePath, useDrawer, useLinkInterceptor, useChatDock, useDrawerCentring, useDockRail }: {
    routePath: string; useDrawer: typeof useSidebarDrawer; useLinkInterceptor: typeof useInternalLinkInterceptor; useChatDock: typeof useChatDockLayout;
    useDrawerCentring: typeof useDrawerActiveItemCentring; useDockRail: typeof useDockAutoRail;
  },
  _options = {},
) {
  const { sidebarOpen, setSidebarOpen } = useDrawer({ routePath });
  // The phone drawer opens with the current page's item in its vertical middle (owner, 2026-10-07).
  useDrawerCentring({ open: sidebarOpen });
  useLinkInterceptor();

  // --- Assistant dock/sheet chrome (MSG-06/MSG-09) — see `useChatDockLayout`'s own doc for why
  // this is one hook rather than several: every value here reads or reacts to at least one other.
  const dock = useChatDock();
  // Nav expanded + dock open in a 901–1171px window left a phone-width page: fold the nav to its
  // rail while the dock is open there (see the hook's doc for the rule and the mechanism).
  const dockRail = useDockRail({ dockOpen: dock.chatOpen });
  return { sidebarOpen, setSidebarOpen, dock, dockRail };
}

function useShellContent(
  { useAgentBridge, useTableLabels }: { useAgentBridge: typeof useAgentPageBridge; useTableLabels: typeof useListTableCellLabels },
  _options = {},
) {
  const { setContentEl, contentEl, agentBridge } = useAgentBridge();
  // Phone card layout for every `.list-table` needs each cell's column name (mobile catalog P-4).
  useTableLabels({ root: contentEl ?? null, tableSelector: "table.list-table" });
  // The `admin.capture_screenshot` consent announcement — see `useScreenshotAnnouncement`'s own doc
  // (`App.hooks.ts`) and `agent-screenshot-bus.ts`'s module doc for the privacy decision behind it.
  const screenshot = useScreenshotAnnouncement();
  // publish-criteria-tool-webmcp-plan-2026-09-24.md §4 S2 — the Publish dialog moved here, to the top
  // of the tree, because none of its three callers (the Dashboard button, the chat capability, the
  // WebMCP projection) is the component that renders it. `publish-request.store.ts`'s own header
  // explains the whole division of labour; this is just the one place that reads it.
  const openPublishRequest = usePublishRequest();
  // The admin's own `?publish=` deep link — see `usePublishCriteriaDeepLink`'s own doc for why this
  // is unconditional (before the `checking`/`!user` early returns below) and gated on nothing.
  usePublishCriteriaDeepLink();
  return { setContentEl, contentEl, agentBridge, screenshot, openPublishRequest };
}

function useShellLocale({ useAdminLocaleHook }: { useAdminLocaleHook: UseAdminLocaleHook }, _optional: Record<string, never> = {}) {
  /**
   * Sidebar nav translation — outside `SettingsUi.tsx`'s `I18nProvider` entirely, since this nav
   * renders on every admin page, not just inside the settings dialog. The injected host locale hook
   * (shared with every translated content screen — see `useAdminLocale` in `@jini-ai/admin`)
   * re-fetches on every `core.language` refresh notification, not just at mount, so
   * switching the Language setting updates the sidebar immediately instead of requiring a reload.
   */
  const navLocale = useAdminLocaleHook({}, {});
  useAdminDocumentLocale({ locale: navLocale }, {});
  useAdminAppearance({}, {});
  // The operator's admin theme + scheme on <html> (Studio → Admin Themes).
  useAdminThemeDocument({}, {});
  /** Settings → User Interface: whether the FAB hides while the dock is open, and whether phone tab
   *  strips wrap (see the hook's doc). */
  const interfacePreferences = useInterfacePreferences();
  return { navLocale, interfacePreferences };
}

function buildShellNav(
  { sidebarSiteSection, effectivePermissions, navLocale }: { sidebarSiteSection: SiteSectionAvailability; effectivePermissions: readonly string[] | undefined; navLocale: string },
  _options = {},
) {
  /**
   * Read once per render rather than at each of the two `<Sidebar.Nav>` call sites below, so both
   * slices are guaranteed to come from the same array instance. `getNav()` is memoized internally
   * (see `nav.ts`), so this is about intent rather than cost: it makes "one nav model, split for
   * layout" explicit instead of leaving two independent lookups to be kept in agreement by hand.
   *
   * `withoutSiteSection` is applied HERE, to the single shared read, for that same reason — the two
   * slices below must not be able to disagree about whether the Sites row exists. It filters items
   * and never groups, so the `slice(0, 1)`/`slice(1)` boundary below is unaffected; see its own doc.
   * `nav.ts` itself is left alone: `getNav()` is a cached, synchronous module-level derivation of
   * `ADMIN_PANELS` that `components/Placeholder.tsx` also reads for its own label lookup, and it has
   * no access to a value that only arrives from the server.
   *
   * `withoutInaccessiblePanels` then drops the rows the operator holds no permission for, on the
   * same shared read for the same reason. It CAN drop a whole labelled group, but never group 0:
   * Overview declares no permission, so the `slice(0, 1)` boundary still holds.
   */
  const rawNavGroups = withoutInaccessiblePanels({
    groups: withoutSiteSection(getNav(), sidebarSiteSection),
    panels: ADMIN_PANELS,
    permissions: effectivePermissions,
  });
  const navGroups = translateAdminNavGroups({ locale: navLocale, groups: rawNavGroups, translate: translateAdminNavLabel });
  const navSoonLabel = translateAdminNavLabel({ locale: navLocale, key: "Soon" });
  return { navGroups, navSoonLabel };
}

/** The sidebar: both nav slices with the rail toggle between them, and the logout button. */
function AdminSidebar(props: {
  activeId: string;
  sidebarOpen: boolean;
  setSidebarOpen: (value: boolean) => void;
  dockRail: ReturnType<typeof useDockAutoRail>;
  navGroups: ReturnType<typeof buildShellNav>["navGroups"];
  navSoonLabel: string;
  navLocale: string;
  collapsibleGroups: ReturnType<typeof useCollapsibleNavGroupLabels>;
  logoutConfirm: UseLogoutConfirm;
}) {
  const { activeId, sidebarOpen, setSidebarOpen, dockRail, navGroups, navSoonLabel, navLocale, collapsibleGroups, logoutConfirm } = props;
  // `railDefaultCollapsed`: Tovu's admin opens as an icon rail for a first-time operator, so
  // the 26-item nav does not claim 232px before anyone has asked it to. It is a DEFAULT, not a
  // forced state — anyone who toggles the rail has their choice persisted under
  // `SIDEBAR_RAIL_STORAGE_KEY` and that stored value wins on every later load.
  return (
    <Sidebar
      activeId={activeId}
      open={sidebarOpen}
      railStorageKey={SIDEBAR_RAIL_STORAGE_KEY}
      {...dockRail}
      railDefaultCollapsed
    >
      <Sidebar.MobileHeader onClose={() => setSidebarOpen(false)} />
      <SidebarEmptyClickToggle />
      <SidebarLabelTooltips />
      {/* The nav is rendered in two calls so the rail toggle can sit directly under "AI
          Assistant" instead of down in the footer — the operator wants the collapse control
          beside the sections it collapses, not adrift at the bottom of a 26-item list.
          `getNav()[0]` is the ungrouped top row (Overview + Sites + AI Assistant, in that order —
          Sites ranks above AI Assistant per the owner's 2026-09-05 call; see `panels.tsx:109`),
          and every later group is a labelled section starting with CONTENT. Sites is absent from
          that row on a deployment that has no Sites section (`withoutSiteSection` above); Overview
          and AI Assistant are not, so the row itself always exists and this index is stable.

          Splitting is safe precisely because `Sidebar.Nav` renders a bare fragment of
          `.cms-section` divs — no wrapper element, no ids, no internal indexing across groups —
          so two calls produce exactly the DOM one call would, with the toggle spliced between.
          Doing it here also keeps this a host-only layout choice: `@jini-ai/admin` is unchanged,
          so no package rebuild is involved and no other host inherits Tovu's arrangement. */}
      <SitesSidebarNav groups={navGroups.slice(0, 1)} locale={navLocale} soonLabel={navSoonLabel}
        port={defaultSitesPort} useSitesSnapshot={useHostSitesSnapshot} translateNavLabel={translateAdminNavLabel} useSitesSidebarNavHook={useSitesSidebarNav}
        SidebarNav={Sidebar.Nav} useSidebar={useSidebar} />
      <Sidebar.RailToggle />
      {/* Collapsible sections (owner-directed, 2026-08-06 — piloted on PEOPLE, then widened to
          all six). `collapsibleGroups` defaults to empty in `@jini-ai/admin`, so this opt-in is
          what turns the headings into controls; other hosts embedding the admin are unaffected.
          Open/closed state persists per section via `useNavSections` (localStorage), survives
          reload and navigation, and syncs across tabs. */}
      <Sidebar.Nav groups={navGroups.slice(1)} collapsibleGroups={collapsibleGroups} soonLabel={navSoonLabel} />
      <Sidebar.Footer>
        <SidebarLogoutButton onLogout={logoutConfirm.request} locale={navLocale} />
      </Sidebar.Footer>
    </Sidebar>
  );
}

function AdminShell({
  useShellAvailabilityHook = useShellAvailability,
  useShellRouteHook = useShellRoute,
  useShellDockChromeHook = useShellDockChrome,
  useShellContentHook = useShellContent,
  useDrawerCentring,
  useDockRail,
  useTableLabels,
  useShellLocaleHook = useShellLocale,
  useCollapsibleNavGroupLabelsHook = useCollapsibleNavGroupLabels, ...props }: (AppProps & { session: ReturnType<typeof useAdminSession> }) & {
  useShellAvailabilityHook?: typeof useShellAvailability;
  useShellRouteHook?: typeof useShellRoute;
  useShellDockChromeHook?: typeof useShellDockChrome;
  useShellContentHook?: typeof useShellContent;
  /** Required seams for the drawer centring, dock auto-rail and table-label hooks (Jini shell
   *  hooks), supplied by `App` — the host call site — rather than defaulted here. */
  useDrawerCentring: typeof useDrawerActiveItemCentring;
  useDockRail: typeof useDockAutoRail;
  useTableLabels: typeof useListTableCellLabels;
  useShellLocaleHook?: typeof useShellLocale;
  useCollapsibleNavGroupLabelsHook?: typeof useCollapsibleNavGroupLabels; }) {
  const useDrawer = resolveDrawerHook({ override: props.useDrawer });
  const useLinkInterceptor = resolveLinkInterceptorHook({ override: props.useLinkInterceptor });
  const useChatDock = resolveChatDockHook({ override: props.useChatDock });
  const useAgentBridge = resolveAgentBridgeHook({ override: props.useAgentBridge });

  // `effectivePermissions` stays `undefined` until known — the nav filter and route gate below read
  // that as "show everything"; `AdminModulesProvider` gets `[]` for it, as before.
  const { user, checking, handleLogin, logout, effectivePermissions } = props.session;
  const { logoutConfirm, adminAssistantEnabled, siteSection, sidebarSiteSection } = useShellAvailabilityHook({ user, logout });
  const { routePath, route } = useShellRouteHook({ user, checking });
  const { sidebarOpen, setSidebarOpen, dock, dockRail } = useShellDockChromeHook({ routePath, useDrawer, useLinkInterceptor, useChatDock, useDrawerCentring, useDockRail });
  const shellContent = useShellContentHook({ useAgentBridge, useTableLabels });
  const { navLocale, interfacePreferences } = useShellLocaleHook({ useAdminLocaleHook: props.useAdminLocaleHook });
  const { navGroups, navSoonLabel } = buildShellNav({ sidebarSiteSection, effectivePermissions, navLocale });
  const { dockT, dashboardT } = createAdminShellTranslators({ locale: navLocale, translateDashboard });

  // See `useCollapsibleNavGroupLabels`'s own doc for which groups collapse and why.
  const collapsibleGroups = useCollapsibleNavGroupLabelsHook(navGroups);

  if (checking) return <div className="boot-screen">{tApp({ locale: navLocale, key: "Loading Tovu…" })}</div>;
  if (!user) return <Login onLogin={handleLogin} useAdminLocaleHook={props.useAdminLocaleHook} />;

  // Below the authenticated shell so login and boot screens cause no release-feed traffic; unknown
  // permissions mount nothing (unlike the nav fallback above).
  const content: ReactNode = renderRoute({ route, siteSection, access: { permissions: effectivePermissions, locale: navLocale }, useAdminLocaleHook: props.useAdminLocaleHook });

  return (
    // Sets the translated "Cancel" once for every `ConfirmDialog` mounted anywhere beneath this
    // tree (`@jini-ai/admin/react`'s `ConfirmDialogDefaultsProvider`) — the ~22 features that build
    // a confirm dialog on that shared component (`Roles.tsx`, `Media.tsx`, `Trash.tsx`, this file's
    // own `LogoutConfirmDialog`, …) all inherit it instead of each passing `cancelLabel` itself, so
    // a future dialog is translated for free too. `navLocale`/`tApp` are already computed above for
    // this file's own dialog copy; `tApp(navLocale, "Cancel")` resolves through `tApp`'s fallback to
    // `COMMON_I18N` (`lib/i18n-common.ts`, `"Cancel"` already covers all 21 locales) since
    // `app-i18n.ts`'s own `APP_DICT` defines no `"Cancel"` key of its own — see
    // `createDictionaryTranslator`'s doc comment in `Jini packages/ui/src/features/i18n/dictionary-translator.ts`.
    <AdminShellProviders permissions={effectivePermissions} principalId={user.id} locale={navLocale} useAdminLocaleHook={props.useAdminLocaleHook}>
      <div className={resolveAdminLayoutClassName(interfacePreferences)}>
        <ShellSkipLink locale={navLocale} />
        <AdminSidebar activeId={currentPanelId(route)} sidebarOpen={sidebarOpen} setSidebarOpen={setSidebarOpen} dockRail={dockRail}
          navGroups={navGroups} navSoonLabel={navSoonLabel} navLocale={navLocale} collapsibleGroups={collapsibleGroups} logoutConfirm={logoutConfirm} />
        <LogoutConfirmDialog logoutConfirm={logoutConfirm} locale={navLocale} />
        {/* Mobile-only backdrop behind the open drawer (`styles.css` hides `.cms-nav`'s off-canvas
            behavior above 900px, so this has nothing to sit behind there either — conditionally
            rendered rather than CSS-hidden since it would otherwise sit invisibly over the whole
            page, intercepting clicks, whenever the drawer is closed). */}
        <SidebarBackdrop open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
        <ShellMain sidebarOpen={sidebarOpen} setSidebarOpen={setSidebarOpen} navLocale={navLocale} agentPage={agentPageId(route)}
          setContentEl={shellContent.setContentEl} contentEl={shellContent.contentEl} content={content}
          siteUpdateNotice={siteUpdateNoticeSlot({ user, effectivePermissions, workspaceId: WORKSPACE_ID, locale: navLocale, useSiteUpdateStatusHook: useTovuSiteUpdateStatus })} />
        {/* See `AssistantChrome`'s own doc comment for why this is unconditional — `enabled` is what
            decides, not a ternary here. */}
        <AssistantChrome enabled={adminAssistantEnabled} dock={dock} agentBridge={shellContent.agentBridge} principalId={user.id}
          dockT={dockT} locale={navLocale} hideFabWhileOpen={interfacePreferences.hideChatFabWhileOpen}
          query={route.panelId === "ai-assistant" ? route.query : null} useConversationDeepLink={useApplyConversationDeepLink} />
        <ShellOverlays screenshot={shellContent.screenshot} openPublishRequest={shellContent.openPublishRequest} dockT={dockT} dashboardT={dashboardT} />
      </div>
    </AdminShellProviders>
  );
}

function AdminShellProviders({ permissions, principalId, locale, useAdminLocaleHook, children }: { permissions: readonly string[] | undefined; principalId: string; locale: string; useAdminLocaleHook: UseAdminLocaleHook; children: ReactNode }) {
  return <AdminModulesProvider permissions={permissions ?? NO_PERMISSIONS} grantsReady={permissions !== undefined} useAdminLocaleHook={useAdminLocaleHook} useAdminModulesHook={useAdminModules} useModuleProviderContentHook={useModuleProviderContent}>
    <ChartRegistryProvider key={principalId} principalId={principalId}>
      <ConfirmDialogDefaultsProvider cancelLabel={tApp({ locale, key: "Cancel" })}>{children}</ConfirmDialogDefaultsProvider>
    </ChartRegistryProvider>
  </AdminModulesProvider>;
}

function SidebarBackdrop({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <div className="sidebar-backdrop" onClick={onClose} /> : null;
}
