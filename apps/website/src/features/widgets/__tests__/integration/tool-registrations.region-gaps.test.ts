import { READ_ONLY_WIDGET_POST_WRITES } from "../../deps.js";
import assert from "node:assert/strict";
import test from "node:test";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import { InMemoryEntryRefsRepo } from "@jini-ai/cms/widgets";
import { InMemoryContentTypeRepo } from "@jini-ai/cms/content-types";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { memoryWidgetTrash } from "../support/memory-widget-trash.js";
import { InMemoryPostRepo } from "#src/features/post/index";
import { PRE_AUTHORIZED } from "@jini-ai/cms/widgets";
import { areaDocWithPlacements, buildWidgetAreaFieldsJson, buildWidgetInstanceFieldsJson, parseWidgetAreaPayload, parseWidgetInstancePayload } from "@jini-ai/cms/widgets";
import { InMemoryWidgetRegionBindingRepo } from "@jini-ai/cms/widgets";
import { buildWidgetsRegistrations } from "../../tool-registrations.js";
import type { WidgetsRouteDeps } from "../../deps.js";
import { WIDGET_AREA_CONTENT_TYPE } from "@jini-ai/cms/widgets";

/**
 * @file Closes the region/placement request-shape and defensive-lookup gaps that are unique to
 * `tool-registrations.ts` itself — logic that does not live in `Jini/packages/cms/src/widgets/region-area-service.ts` or the
 * admin HTTP routes, so it is not exercised by `region-area-service.integration.test.ts` or
 * `admin-widgets-routes.test.ts` even though both touch adjacent code:
 *
 * - `widgets_set_region_placements`' own request-shape validation (malformed placement objects,
 *   non-boolean `enabled`, and same-request duplicate `placementId`s) runs BEFORE
 *   `mutateWidgetAreaPlacements` is ever called — it is this file's own loop (tool-registrations.ts,
 *   `seenIds`), not the domain function's REQ-16 widget-existence check.
 * - `widgets_list_regions`' `placementCount` falls back to `0` when a binding's `areaEntryId` no
 *   longer resolves to a real entry — a defensive branch, not a happy-path one.
 * - `resolveWidgetPlacementView`'s `broken` flag (surfaced via `widgets_get_region`) has three
 *   independent ways to become `true`: the referenced widget is gone, it exists but is the wrong
 *   entry type, or it exists but its own payload status is not `active` (a legacy `purged`/`trash`
 *   status an older build wrote; the Trash itself hides the entry, which is the "gone" case).
 *
 * Real in-memory adapters throughout, mirroring `tool-registrations.widgets-contracts.test.ts`'s own
 * discipline (Constitution Article V) — this file additionally imports `PRE_AUTHORIZED` rather than
 * a hand-rolled allow-everything stub, since the exact authorize() shape does not matter for any
 * assertion here.
 */

const WORKSPACE_ID = "ws-region-gaps";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-08-20T00:00:00.000Z";

function makeDeps(): WidgetsRouteDeps {
  let counter = 0;
  const widgetTrash = memoryWidgetTrash();
  return {
    workspaceId: WORKSPACE_ID,
    clock: { nowMs: () => Date.parse(NOW) },
    idGen: { newId: () => `id-${++counter}` },
    outbox: { enqueue: async () => undefined } as unknown as WidgetsRouteDeps["outbox"],
    entryRepo: widgetTrash.entryRepo,
    removeWidget: widgetTrash.remove,
    contentTypeRepo: new InMemoryContentTypeRepo(),
    entryRefsRepo: new InMemoryEntryRefsRepo(),
    widgetBindingRepo: new InMemoryWidgetRegionBindingRepo(),
    postRepo: new InMemoryPostRepo({}),
    widgetPostWrites: READ_ONLY_WIDGET_POST_WRITES,
    forgetRemovedPost: async () => {},
    changeSets: new InMemoryChangeSetRepo(),
    pluginBeforeSaveHook: undefined as unknown as WidgetsRouteDeps["pluginBeforeSaveHook"],
    authorize: PRE_AUTHORIZED,
  };
}

