import { afterEach, expect, it, vi } from "vitest";
import { integrationsApi } from "@/features/integrations/integrations-host-ports";
import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import type { AgentPluginListRow } from "@jini-ai/admin/agent-plugins/models";
import { pagesApi } from "../../features/pages/api/pages-api";
import { mediaApi } from "../../features/media/api/media-api";
import { lookupAdminNavigationEntity } from "../agent-navigation-entities";
import { buildAdminAgentPages } from "../agent-pages";
import * as router from "@jini-ai/admin/shell/lib/router";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState({}, "", "/admin"); });

// Installed lists every package, switched on or off, so a switched-off one is opened there too: there is no Downloaded tab.
it("resolves the real plugin id, correct tab and a discovery query without clicking a made-up details handle", async () => {
  vi.spyOn(integrationsApi, "listAgentPlugins").mockResolvedValue({ agentPlugins: [{ pluginId: "ui-ux-design", enabled: false } as AgentPluginListRow] });
  const navigate = vi.spyOn(router, "navigate");
  const result = await buildAdminAgentPages()["agent-plugins"]!.navigate({ entity: { type: "agent-plugin", id: "ui-ux-design" } });
  expect(navigate).toHaveBeenCalledExactlyOnceWith({ routePath: "/addons/agent-plugins?tab=installed" });
  expect(result).toEqual({ path: "/addons/agent-plugins?tab=installed", selection: "unsupported", nextAction: { query: "ui-ux-design", role: "button", intent: "details" } });
});

it("a missing plugin cannot navigate to a guessed destination", async () => {
  vi.spyOn(integrationsApi, "listAgentPlugins").mockResolvedValue({ agentPlugins: [] });
  const navigate = vi.spyOn(router, "navigate");
  await expect(buildAdminAgentPages()["agent-plugins"]!.navigate({ entity: { type: "agent-plugin", id: "absent" } })).rejects.toThrow("not found");
  expect(navigate).not.toHaveBeenCalled();
});

it("uses the kind-guarded page read and the actual encoded slug", async () => {
  const getPage = vi.spyOn(pagesApi, "getPage").mockResolvedValue({ post: { id: "page-id", slug: "hello / 世界" } as AdminPost });
  const navigate = vi.spyOn(router, "navigate");
  await buildAdminAgentPages()["pages"]!.navigate({ entity: { type: "page", id: "page-id" } });
  expect(getPage).toHaveBeenCalledWith({ id: "page-id" });
  expect(navigate).toHaveBeenCalledExactlyOnceWith({ routePath: "/pages/hello%20%2F%20%E4%B8%96%E7%95%8C" });
});


it("opens an enabled package on Installed using the current server state", async () => {
  vi.spyOn(integrationsApi, "listAgentPlugins").mockResolvedValue({ agentPlugins: [{ pluginId: "ui-ux-design", enabled: true } as AgentPluginListRow] });
  const navigate = vi.spyOn(router, "navigate");
  await buildAdminAgentPages()["agent-plugins"]!.navigate({ entity: { type: "agent-plugin", id: "ui-ux-design" } });
  expect(navigate).toHaveBeenCalledExactlyOnceWith({ routePath: "/addons/agent-plugins?tab=installed" });
});

it.each([
  ["post", "posts", { postId: "canonical-17" }],
  ["menu", "menus", { menuId: "canonical-17" }],
  ["widget", "widgets", { widgetId: "canonical-17" }],
] as const)("resolves a %s using the authenticated endpoint's canonical id", async (type, endpoint, params) => {
  const path = `/api/admin/v1/workspaces/workspace-local/${endpoint}/old%2Fslug`;
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    if (input === path && (init?.method ?? "GET") === "GET") {
      return Response.json({ [type]: { id: "canonical-17", slug: "different-slug" } });
    }
    return Response.json({ error: "wrong entity request" }, { status: 400 });
  });
  vi.stubGlobal("fetch", fetch);

  await expect(lookupAdminNavigationEntity({ page: endpoint, type, id: "old/slug" })).resolves.toEqual({ params });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(path, expect.objectContaining({ credentials: "same-origin" }));
});

