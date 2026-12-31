import { act, cleanup, fireEvent, render, screen, waitFor } from "@/__tests__/render-with-jini-kits";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { afterEach, expect, test, vi } from "vitest";
import type { ReactNode } from "react";
import { FormEditor } from "@jini-ai/admin/screens/forms";
import { WidgetInstanceEditor, WidgetRegionEditor } from "@jini-ai/admin/screens/widgets";
import { createMemoryFormsApi } from "@jini-ai/admin/forms/adapters/memory";
import { createMemoryWidgetsApi } from "@jini-ai/admin/widgets/adapters/memory";
import { createHostAdminScope } from "@/integrations/jini-admin/modules.hooks";
import { formsCatalog } from "@/integrations/jini-admin/forms-catalog-ports";
import { AdminModulesContext } from "@/integrations/jini-admin/module-context";
import { formsMount, widgetsMount } from "@/integrations/jini-admin/panel-mounts";
import { useWiredCollectionEntryEditor } from "@/features/collections/hooks/use-collection-entry-editor.hooks";
import { useWiredCollectionEntries } from "@/features/collections/hooks/use-collection-entries.hooks";
import { useRouteGuardedMenuEditor } from "@/features/menus/hooks/use-menu-editor.hooks";
import { useWiredEmailTemplateEditor } from "@/features/email/email-hooks-host";
import { useWiredIntegrationDeliveries } from "@/features/integrations/hooks/integration-deliveries-dependencies.hooks";
import { AdminContentEditorContext, createAdminContentExecutors, completeAdminContentResponse, type AdminContentTarget } from "../admin-live-content";

