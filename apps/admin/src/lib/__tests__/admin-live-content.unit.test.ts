import { matchesRecoveredDraft } from "../../hooks/use-standing-draft-autosave.hooks";
/** Batch 1, live editor context and recovered post Restore. */
import { expect, test, vi } from "vitest";
import { completeAdminContentResponse, createAdminContentExecutors, locateContent, prepareRecoveredPostRestore } from "../admin-live-content";

test("page context reads the current selection and rejects an editor from another route", async () => {
  let route = "/posts/a";
  let selection = "before send";
  const execute = createAdminContentExecutors({
    readScreen: () => ({ path: route, section: "posts" }),
    readEditor: () => ({ path: "/posts/a", id: "a", kind: "post", mode: "visual", savedVersion: 4,
      revision: "draft-1", readSelection: () => selection, locate: () => ({ status: "missing" }) }),
    readPath: () => route,
    isAttached: () => true,
  });
  selection = "after send";
  expect(await execute.get_page_context("get_page_context", {})).toMatchObject({ editor: { selection: "after send" } });
  selection = "x".repeat(500);
  expect(await execute.get_page_context("get_page_context", {})).toMatchObject({ editor: { selection } });
  expect(await execute.get_page_context("get_page_context", {})).not.toHaveProperty("editor.selectionTruncated");
  selection += "y";
  expect(await execute.get_page_context("get_page_context", {})).toMatchObject({
    editor: { selection: "x".repeat(500), selectionTruncated: true },
  });
  route = "/posts/b";
  expect(await execute.get_page_context("get_page_context", {})).not.toHaveProperty("editor");
});

test("content locator returns every matching region and reports ambiguity", () => {
  expect(locateContent({ text: "headline", regions: [{ id: "a", text: "Headline" }, { id: "b", text: "A headline" }] }))
    .toMatchObject({ status: "ambiguous", matches: ["a", "b"] });
});

test("Restore preparation is effect-free and checks the token, principal and saved version at apply time", () => {
  const restore = vi.fn();
  let candidate = { id: "a", principal: "author", token: "draft-1", savedVersion: 4, dirty: false };
  const input = { id: "a", principal: "author", token: "draft-1", savedVersion: 4 };
  const prepare = () => prepareRecoveredPostRestore({ input, read: () => candidate, restore });
  const stale = prepare();
  expect(restore).not.toHaveBeenCalled();
  candidate = { ...candidate, principal: "other" };
  expect(stale()).toEqual({ status: "stale" });
  candidate = { ...candidate, principal: "author", savedVersion: 5 };
  expect(prepare()()).toEqual({ status: "stale" });
  candidate = { ...candidate, savedVersion: 4, dirty: true };
  expect(prepare()()).toEqual({ status: "human_review" });
  candidate = { ...candidate, dirty: false };
  expect(prepare()()).toEqual({ status: "restored" });
  expect(restore).toHaveBeenCalledOnce();
});

test("a prepared Restore is revoked when the authenticated frontend rebinds", async () => {
  let binding = "tab-one";
  const restore = vi.fn();
  const snapshot = { id: "a", principal: "author", token: "draft-one", savedVersion: 4, dirty: false };
  const execute = createAdminContentExecutors({
    readScreen: () => ({ path: "/posts/a", section: "posts" }),
    readEditor: () => ({ path: "/posts/a", id: "a", kind: "post", mode: "edit", savedVersion: 4,
      revision: "draft-body", readSelection: () => undefined, locate: () => ({ status: "missing" }),
      recovery: { snapshot, read: () => snapshot, verify: async () => true, restore } }),
    readPath: () => "/posts/a",
    isAttached: () => true,
    readBinding: () => binding,
  });
  const input = { id: "a", expectedDraftRevision: "draft-one", expectedSavedVersion: 4, action: "restore" };
  await execute.content_draft_state("content_draft_state", {});
  const output = await execute.content_draft_resolve("content_draft_resolve", input);
  expect(restore).not.toHaveBeenCalled();
  binding = "tab-two";
  expect(completeAdminContentResponse({ capabilityId: "content_draft_resolve", output })).toEqual({ status: "stale" });
  expect(restore).not.toHaveBeenCalled();
});

test("a newer cross-tab autosave invalidates the offered draft even at the same saved version", () => {
  const shown = { bodyFormat: "doc" as const, bodyJson: { type: "doc" }, title: "Original", slug: "a",
    savedAt: "2026-12-03T08:01:00.000Z", baseVersion: 4, savedByPrincipalId: "author" };
  const server = { ...shown, title: "New from another tab", savedAt: "2026-12-03T08:02:00.000Z" };
  expect(matchesRecoveredDraft({ shown, server, local: null, principal: "author" })).toBe(false);
});

test("a prepared placement move is refused after an operator edit, version change, navigation or detach", async () => {
  let path = "/widgets/regions/footer";
  let attached = true;
  let draftRevision = "order-1";
  let version = 2;
  const moved: string[] = [];
  const exec = createAdminContentExecutors({
    readScreen: () => ({ path, section: "widgets" }),
    readPath: () => path,
    readEditor: () => ({
      path: "/widgets/regions/footer", draftRevision,
      panel: { kind: "widget_region", regionKey: "footer", id: "area", version, placements: [
        { placementId: "first", widgetEntryId: "w", enabled: true }, { placementId: "last", widgetEntryId: "w", enabled: true },
      ] },
      move: ({ itemId }) => { moved.push(itemId); return true; },
    }),
    isAttached: () => attached,
  });
  const resolve = exec.content_draft_resolve;
  const read = exec.get_page_context;
  const input = { action: "move", id: "area", expectedSavedVersion: version, expectedDraftRevision: draftRevision, itemId: "last", direction: "up" };
  const capabilityId = "content_draft_resolve";
  const prepare = async () => {
    const output = await resolve(capabilityId, input);
    return () => completeAdminContentResponse({ capabilityId, output });
  };
  const refused = { status: "stale", guidance: expect.stringMatching(/get_page_context/) };
  expect((await prepare())()).toMatchObject(refused);
  await read("get_page_context", {});
  const changed = await prepare();
  draftRevision = "order-2";
  expect(changed()).toMatchObject(refused);
  draftRevision = "order-1";
  const saved = await prepare();
  version++;
  expect(saved()).toMatchObject(refused);
  version--;
  const navigated = await prepare();
  path = "/widgets/regions/header";
  expect(navigated()).toMatchObject(refused);
  path = "/widgets/regions/footer";
  const detached = await prepare();
  attached = false;
  expect(detached()).toMatchObject(refused);
  expect(moved).toEqual([]);
});
