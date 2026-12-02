import { Suspense, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { buildAgentPageMap, buildNav } from "@jini-ai/admin/core";
import { Members } from "@jini-ai/user-management/react";
import { membersScreenProps } from "../../features/members";
import { IntegrationsRedirect } from "@jini-ai/admin/screens/integrations/IntegrationsRedirect";

import { useHostAdminLocale } from "@/hooks/admin-locale-dependencies.hooks";
import { ADMIN_PANELS, type PanelRenderContext as PanelRouteContext } from "../../panels";
import { agentPageId, parseRoute } from "../../App";
import {
  Themes,
  ThemeExplore,
  AdminUi,
  Dashboard,
  PostEditor,
  Posts,
  PageEditor,
  Pages,
  Comments,
  Analytics,
  CookieConsent,
  Media,
  Menus,
  MenuEditor,
  IntegrationDeliveries,
  Providers,
  Users,
  Authentication,
  Roles,
  SettingsUi,
  Seo,
  Redirects,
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
  ImportExport,
  Deployment,
  SourceControl,
  Security,
  Observability,
  WidgetsLibrary,
  WidgetInstanceEditor,
  WidgetRegions,
  WidgetRegionEditor,
  WorkspaceRedirect,
  AiAssistant,
  Playground,
  Sites,
  Library,
  Skills,
} from "../../panel-pages";
import { Placeholder } from "../../components/Placeholder";
import { ModulePanel } from "../../integrations/jini-admin/ModulePanel";

/**
 * @file Coverage for `panels.tsx`'s `ADMIN_PANELS` (4/45 funcs — one `render` thunk per panel).
 *
 * `PanelRenderer` returns a `ReactNode` via `React.createElement` (JSX) — calling `panel.render(ctx)`
 * directly builds a Suspense boundary; unwrapping it does NOT invoke the lazy component's body,
 * only builds the element description (`.type`/`.props`/`.key`). That is what makes exercising all
 * 45 renderers tractable in one file
 * without mounting (and therefore needing to stub the dependencies of) every feature screen in this
 * app: this file proves each panel wires to the RIGHT component with the RIGHT props for the RIGHT
 * route, the same class of regression `app-agent-page-identity.unit.test.tsx` guards against by
 * mounting `<App/>` for real — that file proves a handful of routes end-to-end through the full
 * router; this one proves the panel manifest itself, exhaustively, at the unit level.
 *
 * Team-lead's framing after reviewing the recon: "many small handlers rather than 45 genuinely
 * distinct behaviors." That held for about two-thirds of this file (a flat `render: () => <X/>` per
 * panel) but not for the rest — nine panels have real per-view dispatch logic (`?? "new"` id
 * fallbacks, a `"new"`-string-to-`null` id translation, a query param forced to `null` on one branch
 * of `widgets` but read on another) worth asserting directly rather than only smoke-testing.
 */

function panel(id: string) {
  const found = ADMIN_PANELS.find((p) => p.id === id);
  if (!found) throw new Error(`panel not found in ADMIN_PANELS: ${id}`);
  return {
    ...found,
    render: (context: PanelRouteContext) => {
      const boundary = found.render(context) as ReactElement<{ children: ReactElement }>;
      expect(boundary.type).toBe(Suspense);
      return boundary.props.children;
    },
  };
}

const useAdminLocaleHook = useHostAdminLocale;

it.each(["ai-assistant", "database"])("%s receives the locale hook supplied by its route context", (id) => {
  const useLocale = vi.fn(() => "es");
  const element = panel(id).render(ctx({ useAdminLocaleHook: useLocale })) as ReactElement<{
    useAdminLocaleHook: () => string; useWiredAdminLocaleHook: () => string;
  }>;
  expect(useLocale).not.toHaveBeenCalled();
  expect(element.props.useAdminLocaleHook()).toBe("es");
  expect(useLocale).toHaveBeenCalledExactlyOnceWith({}, {});
  if (id === "ai-assistant") {
    expect(element.props.useWiredAdminLocaleHook()).toBe("es");
    expect(useLocale).toHaveBeenCalledTimes(2);
  }
});

function ctx(overrides: Partial<PanelRouteContext> = {}): PanelRouteContext {
  return { view: null, params: {}, query: new URLSearchParams(), Placeholder, useAdminLocaleHook, ...overrides };
}

it("shows the translated route loading status as every panel's Suspense fallback, read through the context's locale hook", () => {
  const localeHook = vi.fn(() => "en");
  const boundary = ADMIN_PANELS[0]!.render(ctx({ useAdminLocaleHook: localeHook })) as ReactElement<{ fallback: ReactElement }>;
  render(boundary.props.fallback);
  expect(screen.getByRole("status")).toHaveTextContent("Loading Tovu…");
  expect(localeHook).toHaveBeenCalledWith({}, {});
});

describe("ADMIN_PANELS — manifest shape", () => {
  // 48 as of 2026-10-17: Admin UI adds one panel. The three former presentation ids stay
  // as nav-less redirects, so bookmarks remain valid without duplicate navigation entries.
  // Design System has no placeholder or tab; its retained route redirects to Appearance.
  // 49 as of 2026-10-18: Library (private documents) sits beside Media.
  // 50 as of 2026-10-21: Cookie Consent sits beside Settings.
  // 51 as of 2026-10-22: Email takes Notifications' nav row; `notifications` stays as a redirect.
  // 52 as of 2026-11-25: Storage (P11, owner-only disk use and cleanup) sits beside Database and Recovery.
  it("has 52 panels, and every id is unique", () => {
    expect(ADMIN_PANELS).toHaveLength(52);
    expect(new Set(ADMIN_PANELS.map((p) => p.id)).size).toBe(52);
  });
});

/** Every panel whose `render` ignores `ctx` entirely and always returns the same element type
 *  (+ optionally fixed extra props) — the two-thirds majority the team-lead's framing predicted. */
const SIMPLE_PANELS: ReadonlyArray<{ id: string; component: unknown; extraProps?: Record<string, unknown> }> = [
  { id: "dashboard", component: Dashboard },
  { id: "sites", component: Sites },
  { id: "taxonomy", component: Taxonomy },
  { id: "authentication", component: Authentication },
  { id: "roles", component: Roles },
  { id: "members", component: Members, extraProps: { description: membersScreenProps.description, emptyDescription: membersScreenProps.emptyDescription } },
  { id: "comments", component: Comments },
  { id: "skills", component: Skills },
  { id: "admin-themes", component: IntegrationsRedirect, extraProps: { routePath: "/admin-ui?tab=theme" } },
  { id: "design-system", component: IntegrationsRedirect, extraProps: { routePath: "/admin-ui?tab=appearance" } },
  { id: "admin-appearance", component: IntegrationsRedirect, extraProps: { routePath: "/admin-ui?tab=appearance" } },
  { id: "playground", component: Playground },
  { id: "plugins", component: Plugins },
  { id: "agent-plugins", component: AgentPlugins },
  { id: "orders", component: Placeholder, extraProps: { sectionId: "orders" } },
  { id: "products", component: Placeholder, extraProps: { sectionId: "products" } },
  { id: "subscriptions", component: Placeholder, extraProps: { sectionId: "subscriptions" } },
  { id: "billing", component: Placeholder, extraProps: { sectionId: "billing" } },
  { id: "database", component: Database },
  { id: "recovery", component: Recovery },
  // Storage receives the host's locale hook from `ctx` (a required hook prop), nothing else.
  { id: "storage", component: Storage, extraProps: { useAdminLocaleHook } },
  { id: "observability", component: Observability },
  { id: "activity-log", component: Placeholder, extraProps: { sectionId: "activity-log" } },
  // 2026-09-10: retired as a nav row (folded into a Settings tab — see `panels.tsx`'s own comment
  // on this panel), so its render is now the redirect, not the real `Workspace` screen. `Workspace`
  // itself is exercised where it actually mounts now: `SettingsUi.unit.test.tsx`'s "Workspace tab".
  { id: "workspace", component: WorkspaceRedirect },
  // 2026-10-22: the Notifications placeholder became Email; old links redirect.
  { id: "email", component: Email },
  { id: "notifications", component: IntegrationsRedirect, extraProps: { routePath: "/email" } },
  // Real screen since 2026-09-20 — the `soon` Placeholder is gone.
  { id: "trash", component: Trash },
  { id: "seo", component: Seo },
  { id: "redirects", component: Redirects },
  { id: "newsletter", component: Placeholder, extraProps: { sectionId: "newsletter" } },
  { id: "analytics", component: Analytics },
];

describe.each(SIMPLE_PANELS)("panel '$id'", ({ id, component, extraProps }) => {
  it("renders the expected component with any expected fixed props, regardless of ctx", () => {
    const element = panel(id).render(ctx()) as ReactElement;
    expect(element.type).toBe(component);
    if (extraProps) expect(element.props).toMatchObject(extraProps);
  });
});

describe("panel 'users'", () => {
  it("opens the own-password reset only for the change-password view", () => {
    const reset = panel("users").render(ctx({ view: "change-password" })) as ReactElement;
    expect(reset.type).toBe(Users);
    expect(reset.props).toMatchObject({ openOwnPasswordReset: true });
    const index = panel("users").render(ctx()) as ReactElement;
    expect(index.type).toBe(Users);
    expect(index.props).toMatchObject({ openOwnPasswordReset: false });
  });
});

/** Panels whose default view reads `ctx.query.get("tab")` straight into a `tabId` prop. */
const TAB_THREADED_PANELS: ReadonlyArray<[id: string, component: unknown]> = [
  ["library", Library],
  ["media", Media],
  ["ai-assistant", AiAssistant],
  ["deployment", Deployment],
  ["source-control", SourceControl],
  ["access-tokens", Security],
  ["settings", SettingsUi],
  ["consent", CookieConsent],
  ["admin-ui", AdminUi],
  ["providers", Providers],
  // Export / Import / Other (owner, 2026-10-25: Export and Import moved here from Sites).
  ["import-export", ImportExport],
  // The nav-less `/appearance` alias for the SITE-themes screen (ADR-063) — its render has no
  // `ctx.view` switch of its own (unlike `themes` below, which also handles `theme-explore`), so it
  // fits this generic table even though it renders the same `Themes` component `themes` does.
  ["appearance", Themes],
];

describe.each(TAB_THREADED_PANELS)("panel '%s' — ?tab= threading", (id, component) => {
  it("threads ?tab= into tabId, and tabId is null when the query param is absent", () => {
    const withTab = panel(id).render(ctx({ query: new URLSearchParams("tab=execution") })) as ReactElement;
    expect(withTab.type).toBe(component);
    expect(withTab.props).toMatchObject({ tabId: "execution" });

    const withoutTab = panel(id).render(ctx()) as ReactElement;
    expect(withoutTab.props).toMatchObject({ tabId: null });
  });
});

describe("panel 'pages'", () => {
  it("index route (no view) renders Pages", () => {
    expect((panel("pages").render(ctx()) as ReactElement).type).toBe(Pages);
  });

  it("page-editor view renders PageEditor with slug from params, keyed by slug", () => {
    const el = panel("pages").render(ctx({ view: "page-editor", params: { slug: "about-us" } })) as ReactElement;
    expect(el.type).toBe(PageEditor);
    expect(el.props).toMatchObject({ slug: "about-us" });
    expect(el.key).toBe("about-us");
  });
});

describe("panel 'posts'", () => {
  it("index route renders Posts", () => {
    expect((panel("posts").render(ctx()) as ReactElement).type).toBe(Posts);
  });

  it("create mode opens the local editor without reserving the real slug new", () => {
    const local = panel("posts").render(ctx({ query: new URLSearchParams("create=1") })) as ReactElement<{ postId: string }>;
    expect(local.type).toBe(PostEditor);
    expect(local.props.postId).toBe("");
    const existing = panel("posts").render(ctx({ view: "post-editor", params: { postId: "new" }, query: new URLSearchParams("create=1") })) as ReactElement<{ postId: string }>;
    expect(existing.props.postId).toBe("new");
  });

  it("post-editor view renders PostEditor with postId from params, keyed by postId (staleness-fix keying)", () => {
    const el = panel("posts").render(ctx({ view: "post-editor", params: { postId: "p1" } })) as ReactElement;
    expect(el.type).toBe(PostEditor);
    expect(el.props).toMatchObject({ postId: "p1" });
    expect(el.key).toBe("p1");
  });
});

describe("panel 'collections'", () => {
  it("index route renders Collections", () => {
    expect((panel("collections").render(ctx()) as ReactElement).type).toBe(Collections);
  });

  it("collection-entries view renders CollectionEntries with contentTypeKey", () => {
    const el = panel("collections").render(ctx({ view: "collection-entries", params: { contentTypeKey: "blog" } })) as ReactElement;
    expect(el.type).toBe(CollectionEntries);
    expect(el.props).toMatchObject({ contentTypeKey: "blog" });
  });

  it("collection-entry-editor view: entryId 'new' in the URL becomes entryId: null", () => {
    const el = panel("collections").render(
      ctx({ view: "collection-entry-editor", params: { contentTypeKey: "blog", entryId: "new" } })
    ) as ReactElement;
    expect(el.type).toBe(CollectionEntryEditor);
    expect(el.props).toMatchObject({ contentTypeKey: "blog", entryId: null });
  });

  it("collection-entry-editor view: a real entryId threads through unchanged", () => {
    const el = panel("collections").render(
      ctx({ view: "collection-entry-editor", params: { contentTypeKey: "blog", entryId: "e1" } })
    ) as ReactElement;
    expect(el.props).toMatchObject({ contentTypeKey: "blog", entryId: "e1" });
  });
});

describe("panel 'menus'", () => {
  it("index route renders Menus", () => {
    expect((panel("menus").render(ctx()) as ReactElement).type).toBe(Menus);
  });

  it("menu-editor view: an absent menuId (the /new route) becomes menuId: null, keyed 'new'", () => {
    const el = panel("menus").render(ctx({ view: "menu-editor", params: {} })) as ReactElement;
    expect(el.type).toBe(MenuEditor);
    expect(el.props).toMatchObject({ menuId: null });
    expect(el.key).toBe("new");
  });

  it("menu-editor view: an existing menuId threads through, keyed by that id", () => {
    const el = panel("menus").render(ctx({ view: "menu-editor", params: { menuId: "m1" } })) as ReactElement;
    expect(el.props).toMatchObject({ menuId: "m1" });
    expect(el.key).toBe("m1");
  });
});

describe("panel 'widgets'", () => {
  it("index route renders WidgetsLibrary", () => {
    expect((panel("widgets").render(ctx()) as ReactElement).type).toBe(WidgetsLibrary);
  });

  it("widget-regions view renders WidgetRegions", () => {
    expect((panel("widgets").render(ctx({ view: "widget-regions" })) as ReactElement).type).toBe(WidgetRegions);
  });

  it("widget-region-editor view renders WidgetRegionEditor with regionKey", () => {
    const el = panel("widgets").render(ctx({ view: "widget-region-editor", params: { regionKey: "header" } })) as ReactElement;
    expect(el.type).toBe(WidgetRegionEditor);
    expect(el.props).toMatchObject({ regionKey: "header" });
  });

  it("widget-editor view (new): widgetId is null, widgetType is read from ?type=", () => {
    const el = panel("widgets").render(ctx({ view: "widget-editor", params: {}, query: new URLSearchParams("type=html") })) as ReactElement;
    expect(el.type).toBe(WidgetInstanceEditor);
    expect(el.props).toMatchObject({ widgetId: null, widgetType: "html" });
    expect(el.key).toBe("new");
  });

  it("widget-editor view (existing): widgetId threads through, and widgetType is forced null even with ?type= present", () => {
    const el = panel("widgets").render(
      ctx({ view: "widget-editor", params: { widgetId: "w1" }, query: new URLSearchParams("type=html") })
    ) as ReactElement;
    expect(el.props).toMatchObject({ widgetId: "w1", widgetType: null });
    expect(el.key).toBe("w1");
  });
});

describe("panel 'forms'", () => {
  it("index route renders FormsList", () => {
    expect((panel("forms").render(ctx()) as ReactElement).type).toBe(FormsList);
  });

  it("form-editor view (/:formId) renders FormEditor with formId, tab: 'fields', keyed by formId", () => {
    const el = panel("forms").render(ctx({ view: "form-editor", params: { formId: "f1" } })) as ReactElement;
    expect(el.type).toBe(FormEditor);
    expect(el.props).toMatchObject({ formId: "f1", tab: "fields" });
    expect(el.key).toBe("f1");
  });

  // ADR-063: Submissions is a real route (`/:formId/submissions`), not a `?tab=` filter — same
  // dual-pattern shape `collections` uses for `/:contentTypeKey/:entryId` + `/:contentTypeKey`.
  it("form-submissions view (/:formId/submissions) renders FormEditor with formId, tab: 'submissions', SAME key as form-editor", () => {
    const el = panel("forms").render(ctx({ view: "form-submissions", params: { formId: "f1" } })) as ReactElement;
    expect(el.type).toBe(FormEditor);
    expect(el.props).toMatchObject({ formId: "f1", tab: "submissions" });
    // Same key as the form-editor view's element above for the SAME formId — this is what lets
    // React treat a Fields<->Submissions switch as a prop update rather than a remount, so
    // in-progress Fields edits survive (see `Jini forms/react/__tests__/FormEditor.unit.test.tsx`'s direct DOM-level proof).
    expect(el.key).toBe("f1");
  });
});

describe("panel 'themes'", () => {
  it("index route renders Themes", () => {
    expect((panel("themes").render(ctx()) as ReactElement).type).toBe(Themes);
  });

  // ADR-063: the tier tabs (Declarative/Static/Templated/Code) get `?tab=`, matching
  // `TAB_THREADED_PANELS` above — but `themes`' own `render` isn't in that generic table because,
  // unlike those panels, it ALSO dispatches on `ctx.view` for `theme-explore` below.
  it("index route threads ?tab= into tabId, and tabId is null when the query param is absent", () => {
    const withTab = panel("themes").render(ctx({ query: new URLSearchParams("tab=static") })) as ReactElement;
    expect(withTab.type).toBe(Themes);
    expect(withTab.props).toMatchObject({ tabId: "static" });

    const withoutTab = panel("themes").render(ctx()) as ReactElement;
    expect(withoutTab.props).toMatchObject({ tabId: null });
  });

  it("theme-explore view renders ThemeExplore with themeId from ?theme=, empty string when absent", () => {
    const withTheme = panel("themes").render(ctx({ view: "theme-explore", query: new URLSearchParams("theme=quartz") })) as ReactElement;
    expect(withTheme.type).toBe(ThemeExplore);
    expect(withTheme.props).toMatchObject({ themeId: "quartz" });

    const withoutTheme = panel("themes").render(ctx({ view: "theme-explore" })) as ReactElement;
    expect(withoutTheme.props).toMatchObject({ themeId: "" });
  });
});

describe("panel 'integrations'", () => {
  // The panel id/route stay even though the row has no nav entry anymore (second pass, 2026-09-10)
  // — this asserts the id/route pairing that keeps `/admin/integrations` and its deliveries
  // drill-down resolving to real content, not a label (there is none to assert here now).
  it("legacy index route renders IntegrationsRedirect (redirects to /addons/integrations?tab=webhooks)", () => {
    const el = panel("integrations").render(ctx()) as ReactElement;
    expect(el.type).toBe(IntegrationsRedirect);
  });

  it("integration-deliveries view renders IntegrationDeliveries with subscriptionId", () => {
    const el = panel("integrations").render(ctx({ view: "integration-deliveries", params: { subscriptionId: "sub1" } })) as ReactElement;
    expect(el.type).toBe(IntegrationDeliveries);
    expect(el.props).toMatchObject({ subscriptionId: "sub1" });
  });
});

describe("Add-ons canonical routes", () => {
  it.each([
    { path: "/addons/plugins?tab=add", id: "plugins", component: Plugins },
    { path: "/addons/agent-plugins?tab=add", id: "agent-plugins", component: AgentPlugins },
    { path: "/addons/skills?tab=add", id: "skills", component: Skills },
    { path: "/addons/integrations?tab=webhooks", id: "providers", component: Providers },
    { path: "/addons/integrations/sub1", id: "integrations", component: IntegrationDeliveries },
  ])("$path renders the owning panel with its stable identity", ({ path, id, component }) => {
    const route = parseRoute({ routePath: path });
    expect(route.panelId).toBe(id);
    expect(route.redirectPath).toBeUndefined();
    const element = panel(route.panelId!).render(ctx(route)) as ReactElement;
    expect(element.type).toBe(component);
    if (component === IntegrationDeliveries) expect(element.props).toMatchObject({ subscriptionId: "sub1" });
    if (component === Providers) expect(element.props).toMatchObject({ tabId: "webhooks" });
  });
});

const ROUTE_RENDER_CASES = [
  { id: "pages", pattern: "/:slug", component: PageEditor, props: { slug: "slug-sample" }, key: "slug-sample" },
  { id: "posts", pattern: "/:postId", component: PostEditor, props: { postId: "postId-sample" }, key: "postId-sample" },
  // PARKED 2026-10-03 (owner): Jini media at parity; re-enable to switch over
  // { id: "media", pattern: "/new", component: ModulePanel, props: { moduleId: "media", pageId: "library" }, query: "tab=videos" },
  { id: "collections", pattern: "/:contentTypeKey/:entryId", component: CollectionEntryEditor, props: { contentTypeKey: "contentTypeKey-sample", entryId: "entryId-sample" }, key: "contentTypeKey-sample:entryId-sample" },
  { id: "collections", pattern: "/:contentTypeKey", component: CollectionEntries, props: { contentTypeKey: "contentTypeKey-sample" } },
  { id: "menus", pattern: "/new", component: MenuEditor, props: { menuId: null }, key: "new" },
  { id: "menus", pattern: "/:menuId", component: MenuEditor, props: { menuId: "menuId-sample" }, key: "menuId-sample" },
  { id: "widgets", pattern: "/regions", component: WidgetRegions, props: {} },
  { id: "widgets", pattern: "/regions/:regionKey", component: WidgetRegionEditor, props: { regionKey: "regionKey-sample" }, key: "regionKey-sample" },
  { id: "widgets", pattern: "/new", component: WidgetInstanceEditor, props: { widgetId: null, widgetType: "html" }, query: "type=html", key: "new" },
  { id: "widgets", pattern: "/:widgetId", component: WidgetInstanceEditor, props: { widgetId: "widgetId-sample", widgetType: null }, query: "type=html", key: "widgetId-sample" },
  { id: "forms", pattern: "/:formId/submissions", component: FormEditor, props: { formId: "formId-sample", tab: "submissions" }, key: "formId-sample" },
  { id: "forms", pattern: "/:formId", component: FormEditor, props: { formId: "formId-sample", tab: "fields" }, key: "formId-sample" },
  { id: "users", pattern: "/change-password", component: Users, props: { openOwnPasswordReset: true } },
  { id: "themes", pattern: "/explore", component: ThemeExplore, props: { themeId: "quartz" }, query: "theme=quartz" },
  { id: "integrations", pattern: "/:subscriptionId", component: IntegrationDeliveries, props: { subscriptionId: "subscriptionId-sample" } },
  { id: "email", pattern: "/templates/:templateId", component: EmailTemplateEditor, props: { id: "templateId-sample" }, key: "templateId-sample" },
];

describe("declared detail routes through the real parser", () => {
  it("covers every declared route pattern", () => {
    const declared = ADMIN_PANELS.flatMap((p) => (p.routes ?? []).map((r) => `${p.id}${r.pattern}`));
    expect(declared.sort()).toEqual(ROUTE_RENDER_CASES.map((c) => `${c.id}${c.pattern}`).sort());
  });

  it.each(ROUTE_RENDER_CASES)("$id$pattern renders the expected component and props", ({ id, pattern, component, props, query, key }) => {
    const path = `/${id}${pattern.replace(/:([A-Za-z]+)/g, "$1-sample")}${query ? `?${query}` : ""}`;
    const route = parseRoute({ routePath: path });
    expect(route.panelId).toBe(id);
    const element = panel(route.panelId!).render(ctx(route)) as ReactElement;
    expect(element.type).toBe(component);
    expect(element.props).toMatchObject(props);
    if (key !== undefined) expect(element.key).toBe(key);
  });
});

describe("ADMIN_PANELS — every panel id is exercised by this file", () => {
  it("no panel id is missing from the simple/tab-threaded/switch-based test groups above", () => {
    const switchTested = ["pages", "posts", "collections", "menus", "widgets", "forms", "themes", "integrations", "users"];
    const covered = new Set([...SIMPLE_PANELS.map((p) => p.id), ...TAB_THREADED_PANELS.map(([id]) => id), ...switchTested]);
    const missing = ADMIN_PANELS.map((p) => p.id).filter((id) => !covered.has(id));
    expect(missing).toEqual([]);
  });
});

describe("panel media — legacy and Jini routes", () => {
  it.each(["", "?tab=videos"])("renders legacy Media at /media%s", (query) => {
    const route = parseRoute({ routePath: `/media${query}` });
    expect(route.panelId).toBe("media");
    expect(route.view).toBeNull();
    const rendered = panel("media").render(ctx(route)) as ReactElement;
    expect(rendered.type).toBe(Media);
    expect(rendered.props).toMatchObject({ tabId: query ? "videos" : null });
    expect(agentPageId(route)).toBe("media");
  });

  // PARKED 2026-10-03 (owner): Jini media at parity; re-enable to switch over
  it.skip.each(["", "?tab=videos"])("passes the complete context to the Jini adapter at /media/new%s", (query) => {
    const route = parseRoute({ routePath: `/media/new${query}` });
    expect(route.panelId).toBe("media");
    expect(route.view).toBe("jini-media");
    const rendered = panel("media").render(ctx(route)) as ReactElement;
    expect(rendered.type).toBe(ModulePanel);
    expect(rendered.props).toMatchObject({ moduleId: "media", pageId: "library", route });
    expect(agentPageId(route)).toBe("jini-media");
    expect(buildAgentPageMap({ panels: ADMIN_PANELS }, { defaultReachable: true })).toMatchObject({
      media: "/media", "jini-media": "/media/new",
    });
  });

  it("keeps one Media sidebar row for both routes", () => {
    const mediaItems = buildNav({ panels: ADMIN_PANELS }).flatMap((group) => group.items).filter((item) => item.id === "media");
    expect(mediaItems).toHaveLength(1);
    expect(mediaItems[0]?.label).toBe("Media");
    expect(parseRoute({ routePath: "/media" }).panelId).toBe(mediaItems[0]?.id);
    // PARKED 2026-10-03 (owner): Jini media at parity; re-enable to switch over
    // expect(parseRoute("/media/new").panelId).toBe(mediaItems[0]?.id);
  });
});