function executionContext(input: Record<string, unknown>): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function wired(toolId: string, deps: WidgetsRouteDeps): ToolRegistration {
  const found = buildWidgetsRegistrations(deps).find((r) => r.descriptor.id === toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

/**
 * Trashes one instance through the real `widgets_trash_instance` tool. Since 6eac86229 (2026-10-01,
 * "confirm destructive and protected actions only") a reversible trash runs without a confirmation
 * card, so the call itself must report the trash; the earlier card-and-confirm dance is gone.
 */
async function trashInstance(deps: WidgetsRouteDeps, widgetInstanceId: string): Promise<unknown> {
  const result = await wired("widgets_trash_instance", deps).handler(executionContext({ widgetInstanceId }));
  assert.equal((result as { trashed?: unknown }).trashed, true);
  return result;
}

async function createInstance(deps: WidgetsRouteDeps, title = "Note"): Promise<{ id: string; version: number }> {
  const out = (await wired("widgets_create_instance", deps).handler(
    executionContext({ widgetType: "text", title, config: { body: "hi" } })
  )) as { instance: { id: string; version: number } };
  return out.instance;
}

async function bindRegion(deps: WidgetsRouteDeps, regionKey = "footer"): Promise<{ areaEntryId: string; version: number }> {
  const out = (await wired("widgets_bind_region", deps).handler(executionContext({ regionKey }))) as {
    area: { id: string; version: number };
  };
  return { areaEntryId: out.area.id, version: out.area.version };
}

/**
 * Writes a placement into an area entry's `doc` DIRECTLY via `entryRepo.save`, bypassing
 * `mutateWidgetAreaPlacements` (and therefore REQ-16's widget-existence/type check) entirely.
 *
 * This is deliberate, not a workaround: REQ-16 already refuses a dangling or wrong-type
 * `widgetEntryId` at WRITE time (confirmed empirically — attempting this through
 * `widgets_set_region_placements` throws `WidgetInstanceNotFoundError` before anything is stored),
 * so `resolveWidgetPlacementView`'s "missing widget" / "wrong type" `broken` branches can only ever
 * be reached by a row that became invalid AFTER a valid placement (a hard delete outside the normal
 * soft-delete write paths, or an unrelated write corrupting the row) — the same class of defensive
 * gap the file's own "Fable adversarial-review fix" tests elsewhere in this suite target.
 */
async function injectPlacementDirectly(
  deps: WidgetsRouteDeps,
  areaEntryId: string,
  placement: { placementId: string; widgetEntryId: string; enabled: boolean }
): Promise<void> {
  const areaEntry = await deps.entryRepo.findById({ workspaceId: WORKSPACE_ID, id: areaEntryId });
  assert.ok(areaEntry, "expected the area entry to already exist");
  const payload = parseWidgetAreaPayload({ fieldsJson: areaEntry.fieldsJson });
  const nextDoc = areaDocWithPlacements({ doc: payload.doc, placements: [placement] });
  await deps.entryRepo.save({
    ...areaEntry,
    fieldsJson: buildWidgetAreaFieldsJson({ payload: { regionKey: payload.regionKey, doc: nextDoc } }),
    version: areaEntry.version + 1,
  });
}

// ---------------------------------------------------------------------------
// widgets_set_region_placements: this file's OWN request-shape validation
// ---------------------------------------------------------------------------

test("widgets_set_region_placements: two placements in the SAME payload sharing a placementId are rejected before any write, with the offending id named", async () => {
  const deps = makeDeps();
  const widget = await createInstance(deps);
  const region = await bindRegion(deps);

  await assert.rejects(
    wired("widgets_set_region_placements", deps).handler(
      executionContext({
        regionKey: "footer",
        baseVersion: region.version,
        placements: [
          { placementId: "dup-1", widgetEntryId: widget.id, enabled: true },
          { placementId: "dup-1", widgetEntryId: widget.id, enabled: false },
        ],
      })
    ),
    (err: unknown) => err instanceof Error && err.message === "duplicate placementId 'dup-1'"
  );
});

test("widgets_set_region_placements: a non-object placement entry is rejected with the exact 'each placement must be an object' message", async () => {
  const deps = makeDeps();
  await bindRegion(deps);

  await assert.rejects(
    wired("widgets_set_region_placements", deps).handler(
      executionContext({ regionKey: "footer", baseVersion: 1, placements: ["not-an-object"] })
    ),
    (err: unknown) => err instanceof Error && err.message === "each placement must be an object"
  );
});

test("widgets_set_region_placements: a placement with a non-boolean 'enabled' is rejected with the exact message", async () => {
  const deps = makeDeps();
  const widget = await createInstance(deps);
  await bindRegion(deps);

  await assert.rejects(
    wired("widgets_set_region_placements", deps).handler(
      executionContext({
        regionKey: "footer",
        baseVersion: 1,
        placements: [{ placementId: "p-1", widgetEntryId: widget.id, enabled: "yes" }],
      })
    ),
    (err: unknown) => err instanceof Error && err.message === "each placement's 'enabled' must be a boolean"
  );
});

test("widgets_set_region_placements: an omitted placementId is auto-assigned via idGen rather than rejected", async () => {
  const deps = makeDeps();
  const widget = await createInstance(deps);
  const region = await bindRegion(deps);

  let generated = 0;
  deps.idGen = { newId: () => `generated-placement-${++generated}` };

  const out = (await wired("widgets_set_region_placements", deps).handler(
    executionContext({
      regionKey: "footer",
      baseVersion: region.version,
      placements: [{ widgetEntryId: widget.id, enabled: true }, { widgetEntryId: widget.id, enabled: false }],
    })
  )) as { area: { version: number } };
  assert.equal(out.area.version, region.version + 1);
  const stored = await deps.entryRepo.findById({ workspaceId: WORKSPACE_ID, id: region.areaEntryId });
  assert.ok(stored);
  assert.deepEqual(parseWidgetAreaPayload({ fieldsJson: stored.fieldsJson }).doc.placements, [
    { placementId: "generated-placement-1", widgetEntryId: widget.id, enabled: true },
    { placementId: "generated-placement-2", widgetEntryId: widget.id, enabled: false },
  ]);
});

test("widgets_set_region_placements: an unbound regionKey is rejected with WidgetAreaNotFoundError, distinct from the malformed-shape errors above", async () => {
  const deps = makeDeps();
  await assert.rejects(
    wired("widgets_set_region_placements", deps).handler(
      executionContext({ regionKey: "sidebar", baseVersion: 1, placements: [] })
    ),
    // Reclassified by `toModelFacingWidgetsError` (`tool-registrations.ts`) so this typed not-found
    // reaches the model as a 400 rather than a redacted 500 — see that function's doc comment.
    (err: unknown) => err instanceof Error && err.name === "ToolInputError" && /^WIDGETS_AREA_NOT_FOUND: region 'sidebar' is not bound$/.test(err.message)
  );
});

// ---------------------------------------------------------------------------
// widgets_list_regions: placementCount's defensive fallback
// ---------------------------------------------------------------------------

test("widgets_list_regions: a binding whose areaEntryId no longer resolves to a real entry reports placementCount 0 rather than throwing", async () => {
  const deps = makeDeps();
  // A binding pointing at an area entry id that was never actually created — simulates the area
  // row having been deleted out from under an otherwise-live binding.
  deps.widgetBindingRepo = new InMemoryWidgetRegionBindingRepo([
    { workspaceId: WORKSPACE_ID, regionKey: "footer", areaEntryId: "dangling-area-id", updatedAt: NOW },
  ]);

  const out = (await wired("widgets_list_regions", deps).handler(executionContext({}))) as {
    regions: Array<{ regionKey: string; placementCount: number }>;
  };
  assert.equal(out.regions.length, 1);
  assert.equal(out.regions[0].regionKey, "footer");
  assert.equal(out.regions[0].placementCount, 0);
});

test("widgets_list_regions: a real, bound area with placements reports its actual placementCount, not the fallback", async () => {
  const deps = makeDeps();
  const widget = await createInstance(deps);
  const region = await bindRegion(deps);
  await wired("widgets_set_region_placements", deps).handler(
    executionContext({
      regionKey: "footer",
      baseVersion: region.version,
      placements: [{ placementId: "p-1", widgetEntryId: widget.id, enabled: true }],
    })
  );

  const out = (await wired("widgets_list_regions", deps).handler(executionContext({}))) as {
    regions: Array<{ regionKey: string; placementCount: number }>;
  };
  assert.equal(out.regions[0].placementCount, 1);
});

// ---------------------------------------------------------------------------
// resolveWidgetPlacementView (via widgets_get_region): the three independent ways `broken` becomes true
// ---------------------------------------------------------------------------

test("widgets_get_region: a placement whose widgetEntryId no longer resolves to any entry resolves broken:true with null title/type", async () => {
  const deps = makeDeps();
  const region = await bindRegion(deps);
  // REQ-16 refuses a dangling widgetEntryId at write time (see injectPlacementDirectly's own doc),
  // so this bypasses the tool's write path entirely to simulate the row having gone missing AFTER
  // a valid placement.
  await injectPlacementDirectly(deps, region.areaEntryId, { placementId: "p-missing", widgetEntryId: "does-not-exist", enabled: true });

  const out = (await wired("widgets_get_region", deps).handler(executionContext({ regionKey: "footer" }))) as {
    placements: Array<{ placementId: string; widgetTitle: string | null; widgetType: string | null; broken: boolean }>;
  };
  assert.deepEqual(out.placements, [
    { placementId: "p-missing", widgetEntryId: "does-not-exist", enabled: true, widgetTitle: null, widgetType: null, broken: true },
  ]);
});

test("widgets_get_region: a placement referencing an entry of the WRONG type (a widget_area, not a widget instance) resolves broken:true and widgetType:null, even though the entry itself resolves (title still surfaces from it)", async () => {
  const deps = makeDeps();
  const region = await bindRegion(deps);
  // The area entry itself is a real row of a real type — just not `WIDGET_CONTENT_TYPE` — proving
  // the type check, not merely existence, gates `widgetType`/`broken`; `widgetTitle` comes from the
  // resolved entry regardless of type (`widget?.title`), so it is NOT null here. Injected directly
  // for the same REQ-16 reason as the "missing" case above.
  const areaEntry = await deps.entryRepo.findById({ workspaceId: WORKSPACE_ID, id: region.areaEntryId });
  assert.ok(areaEntry);
  assert.equal(areaEntry.type, WIDGET_AREA_CONTENT_TYPE);
  await injectPlacementDirectly(deps, region.areaEntryId, { placementId: "p-wrong-type", widgetEntryId: region.areaEntryId, enabled: true });

  const out = (await wired("widgets_get_region", deps).handler(executionContext({ regionKey: "footer" }))) as {
    placements: Array<{ broken: boolean; widgetTitle: string | null; widgetType: string | null }>;
  };
  assert.equal(out.placements[0].broken, true);
  assert.equal(out.placements[0].widgetType, null);
  assert.equal(out.placements[0].widgetTitle, areaEntry.title);
});

test("widgets_get_region: a trashed widget instance resolves broken:true with no title/type (the Trash hides the entry from every read)", async () => {
  const deps = makeDeps();
  const widget = await createInstance(deps, "Trashed Note");
  const region = await bindRegion(deps);
  await wired("widgets_set_region_placements", deps).handler(
    executionContext({
      regionKey: "footer",
      baseVersion: region.version,
      placements: [{ placementId: "p-trashed", widgetEntryId: widget.id, enabled: true }],
    })
  );
  await trashInstance(deps, widget.id);

  const out = (await wired("widgets_get_region", deps).handler(executionContext({ regionKey: "footer" }))) as {
    placements: Array<{ broken: boolean; widgetTitle: string | null; widgetType: string | null }>;
  };
  assert.equal(out.placements[0].broken, true);
  // A trashed entry reads as missing (entries.deleted_at), so there is no title/type to surface;
  // the placement itself stays, ready for a restore.
  assert.equal(out.placements[0].widgetTitle, null);
  assert.equal(out.placements[0].widgetType, null);
});

test("widgets_get_region: a widget whose payload still carries a legacy non-active status resolves broken:true with its title/type surfaced", async () => {
  const deps = makeDeps();
  const widget = await createInstance(deps, "Legacy Purged Note");
  const region = await bindRegion(deps);
  await wired("widgets_set_region_placements", deps).handler(
    executionContext({
      regionKey: "footer",
      baseVersion: region.version,
      placements: [{ placementId: "p-legacy", widgetEntryId: widget.id, enabled: true }],
    })
  );
  // What an older build's "delete permanently" left behind: the row stays, its payload says purged.
  const entry = await deps.entryRepo.findById({ workspaceId: WORKSPACE_ID, id: widget.id });
  assert.ok(entry);
  const payload = parseWidgetInstancePayload({ fieldsJson: entry.fieldsJson });
  await deps.entryRepo.save({ ...entry, fieldsJson: buildWidgetInstanceFieldsJson({ payload: { ...payload, status: "purged" } }), version: entry.version + 1 });

  const out = (await wired("widgets_get_region", deps).handler(executionContext({ regionKey: "footer" }))) as {
    placements: Array<{ broken: boolean; widgetTitle: string | null; widgetType: string | null }>;
  };
  assert.equal(out.placements[0].broken, true, "a non-active payload status alone must mark the placement broken");
  assert.equal(out.placements[0].widgetTitle, "Legacy Purged Note");
  assert.equal(out.placements[0].widgetType, "text");
});

test("widgets_get_region: a live, active placement resolves broken:false with its real title/type", async () => {
  const deps = makeDeps();
  const widget = await createInstance(deps, "Live Note");
  const region = await bindRegion(deps);
  await wired("widgets_set_region_placements", deps).handler(
    executionContext({
      regionKey: "footer",
      baseVersion: region.version,
      placements: [{ placementId: "p-live", widgetEntryId: widget.id, enabled: true }],
    })
  );

  const out = (await wired("widgets_get_region", deps).handler(executionContext({ regionKey: "footer" }))) as {
    placements: Array<{ broken: boolean; widgetTitle: string | null; widgetType: string | null }>;
  };
  assert.deepEqual(out.placements[0], { placementId: "p-live", widgetEntryId: widget.id, enabled: true, widgetTitle: "Live Note", widgetType: "text", broken: false });
});

test("widgets_get_region: an unbound regionKey is rejected with WidgetAreaNotFoundError", async () => {
  const deps = makeDeps();
  await assert.rejects(
    wired("widgets_get_region", deps).handler(executionContext({ regionKey: "nonexistent" })),
    // Reclassified by `toModelFacingWidgetsError` (`tool-registrations.ts`) — see the sibling
    // `widgets_set_region_placements` test above for why the name/message shape changed.
    (err: unknown) => err instanceof Error && err.name === "ToolInputError" && /^WIDGETS_AREA_NOT_FOUND: region 'nonexistent' is not bound$/.test(err.message)
  );
});

test("widgets_get_region and widgets_set_region_placements accept the area id that widgets_list_regions lists, as well as the region key", async () => {
  const deps = makeDeps();
  const widget = await createInstance(deps, "By id");
  const region = await bindRegion(deps);
  const listed = (await wired("widgets_list_regions", deps).handler(executionContext({}))) as { regions: Array<{ regionKey: string; areaEntryId: string }> };
  assert.deepEqual(listed.regions.map(({ regionKey, areaEntryId }) => ({ regionKey, areaEntryId })), [{ regionKey: "footer", areaEntryId: region.areaEntryId }]);

  const byKey = (await wired("widgets_get_region", deps).handler(executionContext({ regionKey: "footer" }))) as { area: { id: string; regionKey: string } };
  const byId = (await wired("widgets_get_region", deps).handler(executionContext({ regionKey: region.areaEntryId }))) as { area: { id: string; regionKey: string } };
  assert.deepEqual(byId.area, byKey.area, "the listed area id reads the same region as its key, not WIDGETS_AREA_NOT_FOUND");

  await wired("widgets_set_region_placements", deps).handler(executionContext({
    regionKey: region.areaEntryId, baseVersion: region.version, placements: [{ placementId: "p-by-id", widgetEntryId: widget.id, enabled: true }],
  }));
  const after = (await wired("widgets_get_region", deps).handler(executionContext({ regionKey: "footer" }))) as { placements: Array<{ placementId: string }> };
  assert.deepEqual(after.placements.map(({ placementId }) => placementId), ["p-by-id"], "a write addressed by area id lands on the region");
});

test('placement content rejects null, arrays and scalars before binding lookup', async () => {
  for (const content of [null, [], 'text', 1, false]) {
    await assert.rejects(wired('widgets_set_region_placements', makeDeps()).handler(executionContext({ regionKey: 'unbound', baseVersion: 1, placements: [{ placementId: 'p', widgetEntryId: 'w', enabled: true, content }] })), { message: 'placement content must be an object' });
  }
});

test('placement normalization preserves object content and regenerates empty or non-string IDs', async () => {
  const deps = makeDeps();
  const widget = await createInstance(deps);
  const region = await bindRegion(deps);
  let generated = 0;
  deps.idGen = { newId: () => `slot-${++generated}` };
  const content = { label: 'override' };
  await wired('widgets_set_region_placements', deps).handler(executionContext({ regionKey: 'footer', baseVersion: region.version, placements: [
    { placementId: '', widgetEntryId: widget.id, enabled: false, content, ignored: true },
    { placementId: 7, widgetEntryId: widget.id, enabled: true },
  ] }));
  const stored = await deps.entryRepo.findById({ workspaceId: WORKSPACE_ID, id: region.areaEntryId });
  assert.ok(stored);
  assert.deepEqual(parseWidgetAreaPayload({ fieldsJson: stored.fieldsJson }).doc.placements, [
    { placementId: 'slot-1', widgetEntryId: widget.id, enabled: false, content },
    { placementId: 'slot-2', widgetEntryId: widget.id, enabled: true },
  ]);
});

test('widgets_get_region surfaces a placement content override only on the placement that has one', async () => {
  const deps = makeDeps();
  const widget = await createInstance(deps, 'Overridden Note');
  const region = await bindRegion(deps);
  const content = { label: 'override' };
  await wired('widgets_set_region_placements', deps).handler(executionContext({ regionKey: 'footer', baseVersion: region.version, placements: [
    { placementId: 'with-content', widgetEntryId: widget.id, enabled: true, content },
    { placementId: 'without-content', widgetEntryId: widget.id, enabled: false },
  ] }));

  const out = (await wired('widgets_get_region', deps).handler(executionContext({ regionKey: 'footer' }))) as {
    placements: Array<Record<string, unknown>>;
  };
  assert.deepEqual(out.placements, [
    { placementId: 'with-content', widgetEntryId: widget.id, enabled: true, content, widgetTitle: 'Overridden Note', widgetType: 'text', broken: false },
    { placementId: 'without-content', widgetEntryId: widget.id, enabled: false, widgetTitle: 'Overridden Note', widgetType: 'text', broken: false },
  ]);
  assert.equal('content' in out.placements[1], false);
});
