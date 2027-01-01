import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { scanEmbedMarkers } from "@jini-ai/cms/widgets/markers";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { buildWidgetsRegistrations } from "../tool-registrations.js";

const block = { widgetType: "media", title: "Hours", reusableBlock: true, config: { mode: "html", html: "<h2>Hours</h2>" } };

function fixture() {
  const deps = createRouteDeps();
  const denied = new Set<string>();
  deps.authorize = async ({ permission }) => denied.has(permission)
    ? { allowed: false, reason: "insufficient_permission" } : { allowed: true, reason: "matched" };
  const tools = buildWidgetsRegistrations(deps);
  const call = async (id: string, input: unknown) => {
    const tool = tools.find(t => t.descriptor.id === id);
    assert.ok(tool, "The block tool should be registered");
    assert.equal(tool.descriptor.requiresConfirmation, undefined);
    return await tool.handler({ executionId: "exec", principal: { id: "owner" }, run: { id: "run" },
      input, signal: new AbortController().signal }) as { instance: { id: string; slug: string }; placementId: string; entryVersion: number };
  };
  const hostEntryId = randomUUID();
  const page = () => deps.postRepo.findById({ workspaceId: deps.workspaceId, id: hostEntryId });
  const seed = (bodyHtml: string | null) => deps.postRepo.save({
    id: hostEntryId, title: "Hours", slug: "hours", workspaceId: deps.workspaceId, status: "draft",
    bodyJson: { type: "doc", content: [] }, bodyFormat: bodyHtml ? "html" : "doc", bodyHtml,
    kind: "page", updatedAt: deps.clock.nowIso(), version: 1, deletedAt: null,
  });
  return { call, denied, hostEntryId, seed, page };
}

test("assistant saves named HTML through the block validator and widget create permission", async () => {
  const { call, denied } = fixture();
  denied.add("widgets.create");
  await assert.rejects(call("widgets_create_instance", block));
  denied.clear();
  const { instance } = await call("widgets_create_instance", block);
  assert.match(instance.slug, /^reusable-block-/);
  assert.equal("workspaceId" in instance, false);
  await assert.rejects(call("widgets_create_instance", { ...block, config: { mode: "html", html: '<div data-widget-embed="x"></div>' } }));
});

test("assistant separates only the chosen rich-text placement", async () => {
  const { call, denied, seed, page, hostEntryId } = fixture();
  await seed(null);
  const { instance } = await call("widgets_create_instance", block);
  const place = (baseVersion: number, separate?: object) => call("widgets_insert_embed",
    { hostEntryId, widgetEntryId: instance.id, baseVersion, separate });
  const first = await place(1);
  const second = await place(first.entryVersion);
  const target = { placementId: first.placementId };
  for (const permission of ["widgets.read", "widgets.place", "widgets.create"]) {
    denied.add(permission);
    await assert.rejects(place(second.entryVersion, target));
    denied.clear();
  }
  await assert.rejects(place(first.entryVersion, target));
  assert.equal((await page())?.version, second.entryVersion);
  const copy = await place(second.entryVersion, target);
  assert.notEqual(copy.instance.id, instance.id);
  const body = JSON.stringify((await page())?.bodyJson);
  assert.ok(body.includes(copy.instance.id) && body.includes(instance.id), "The page should reference the original and independent copy");
  assert.equal(copy.placementId, first.placementId);
});

test("assistant separates an HTML occurrence with page edit and widget read permissions", async () => {
  const { call, denied, seed, page, hostEntryId } = fixture();
  const { instance } = await call("widgets_create_instance", block);
  const marker = '<div data-embed-config=\'{"type":"widget","id":"' + instance.id + '"}\'></div>';
  await seed(marker + marker);
  const place = (separate: object) => call("widgets_insert_embed", { hostEntryId, widgetEntryId: instance.id, baseVersion: 1, separate });
  for (const permission of ["pages.edit_html", "widgets.read"]) {
    denied.add(permission);
    await assert.rejects(place({ occurrence: 2 }));
    denied.clear();
  }
  await assert.rejects(place({ occurrence: 2, placementId: "other" }));
  assert.equal((await page())?.version, 1);
  denied.add("widgets.place");
  const saved = await place({ occurrence: 2 });
  assert.equal(saved.entryVersion, 2);
  const html = (await page())?.bodyHtml;
  assert.ok(html?.startsWith(marker), "The untouched marker should stay first");
  const markers = scanEmbedMarkers({ html: html ?? "" }).markers;
  assert.deepEqual(markers.map(m => m.type), ["widget", "media"]);
  assert.deepEqual(markers[1]?.config.content, block.config);
});