it("propagates a denied menu read rather than constructing a destination from the supplied id", async () => {
  vi.stubGlobal("fetch", vi.fn<typeof globalThis.fetch>(async (input) =>
    input === "/api/admin/v1/workspaces/workspace-local/menus/private-menu"
      ? Response.json({ code: "FORBIDDEN", error: "Read access denied." }, { status: 403 })
      : new Response(null, { status: 404 }),
  ));
  await expect(lookupAdminNavigationEntity({ page: "menus", type: "menu", id: "private-menu" }))
    .rejects.toMatchObject({ status: 403, code: "FORBIDDEN", message: "Read access denied." });
});

it("does not resolve inherited property names as entity types", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  await expect(lookupAdminNavigationEntity({ page: "pages", type: "constructor", id: "page-17" })).resolves.toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it("opens one media asset through the Media screen's ?id= link", async () => {
  const listMediaGrid = vi.spyOn(mediaApi, "listMediaGrid").mockResolvedValue({ media: [{ id: "asset-1" }] } as Awaited<ReturnType<typeof mediaApi.listMediaGrid>>);
  const navigate = vi.spyOn(router, "navigate");
  await buildAdminAgentPages()["media"]!.navigate({ entity: { type: "media", id: "asset-1" } });
  expect(listMediaGrid).toHaveBeenCalledExactlyOnceWith({ tab: "all", orderBy: "created" }, { itemId: "asset-1" });
  expect(navigate).toHaveBeenCalledExactlyOnceWith({ routePath: "/media?id=asset-1" });
});

it("an asset that is missing or trashed cannot be opened", async () => {
  vi.spyOn(mediaApi, "listMediaGrid").mockResolvedValue({ media: [] } as unknown as Awaited<ReturnType<typeof mediaApi.listMediaGrid>>);
  const navigate = vi.spyOn(router, "navigate");
  await expect(buildAdminAgentPages()["media"]!.navigate({ entity: { type: "media", id: "gone" } })).rejects.toThrow("not found");
  expect(navigate).not.toHaveBeenCalled();
});
/** Serves only the listed GET paths; every other read is the server's 404. */
function serve(responses: Readonly<Record<string, unknown>>) {
  vi.stubGlobal("fetch", vi.fn<typeof globalThis.fetch>(async (input) => {
    const path = String(input).replace("/api/admin/v1", "");
    return Object.hasOwn(responses, path)
      ? Response.json(responses[path])
      : Response.json({ code: "NOT_FOUND", error: "Not found." }, { status: 404 });
  }));
}

const WS = "/workspaces/workspace-local";
const contentTypes = { "/content-types": { items: [{ key: "events" }] } };

it("treats an exact Media grid 404 as a missing asset for either entity name", async () => {
  serve({});

  for (const type of ["media", "media-asset"]) {
    await expect(lookupAdminNavigationEntity({ page: "media", type, id: "gone" })).resolves.toBeNull();
  }
});


it.each([
  ["media", "media-asset", "image-17", { [`${WS}/media/grid?tab=all&orderBy=created&itemId=image-17`]: { media: [{ id: "image-17" }] } }, "/media?id=image-17"],
  ["forms", "form", "f1", { [`${WS}/forms/f1`]: { data: { id: "f1" } } }, "/forms/f1"],
  ["forms", "form-submission", "s2", { [`${WS}/form-submissions/s2/parent`]: { formId: "f1" } }, "/forms/f1/submissions?submission=s2"],
  ["forms", "form-submissions", "f1", { [`${WS}/forms/f1`]: { data: { id: "f1" } } }, "/forms/f1/submissions"],
  ["collections", "collection-type", "events", contentTypes, "/collections/events"],
  ["collections", "collection-entry", "e1", { ...contentTypes, "/entries": { items: [{ id: "e1", type: "events" }] } }, "/collections/events/e1"],
  ["widgets", "widget-region", "footer", { [`${WS}/widgets/regions/footer`]: { id: "area-1" } }, "/widgets/regions/footer"],
  // The screen's own path carries `?tab=webhooks` (ADDONS_PANEL_PATHS); an entity's own path drops it.
  ["integrations", "webhook-subscription", "s1", { [`${WS}/integrations/subscriptions`]: { subscriptions: [{ id: "s1" }] } }, "/addons/integrations/s1"],
  ["email", "email-template", "t1", { [`${WS}/email-templates/t1`]: { id: "t1" } }, "/email/templates/t1"],
] as const)("%s opens an existing %s and refuses a missing one", async (screen, type, id, responses, routePath) => {
  serve(responses);
  const navigate = vi.spyOn(router, "navigate");
  await buildAdminAgentPages()[screen]!.navigate({ entity: { type, id } });
  expect(navigate).toHaveBeenCalledExactlyOnceWith({ routePath });

  navigate.mockClear();
  await expect(buildAdminAgentPages()[screen]!.navigate({ entity: { type, id: "absent" } })).rejects.toThrow("not found");
  expect(navigate).not.toHaveBeenCalled();
});

it("a row that is not a collection entry has no editor to open", async () => {
  serve({ ...contentTypes, "/entries": { items: [{ id: "a1", type: "widget_area" }] } });
  await expect(lookupAdminNavigationEntity({ page: "collections", type: "collection-entry", id: "a1" })).resolves.toBeNull();
});

it("forwards the admin's `home` handle to the page read and resolves the root page back to that handle", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ post: { id: "root", slug: "/" } }));
  vi.stubGlobal("fetch", fetch);
  await expect(lookupAdminNavigationEntity({ page: "pages", type: "page", id: "home" })).resolves.toEqual({ params: { slug: "home" } });
  expect(fetch).toHaveBeenCalledWith("/api/admin/v1/workspaces/workspace-local/pages/home", expect.objectContaining({ credentials: "same-origin" }));
});

