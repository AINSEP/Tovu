import { useWiredTimelineSection } from "@/features/database/hooks/timeline-section-dependencies.hooks";
import { useWiredMigrateForwardSection } from "@/features/database/hooks/migrate-forward-section-dependencies.hooks";
import { useWiredSchemaStateSection } from "@/features/database/hooks/schema-state-section-dependencies.hooks";
import { useWiredAgentPluginDetailsModal } from "@/features/plugins/hooks/use-agent-plugin-details-modal.hooks";
import { useAgentPluginDetailsView } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-details-modal.hooks";
import { useWiredAgentPluginMemory } from "@/features/plugins/hooks/use-agent-plugin-memory.hooks";
import { useAgentPluginSurfaces } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-surfaces.hooks";
import { useAgentPluginUpdate } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-update.hooks";
import { useWiredAgentPlugins } from "@/features/plugins/hooks/use-agent-plugins.hooks";
import { useAgentPluginTab } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-tab.hooks";
import { useAgentPluginInstall } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-install.hooks";
import { useAgentPluginConfirmation } from "@jini-ai/admin/screens/plugins/AgentPlugins.hooks";
import { useWiredCollectionEntryEditor } from "@/features/collections/hooks/use-collection-entry-editor.hooks";
import { useJsonFieldControl } from "@jini-ai/admin/screens/collections/hooks/use-json-field-control.hooks";
import { useWiredPageEditor } from "@/features/pages/hooks/use-page-editor.hooks";
import { useTabBarKeyboard } from "@jini-ai/ui/tab-strip";
import { useThemePreviewFrame } from "@/features/themes/hooks/use-theme-preview-refresh.hooks";
import { useAdminExecutionMode } from "@/features/ai-assistant/hooks/use-admin-execution-mode.hooks";
import { useWiredAdminExecutionCredential } from "@/hooks/use-admin-execution-credential.hooks";
import { useTovuSettingsExecution } from "@/hooks/use-tovu-execution-adapters.hooks";
import { useTovuExecutionPolicy } from "@/hooks/use-tovu-execution-policy.hooks";
import { useWiredAiAssistant, useAiAssistantTab } from "@/features/ai-assistant/hooks/use-ai-assistant.hooks";
import { useAdminThemeBoundary } from "@/admin-themes/use-admin-theme.hooks";
import { useWiredSettingsLocaleSync } from "@/integrations/jini-admin/settings-locale-sync.hooks";
import { Suspense, type ReactNode } from "react";
import { AdminRecoveryBoundary } from "./lib/admin-recovery-boundary";
import { IntegrationsRedirect } from "@jini-ai/admin/screens/integrations/IntegrationsRedirect";
import { useAddonsRedirect } from "./lib/use-addons-redirect.hooks";
import type { AdminPanel } from "@jini-ai/admin/core";
import type { PanelRenderContext } from "./panel-contracts";
import { createPostEditorRouteKeyStore } from "@jini-ai/admin/posts/post-editor-route-key";
import { Members } from "@jini-ai/user-management/react";
import { membersScreenProps } from "./features/members";
import { useRouteGuardedMenuEditor } from "./features/menus/hooks/use-menu-editor.hooks";
import { renderMediaPanel } from "./media-panel";
import {
  Skills,
  Themes,
  ThemeExplore,
  AdminUi,
  Dashboard,
  ImportExport,
  CookieConsent,
  PostEditor, Posts, PageEditor, Pages,
  Comments, Analytics, Library, Menus, MenuEditor,
  IntegrationDeliveries,
  Providers,
  Users,
  Authentication,
  Roles,
  SettingsUi,
  Seo, SeoModuleLoading, useModulePanel, bindModuleLoading,
  Redirects, RedirectsModuleLoading,
  Plugins,
  AgentPlugins,
  FormsList,
  FormEditor,
  Collections,
  CollectionEntries,
  CollectionEntryEditor,
  Taxonomy,
  Trash,
  Email,
  EmailTemplateEditor,
  Database,
  Recovery,
  Storage,
  Deployment,
  SourceControl,
  Security,
  Observability,
  WidgetsLibrary, WidgetInstanceEditor, WidgetRegions, WidgetRegionEditor,
  WorkspaceRedirect,
  AiAssistant,
  Routines,
  Playground,
  Sites,
} from "./panel-pages";
import { commentsMount, formsMount, widgetsMount } from "./integrations/jini-admin/panel-mounts";
import type { UseAdminLocaleHook } from "@jini-ai/admin/react/kit";
import { t as tApp } from "./app-i18n";
import { ROUTINES_RELEASE_ENABLED } from "@tovu/contracts/routines";
import { useLivePreviewEmbedIds } from "./features/pages/hooks/page-editor-dependencies.hooks";

/**
 * @file The single declaration of every Tovu admin section — one `AdminPanel` per screen, in one
 * file, instead of three that had to be hand-synced.
 *
 * ## What this replaces
 *
 * Before this file, a section was defined in three places, each owning a different fact:
 *
 * - `App.tsx`'s `SECTIONS` map — the routing allowlist *and* the render dispatch.
 * - `nav.ts` — sidebar label/icon/group/order.
 * - `lib/agent-pages.ts` — the AI assistant's navigation allowlist.
 *
 * `apps/admin/INFO.md` ("Adding a new admin section") explained why that split existed and was
 * right to insist on it: `nav.ts` presence and agent reachability are separate concerns from
 * routability — `appearance` is reachable with no sidebar row, for instance,
 * and an agent may only navigate where `agent-pages.ts` names. `@jini-ai/admin/core`'s `AdminPanel`
 * keeps that exact reasoning but as fields on one declaration: `nav` is optional (omit it and a
 * panel is routable but unlisted), and `agentReachable` is left unset on nearly every panel below —
 * `agent-pages.ts` opts Tovu into `buildAgentPageMap`'s `defaultReachable: true`, so unset now means
 * reachable, not excluded. Previously that opt-out was `settings-raw`, the SPEC-007 raw namespace/key
 * ledger inspector, a human-only debugging surface deleted once `/settings` covered the same rows
 * through a curated tabbed UI. The
 * field still exists and still works. This is the mirror image of the field's original
 * fail-safe-by-default design (`@jini-ai/admin/core`'s own default is still `false`, for a host that
 * hasn't made this call); Tovu decided navigation-only reachability carries no meaningful risk on
 * its own — operating a page's controls is a separate, still per-element `data-agent-element`
 * opt-in this default has no effect on — so unset defaulting to *included* is the more useful shape
 * for an operator asking the assistant "where is X" and getting "nowhere, by construction" back.
 *
 * Detail routes (`/posts/:id`, `/widgets/regions/:key`, …) used to live as branches in `App.tsx`'s
 * `parseRoute`, a ~30-line if-chain. They live on each panel's own `routes` now — see
 * `AdminRoutePattern` in `@jini-ai/admin/core` for the segment-matching rules, and this file's
 * `widgets` and `media` entries below for routes whose reported agent page id diverges from the
 * panel id while the sidebar still highlights the owning panel.
 *
 * `App.tsx` still owns two Tovu-local things the generic package cannot: the legacy
 * `/section/:id` URL shape (nothing else in the corpus this package was ported from has that), and
 * wiring `route.view`/`route.params` into each panel's render call.
 */

/**
 * What a panel's render thunk receives for the sub-route within its own URL space.
 *
 * `view`/`params` are `null`/`{}` for the panel's own index route (`/posts`, not `/posts/abc`).
 * Each panel below does its own small `switch` on `view` rather than the router doing it, which is
 * what lets a panel own its URL space without editing a shared dispatch — see the file header.
 */
type PanelRenderer = (ctx: PanelRenderContext, optional?: Record<string, never>) => ReactNode;

/**
 * A Tovu panel: Jini's `AdminPanel`, whose `anyOfPermissions` is the permission ids the panel's
 * landing server route checks. `@jini-ai/admin/core`'s `isPanelAccessible` / `withoutInaccessiblePanels`
 * read it to hide the nav row and gate a direct URL for an operator who holds none of them. NOT A
 * SECURITY BOUNDARY: this only decides whether a row shows and whether a screen mounts; every route
 * re-checks server-side. The point is UX: an editor used to see Users and Roles & Permissions and
 * land on a screen whose first read the server answered 403. An unknown permission list (the session
 * has not answered yet) shows every panel rather than flashing an empty nav.
 * `lib/__tests__/panel-access.unit.test.ts` pins each declared id against the server route file.
 */
type TovuAdminPanel = AdminPanel<PanelRenderer>;

/**
 * Every admin section, in the order the sidebar groups them (see `nav.ts`'s `getNav()`, which
 * derives the nav model from this array via `buildNav` — group and item order both come from
 * here, not a second list).
 */
/** The one route-key store of this admin composition; `<PostEditor>` receives the same instance it is keyed with. */
const postEditorRouteKeys = createPostEditorRouteKeyStore();

/**
 * The Routines panel, or nothing while the release flag is off. Why: ADMIN_PANELS feeds navigation,
 * route visibility and agent reachability, so one gate here keeps all three in agreement; tests pass
 * `enabled: true` rather than flipping the shipped constant.
 */
export function routinesPanelsFor({ enabled }: { enabled: boolean }, _optional: Record<string, never> = {}): readonly TovuAdminPanel[] {
  if (!enabled) return [];
  return [{
    id: "routines",
    description: "Recurring AI jobs that run while the desktop app is open.",
    render: (_ctx, _options = {}) => <Routines releaseEnabled={enabled} />,
    nav: {
      label: "Routines",
      icon: '<circle cx="9" cy="9" r="6.5"/><path d="M9 5v4l2.5 2"/>',
    },
  }];
}