const secret = "private-value";
const updatedAt = "2026-12-01T00:00:00Z";
const useAdminLocaleHook = () => "en";
const scopes: ReturnType<typeof createHostAdminScope>[] = [];
afterEach(() => {
  cleanup();
  for (const scope of scopes.splice(0)) { scope.admin.dispose(); scope.overlays.dispose(); }
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

function mount(path: string, child: ReactNode, response?: (url: string) => unknown) {
  window.history.replaceState(null, "", "/admin" + path);
  vi.stubGlobal("fetch", async (url: string) => new Response(JSON.stringify(
    String(url).includes("settings/effective") ? { data: [] } : response?.(String(url)) ?? {}
  ), { headers: { "content-type": "application/json" } }));
  const slot = { current: null as AdminContentTarget | null };
  let binding = "first";
  const exec = createAdminContentExecutors({
    readScreen: () => ({ path, section: path.split("/")[1] ?? "" }), readPath: () => window.location.pathname.slice(6),
    readEditor: () => slot.current, isAttached: () => true, readBinding: () => binding,
  });
  const view = render(<AdminContentEditorContext.Provider value={slot}><FetchQueryProvider>{child}</FetchQueryProvider></AdminContentEditorContext.Provider>);
  async function read() {
    const result = await exec.get_page_context("get_page_context", {});
    expect(JSON.stringify(result)).not.toContain(secret);
    return result;
  }
  async function panel() {
    await waitFor(async () => expect(await read()).toHaveProperty("panel"));
    const value = await read();
    if (typeof value === "function") throw new Error("A context read must be effect free.");
    return value.panel as Record<string, unknown>;
  }
  async function prepare(input: Record<string, unknown>) {
    const capabilityId = "content_draft_resolve";
    const output = await exec.content_draft_resolve(capabilityId, input);
    return () => completeAdminContentResponse({ capabilityId, output });
  }
  return { view, read, panel, prepare, rebind: () => { binding = "second"; } };
}

const type = { key: "books", fields: [], version: 2, status: "active" };
test("collection list and entry resolve a loaded type and a slug to different versioned targets", async () => {
  function List() { useWiredCollectionEntries({ contentTypeKey: "books" }); return null; }
  function Entry() { useWiredCollectionEntryEditor({ contentTypeKey: "books", entryId: "sea" }); return null; }
  const entry = { id: "e1", type: "books", slug: "sea", title: secret, fieldsJson: {}, status: "draft", version: 8 };
  const reply = (url: string) => ({ items: url.includes("content-types") ? [type] : [entry] });
  const list = mount("/collections/books", <List />, reply);
  expect(await list.panel()).toMatchObject({ kind: "collection_content_type", id: "books", version: 2 });
  list.view.unmount();
  expect(await list.read()).not.toHaveProperty("panel");
  const editor = mount("/collections/books/sea", <Entry />, reply);
  expect(await editor.panel()).toMatchObject({ kind: "collection_entry", contentTypeKey: "books", id: "e1", version: 8, status: "draft" });
  window.history.replaceState(null, "", "/admin/collections/books/another");
  expect(await editor.read()).not.toHaveProperty("panel");
});

test("menu order is live, nested and redacted, and a prepared move cannot replay or cross sessions", async () => {
  function Menu() { useRouteGuardedMenuEditor({ menuId: "main" }); return null; }
  const target = { kind: "url", href: secret };
  const items = [{ id: "root", target, children: [{ id: "a", target }, { id: "b", target }] }];
  const session = mount("/menus/main", <Menu />, () => ({ menu: { id: "m1", slug: "main", title: secret, items, version: 5 } }));
  const first = await session.panel();
  expect(first).toMatchObject({ id: "m1", kind: "menu", version: 5, order: [{ id: "root", children: [{ id: "a" }, { id: "b" }] }] });
  const input = { id: "m1", expectedSavedVersion: 5, expectedDraftRevision: first.draftRevision, action: "move", itemId: "b", direction: "up" };
  const stale = await session.prepare(input);
  session.rebind();
  expect(stale()).toMatchObject({ status: "stale", guidance: expect.stringContaining("get_page_context") });
  await session.panel();
  const commit = await session.prepare(input);
  act(() => { expect(commit()).toMatchObject({ status: "moved" }); });
  const next = await session.panel();
  expect(next.order).toEqual([{ id: "root", children: [{ id: "b" }, { id: "a" }] }]);
  expect(next.draftRevision).not.toBe(first.draftRevision);
  expect((await session.prepare(input))()).toMatchObject({ status: "stale" });
});

test("template context includes the saved version without HTML or preview values", async () => {
  function Email() { useWiredEmailTemplateEditor({ id: "welcome" }); return null; }
  const session = mount("/email/templates/welcome", <Email />, () => ({ id: "welcome", name: "Welcome", version: 7, html: secret, fields: [], undeclaredFields: [] }));
  expect(await session.panel()).toMatchObject({ kind: "email_template", id: "welcome", version: 7 });
});

test("an empty delivery log still resolves the exact subscription, never its URL or signing data", async () => {
  function Log() { useWiredIntegrationDeliveries({ subscriptionId: "sub2" }); return null; }
  const session = mount("/addons/integrations/sub2", <Log />, url => url.endsWith("deliveries") ? { deliveries: [] } :
    { subscriptions: [{ id: "sub1", version: 4 }, { id: "sub2", version: 6, status: "paused", targetUrl: secret, secretVersion: 9 }] });
  expect(await session.panel()).toEqual({ kind: "webhook_subscription", id: "sub2", version: 6, status: "paused" });
});

function modulePage(child: ReactNode) {
  const formsApi = createMemoryFormsApi({}, { submissions: [
    { id: "s2", formDefinitionId: "f1", data: { name: "Selected answer" }, sourceIp: "", submittedAt: updatedAt },
  ], forms: [{ id: "f1", name: "Contact", slug: "contact", version: 3,
    fields: [], notify: { enabled: true, recipients: [secret] }, status: "active", createdAt: updatedAt, updatedAt }] });
  const widget = { id: "w1", workspaceId: "ws", slug: "note", title: "Note", status: "active", widgetType: "text", config: { body: secret }, updatedAt, version: 4 };
  const widgetsApi = createMemoryWidgetsApi({ widgets: [widget], areas: { footer: {
    area: { id: "area", workspaceId: "ws", regionKey: "footer", updatedAt, version: 2 },
    placements: ["p1", "p2"].map(placementId => ({ placementId, widgetEntryId: "w1", enabled: true, broken: false, widgetType: "text", widgetTitle: "Note" })),
  } } });
  const scope = createHostAdminScope({ permissions: ["*"], useAdminLocaleHook }, {
    formsPorts: { formsApi, formsCatalog, formsTrash: formsApi.trash }, widgetsPorts: { widgetsApi },
  });
  scopes.push(scope);
  return <AdminModulesContext.Provider value={scope}>{child}</AdminModulesContext.Provider>;
}

test.each(["fields", "submissions"] as const)("form %s tab resolves the same saved definition", async tab => {
  const session = mount("/forms/contact" + (tab === "fields" ? "" : "/submissions"),
    modulePage(<FormEditor formId="contact" tab={tab} {...formsMount({ useAdminLocaleHook })} />));
  // The panel query is meaningful once the lazy editor module has been mounted.
  await act(() => vi.dynamicImportSettled());
  expect(await session.panel()).toMatchObject({ kind: "form_definition", id: "f1", version: 3, status: "active" });
});

test("widget context projects its saved ID without config", async () => {
  const session = mount("/widgets/w1", modulePage(<WidgetInstanceEditor widgetId="w1" widgetType={null} {...widgetsMount({ useAdminLocaleHook })} />));
  expect(await session.panel()).toMatchObject({ kind: "widget_instance", id: "w1", version: 4 });
});

test("region moves distinguish repeat placements and re-read the live order after each change", async () => {
  const session = mount("/widgets/regions/footer", modulePage(<WidgetRegionEditor regionKey="footer" {...widgetsMount({ useAdminLocaleHook })} />));
  const first = await session.panel();
  expect(first).toMatchObject({ kind: "widget_region", id: "area", regionKey: "footer", version: 2,
    placements: [{ placementId: "p1", widgetEntryId: "w1" }, { placementId: "p2", widgetEntryId: "w1" }] });
  screen.getByRole("button", { name: "Move up: Note (2)" }).focus();
  expect(await session.panel()).toHaveProperty("selectedPlacementId", "p2");
  const input = { id: "area", expectedSavedVersion: 2, expectedDraftRevision: first.draftRevision, action: "move", itemId: "p2", direction: "up" };
  const commit = await session.prepare(input);
  act(() => { expect(commit()).toMatchObject({ status: "moved" }); });
  expect((await session.panel()).placements).toMatchObject([{ placementId: "p2" }, { placementId: "p1" }]);
  expect((await session.prepare(input))()).toMatchObject({ status: "stale" });
});

test("pressing a placement's title selects it and marks that row only", async () => {
  const session = mount("/widgets/regions/footer", modulePage(<WidgetRegionEditor regionKey="footer" {...widgetsMount({ useAdminLocaleHook })} />));
  await session.panel();
  const rows = document.querySelectorAll(".menu-item-row");
  fireEvent.click(rows[1]!.querySelector("span")!);
  expect(await session.panel()).toHaveProperty("selectedPlacementId", "p2");
  fireEvent.click(rows[0]!.querySelector("span")!);
  expect(await session.panel()).toHaveProperty("selectedPlacementId", "p1");
  expect([...rows].map(row => row.getAttribute("aria-current"))).toEqual(["true", null]);
});

test("a submission link opens the detail once and Back returns to the list", async () => {
  mount("/forms/contact/submissions?submission=s2",
    modulePage(<FormEditor formId="contact" tab="submissions" {...formsMount({ useAdminLocaleHook })} />));
  const back = await screen.findByRole("button", { name: "Back to submissions" });
  expect(screen.getByText("Selected answer")).toBeInTheDocument();
  fireEvent.click(back);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Back to submissions" })).toBeNull());
});