it("navigates the root page to the admin's home handle, not its stored '/' slug", async () => {
  vi.spyOn(pagesApi, "getPage").mockResolvedValue({ post: { id: "root", slug: "/" } as AdminPost });
  const navigate = vi.spyOn(router, "navigate");

  await buildAdminAgentPages()["pages"]!.navigate({ entity: { type: "page", id: "root" } });

  expect(navigate).toHaveBeenCalledExactlyOnceWith({ routePath: "/pages/home" });
});

it("navigates a real 'home' slug page by id, so the root alias cannot open the wrong page", async () => {
  const base = "/api/admin/v1/workspaces/workspace-local/pages";
  const fetch = vi.fn<typeof globalThis.fetch>(async input => {
    if (input === `${base}/home`) return Response.json({ post: { id: "root", slug: "/" } });
    if (input === `${base}/page-real-home`) return Response.json({ post: { id: "page-real-home", slug: "home" } });
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  const navigate = vi.spyOn(router, "navigate");
  const pages = buildAdminAgentPages()["pages"]!;

  await pages.navigate({ entity: { type: "page", id: "home" } });
  expect(window.location.pathname).toBe("/admin/pages/home");
  await pages.navigate({ entity: { type: "page", id: "page-real-home" } });
  expect(window.location.pathname).toBe("/admin/pages/page-real-home");

  expect(navigate.mock.calls).toEqual([[{ routePath: "/pages/home" }], [{ routePath: "/pages/page-real-home" }]]);
});

it("treats a 404 from a content read as a navigation miss, not an internal failure", async () => {
  vi.stubGlobal("fetch", vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ code: "ENTRY_NOT_FOUND", error: "post 'missing' was not found" }, { status: 404 })));
  await expect(lookupAdminNavigationEntity({ page: "pages", type: "page", id: "missing" })).resolves.toBeNull();
});