const PANELS: readonly TovuAdminPanel[] = [
  // --- Ungrouped top row ---
  {
    id: "dashboard",
    description: "Review site status, recent activity and useful next steps.",
    render: () => <Dashboard />,
    nav: {
      label: "Overview",
      icon: '<rect x="2" y="2" width="6" height="6" rx="1.5"/><rect x="10" y="2" width="6" height="9" rx="1.5"/><rect x="2" y="10" width="6" height="6" rx="1.5"/><rect x="10" y="13" width="6" height="3" rx="1.5"/>',
    },
  },
  {
    id: "sites",
    description: "Manage sites and switch between connected workspaces. Tabs: All sites, New site and Trash.",
    allowedQueryParams: {"tab": null},
    anyOfPermissions: ["system.read"],
    // `?tab=<id>` picks the initially-active tab (All sites / New site) and stays in sync as the
    // operator switches tabs (see `Sites`'s `tabId` prop) — same `?tab=` deep-linking convention as
    // `deployment`'s and `database`'s own entries elsewhere in this file (ADR-063).
    render: (ctx, _options = {}) => <Sites tabId={ctx.query.get("tab")} />,
    nav: {
      // Directly under Overview in the ungrouped top row, ranked ABOVE AI Assistant (owner call,
      // 2026-09-05 — supersedes the 2026-09-04 sites-switcher decision that first placed this entry
      // in the row without specifying which side of AI Assistant it belonged on). It answers the
      // question that comes BEFORE every other screen in this admin, AI Assistant included: which
      // site is all of this about? Every grouped section below (Pages, Posts, Media, Themes, …) —
      // and the AI Assistant kill switch itself — is scoped to whichever site this one names, so
      // ranking it ahead of AI Assistant (rather than filing it in "Operations") puts the frame
      // before everything it frames.
      label: "Sites",
      // Three stacked cards with the front one offset — "several of the same thing, one in front"
      // — deliberately distinct from Overview's dashboard grid of four fixed panes and from
      // Deployment's rocket. Nothing else in the rail uses an overlapping-stack silhouette.
      icon: '<rect x="2" y="6" width="11" height="9" rx="1.5"/><path d="M5 6V3.5A1.5 1.5 0 016.5 2H15a1 1 0 011 1v8.5A1.5 1.5 0 0114.5 13H13"/>',
    },
    // Reachable by the file-wide `defaultReachable: true`. Navigation-only, as everywhere else:
    // Create and Activate are ordinary buttons with no `data-agent-element` opt-in, so an agent can
    // land here and read which site is live but cannot switch one.
  },
  {
    id: "import-export",
    description: "Import content and export a portable copy of your site. Tabs: Export, Import and Other.",
    allowedQueryParams: {"tab": null},
    // Ungrouped, directly under Sites and above AI Assistant (owner, 2026-10-25 — supersedes the
    // earlier filing in "Operations" beside Database, Recovery, and Integrations as bulk data
    // movement). On the desktop app, which hides Sites, this puts it directly above AI Assistant.
    // Export and Import are its own tabs (owner, 2026-10-25, option A: moved from Sites, which the
    // desktop app and a hosted install do not have); Other links to Deployment → Static Site rather
    // than copying it. `?tab=export|import|other` picks the tab, as on every other tabbed screen.
    render: (ctx, _options = {}) => <ImportExport tabId={ctx.query.get("tab")} />,
    nav: {
      label: "Import & Export",
      icon: '<path d="M9 2.5v8M9 10.5L6 7.5M9 10.5l3-3"/><path d="M3 12v2.5h12V12"/>',
    },
  },
  {
    id: "ai-assistant",
    description: "Configure the assistant, agent runtimes and model access. Tabs: Visitor's AI Assistant, Admin AI Assistant and Not built yet.",
    // `conversation` is the dock deep link (Routines' "Open conversation"): the dock applies it only
    // after checking the owner's own conversation list, so the panel itself ignores it.
    allowedQueryParams: {"tab": null, "conversation": null},
    // `?tab=<id>` picks the initially-active tab and stays in sync as the operator switches tabs
    // (see `AiAssistant`'s `tabId` prop) — same `?tab=` deep-linking convention as `settings`'s and
    // `deployment`'s own entries elsewhere in this file.
    render: (ctx, _options = {}) => {
      const useLocale = () => ctx.useAdminLocaleHook({}, {});
      return <AiAssistant useAdminExecutionModeHook={useAdminExecutionMode} useAdminExecutionCredentialHook={useWiredAdminExecutionCredential} useAdminLocaleHook={useLocale} useTovuSettingsExecutionHook={useTovuSettingsExecution} useExecutionPolicy={useTovuExecutionPolicy} useAiAssistantHook={useWiredAiAssistant} useAdminThemeBoundaryHook={useAdminThemeBoundary} useAiAssistantTabHook={useAiAssistantTab} useWiredAdminLocaleHook={useLocale} useAiAssistantLocaleSyncHook={useWiredSettingsLocaleSync} tabId={ctx.query.get("tab")} />;
    },
    nav: {
      // Fourth in the ungrouped top row (third on desktop, which hides Sites), below Overview,
      // Sites, and Import & Export (owner moved Sites above this entry 2026-09-05 — see Sites' own
      // comment above; Import & Export joined the row above it 2026-10-25) — but still kept out of
      // any group rather than filed in "Design & System" or "Marketing": the control it owns is an
      // incident switch, and the operator reaching for it is dealing with a leak, a bad deploy, or
      // runaway spend, so it should not have to scroll a grouped menu to find the off switch.
      label: "AI Assistant",
      icon: '<rect x="3" y="5" width="12" height="9" rx="2.5"/><path d="M9 5V2.5M6.5 9v.01M11.5 9v.01M7 12h4"/><path d="M1.5 8.5v2M16.5 8.5v2"/>',
    },
    // Reachable via the default, same as every other panel here. An earlier version of this
    // comment excluded it on the reasoning that "an agent navigating to its own dock is not a
    // meaningful action" — a mistaken premise: this screen is not the assistant's chat dock, it's
    // an operator control panel (the visitor-assistant kill switch, execution mode, BYOK
    // credentials) that happens to be named "AI Assistant". Reachability alone only lets an agent
    // land here; operating the kill switch or reading a credential would need those specific
    // controls individually tagged with `data-agent-element`, which none of them are.
  },

  // Routines: dark until the one Tovu release flag is on, so the panel list, nav and route table agree.
  ...routinesPanelsFor({ enabled: ROUTINES_RELEASE_ENABLED }),

  // --- Content ---
  {
    id: "pages",
    description: "Create and edit site pages and their content. Tabs: My Pages and Theme Pages.",
    agentEntities: [{"type": "page", "pattern": "/:slug"}],
    anyOfPermissions: ["content.read"],
    render: (ctx, _options = {}) => {
      if (ctx.view === "page-editor") {
        // Guaranteed present: this view only fires when `/:slug` matched. Despite the name, the
        // server-side lookup this feeds (`getAdminPostByIdOrSlug`) accepts either a slug or a
        // real id, so an old id-based bookmark still resolves — see that function's own doc.
        return <PageEditor usePageEditorHook={useWiredPageEditor} useTabBarKeyboardHook={useTabBarKeyboard} useThemePreviewFrameHook={useThemePreviewFrame} usePreviewEmbedIds={useLivePreviewEmbedIds} key={ctx.params.slug} slug={ctx.params.slug} />;
      }
      return <Pages />;
    },
    routes: [{ pattern: "/:slug", view: "page-editor" }],
    nav: {
      label: "Pages",
      group: "Content",
      icon: '<rect x="3" y="2" width="12" height="14" rx="1.5"/><path d="M6 6h6M6 9h6M6 12h4"/>',
    },
  },
  {
    id: "posts",
    allowedQueryParams: {"create": ["1"]},
    description: "Write, edit and organize posts.",
    agentEntities: [{"type": "post", "pattern": "/:postId"}],
    anyOfPermissions: ["content.read"],
    render: (ctx, _options = {}) => {
      // Query mode avoids reserving a real post slug such as "new".
      if (ctx.query.get("create") === "1" && !ctx.params.postId) return <PostEditor key={postEditorRouteKeys.routeKey({ segment: "" })} routeKeys={postEditorRouteKeys} postId="" />;
      if (ctx.view === "post-editor") {
        // Guaranteed present: this view only fires when `/:postId` matched.
        // `key` (2026-08-12 audit, blocker TM-TOVU-2026-08-12-A/F1): without it React reuses one
        // component + hook instance across entity navigation, so `save()`'s closure stays bound to
        // whichever entity was current when Save was clicked. Navigate mid-save and the late
        // response commits over the newly-displayed entity — then the NEXT save reads the stale id
        // and writes to the wrong record. Remounting per id closes the whole class at the routing
        // layer instead of one hand-rolled staleness ref per hook. `Jini packages/admin/src/seo/react/pages/SeoPage.tsx:443` already does this
        // (`<SeoEntryPanel key={entryId} …>`) and is why that panel was never vulnerable.
        // `postEditorRouteKeys.routeKey`: the editor's own save can rename the slug in the URL; that is the same
        // record, so it keeps its key instead of remounting (see `@jini-ai/admin/posts/post-editor-route-key`).
        return <PostEditor key={postEditorRouteKeys.routeKey({ segment: ctx.params.postId })} routeKeys={postEditorRouteKeys} postId={ctx.params.postId} />;
      }
      return <Posts />;
    },
    nav: {
      // Was a plain 3-line stack (`M3 4h12M3 8h12M3 12h8`) — pixel-identical in silhouette to the
      // since-deleted `settings-raw` panel's icon (same three widths, same pattern), invisible with
      // labels present but indistinguishable in the icon-only rail. Redrawn as a bulleted list
      // (small marker + line per row) so the two read as different controls at a glance. Kept as
      // drawn: the distinction it buys against every other line-based glyph in the rail still holds.
      label: "Posts",
      group: "Content",
      icon: '<circle cx="3.5" cy="4.5" r="1"/><path d="M6.5 4.5h9"/><circle cx="3.5" cy="9" r="1"/><path d="M6.5 9h9"/><circle cx="3.5" cy="13.5" r="1"/><path d="M6.5 13.5h6"/>',
    },
    routes: [{ pattern: "/:postId", view: "post-editor" }],
  },
  {
    id: "media",
    description: "Upload and organize images, videos and other media. Tabs: All, Images, Videos, External Providers and Trash.",
    anyOfPermissions: ["media.read"],
    render: renderMediaPanel,
    routes: [
      // TEMPORARY (2026-10-03): side-by-side visual parity with legacy; the Jini page takes over /admin/media after owner sign-off
      // PARKED 2026-10-03 (owner): Jini media at parity; re-enable to switch over
      // { pattern: "/new", view: "jini-media", agentPageId: "jini-media" },
    ],
    nav: {
      label: "Media",
      group: "Content",
      icon: '<rect x="2" y="3" width="14" height="11" rx="1.5"/><path d="M2 11l4-3 3 2 3-3 4 3"/><circle cx="6" cy="6.5" r="1"/>',
    },
  },
  {
    id: "library",
    description: "Browse saved assets and reusable content. Tabs: Upload and Documents.",
    allowedQueryParams: {"tab": null},
    // Library documents are `media` rows of kind "document"; the list route checks `media.read`.
    anyOfPermissions: ["media.read"],
    // `?tab=upload|documents` — same `?tab=` deep-linking convention as `roles`/`sites`.
    render: (ctx, _options = {}) => <Library tabId={ctx.query.get("tab")} />,
    nav: {
      // Beside Media (owner, 2026-10-18): private documents the assistant reads, never public.
      label: "Library",
      group: "Content",
      // Two upright book spines and a leaning third — distinct from Media's picture frame and
      // Pages' sheet.
      icon: '<path d="M3 3h3v12H3zM7 3h3v12H7z"/><path d="M11.5 4.2l2.9-.8 2.4 11.1-2.9.8z"/>',
    },
  },
  {
    id: "collections",
    description: "Define content collections and edit their entries.",
    anyOfPermissions: ["admin.collections.read"],
    agentEntities: [{"type": "collection-type", "pattern": "/:contentTypeKey"}, {"type": "collection-entry", "pattern": "/:contentTypeKey/:entryId"}],
    render: (ctx, _options = {}) => {
      // Guaranteed present on both routes below: both patterns start with `/:contentTypeKey`.
      const contentTypeKey = ctx.params.contentTypeKey;
      switch (ctx.view) {
        case "collection-entry-editor":
          return (
            <CollectionEntryEditor useCollectionEntryEditorHook={useWiredCollectionEntryEditor} useJsonFieldControlHook={useJsonFieldControl}
              key={`${contentTypeKey}:${ctx.params.entryId}`}
              contentTypeKey={contentTypeKey}
              entryId={ctx.params.entryId === "new" ? null : ctx.params.entryId}
            />
          );
        case "collection-entries":
          return <CollectionEntries contentTypeKey={contentTypeKey} />;
        default:
          return <Collections />;
      }
    },
    nav: {
      label: "Collections",
      group: "Content",
      icon: '<rect x="2.5" y="4" width="13" height="10" rx="1.5"/><path d="M2.5 7.5h13M6 4V2.5M12 4V2.5"/>',
    },
    routes: [
      { pattern: "/:contentTypeKey/:entryId", view: "collection-entry-editor" },
      { pattern: "/:contentTypeKey", view: "collection-entries" },
    ],
  },
  {
    id: "menus",
    description: "Build navigation menus and arrange their links.",
    agentEntities: [{"type": "menu", "pattern": "/:menuId"}],
    anyOfPermissions: ["admin.menus.read"],
    render: (ctx, _options = {}) => {
      if (ctx.view === "menu-editor") {
        // The `/new` pattern below captures no params, so `menuId` is `undefined` there — the
        // same "new means null" mapping `App.tsx`'s old `parseRoute` did inline.
        return <MenuEditor key={ctx.params.menuId ?? "new"} menuId={ctx.params.menuId ?? null} useMenuEditorHook={useRouteGuardedMenuEditor} />;
      }
      return <Menus />;
    },
    nav: {
      label: "Menus",
      group: "Content",
      icon: '<path d="M4 3h10M4 7h10M4 11h6M2 3v.01M2 7v.01M2 11v.01"/>',
    },
    routes: [
      { pattern: "/new", view: "menu-editor" },
      { pattern: "/:menuId", view: "menu-editor" },
    ],
  },
  {
    id: "widgets",
    description: "Create widgets and place them in site regions.",
    allowedQueryParams: {"type": null},
    agentEntities: [{"type": "widget", "pattern": "/:widgetId"}, {"type": "widget-region", "pattern": "/regions/:regionKey"}],
    render: (ctx, _options = {}) => {
      switch (ctx.view) {
        case "widget-regions":
          return <WidgetRegions {...widgetsMount({ useAdminLocaleHook: ctx.useAdminLocaleHook })} />;
        case "widget-region-editor":
          // Guaranteed present: this view only fires when `/regions/:regionKey` matched.
          return <WidgetRegionEditor key={ctx.params.regionKey} regionKey={ctx.params.regionKey} {...widgetsMount({ useAdminLocaleHook: ctx.useAdminLocaleHook })} />;
        case "widget-editor": {
          // Same split as `menus`: the `/new` pattern captures no `widgetId`, so its presence is
          // what distinguishes "editing" from "creating" — `widgetType` only ever came from the
          // query string on the create path.
          const widgetId = ctx.params.widgetId ?? null;
          return <WidgetInstanceEditor key={widgetId ?? "new"} widgetId={widgetId} widgetType={widgetId ? null : ctx.query.get("type")} {...widgetsMount({ useAdminLocaleHook: ctx.useAdminLocaleHook })} />;
        }
        default:
          return <WidgetsLibrary {...widgetsMount({ useAdminLocaleHook: ctx.useAdminLocaleHook })} />;
      }
    },
    nav: {
      label: "Widgets",
      group: "Content",
      icon: '<rect x="2" y="2" width="6" height="6" rx="1"/><rect x="10" y="2" width="6" height="6" rx="1"/><rect x="2" y="10" width="6" height="6" rx="1"/><rect x="10" y="10" width="6" height="6" rx="1"/>',
    },
    routes: [
      // Widget regions is the one case in this manifest where the sidebar highlight and the id an
      // agent is told genuinely disagree, which is why `agentPageId` exists as a per-route field
      // rather than being derived from the panel id everywhere. The sidebar has no "regions" row
      // of its own (it's a sub-view of Widgets), so `widgets` stays highlighted — but an agent that
      // asked for `page.navigate('widget-regions')` has to be told it arrived at `widget-regions`,
      // not `widgets`, or its only correction is to navigate again. `App.tsx`'s old `agentPageId`
      // carried this exact case with the exact same reasoning before the split; see its own
      // comment for the full account of the bug this prevents.
      { pattern: "/regions", view: "widget-regions", agentPageId: "widget-regions" },
      { pattern: "/regions/:regionKey", view: "widget-region-editor", agentPageId: "widget-regions" },
      { pattern: "/new", view: "widget-editor" },
      { pattern: "/:widgetId", view: "widget-editor" },
    ],
  },
  {
    id: "taxonomy",
    description: "Organize content with categories and tags.",
    anyOfPermissions: ["admin.taxonomy.manage"],
    render: () => <Taxonomy />,
    nav: {
      label: "Categories & Tags",
      group: "Content",
      // A price-tag outline with its punch hole — replaces a plain 5-point star (owner report,
      // 2026-09-13: the star didn't read as "tags" at a glance). Same stroke-based glyph language
      // as every other row here (18x18 box, `currentColor` stroke, a `circle` for the hole the way
      // `posts`'/`members`' icons already use circles for their own dots).
      icon: '<path d="M15.4 10.1 10.1 15.4a1.5 1.5 0 0 1-2.1 0L1.5 9V1.5h7.5l6.4 6.4a1.5 1.5 0 0 1 0 2.1z"/><circle cx="5.3" cy="5.3" r="1"/>',
    },
  },
  {
    id: "forms",
    description: "Create forms and review submissions.",
    anyOfPermissions: ["admin.forms.manage"],
    agentEntities: [{"type": "form", "pattern": "/:formId"}, {"type": "form-submissions", "pattern": "/:formId/submissions"}],
    render: (ctx, _options = {}) => {
      switch (ctx.view) {
        case "form-editor":
        case "form-submissions":
          // The same form key preserves unsaved edits across tabs; a different form remounts.
          return <FormEditor key={ctx.params.formId} formId={ctx.params.formId} tab={ctx.view === "form-submissions" ? "submissions" : "fields"} {...formsMount({ useAdminLocaleHook: ctx.useAdminLocaleHook })} />;
        default:
          return <FormsList {...formsMount({ useAdminLocaleHook: ctx.useAdminLocaleHook })} />;
      }
    },
    nav: {
      // Was `pages`'s exact rect-plus-three-lines silhouette, differing only in the last line's
      // width by one grid unit (12/9/4 vs 12/9/3) — invisible with a label next to it,
      // indistinguishable in an icon-only rail (the collision that blocked shipping the rail at
      // all). Redrawn form-shaped per the fix request: two checkbox-and-line rows instead of plain
      // lines, so the silhouette itself says "form fields", not "document".
      label: "Forms",
      group: "Content",
      icon: '<rect x="3" y="2" width="12" height="14" rx="1.5"/><rect x="5.5" y="5.75" width="2" height="2" rx="0.5"/><path d="M9.5 6.75h3.5"/><rect x="5.5" y="10.25" width="2" height="2" rx="0.5"/><path d="M9.5 11.25h3.5"/>',
    },
    // Longer pattern (2 segments) first, then the bare `/:formId` (1 segment) — same order
    // `collections` already uses for its own `/:contentTypeKey/:entryId` + `/:contentTypeKey` pair
    // above. Segment count alone disambiguates them (`matchRoute` tries each in order and keeps the
    // first whose segment count matches), so `/forms/submissions` — a form literally id'd
    // "submissions" — still resolves as the ONE-segment form-editor route for that id, not a
    // truncated two-segment match (ADR-063's own stated edge case).
    routes: [
      { pattern: "/:formId/submissions", view: "form-submissions" },
      { pattern: "/:formId", view: "form-editor" },
    ],
  },

  // --- People ---
  {
    id: "users",
    description: "Manage admin users and their account access.",
    // Any-of, matching `routes/users/list.ts`: the built-in admin role holds `member.manage` but not
    // `user.manage`, and still reads this roster. Any-of is why this is `anyOfPermissions` and not `permissions` (all-of).
    anyOfPermissions: ["user.manage", "member.manage"],
    // `/change-password` (password-banner plan, 2026-09-24 Slice 3): the dashboard nag's "Change
    // password" link (`adminHref({ routePath: "/users/change-password" })`) lands here — same `ctx.view` switch
    // shape as `pages`'s `page-editor` route above, just a boolean flag instead of a component swap,
    // since it's still the same `Users` screen auto-opening its own reset dialog.
    render: (ctx, _options = {}) => <Users openOwnPasswordReset={ctx.view === "change-password"} />,
    nav: {
      label: "Users",
      group: "People",
      icon: '<circle cx="9" cy="6" r="3"/><path d="M3 15c0-3.3 2.7-6 6-6s6 2.7 6 6"/>',
    },
    routes: [{ pattern: "/change-password", view: "change-password" }],
  },
  {
    id: "authentication",
    description: "Configure sign-in methods and authentication providers.",
    // Sits directly after Users and above Roles & Permissions: it is a property of how an
    // operator's identity gets INTO the system (sign-in method), which precedes and is distinct
    // from Roles & Permissions (what they can do once in). Registration order is what places it
    // here — this array's order IS `buildNav`'s tiebreak (see this file's own header and
    // `AdminNavItem`'s doc comment in `@jini-ai/admin/core`), and neither entry sets `nav.order`,
    // so the two rows keep the order they are declared in below. Pinned by
    // `__tests__/unit/nav-wiring.unit.test.ts`'s "sits directly between users and roles" test,
    // which fails the moment this stops being consecutive with them — confirmed by temporarily
    // moving this block after `roles` and watching that test go red (mutation-proof per the
    // owner's 2026-08-05 requirement), then restoring this exact position.
    render: () => <Authentication />,
    nav: {
      label: "Authentication",
      group: "People",
      soon: true,
      // A key, not a lock or a shield: `roles`'s icon below is already a card-with-rule-lines
      // silhouette and `users`'s is a person-in-a-circle — a shield or padlock reads close to
      // `roles`'s rounded rectangle at rail size, the exact collision `forms`'s icon comment above
      // documents blocking the icon-only rail once already. A key is a different primitive
      // (a shaft + teeth + a ring) from both neighbors' silhouettes.
      icon: '<circle cx="6" cy="6" r="2.75"/><path d="M8 8l7 7M12 12l1.5-1.5M14 14l1.5-1.5"/>',
    },
    // Reachable via `agent-pages.ts`'s flipped default like every other panel here — there is
    // nothing built yet for an agent to DO on this screen, but landing here to report that back
    // ("payments isn't set up yet") is itself useful, and is exactly the discoverability gap a
    // `false` default would reintroduce.
  },
  {
    id: "roles",
    description: "Manage roles and the permissions they grant. Tabs: Roles and Policies.",
    allowedQueryParams: {"tab": null},
    anyOfPermissions: ["role.manage"],
    // Two tabs (Roles, Policies) as of 2026-09-06 — same `?tab=` deep-linking convention
    // `deployment`/`settings`/`sites`/`seo` use, so the query value is threaded in here and
    // guarded by `resolveRolesTabId` inside the screen.
    render: (ctx, _options = {}) => <Roles tabId={ctx.query.get("tab")} />,
    nav: {
      label: "Roles & Permissions",
      group: "People",
      icon: '<rect x="2.5" y="4" width="13" height="10" rx="1.5"/><path d="M2.5 8h13M6 12h3"/>',
    },
  },
  {
    id: "members",
    description: "Manage site members and their access.",
    anyOfPermissions: ["member.manage"],
    render: () => <Members {...membersScreenProps} />,
    nav: {
      label: "Members",
      group: "People",
      icon: '<circle cx="7" cy="6" r="2.5"/><path d="M2 15c0-2.8 2.2-5 5-5s5 2.2 5 5"/><path d="M12.5 6.5l1.3 1.3 2.2-2.5"/>',
    },
  },
  {
    id: "comments",
    description: "Review and moderate comments.",
    anyOfPermissions: ["comments.read"],
    // `soon: true` on a panel that DOES render a real screen — deliberately, and the only entry in
    // this file shaped that way. Every other `soon` row is a `Placeholder`; here the owner's call is
    // that the Comments surface is genuinely unfinished, so the badge sets expectations while the
    // working screen stays reachable. `soonPreviewable` is what makes that combination coherent:
    // without it the row would render as a disabled link and the badge would hide shipped
    // functionality rather than annotate it.
    render: (ctx) => <Comments {...commentsMount({ useAdminLocaleHook: ctx.useAdminLocaleHook })} />,
    nav: {
      label: "Comments",
      group: "People",
      soon: true,
      icon: '<path d="M3 4h12v8H8l-3 3v-3H3V4z"/>',
    },
  },

  // --- Studio ---
  {
    id: "themes",
    description: "Choose, customize and manage site themes.",
    allowedQueryParams: {"theme": null, "page": null, "file": null, "tab": null},
    anyOfPermissions: ["theme.set"],
    // `themes` and `appearance` below both render `Themes`: two accepted spellings, one screen,
    // kept as two panel ids (rather than one panel with two routes) because they are two
    // independently agent-reachable pages at two independent URLs, exactly as `SECTIONS` and
    // `listAdminAgentScreens()` both treated them before. The `appearance` SPELLING is legacy here
    // and should not grow: `admin-ui` below holds the admin Appearance feature (restyling the
    // admin's own chrome), and this screen is about SITE themes — which is why the module it lives
    // in is `features/themes/`, not `features/appearance/`.
    render: (ctx, _options = {}) => {
      if (ctx.view === "theme-explore") {
        // The theme id rides in `?theme=` rather than the path because it names a theme, not a
        // resource in this app's own URL space. Read here from the router's own parsed `query`
        // rather than off `window` so the component stays a pure function of its props.
        //
        // `?page=` (2026-08-27, optional) picks which of that theme's pages to open on — set by
        // the Pages screen's "Theme Pages" rows. `?? undefined` opens the default page when
        // absent. An absent `?theme=` now resolves to the active theme in ThemeExplore's hook
        // before mounting the editor; an empty ID must never request the theme registry route.
        //
        // `?file=` (2026-08-30, optional) is the general, full-relative-path form this screen
        // writes back for a NON-page file (`theme-explore-url.hooks.ts`'s
        // `writeThemeExploreSelectionToUrl` — an ordinary page gets the short `?page=<label>` form
        // instead, 2026-08-31) and takes priority over `?page=` when both are present.
        return (
          <ThemeExplore
            themeId={ctx.query.get("theme") ?? ""}
            pageId={ctx.query.get("page") ?? undefined}
            fileId={ctx.query.get("file") ?? undefined}
          />
        );
      }
      // `?tab=` picks the initially-active tier tab (Declarative/Static/Templated/Code)
      // and stays in sync as the operator switches — same `?tab=` convention as
      // `deployment`'s/`database`'s own entries elsewhere in this file (ADR-063).
      return <Themes tabId={ctx.query.get("tab")} />;
    },
    routes: [{ pattern: "/explore", view: "theme-explore" }],
    nav: {
      label: "Themes",
      group: "Studio",
      icon: '<circle cx="6.2" cy="7" r="3.4"/><circle cx="11.8" cy="7" r="3.4"/><circle cx="9" cy="11.6" r="3.4"/>',
    },
  },
  {
    id: "admin-ui",
    description: "Customize the admin interface and its appearance. Tabs: Theme and Appearance.",
    allowedQueryParams: {"tab": null},
    render: (ctx, _options = {}) => <AdminUi tabId={ctx.query.get("tab")} />,
    nav: {
      label: "Admin UI",
      group: "Studio",
      // An admin window with a palette swatch, distinct from site Themes' overlapping circles.
      icon: '<rect x="2.5" y="3" width="13" height="12" rx="1.5"/><path d="M2.5 6.5h13M6.5 6.5V15"/><circle cx="11" cy="10.5" r="2"/>',
    },
  },
  // Keep bookmarks/agent links working after the owner-approved Admin UI merge (2026-10-17).
  // These ids have no nav rows; the shared redirect replaces history to avoid Back-button loops.
  // Publish only Admin UI to agents: these aliases no longer have screens of their own.
  ...([
    ["admin-themes", "Open admin interface appearance settings.", "/admin-ui?tab=theme"],
    ["admin-appearance", "Open admin interface appearance settings.", "/admin-ui?tab=appearance"],
    ["design-system", "Open admin interface design settings.", "/admin-ui?tab=appearance"],
  ] as const).map(([id, description, routePath]) => ({
    id, description, agentReachable: false,
    render: () => <IntegrationsRedirect routePath={routePath} useIntegrationsRedirectHook={useAddonsRedirect} />,
  })),
  {
    id: "playground",
    description: "Explore available components and interface examples.",
    // Not `soon: true`, unlike Skills above — this one is real: a live A2UI surface
    // over `@jini-ai/ui`'s `interactive-ui` registry. See `features/playground/Playground.tsx`'s
    // own header for exactly what does and doesn't work yet (not wired to chat).
    render: () => <Playground />,
    nav: {
      label: "Playground",
      group: "Studio",
      icon: '<path d="M4 3h10v3H4zM4 9h10v6H4z"/><circle cx="6.5" cy="12" r="1"/>',
    },
  },

  // --- Add-Ons ---
  // 2026-10-13, owner: all four rows now live under /admin/addons/* — Plugins at
  // /addons/plugins, Agent Plugins at /addons/agent-plugins, Skills at /addons/skills, and
  // `providers` at /addons/integrations. IDs stay stable for permissions and agent navigation.
  // `lib/addons-routes.ts` owns this Tovu URL mapping and ALL old-path redirect destinations;
  // App reuses IntegrationsRedirect for their replacement navigation. The rationale below
  // records the earlier grouping/merge decisions; their old URLs now redirect to these paths.
  // Promoted out of Studio to its own group (owner call). Studio is the design surface — themes,
  // skills, design tokens — whereas plugins/agent-plugins are installed capabilities that extend
  // what the site can DO, which is a different axis.
  //
  // 2026-09-09: group renamed "Plugins" -> "Add-Ons" (owner call), and the Marketplace nav row
  // removed (owner call): Marketplace belongs inside the Plugins screen below as a tab, not beside
  // it as its own top-level row — that tab is not built yet as of this commit, so the row is gone
  // ahead of its replacement landing. (Do not confuse this with `AgentPlugins.tsx`'s own
  // `MarketplacePanel` tab, which is a different marketplace for the unrelated agent-plugins.org
  // standard below.) The `.tovu-plugin` runtime family (this "Plugins" row) and the Agent Plugins
  // open standard (agent-plugins.org) are genuinely different systems that happen to share the word
  // "plugin" — the flat "Plugins" heading had already caused an agent to work in the wrong
  // directory. "Plugins" and "Agent Plugins" are two sibling rows under one umbrella label instead
  // of one implying it contains the other. All of that reasoning is UNCHANGED by the rename below;
  // only the umbrella's NAME moved, not the decision to have one or what goes under it.
  //
  // 2026-09-10, FIRST PASS (superseded the same day — see SECOND PASS below): group renamed
  // "Add-Ons" -> "Integrations" and widened from two rows to four (`providers`, `integrations`
  // joining `plugins`/`agent-plugins`), split on direction of travel. The `integrations` row's own
  // label went through two wrong answers before landing on "APIs & Webhooks" that same pass
  // (corrects an earlier pass that shipped "Developer API" twice): that row held two tabs pointed in
  // OPPOSITE directions — MCP Server (something else connects INTO Tovu) and Webhooks (Tovu pushes
  // OUT to a subscriber's endpoint). "Developer API" only described the inbound half; "External
  // APIs" was rejected as backwards — it reads as Tovu CONSUMING outside APIs, which is `providers`'
  // job, not this row's.
  //
  // 2026-09-10, SECOND PASS (this state, owner call): group renamed BACK "Integrations" -> "Add-Ons"
  // and narrowed from four rows to three. Four rows under one group, split only by directionality
  // rather than by whether a connection needed its own top-level nav slot, had grown one row too
  // many for what is really one concern: this install's outside connections. `providers` and
  // `integrations` COLLAPSE into one row — `providers` keeps its route id (`/admin/providers`
  // stays a working URL) but its label becomes "Integrations", and its screen
  // (`features/providers/Providers.tsx`) absorbs `integrations`' two tabs (MCP Server, Webhooks)
  // alongside its own (External MCP, and a Composio tab removed 2026-09-27 when Composio became an
  // agent plugin) — ordered External MCP, MCP Server, Webhooks (owner's explicit tab-order call). The `integrations` panel's OWN nav row is
  // retired — see that panel's own entry below for what happens to its bare `/admin/integrations`
  // URL and why the id/route still exist.
  //
  // Row order (Plugins, Agent Plugins, Integrations) applies the owner's earlier "plugins first,
  // agent plugins second, providers third" instruction to this collapsed three-row shape — the
  // fourth slot that instruction implicitly left for the (now-retired) `integrations` row no longer
  // exists, so the three remaining rows keep their original relative order rather than being
  // reshuffled around a gap.
  //
  // "MCP" deliberately does NOT appear as a nav label at any level in this group (owner call). The
  // protocol name appears only on TABS inside these pages, where the surrounding page context
  // explains what it is — an operator who doesn't know the acronym can still find the screen.
  {
    id: "plugins",
    description: "Manage site plugins: install, inspect and turn them on or off. Tabs: Installed, Downloaded, Add a plugin and Marketplace.",
    allowedQueryParams: {"tab": null, "plugin": null},
    anyOfPermissions: ["plugin.read"],
    render: (ctx, _options = {}) => <Plugins tabId={ctx.query.get("tab")} focusPluginId={ctx.query.get("plugin")} />,
    nav: {
      // SPEC-005 REQ-17/AC-25: the plugin system now ships (SPEC-045's Option A — finish SPEC-005,
      // then add this thin admin UI), so this entry links to the real `Plugins` screen instead of
      // being marked `soon`. Label reverted to "Plugins" once the group above stopped ALSO being
      // called "Plugins" — the OLD "Installed" relabel existed only to avoid "Plugins > Plugins"
      // reading as a mistake, which is moot under any other group name ("Add-Ons", both before and
      // after the "Integrations" detour above). The panel **id** is deliberately unchanged: it is
      // the route (`/plugins`) and the `agent-pages.ts` allowlist key, so renaming it would break
      // both for a cosmetic gain.
      label: "Plugins",
      group: "Add-Ons",
      icon: '<path d="M7 2v3H4v9h10V5h-3V2H7z"/>',
    },
  },
  {
    id: "agent-plugins",
    description: "Manage agent plugins: install, view details, turn on/off. Tabs: Installed, Downloaded, Add a plugin and Marketplace.",
    allowedQueryParams: {"tab": ["installed", "downloaded", "add", "marketplace"]},
    agentEntities: [{"type": "agent-plugin", "pattern": ""}],
    anyOfPermissions: ["plugin.read"],
    render: (ctx, _options = {}) => <AgentPlugins useDetails={useWiredAgentPluginDetailsModal} useAgentPluginMemoryHook={useWiredAgentPluginMemory} useAgentPluginDetailsViewHook={useAgentPluginDetailsView} useAgentPluginSurfacesHook={useAgentPluginSurfaces} useAgentPluginUpdateHook={useAgentPluginUpdate} useAgentPluginsHook={useWiredAgentPlugins} useAdminThemeBoundaryHook={useAdminThemeBoundary} useAgentPluginTabHook={useAgentPluginTab} useAgentPluginInstallHook={useAgentPluginInstall} useAgentPluginConfirmationHook={useAgentPluginConfirmation} tabId={ctx.query.get("tab")} />,
    nav: {
      // Sibling row alongside Plugins: surfaces the Agent Plugins open standard
      // (agent-plugins.org, published 2026-08-06) — portable skills/MCP-server bundles, distinct
      // from the site-capability plugins the other row manages. Renders `AgentPlugins.tsx`, a real
      // screen reading real per-workspace data over `AGENT_PLUGINS_LIST`
      // (`GET /api/admin/v1/workspaces/:workspaceId/agent-plugins`) — not a stub. This screen's own
      // Marketplace tab (`MarketplacePanel`) is the agent-plugins.org marketplace, unrelated to the
      // `.tovu-plugin` Marketplace nav row removed from the Plugins entry above (see that entry's
      // group comment).
      label: "Agent Plugins",
      group: "Add-Ons",
      icon: '<circle cx="8" cy="8" r="2.25"/><path d="M8 2v2.25M8 11.75V14M2 8h2.25M11.75 8H14M4.5 4.5l1.6 1.6M9.9 9.9l1.6 1.6M4.5 11.5l1.6-1.6M9.9 6.1l1.6-1.6"/>',
    },
  },
  {
    id: "skills",
    description: "Manage the skills available to your agents. Tabs: Skills and Add a skill.",
    anyOfPermissions: ["admin.assistant.use"],
    render: () => <Skills />,
    nav: { label: "Skills", group: "Add-Ons", icon: '<path d="M9 2.5l1.9 4 4.4.6-3.2 3.1.8 4.3L9 12.5l-3.9 2 .8-4.3L2.7 7.1l4.4-.6z"/>' },
  },
  {
    // Route id stays `providers` — this is the SAME panel that was labelled "Providers" before the
    // second pass, not a new one, and not the retired `integrations` panel either. Renaming this id
    // to `integrations` to match the new LABEL was deliberately rejected: `integrations` is already
    // a route id (the panel below), so doing that would either collide with it or require also
    // renaming that one, breaking `/admin/integrations` bookmarks for a cosmetic gain — the same
    // "route ids are independent of nav labels" rule this file applies everywhere else (`id:
    // "access-tokens"` labelled "Secrets" is the same call, made for the same reason).
    id: "providers",
    description: "Connect integrations and configure provider access. Tabs: External MCP, Always allow, MCP Server and Webhooks.",
    allowedQueryParams: {"tab": null},
    // Every tab that reads anything — External MCP (the landing tab), Always allow, Webhooks — checks
    // `admin.integrations.manage` (`routes/external-mcp/guard.ts`, `routes/integrations/*.ts`); MCP
    // Server is a coming-soon placeholder. Without this an editor saw the row and landed on a 403.
    anyOfPermissions: ["admin.integrations.manage"],
    // `?tab=<id>` picks the initially-active tab and stays in sync as the operator switches tabs —
    // same `?tab=` deep-linking convention as `deployment`'s and `settings`'s own entries elsewhere
    // in this file (ADR-063), guarded by `resolveProvidersTabId` inside the screen. Three tabs
    // (External MCP, MCP Server, Webhooks — owner's explicit order); see
    // `Providers.tsx`'s own header for the absorption of the retired `integrations` panel's two
    // tabs.
    render: (ctx, _options = {}) => <Providers tabId={ctx.query.get("tab")} />,
    nav: {
      // Third and last row in the group — after Plugins, Agent Plugins (owner's row-order call; see
      // the group comment above).
      label: "Integrations",
      group: "Add-Ons",
      // Unchanged from the "Providers" label's own icon (an outlet/socket — "somewhere to plug an
      // outside service in") — still an apt silhouette for a row that now ALSO covers the reverse
      // direction (other tools connecting in), distinct from `agent-plugins`' radiating-node glyph
      // and `plugins`' plug-into-a-box silhouette above, both of which describe something installed
      // INTO Tovu rather than connected to it either way.
      icon: '<rect x="2.5" y="4" width="13" height="10" rx="2"/><circle cx="6.5" cy="9" r="1.25"/><circle cx="11.5" cy="9" r="1.25"/>',
    },
  },
  {
    // RETIRED as a nav row (second pass, this state) — no `nav` field, which per `AdminPanel`'s own
    // doc (`@jini-ai/admin/core`) means "routable but not listed", the same convention `appearance`
    // below already uses. The id/route stay for two reasons: `/:subscriptionId` below is a REAL,
    // still-reachable-by-direct-link screen (`IntegrationDeliveries`, a drill-down from one webhook
    // row — reachable today from the Webhooks tab now living on `providers`), and the bare
    // `/admin/integrations` URL is a real bookmark/agent-remembered link that used to work.
    //
    // Decision on what `/admin/integrations` (the bare index route) now does: REDIRECTS to
    // `/addons/integrations?tab=webhooks` (`IntegrationsRedirect`, `features/integrations/
    // IntegrationsRedirect.tsx`) rather than 404ing or rendering nothing. A dead URL that used to
    // work is a real regression this file's own dispatch called out explicitly — redirecting is the
    // only one of the three options that keeps an old bookmark landing on real content instead of a
    // deliberately broken or blank screen. `?tab=webhooks` specifically (not the merged screen's own
    // default tab) preserves which screen a stored `/admin/integrations` link opened on before this
    // pass — see `use-integrations-redirect.hooks.ts`'s own doc for why.
    //
    // KNOWN, ACCEPTED SIDE EFFECT: the sidebar has no highlight to give while viewing
    // `/admin/addons/integrations/:subscriptionId` (the deliveries drill-down) — `currentPanelId`
    // (`App.tsx`) resolves to this panel's own id, which no nav row claims anymore. Before this pass
    // that view highlighted "APIs & Webhooks"; there is no row to highlight in its place now. Not
    // fixed here: the drill-down is live content, not a stale index page, so its old URL now
    // redirects to the SAME deliveries screen under /addons/integrations/:subscriptionId;
    // it never redirects to the merged index and loses that content.
    //
    // `DeveloperApi.tsx`, the page shell that used to render here, is DELETED — its two tabs moved
    // into `providers`/`Providers.tsx` verbatim; see that file's own header for the full move.
    id: "integrations",
    description: "Review webhook subscriptions and delivery results.",
    // The `/:subscriptionId` deliveries drill-down reads `routes/integrations/deliveries.ts`.
    anyOfPermissions: ["admin.integrations.manage"],
    agentEntities: [{"type": "webhook-subscription", "pattern": "/:subscriptionId"}],
    render: (ctx, _options = {}) => {
      if (ctx.view === "integration-deliveries") {
        // Guaranteed present: this view only fires when `/:subscriptionId` matched. Unchanged by
        // the second pass — this is its own full screen, not a tab, and was never part of the
        // `providers`/`integrations` tab merge.
        return <IntegrationDeliveries subscriptionId={ctx.params.subscriptionId} />;
      }
      return <IntegrationsRedirect useIntegrationsRedirectHook={useAddonsRedirect} />;
    },
    routes: [{ pattern: "/:subscriptionId", view: "integration-deliveries" }],
  },

  // --- Commerce ---
  {
    id: "orders",
    description: "Review customer orders and their status.",
    // No screen yet — `soon: true` + `Placeholder`, the same shape `skills`/`newsletter` use
    // for a genuinely unbuilt-but-real nav entry. `p_store__orders` exists as a
    // table (`Jini packages/commerce/src/store/store-plugin.ts`) but there is no admin API or screen for it yet, so it renders the
    // plain single-page placeholder rather than `PlaceholderTabs` — there is no named sub-list
    // (Stripe/PayPal, GitHub/AWS) to preview the way `payments`/`deployment` do. `soonPreviewable`
    // is still set, by owner decision: every row in Commerce previews as a real, clickable link
    // rather than a disabled one, so the section doesn't read as some rows working and others not.
    render: ({ Placeholder, useAdminLocaleHook }) => <Placeholder sectionId="orders" agentHandle="orders" useAdminLocaleHook={useAdminLocaleHook} />,
    nav: {
      label: "Orders",
      group: "Commerce",
      soon: true,
      icon: '<rect x="3" y="2" width="10" height="14" rx="1.5"/><path d="M6 6h4M6 9h4"/><path d="M12 11.5l1.5 1.5 2.5-3"/>',
    },
    // Reachable via `agent-pages.ts`'s flipped default like every other panel here — there is
    // nothing built yet for an agent to DO on this screen, but landing here to report that back
    // ("payments isn't set up yet") is itself useful, and is exactly the discoverability gap a
    // `false` default would reintroduce.
  },
  {
    id: "products",
    description: "Manage products and their catalog details.",
    // Same shape and reasoning as `orders` above: `p_store__products` exists as a table with rows
    // in it (`Jini packages/commerce/src/store/store-plugin.ts`), but no admin API or screen exists yet.
    render: ({ Placeholder, useAdminLocaleHook }) => <Placeholder sectionId="products" agentHandle="products" useAdminLocaleHook={useAdminLocaleHook} />,
    nav: {
      label: "Products",
      group: "Commerce",
      soon: true,
      icon: '<path d="M9 2l6 3.2v7.6l-6 3.2-6-3.2V5.2L9 2z"/><path d="M3 5.2L9 8.4l6-3.2M9 8.4v7"/>',
    },
    // Reachable via `agent-pages.ts`'s flipped default like every other panel here — there is
    // nothing built yet for an agent to DO on this screen, but landing here to report that back
    // ("payments isn't set up yet") is itself useful, and is exactly the discoverability gap a
    // `false` default would reintroduce.
  },
  {
    id: "subscriptions",
    description: "Review and manage customer subscriptions.",
    // Same `soon` + `Placeholder` shape as `orders`/`products` above, but the most speculative of
    // the four — worth being honest about rather than implying parity. Products has 3 seeded rows,
    // a public `routes/site/products.ts`, and a storefront theme actually serving them; Orders has 0
    // rows but a real, wired path to get them (`Jini packages/commerce/src/store/store-plugin.ts`'s `checkout()`, called from
    // `routes/site/store.ts`'s buy action — unexercised, not unbuilt). `member_tiers`/
    // `member_subscriptions` (referenced by `payments`'s own comment above) are one level further
    // back: `SqliteMemberTierRepo`/`SqliteMemberSubscriptionRepo` (`apps/website/src/features/members/repo.sqlite.ts`)
    // implement full CRUD against them, but nothing in the app calls those methods — no route, no
    // plugin, no admin API. Verified via `grep` for their method names outside that one file and its
    // tests: no hits. This is the recurring-billing counterpart to Payments' provider configuration,
    // but with no reachable code path yet, not just an empty table waiting for traffic.
    render: ({ Placeholder, useAdminLocaleHook }) => <Placeholder sectionId="subscriptions" agentHandle="subscriptions" useAdminLocaleHook={useAdminLocaleHook} />,
    nav: {
      label: "Subscriptions",
      group: "Commerce",
      soon: true,
      icon: '<path d="M9 3a6 6 0 015.2 3M15 3v3.5H11.5"/><path d="M9 15a6 6 0 01-5.2-3M3 15v-3.5H6.5"/>',
    },
    // Reachable via `agent-pages.ts`'s flipped default like every other panel here — there is
    // nothing built yet for an agent to DO on this screen, but landing here to report that back
    // ("payments isn't set up yet") is itself useful, and is exactly the discoverability gap a
    // `false` default would reintroduce.
  },
  {
    id: "billing",
    description: "Review billing settings and payment information.",
    // Distinct from Payments and Subscriptions, which are both about money coming IN: Payments is
    // provider configuration (the `lipay` plugin's Stripe/PayPal wiring) and Subscriptions is the
    // recurring charges levied against members. Billing is this workspace's own account — what the
    // operator pays to run the site. `soonPreviewable` matches the owner decision recorded on
    // `orders` above: every Commerce row previews as a real clickable link, so the section never
    // reads as some rows working and others not.
    render: ({ Placeholder, useAdminLocaleHook }) => <Placeholder sectionId="billing" agentHandle="billing" useAdminLocaleHook={useAdminLocaleHook} />,
    nav: {
      label: "Billing",
      group: "Commerce",
      soon: true,
      icon: '<path d="M4 2.5h10v13l-2-1.5-1.5 1.5L9 14l-1.5 1.5L6 14l-2 1.5z"/><path d="M6.5 6h5M6.5 9h5"/>',
    },
    // Reachable via `agent-pages.ts`'s flipped default like every other panel here — there is
    // nothing built yet for an agent to DO on this screen, but landing here to report that back
    // ("payments isn't set up yet") is itself useful, and is exactly the discoverability gap a
    // `false` default would reintroduce.
  },

  // --- Operations ---
  {
    id: "database",
    description: "Inspect database status, migrations and maintenance actions. Tabs: Timeline and Migrate forward.",
    allowedQueryParams: {"tab": null},
    anyOfPermissions: ["database.read"],
    // `?tab=<id>` picks the initially-active tab and stays in sync as the operator switches tabs
    // (see `Database`'s `tabId` prop) — same `?tab=` deep-linking convention as `deployment`'s and
    // `settings`'s own entries elsewhere in this file.
    render: (ctx, _options = {}) => <Database useAdminLocaleHook={() => ctx.useAdminLocaleHook({}, {})} useTimelineSectionHook={useWiredTimelineSection} useMigrateForwardSectionHook={useWiredMigrateForwardSection} useSchemaStateSectionHook={useWiredSchemaStateSection} tabId={ctx.query.get("tab")} />,
    nav: {
      // Renamed from "storage" to "database" (ADR-041 naming-correction note, 2026-07): "Storage"
      // read as ambiguous next to the Media/Assets subsystem's own file/blob storage — this
      // section is the ADR-041 read-first ledger of migrations/snapshots/index changes/template
      // upgrades, now called Database.
      label: "Database",
      group: "Operations",
      icon: '<ellipse cx="9" cy="4.5" rx="6" ry="2.2"/><path d="M3 4.5v9c0 1.2 2.7 2.2 6 2.2s6-1 6-2.2v-9"/><path d="M3 9c0 1.2 2.7 2.2 6 2.2s6-1 6-2.2"/>',
    },
  },
  {
    id: "recovery",
    description: "Review restore points and recover site data. Tabs: Restore points and Restore.",
    allowedQueryParams: {"tab": null},
    anyOfPermissions: ["backup.read"],
    // `?tab=<id>` picks the initially-active tab and stays in sync as the operator switches tabs
    // (see `Recovery`'s `tabId` prop) — same `?tab=` deep-linking convention as `database`'s own
    // entry above. Recovery's inline SettingsDialogShell keeps this URL-owned navigation;
    // see `Recovery.tsx`'s own header comment for the owner's shell requirement.
    render: (ctx, _options = {}) => <Recovery tabId={ctx.query.get("tab")} />,
    nav: {
      // Renamed from "backups" — ADR-045: Recovery supersedes Backups as a concept, there is no
      // separate Backups screen (see Recovery.tsx's own header comment).
      label: "Recovery",
      group: "Operations",
      icon: '<path d="M9 2a7 7 0 107 7"/><path d="M9 5v4l2.5 1.5"/>',
    },
  },
  {
    id: "storage",
    description: "See what uses disk space and clean up what is safe to remove.",
    // Owner-facing maintenance next to Database and Recovery. The website's storage routes check site
    // ownership themselves (an admin session alone is refused), so this permission only gates the nav.
    // It is the id those mounts name (`storage.manage`), not `system.read`: a `system.read` holder who is
    // not the owner saw a nav row whose every request answers 403. No built-in role but the owner's `*` holds it.
    anyOfPermissions: ["storage.manage"],
    render: (ctx, _options = {}) => <Storage useAdminLocaleHook={ctx.useAdminLocaleHook} />,
    nav: {
      label: "Storage",
      group: "Operations",
      icon: '<rect x="2.5" y="3" width="13" height="4.5" rx="1"/><rect x="2.5" y="10.5" width="13" height="4.5" rx="1"/><path d="M5.5 5.25h.01M5.5 12.75h.01"/>',
    },
  },
  {
    id: "deployment",
    description: "Configure deployment targets and publish your site. Tabs: Overview, Static Site, Dockerfile and History.",
    allowedQueryParams: {"tab": null},
    anyOfPermissions: ["system.read"],
    // Five real tabs (Overview, Static Site, Full Site, Dockerfile, History) replaced the
    // `PlaceholderTabs` stub (Home/GitHub/AWS) this pass. `soon: true` is dropped: that flag means
    // "announced but not yet built" (see `PlaceholderTabs`'s own doc), and this screen no
    // longer renders a generic "X is coming soon" panel anywhere — Overview and Dockerfile are
    // backed by real endpoints, and Static Site/Full Site/History are honest, real empty/explainer
    // states rather than placeholders. Same `?tab=` deep-linking convention as `settings`'s own
    // entry just below.
    //
    // Ordered directly beneath Recovery (owner's call, 2026-08-15), ahead of the two `soon: true`
    // entries rather than after them. Deployment is a BUILT screen and Activity Log / Import &
    // Export are not, so trailing it behind them buried the section's most active surface under two
    // that cannot be used yet. It also puts it beside its nearest neighbour in meaning: Recovery is
    // how a site comes back, Deployment is how it goes out.
    render: (ctx, _options = {}) => <Deployment tabId={ctx.query.get("tab")} />,
    nav: {
      label: "Deployment",
      group: "Operations",
      icon: '<path d="M9 2.5c2.6 1.8 4 4.4 4 7.2L9 13 5 9.7c0-2.8 1.4-5.4 4-7.2z"/><circle cx="9" cy="7.5" r="1.4"/><path d="M6.6 12.4L5 15.5l3-.9M11.4 12.4L13 15.5l-3-.9"/>',
    },
  },
  {
    // A CONNECTION page — save a personal access token per git host so Tovu can read (and later
    // push to) repositories. Not git integration itself: no commit history, rollback, sync,
    // diffing, or branch management here — that is a separate, larger, not-yet-started feature.
    // See `features/source-control/source-control-panel.tsx`'s own header for the full scope boundary.
    //
    // Its own Operations entry rather than a Deployment tab (owner's call, 2026-08-15): GitLab and
    // Bitbucket are not deploy targets, so filing this under Deployment would list providers that
    // cannot deploy anything. Deployment already carries five tabs — a sixth holding three
    // sub-tabs would be two levels of nesting, which is exactly what that panel's own numbered-step
    // redesign just paid to remove. Source control is also broader than deployment in what it will
    // eventually cover, so it does not get locked under a feature it outgrows on day one.
    //
    // Ordered directly beneath Deployment, its nearest neighbour in meaning: Deployment is how this
    // site's built output goes OUT, Source Control is how its code comes IN (and, later, goes out
    // too) — the two panels answer adjacent questions about the same "where does this site's
    // material live outside this admin" concern.
    id: "source-control",
    description: "Connect a source repository and manage synchronization.",
    allowedQueryParams: {"tab": null},
    // `?tab=` deep-linking, same convention as `deployment`'s own entry just above — see
    // `SourceControl.tsx`'s own header for the 2026-08-16 page-shell pass that added it.
    render: (ctx, _options = {}) => <SourceControl tabId={ctx.query.get("tab")} />,
    nav: {
      label: "Source Control",
      group: "Operations",
      // Two nodes joined by a line — the generic shape of "a connection," not any one host's mark.
      // Distinct from Deployment's rocket-launch icon: this page connects an ACCOUNT, not a deploy
      // target.
      icon: '<circle cx="6" cy="6" r="2.5"/><circle cx="14" cy="14" r="2.5"/><path d="M7.8 7.8l4.4 4.4"/>',
    },
    // Reachable via the default, same as every other panel here — an agent landing here to report
    // which providers are already connected is a useful answer, even though saving a token itself
    // is a credential-entry action no `data-agent-element` opt-in exposes (same boundary the
    // Static Site tab's own publish-credential fields draw).
  },
  {
    // Consolidates the two multi-named-token credential stores (`publish_credential_sets`,
    // `source_control_credential_sets`) that Deployment/Source Control already write, into one
    // searchable place to see, name, replace, and remove a saved token — `development/todos.md:1208`
    // + its 2026-08-16 supersessions (`ADS-memory/reports/continuity/
    // 2026-08-16-session-6-handoff.md`; `ADS-memory/reports/design/
    // 2026-08-16-access-tokens-visual-spec.md`'s Phase-1 spec). Directly after Source Control, ahead
    // of the two `soon: true` placeholders below — same "a BUILT screen belongs beside its nearest
    // neighbours in meaning, not buried under panels nobody can use yet" reasoning `deployment`'s own
    // comment gives for its position relative to Recovery: this screen reads the exact credentials
    // Deployment and Source Control create.
    // `id: "access-tokens"`, not `"security"` — the panel `id` IS the URL segment (`matchRoute`
    // matches `panels.find(p => p.id === segment)`, `App.tsx`'s own comment on that function), and
    // the owner asked for this page at `/admin/access-tokens` specifically, not `/admin/security`.
    // `nav.label` below is "Secrets" (renamed from "Security" 2026-09-09, owner naming decision:
    // the most accurate label for what's actually on the page — access tokens, the site/site key,
    // credentials — and matches what hosting and git providers already call the same thing) — the nav LABEL and
    // the route id are independent, same as every other panel here (e.g. `id: "themes"` labels
    // "Themes" while `id: "providers"` labels "Integrations").
    id: "access-tokens",
    description: "Manage secrets, credentials and access tokens. Tabs: Access Tokens and Site key.",
    allowedQueryParams: {"tab": null},
    render: (ctx, _options = {}) => <Security tabId={ctx.query.get("tab")} />,
    nav: {
      label: "Secrets",
      group: "Operations",
      // A shield — distinct from Deployment's rocket-launch and Source Control's two-nodes-joined
      // glyph.
      icon: '<path d="M9 2 3.5 4v4.2c0 3.6 2.3 6.4 5.5 7.8 3.2-1.4 5.5-4.2 5.5-7.8V4z"/><path d="M6.7 9.2l1.8 1.8 3-3.4"/>',
    },
    // Reachable via the default — an agent asking "what tokens does this install have saved" gets a
    // useful answer from this page's own row summaries (name/provider/saved-date), same boundary
    // Deployment/Source Control already draw: the summary is agent-readable, the credential-entry
    // fields and the destructive Remove action are not (`AccessTokensTab.tsx`'s own `agentHandle`
    // tagging plan).
  },
  {
    // `development/todos.md`'s "Observability admin page" entry (owner, 2026-09-09) first shipped
    // this as a real, fully-enabled Operations row with no `soon` badge. Reversed 2026-09-13 (owner
    // screenshot review): the row now carries `soon: true` + `soonPreviewable: true` — the exact
    // shape `comments` above already documents — so it reads as "not finished yet" alongside its
    // still-`soon` neighbours (Activity Log, Import & Export) while staying a real `<a>` (active
    // state, aria-current, rail tooltip all intact — `Sidebar.js`'s own `item.soon &&
    // item.soonPreviewable` branch) rather than the disabled `is-soon` div a bare `soon: true` alone
    // would render. Renders `Observability.tsx`, a real screen whose Overview tab reads REAL current
    // state over `GET .../system/observability-status` (own
    // `hooks/use-observability-status.hooks.ts`), with the same
    // default agent reachability: navigation exposes the screen, while controls opt in separately.
    // Positioned directly ahead of Activity Log / Import & Export (both still `soon`, unbuilt) —
    // same "a BUILT screen belongs beside its nearest neighbours in meaning, not buried under panels
    // nobody can use yet" reasoning `deployment`'s own comment gives for its position relative to
    // Recovery.
    id: "observability",
    description: "Inspect operational health, traces and errors. Tabs: Overview, Recent errors, Providers, Tool gaps and Queries.",
    allowedQueryParams: {"tab": null},
    anyOfPermissions: ["system.read"],
    render: (ctx, _options = {}) => <Observability tabId={ctx.query.get("tab")} />,
    nav: {
      label: "Observability",
      group: "Operations",
      soon: true,
      // A monitor with a pulse line — distinct from every sibling Operations icon (database's
      // ellipse-stack, integrations' zigzag, recovery's circular arrow, deployment's shield-ish
      // arc, source-control's two-nodes, access-tokens' shield).
      icon: '<rect x="2" y="3" width="14" height="11" rx="1.5"/><path d="M4.5 9h2l1.2-3 1.6 6 1.2-4.5 1 1.5h2.5"/>',
    },
  },
  {
    id: "activity-log",
    description: "Review changes and activity across your site.",
    // No screen yet — `soon: true` + `Placeholder`, this repo's one idiom for a real-but-unbuilt
    // nav entry. Sits beside Recovery deliberately: both answer "what happened to my site," one
    // after the fact and one as a way back. The read side already exists in the tool catalog as
    // `database_query_timeline`, so this is a missing surface rather than a missing capability.
    render: ({ Placeholder, useAdminLocaleHook }) => <Placeholder sectionId="activity-log" agentHandle="activity-log" useAdminLocaleHook={useAdminLocaleHook} />,
    nav: {
      label: "Activity Log",
      group: "Operations",
      soon: true,
      icon: '<circle cx="9" cy="9" r="6.5"/><path d="M9 5v4l2.5 1.5"/>',
    },
    // Reachable via the default, same as every other panel here — nothing built here yet for an
    // agent to act on, but landing here to report so is itself a useful answer.
  },

  // --- Administration ---
  {
    id: "settings",
    description: "Configure site preferences and platform settings. Tabs: AI agent, Instructions, Notifications, Privacy, Language, User Interface, Memory, Workspace and Info.",
    allowedQueryParams: {"tab": null},
    anyOfPermissions: ["settings.read"],
    // `?tab=<id>` picks the initially-active tab and stays in sync as the operator switches tabs
    // (see `SettingsUi`'s `tabId` prop) — same "URL names the sub-state" shape as `widgets`' own
    // `?type=` below, so `/admin/settings?tab=privacy` is both bookmarkable and a page an agent's
    // `page.navigate` could be pointed at once that capability grows param support. Ten tabs as of
    // 2026-09-10: the `workspace` panel immediately below folded into this one as its own
    // `"workspace"` tab (owner call, resolving SPEC-044's OQ-04) — see that panel's own comment.
    render: (ctx, _options = {}) => <SettingsUi tabId={ctx.query.get("tab")} />,
    nav: {
      label: "Settings",
      group: "Administration",
      icon: '<circle cx="9" cy="9" r="2.5"/><path d="M9 2v2M9 14v2M2 9h2M14 9h2M4.2 4.2l1.4 1.4M12.4 12.4l1.4 1.4M4.2 13.8l1.4-1.4M12.4 5.6l1.4-1.4"/>',
    },
  },
  {
    id: "consent",
    description: "Configure cookie consent and privacy preferences. Tabs: Overview, Banner, Look & Position and Rules.",
    allowedQueryParams: {"tab": null},
    anyOfPermissions: ["settings.read"],
    // Administration, beside Settings (owner, 2026-10-21; the 2026-10-19 debate leaned Marketing, a
    // one-line move). Same `?tab=` convention as `deployment`/`settings`: the deployment gate's
    // "Fix now" choice links to `/consent?tab=overview` (`@jini-ai/cookie-consent/site/service`).
    render: (ctx, _options = {}) => <CookieConsent tabId={ctx.query.get("tab")} />,
    nav: {
      label: "Cookie Consent",
      group: "Administration",
      // Owner, 2026-10-22: consent needs a thorough end-to-end test pass before it reads as finished
      // (see development/todos.md), so it carries the same reachable `soon` badge as Email.
      soon: true,
      icon: '<circle cx="9" cy="9" r="6.5"/><circle cx="7" cy="7.5" r="0.9"/><circle cx="11" cy="10.5" r="0.9"/><circle cx="7.5" cy="11.5" r="0.6"/>',
    },
  },
  {
    // RETIRED as a nav row (2026-09-10, owner call) — no `nav` field, the same convention the
    // `integrations` panel below in this file already uses for a route that stays reachable
    // without a sidebar entry. SPEC-044 (Workspace Administration) shipped this screen with OQ-04
    // — "standalone nav entry near Settings, or a tab inside it? — either satisfies every REQ/AC
    // unchanged" — left open in `feature.spec.md`; the owner has now resolved it: **tab**. The
    // screen itself (`Workspace.tsx`, unchanged) now mounts as `SettingsUi.tsx`'s `"workspace"`
    // tab instead of its own top-level route+nav pair — see that file's own comment for placement
    // reasoning and translation reuse. `ADS-memory/specs/044-workspace-administration/
    // feature.spec.md`'s OQ-04 entry is updated to record this resolution too.
    //
    // The id/route stay (this is NOT the same as deleting the panel): `/admin/workspace` is a real
    // bookmark/agent-remembered link that used to work, and a dead URL that used to work is a
    // regression this restructure's own dispatch calls out explicitly each time it comes up (see
    // the `integrations` panel's own comment for the identical reasoning). So the bare route
    // REDIRECTS to `/admin/settings?tab=workspace` (`WorkspaceRedirect`,
    // `features/workspace/WorkspaceRedirect.tsx`) rather than 404ing or rendering nothing — unlike
    // `integrations`, Workspace has no sub-route to preserve (no `/:id` drill-down), so this panel
    // needs nothing beyond the one redirect branch.
    //
    // KNOWN, ACCEPTED SIDE EFFECT, same one `integrations`' own comment records: nothing highlights
    // in the sidebar for the brief instant `/admin/workspace` is on screen before the redirect
    // fires, because no nav row claims this panel's id anymore. Not fixable by highlighting
    // `settings` instead without also making `currentPanelId` resolution generic across every
    // retired-panel-with-a-redirect case; out of scope for this one-screen fold.
    id: "workspace",
    description: "Manage workspace preferences and connections.",
    render: () => <WorkspaceRedirect />,
  },
  {
    // Email (2026-10-22) replaces the `soon` Notifications placeholder in the same nav slot, so the
    // Administration group keeps its row count. Phase 1 of
    // `ADS-memory/reports/2026-10-22-email-page-design-codex.md`: configuration diagnostics from
    // `GET …/system/mail-status`, which checks `admin.forms.manage`. Same `?tab=` deep-linking
    // convention as `admin-ui`'s and `consent`'s.
    id: "email",
    description: "Manage email delivery and message templates. Tabs: Overview, Provider, Sender, Templates and Activity.",
    allowedQueryParams: {"tab": null, "p": null},
    anyOfPermissions: ["admin.forms.manage"],
    agentEntities: [{"type": "email-template", "pattern": "/templates/:templateId"}],
    // A template's editor is a full page like a Page's (owner, 2026-10-22): `/email/templates/:id`.
    render: (ctx, _options = {}) => (ctx.view === "email-template-editor"
      ? <EmailTemplateEditor key={ctx.params.templateId} id={ctx.params.templateId} />
      : <Email tabId={ctx.query.get("tab")} part={ctx.query.get("p")} />),
    routes: [{ pattern: "/templates/:templateId", view: "email-template-editor" }],
    nav: {
      label: "Email",
      group: "Administration",
      // Owner, 2026-10-22: Email is still rough, so it carries the same reachable `soon` badge as
      // `comments` and `observability` (see their comments) instead of reading as finished.
      soon: true,
      icon: '<rect x="2.5" y="4" width="13" height="10" rx="1.5"/><path d="M3 5l6 4.5L15 5"/>',
    },
  },
  {
    // Retired 2026-10-22: the Notifications placeholder became Email. The id stays so an old
    // `/admin/notifications` bookmark or agent-remembered link lands on Email instead of a dead URL.
    id: "notifications",
    description: "Review site notifications.",
    agentReachable: false,
    render: () => <IntegrationsRedirect routePath="/email" useIntegrationsRedirectHook={useAddonsRedirect} />,
  },
  {
    id: "trash",
    description: "Review deleted items and restore or permanently remove them.",
    anyOfPermissions: ["content.read"],
    // Administration rather than Content: the trash spans domains — `media_trash_asset`,
    // `comments_trash_comment`, and `redirects_tombstone` all exist today and each currently
    // strands its deletions inside its own section. A single cross-cutting recycle bin belongs
    // with the site-wide surfaces, not under any one content type.
    // Real screen since 2026-09-20 (design:
    // `ADS-memory/reports/2026-09-20-trash-delete-architecture.md`). Phase 1 collects Posts,
    // Comments, Media and Redirects; the screen says so in a line under its own title, because a
    // user who deletes a widget and does not find it here would otherwise conclude it is gone.
    render: () => <Trash />,
    nav: {
      label: "Trash",
      group: "Administration",
      icon: '<path d="M3.5 5h11M7 5V3.5h4V5M5 5l.8 9.5h6.4L13 5"/>',
    },
  },

  // --- Marketing ---
  {
    id: "seo",
    description: "Manage search metadata and site visibility. Tabs: Site defaults, Sitemap and Pages & posts.",
    allowedQueryParams: {"tab": null},
    anyOfPermissions: ["admin.seo.manage"],
    // Three tabs (Site defaults, Sitemap, Pages & posts) as of 2026-09-06 — same `?tab=`
    // deep-linking convention `deployment`/`settings`/`sites` above already use, so the query
    // value is threaded in here and guarded by `resolveSeoTabId` inside the screen.
    render: (ctx, _options = {}) => <Seo tabId={ctx.query.get("tab")} useModulePanel={useModulePanel} ModuleLoading={bindModuleLoading({ Loading: SeoModuleLoading, useAdminLocaleHook: ctx.useAdminLocaleHook })} />,
    nav: {
      label: "SEO & Metadata",
      group: "Marketing",
      icon: '<circle cx="8" cy="8" r="5.5"/><path d="M12 12l3.5 3.5"/>',
    },
  },
  {
    id: "redirects",
    description: "Manage URL redirects and retired destinations.",
    anyOfPermissions: ["admin.redirects.manage"],
    render: (ctx) => <Redirects useModulePanel={useModulePanel} ModuleLoading={bindModuleLoading({ Loading: RedirectsModuleLoading, useAdminLocaleHook: ctx.useAdminLocaleHook })} />,
    nav: {
      label: "Redirects",
      group: "Marketing",
      icon: '<path d="M3 6h8a3 3 0 010 6H6M3 6l2.5-2.5M3 6l2.5 2.5"/>',
    },
  },
  {
    id: "newsletter",
    description: "Manage newsletter subscribers and campaigns.",
    // No screen yet — renders `Placeholder`, exactly as `#/section/newsletter` did, and exactly
    // what a genuinely unbuilt-but-real `nav` entry (`soon: true`) is for.
    render: ({ Placeholder, useAdminLocaleHook }) => <Placeholder sectionId="newsletter" agentHandle="newsletter" useAdminLocaleHook={useAdminLocaleHook} />,
    nav: {
      label: "Newsletter",
      group: "Marketing",
      soon: true,
      icon: '<rect x="2.5" y="4" width="13" height="9" rx="1.5"/><path d="M2.5 5.5L9 9.5l6.5-4"/>',
    },
    // Reachable via `agent-pages.ts`'s flipped default like every other panel here — there is
    // nothing built yet for an agent to DO on this screen, but landing here to report that back
    // ("payments isn't set up yet") is itself useful, and is exactly the discoverability gap a
    // `false` default would reintroduce.
  },
  {
    id: "analytics",
    description: "Review site traffic and visitor activity.",
    anyOfPermissions: ["analytics.read"],
    render: () => <Analytics />,
    nav: {
      label: "Analytics",
      group: "Marketing",
      icon: '<path d="M3 15V9M8 15V4M13 15v-4"/>',
    },
  },

  // --- Routable, no sidebar row (deliberate opt-out — see INFO.md "Adding a new admin section") ---
  {
    id: "appearance",
    description: "Customize the appearance of your site.",
    allowedQueryParams: {"tab": null},
    anyOfPermissions: ["theme.set"],
    // Same `?tab=` threading as the `themes` entry above (ADR-063) — `basePath="/appearance"` so a
    // tab click on THIS alias URL navigates within `/appearance`, not away to `/themes`. Without an
    // explicit base, `Themes`' tab-switch `navigate()` would default to `/themes?tab=...` and silently
    // redirect an operator on this legacy alias to the other URL for the identical screen.
    render: (ctx, _options = {}) => <Themes tabId={ctx.query.get("tab")} basePath="/appearance" />,
  },
];

/** Reuse the admin's translated loading copy and existing text-only route loading pattern. */
function PanelRouteLoading({ useAdminLocaleHook }: { useAdminLocaleHook: UseAdminLocaleHook }) {
  const locale = useAdminLocaleHook({}, {});
  return <p role="status">{tApp({ locale, key: "Loading Tovu…" })}</p>;
}

function SelectedAdminPanel(
  { panel, ctx, options }: { panel: TovuAdminPanel; ctx: PanelRenderContext; options: Record<string, never> },
  _optional = {},
): ReactNode {
  return panel.render(ctx, options);
}

/**
 * Keep route metadata eager for navigation, permission gates and agent discovery. Only the
 * selected page suspends; App's shell, auth, navigation and assistant dock remain mounted.
 * Wrapping the existing render thunk preserves every editor's key and route-derived props.
 * @example ADMIN_PANELS.find(panel => panel.id === "posts")?.render(context)
 */
export const ADMIN_PANELS: readonly TovuAdminPanel[] = PANELS.map(panel => ({
  ...panel,
  render: (ctx: PanelRenderContext, options: Record<string, never> = {}) => (
    <AdminRecoveryBoundary
      key={panel.id} title="This admin panel could not open." operation="admin.panel.render"
      recovery={{ kind: "reload", label: "Reload this page" }}
    >
      <Suspense fallback={<PanelRouteLoading useAdminLocaleHook={ctx.useAdminLocaleHook} />}>
        <SelectedAdminPanel panel={panel} ctx={ctx} options={options} />
      </Suspense>
    </AdminRecoveryBoundary>
  ),
}));
