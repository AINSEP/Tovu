import { buildConfirmedAssistantToolRegistrations } from "./fixtures/confirmed-registrations.js";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
/**
 * @file The published-contract half of the Widgets tool wiring — the sibling of
 * `tool-registrations.widgets-authorization.test.ts`, and the Widgets counterpart of
 * `tool-registrations.forms.test.ts`'s contract sections.
 *
 * Covers: catalog completeness/honesty about the one deliberate exclusion (purge), published
 * schema/description parity, the confirmation-transport guard, model-facing output projection, risk
 * metadata cross-checking, and a multi-tool workflow test proving several of these 12 tools compose
 * correctly in the sequence a real admin task would use (create a widget, bind a region, place the
 * widget into it, then read it back resolved) — not just that each tool works in isolation.
 *
 * Real in-memory adapters throughout (`TrashAwareInMemoryEntryRepo`, `InMemoryContentTypeRepo`,
 * `InMemoryEntryRefsRepo`, `InMemoryWidgetRegionBindingRepo`) — no mocking of the chokepoint itself,
 * per Constitution Article V (Integration-First Testing), mirroring
 * `widgets/__tests__/integration/*.test.ts`'s own discipline.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import { InMemoryEntryRefsRepo } from "@jini-ai/cms/widgets";
import { InMemoryContentTypeRepo, NoopContentTypeIndexProvisioner } from "@jini-ai/cms/content-types";
import { registerContentType } from "../../features/content-types/write-service.js";
import type { TrashAwareInMemoryEntryRepo } from "@jini-ai/cms/entries";
import { createEntry } from "@jini-ai/cms/entries";
import { PRE_AUTHORIZED } from "@jini-ai/cms/widgets";
import { type AgentToolDefinition } from "@jini-ai/core";
import { widgetsAgentToolCatalog } from "@jini-ai/cms/widgets";
import { InMemoryWidgetRegionBindingRepo } from "@jini-ai/cms/widgets";
import { memoryWidgetTrash } from "../../features/widgets/__tests__/support/memory-widget-trash.js";
import { assertRiskMetadataIsWirable } from "../tool-registrations.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { READ_ONLY_WIDGET_POST_WRITES } from "#src/features/widgets/deps";
import { InMemoryPostRepo } from "#src/features/post/index";
import { contributeWidgetsTools } from "../../features/widgets/tool-registrations.js";
import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { publishedCatalogDescriptor } from "./fixtures/published-catalog-descriptor.js";

const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


// Explicit contributor installation: see ../tool-contribution-registry.ts.
contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeWidgetsTools() });

const WORKSPACE_ID = "ws-widgets-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-07-29T00:00:00.000Z";
const HOST_CONTENT_TYPE = "article";

function fakeRouteDeps() {
  const widgetTrash = memoryWidgetTrash();
  const entryRepo = widgetTrash.entryRepo;
  const contentTypeRepo = new InMemoryContentTypeRepo();
  const entryRefsRepo = new InMemoryEntryRefsRepo();
  const widgetBindingRepo = new InMemoryWidgetRegionBindingRepo();
  const authorizeCalls: Array<Record<string, unknown>> = [];

  let counter = 0;
  const deps = {
    workspaceId: WORKSPACE_ID,
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW },
    idGen: { newId: () => `id-${++counter}` },
    outbox: { enqueue: async () => undefined },
    entryRepo,
    contentTypeRepo,
    entryRefsRepo,
    widgetBindingRepo,
    postRepo: new InMemoryPostRepo({}),
    widgetPostWrites: READ_ONLY_WIDGET_POST_WRITES,
    removeWidget: widgetTrash.remove,
    authorize: async (params: Record<string, unknown>) => {
      authorizeCalls.push(params);
      // Permission refusals are exercised by the sibling authorization suite.
      return { allowed: true, reason: "matched" };
    },
  };

  return { deps: deps as unknown as RegistryDepsWithoutLimiter, entryRepo, contentTypeRepo, entryRefsRepo, widgetBindingRepo, authorizeCalls };
}

function executionContext(input: Record<string, unknown>): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function catalogEntry(toolId: string): AgentToolDefinition {
  const entry = widgetsAgentToolCatalog.find((tool) => tool.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  return entry;
}

// widgets_get_instance/widgets_list_instances merge into content_read.widget_instance, and
// widgets_get_region/widgets_list_regions merge into content_read.widget_region (2026-09-08, see
// assistant/content-read-tool.ts). Neither collapsed id starts with "widgets_", so it is listed
// here explicitly rather than by prefix.
const WIDGETS_COLLAPSED_CONTENT_READ_IDS: ReadonlySet<string> = new Set(["content_read.widget_instance", "content_read.widget_region"]);

function widgetsRegistrations(deps: RegistryDepsWithoutLimiter): Map<string, ToolRegistration> {
  return new Map(
    buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions } })
      .filter((r) => r.descriptor.id.startsWith("widgets_") || WIDGETS_COLLAPSED_CONTENT_READ_IDS.has(r.descriptor.id))
      .map((r) => [r.descriptor.id, r]),
  );
}

function wired(toolId: string, deps: RegistryDepsWithoutLimiter): ToolRegistration {
  const found = widgetsRegistrations(deps).get(toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

/**
 * Trashes an instance through the real tool for workflow setup. Reversible Trash moves complete
 * in one call; this helper exercises the workflow rather than certifying a confirmation gate.
 */
async function trashInstance(deps: RegistryDepsWithoutLimiter, widgetInstanceId: string): Promise<{ trashed: boolean; cancelled: boolean }> {
  // Return summaries avoid parsing widget payloads, so corrupt instances can still be trashed.
  // See the widgets_trash_instance handler for its public result contract.
  return wired("widgets_trash_instance", deps).handler(executionContext({ widgetInstanceId })) as Promise<{ trashed: boolean; cancelled: boolean }>;
}

/** Seeds a 'text' widget instance through the real create tool, so tests operate on genuine domain output. */
async function seedInstance(deps: RegistryDepsWithoutLimiter, title = "Footer Note"): Promise<{ id: string; version: number }> {
  const out = (await wired("widgets_create_instance", deps).handler(
    executionContext({ widgetType: "text", title, config: { body: "hello" } }),
  )) as { instance: { id: string; version: number } };
  return out.instance;
}

/** Registers a non-widget host content type + creates one entry of it — the target for embed tests. Bypasses the tool layer deliberately: this is test SETUP for a capability (authoring an ordinary page/article entry) outside this task's scope, not a widgets tool under test. */
async function makeHostEntry(routeDeps: RegistryDepsWithoutLimiter): Promise<{ id: string; version: number }> {
  const ctDeps = {
    repo: routeDeps.contentTypeRepo,
    clock: { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => NOW },
    ids: routeDeps.idGen,
    authorize: PRE_AUTHORIZED,
    indexProvisioner: new NoopContentTypeIndexProvisioner(),
    outbox: { enqueue: async () => undefined },
  };
  const existing = await routeDeps.contentTypeRepo.findByKey({ workspaceId: WORKSPACE_ID, key: HOST_CONTENT_TYPE });
  if (!existing) {
    await registerContentType({ deps: ctDeps, input: { actorId: PRINCIPAL_ID, workspaceId: WORKSPACE_ID, key: HOST_CONTENT_TYPE, label: "Article", fields: [] } });
  }
  const created = await createEntry({
    deps: { entryRepo: routeDeps.entryRepo, contentTypeRepo: routeDeps.contentTypeRepo, clock: createFakeClock({ startIso: NOW }), ids: routeDeps.idGen, authorize: PRE_AUTHORIZED, outbox: { enqueue: async () => undefined } },
    input: {
      actorId: PRINCIPAL_ID,
      actor: { id: PRINCIPAL_ID, kind: "user" },
      workspaceId: WORKSPACE_ID,
      type: HOST_CONTENT_TYPE,
      slug: `host-${routeDeps.idGen.newId()}`,
      title: "Host Entry",
      fieldsJson: { ext: { site: {} } },
      bodyJson: { type: "doc", content: [] },
    },
  });
  if (!created.ok) throw created.error;
  return { id: created.value.entry.id, version: created.value.entry.version };
}

// ---------------------------------------------------------------------------
// 1. The catalog is complete and honest about what Widgets can do
// ---------------------------------------------------------------------------

test("exactly the 12 safe widgets operations are wired — no invented purge/force-delete tool", () => {
  const { deps } = fakeRouteDeps();
  // widgets_get_instance/widgets_list_instances -> content_read.widget_instance,
  // widgets_get_region/widgets_list_regions -> content_read.widget_region (2026-09-08 collapse) —
  // still 12 wired ids, 2 of them merged pairs under their new name.
  assert.deepEqual([...widgetsRegistrations(deps).keys()].sort(), [
    "content_read.widget_instance",
    "content_read.widget_region",
    "widgets_bind_region",
    "widgets_create_instance",
    "widgets_insert_embed",
    "widgets_remove_embed",
    "widgets_reorder_embeds",
    "widgets_set_region_placements",
    "widgets_trash_instance",
    "widgets_update_instance",
  ]);
});

test("no wired widgets tool is named or claims a purge/force-delete of a widget instance", () => {
  const { deps } = fakeRouteDeps();
  for (const [id, registration] of widgetsRegistrations(deps)) {
    const { description } = registration.descriptor;
    assert.ok(description, `'${id}' must carry a description`);
    assert.equal(/purge|force/i.test(id), false, `'${id}' must not be named for a purge/force-delete`);
    // Carve out negated clauses ("there is no purge/force-delete tool") AND legitimate mentions of
    // 'purged' as a filterable STATUS VALUE (widgets_list_instances' own "trashed/purged instances"
    // wording, describing what includeInactive surfaces — not a claim this tool purges anything).
    const claim = description
      .replace(/\b(never|no|not|cannot|can't|won't)\b[^.;—]*/gi, "")
      .replace(/trash(ed)?\/purged/gi, "");
    assert.equal(/force-delet/i.test(claim), false, `'${id}' must not claim a force-delete capability`);
    assert.equal(/\bpurges?\b/i.test(claim), false, `'${id}' must not claim it purges anything`);
  }
});

// ---------------------------------------------------------------------------
// 2. Published contracts
// ---------------------------------------------------------------------------

test("every wired Widgets registration publishes its catalog entry's inputSchema and description", () => {
  const { deps } = fakeRouteDeps();
  // Collapsed content_read.* ids excluded: their catalog entry lives in assistant/content-read-tool.ts,
  // not widgetsAgentToolCatalog — already cross-checked against ITS OWN catalog at construction time.
  for (const [id, registration] of widgetsRegistrations(deps)) {
    if (WIDGETS_COLLAPSED_CONTENT_READ_IDS.has(id)) continue;
    assert.ok(registration.descriptor.inputSchema, `${id} must publish an inputSchema`);
    assert.deepEqual(registration.descriptor.inputSchema, publishedCatalogDescriptor({ registration, entry: catalogEntry(id) }).inputSchema, `${id}'s published schema must be its catalog entry's, not a second copy`);
    assert.equal(registration.descriptor.description, publishedCatalogDescriptor({ registration, entry: catalogEntry(id) }).description);
  }
});

test("requiresConfirmation is unset on every wired Widgets tool", () => {
  const { deps } = fakeRouteDeps();
  for (const [id, registration] of widgetsRegistrations(deps)) {
    assert.equal(registration.descriptor.requiresConfirmation, undefined, `${id} must not request confirmation until a transport exists`);
  }
});

test("an unregistered widgetType is rejected with the schema attached for retry", async () => {
  const { deps } = fakeRouteDeps();
  const error = await wired("widgets_create_instance", deps)
    .handler(executionContext({ widgetType: "carousel", title: "Bad", config: {} }))
    .then(() => null, (e: unknown) => e as Error);

  assert.ok(error, "an unregistered widgetType must reject");
  assert.match(error.message, /will not resolve on retry without an input change/);
  assert.match(error.message, /"enum"/, "the published schema must travel with the failure");
});

test("an invalid config bag is rejected with the schema attached for retry", async () => {
  const { deps } = fakeRouteDeps();
  const error = await wired("widgets_create_instance", deps)
    .handler(executionContext({ widgetType: "text", title: "Bad Config", config: { wrongField: 1 } }))
    .then(() => null, (e: unknown) => e as Error);

  assert.ok(error, "an invalid config bag must reject");
  assert.match(error.message, /failed schema validation/);
  assert.match(error.message, /will not resolve on retry without an input change/);
  assert.match(error.message, /"widgetType"/, "the published schema must travel with the failure");
});

test("widgets_reorder_embeds rejects a count mismatch before writing anything", async () => {
  const { deps, entryRepo } = fakeRouteDeps();
  const host = await makeHostEntry(deps);
  const before = structuredClone(await entryRepo.findById({ workspaceId: WORKSPACE_ID, id: host.id }));
  await assert.rejects(
    () => wired("widgets_reorder_embeds", deps).handler(executionContext({ hostEntryId: host.id, baseVersion: host.version, orderedWidgetEntryIds: ["nonexistent"] })),
    /reorder must supply exactly one widgetEntryId per existing embed slot/,
  );
  assert.deepEqual(await entryRepo.findById({ workspaceId: WORKSPACE_ID, id: host.id }), before);
});

// ---------------------------------------------------------------------------
// 3. Output projection
// ---------------------------------------------------------------------------

test("a widgets_create_instance result is an explicit model-facing view: workspaceId dropped, id kept for follow-up calls", async () => {
  const { deps } = fakeRouteDeps();
  const created = (await wired("widgets_create_instance", deps).handler(executionContext({ widgetType: "text", title: "Footer Note", config: { body: "hi" } }))) as {
    instance: Record<string, unknown>;
  };

  assert.deepEqual(Object.keys(created.instance).sort(), ["config", "id", "slug", "status", "title", "version", "widgetType"]);
  assert.equal("workspaceId" in created.instance, false, "the agent is already scoped to one workspace it cannot change");
  assert.equal(created.instance.status, "active");
  assert.equal(created.instance.version, 1);
});

test("widgets_get_instance folds in the where-used disclosure, sourced from the real entry_refs index", async () => {
  const { deps } = fakeRouteDeps();
  const instance = await seedInstance(deps);
  const bound = (await wired("widgets_bind_region", deps).handler(executionContext({ regionKey: "footer" }))) as { area: { version: number } };
  await wired("widgets_set_region_placements", deps).handler(
    executionContext({ regionKey: "footer", baseVersion: bound.area.version, placements: [{ widgetEntryId: instance.id, enabled: true }] }),
  );

  const read = (await wired("content_read.widget_instance", deps).handler(executionContext({ widgetInstanceId: instance.id }))) as {
    whereUsed: { count: number; references: Array<{ kind: string }> };
  };
  assert.equal(read.whereUsed.count, 1);
  assert.equal(read.whereUsed.references[0].kind, "region");
});

// ---------------------------------------------------------------------------
// 4. Risk metadata is cross-checked, not trusted
// ---------------------------------------------------------------------------

test("the real Widgets catalog and tool-registrations' independent classification agree for all 12 wired tools", () => {
  const { deps } = fakeRouteDeps();
  for (const id of widgetsRegistrations(deps).keys()) {
    if (WIDGETS_COLLAPSED_CONTENT_READ_IDS.has(id)) continue;
    assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: id, catalogEntry: catalogEntry(id) }, { contributions: contributions }));
  }
});

test("a Widgets catalog entry cannot downgrade its own risk — declaring sideEffects:'none' fails the build", () => {
  assert.throws(
    () => assertRiskMetadataIsWirable({ toolId: "widgets_create_instance", catalogEntry: { ...catalogEntry("widgets_create_instance"), sideEffects: "none" } }, { contributions: contributions }),
    /declares sideEffects 'none' but this layer derives 'mutates-durable-state'/,
  );
});

test("no wired Widgets tool carries a confirmation-requiring actor-class rule", () => {
  const { deps } = fakeRouteDeps();
  for (const id of widgetsRegistrations(deps).keys()) {
    if (WIDGETS_COLLAPSED_CONTENT_READ_IDS.has(id)) continue;
    assert.notEqual(catalogEntry(id).actorClassRule, "confirmer-must-equal-own-delegatedBy");
  }
});

// ---------------------------------------------------------------------------
// 5. Multi-tool workflow — proving several tools compose correctly in sequence
// ---------------------------------------------------------------------------

test("workflow: create a widget instance, bind a region, place the widget into it, then read the region back fully resolved", async () => {
  const { deps } = fakeRouteDeps();

  // Step 1: create a new widget instance.
  const created = (await wired("widgets_create_instance", deps).handler(
    executionContext({ widgetType: "text", title: "Announcement Bar", config: { body: "Sale ends Friday" } }),
  )) as { instance: { id: string; status: string; version: number } };
  assert.equal(created.instance.status, "active");

  // Step 2: bind a fresh region — its area starts with version 1 and zero placements.
  const bound = (await wired("widgets_bind_region", deps).handler(executionContext({ regionKey: "header" }))) as {
    area: { regionKey: string; version: number };
  };
  assert.equal(bound.area.regionKey, "header");
  assert.equal(bound.area.version, 1);

  // Step 3: place the widget created in step 1 into the region bound in step 2 — the placement
  // omits placementId (a NEW slot), and the tool's own idGen must mint one.
  const placed = (await wired("widgets_set_region_placements", deps).handler(
    executionContext({ regionKey: "header", baseVersion: bound.area.version, placements: [{ widgetEntryId: created.instance.id, enabled: true }] }),
  )) as { area: { version: number } };
  assert.equal(placed.area.version, 2, "the area's version must have advanced from the bind's version 1");

  // Step 4: read the region back — the placement must resolve with the SAME widget instance's own
  // title/type, and must not be flagged broken (it is active and really is a 'text' widget).
  const region = (await wired("content_read.widget_region", deps).handler(executionContext({ regionKey: "header" }))) as {
    area: { version: number };
    placements: Array<{ placementId: string; widgetEntryId: string; widgetTitle: string | null; widgetType: string | null; broken: boolean; enabled: boolean }>;
  };
  assert.equal(region.area.version, 2, "the region read must see the version left by step 3, not a stale one");
  assert.equal(region.placements.length, 1);
  const [placement] = region.placements;
  assert.equal(placement.widgetEntryId, created.instance.id, "the placement must reference the SAME widget id minted in step 1");
  assert.equal(placement.widgetTitle, "Announcement Bar", "the resolved title must come from the instance created in step 1");
  assert.equal(placement.widgetType, "text");
  assert.equal(placement.broken, false);
  assert.equal(placement.enabled, true);
  assert.ok(placement.placementId.length > 0, "an auto-minted placementId must be present even though the call omitted one");

  // Step 5: trashing the placed instance must NOT be blocked by the reference (trash is
  // unconditional) — proving the full chain leaves consistent, inspectable state end to end.
  const trashed = await trashInstance(deps, created.instance.id);
  assert.deepEqual([trashed.trashed, trashed.cancelled], [true, false]);

  // A trashed widget is hidden from every read, so the region's placement now resolves broken with
  // no title — the placement itself is kept, ready for a restore.
  const afterTrash = (await wired("content_read.widget_region", deps).handler(executionContext({ regionKey: "header" }))) as {
    placements: Array<{ widgetEntryId: string; widgetTitle: string | null; broken: boolean }>;
  };
  assert.equal(afterTrash.placements.length, 1, "trashing the widget must not drop the region's placement");
  assert.equal(afterTrash.placements[0].widgetEntryId, created.instance.id);
  assert.equal(afterTrash.placements[0].broken, true);
  assert.equal(afterTrash.placements[0].widgetTitle, null);
});

test("workflow: insert an inline embed referencing a freshly-created widget, then remove it — the host entry's version advances consistently across both calls", async () => {
  const { deps, entryRepo, entryRefsRepo } = fakeRouteDeps();
  const instance = await seedInstance(deps, "Sidebar CTA");
  const host = await makeHostEntry(deps);

  const inserted = (await wired("widgets_insert_embed", deps).handler(
    executionContext({ hostEntryId: host.id, baseVersion: host.version, widgetEntryId: instance.id }),
  )) as { entryId: string; entryVersion: number; placementId: string };
  assert.equal(inserted.entryId, host.id);
  assert.ok(inserted.entryVersion > host.version, "the host entry's version must have advanced after the insert");
  assert.ok(inserted.placementId.length > 0);
  const stored = await entryRepo.findById({ workspaceId: WORKSPACE_ID, id: host.id });
  assert.deepEqual(stored?.bodyJson, { type: "doc", content: [{ type: "widgetEmbed", attrs: { widgetEntryId: instance.id, placementId: inserted.placementId } }] });
  const refs = await entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: host.id });
  assert.equal(refs.length, 1);
  assert.equal(refs[0].targetId, instance.id);
  assert.equal(refs[0].sourceKind, "widget-embed");

  const removed = (await wired("widgets_remove_embed", deps).handler(
    executionContext({ hostEntryId: host.id, baseVersion: inserted.entryVersion, placementId: inserted.placementId }),
  )) as { entryId: string; entryVersion: number };
  assert.equal(removed.entryId, host.id);
  assert.ok(removed.entryVersion > inserted.entryVersion, "removing the embed must advance the version again, chained off the insert's own returned version");
  assert.deepEqual((await entryRepo.findById({ workspaceId: WORKSPACE_ID, id: host.id }))?.bodyJson, { type: "doc", content: [] });
  assert.deepEqual(await entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: host.id }), []);
});

test("widgets_update_instance persists the new config and advances its version", async () => {
  const { deps } = fakeRouteDeps();
  const instance = await seedInstance(deps);
  const config = { body: "Updated announcement" };
  const updated = await wired("widgets_update_instance", deps).handler(executionContext({ widgetInstanceId: instance.id, baseVersion: instance.version, config })) as { instance: { id: string; version: number; config: unknown } };
  assert.equal(updated.instance.id, instance.id);
  assert.equal(updated.instance.version, instance.version + 1);
  assert.deepEqual(updated.instance.config, config);
  const read = await wired("content_read.widget_instance", deps).handler(executionContext({ widgetInstanceId: instance.id })) as { instance: unknown };
  assert.deepEqual(read.instance, updated.instance);
});

test("widgets_reorder_embeds persists the requested order of two distinct widgets", async () => {
  const { deps, entryRepo, entryRefsRepo } = fakeRouteDeps();
  const first = await seedInstance(deps, "First");
  const second = await seedInstance(deps, "Second");
  const host = await makeHostEntry(deps);
  const inserted = await wired("widgets_insert_embed", deps).handler(executionContext({ hostEntryId: host.id, baseVersion: host.version, widgetEntryId: first.id })) as { entryVersion: number };
  const inserted2 = await wired("widgets_insert_embed", deps).handler(executionContext({ hostEntryId: host.id, baseVersion: inserted.entryVersion, widgetEntryId: second.id })) as { entryVersion: number };
  const reordered = await wired("widgets_reorder_embeds", deps).handler(executionContext({ hostEntryId: host.id, baseVersion: inserted2.entryVersion, orderedWidgetEntryIds: [second.id, first.id] })) as { entryVersion: number };
  assert.equal(reordered.entryVersion, inserted2.entryVersion + 1);
  const stored = await entryRepo.findById({ workspaceId: WORKSPACE_ID, id: host.id });
  const content = (stored?.bodyJson as { content: { attrs: { widgetEntryId: string; placementId: string } }[] }).content;
  assert.deepEqual(content.map(node => node.attrs.widgetEntryId), [second.id, first.id]);
  assert.equal(new Set(content.map(node => node.attrs.placementId)).size, 2);
  assert.deepEqual((await entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: host.id })).map(ref => ref.targetId), [second.id, first.id]);
});

test("removing a shared widget embed from one host preserves the other host and its references", async () => {
  const { deps, entryRepo, entryRefsRepo } = fakeRouteDeps();
  const instance = await seedInstance(deps, "Shared note");
  const first = await makeHostEntry(deps);
  const second = await makeHostEntry(deps);
  assert.notEqual(first.id, second.id);

  const insertedFirst = await wired("widgets_insert_embed", deps).handler(executionContext({
    hostEntryId: first.id, baseVersion: first.version, widgetEntryId: instance.id,
  })) as { entryVersion: number; placementId: string };
  const insertedSecond = await wired("widgets_insert_embed", deps).handler(executionContext({
    hostEntryId: second.id, baseVersion: second.version, widgetEntryId: instance.id,
  })) as { entryVersion: number; placementId: string };
  assert.notEqual(insertedFirst.placementId, insertedSecond.placementId);
  const secondBefore = structuredClone(await entryRepo.findById({ workspaceId: WORKSPACE_ID, id: second.id }));
  assert.ok(secondBefore);
  assert.deepEqual(secondBefore.bodyJson, { type: "doc", content: [{ type: "widgetEmbed", attrs: {
    widgetEntryId: instance.id, placementId: insertedSecond.placementId,
  } }] });
  assert.deepEqual((await entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: first.id })).map(ref => ref.targetId), [instance.id]);
  assert.deepEqual((await entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: second.id })).map(ref => ref.targetId), [instance.id]);

  const removed = await wired("widgets_remove_embed", deps).handler(executionContext({
    hostEntryId: first.id, baseVersion: insertedFirst.entryVersion, placementId: insertedFirst.placementId,
  })) as { entryId: string; entryVersion: number };

  assert.deepEqual(removed, { entryId: first.id, entryVersion: insertedFirst.entryVersion + 1 });
  const firstAfter = await entryRepo.findById({ workspaceId: WORKSPACE_ID, id: first.id });
  assert.ok(firstAfter);
  assert.deepEqual(firstAfter.bodyJson, { type: "doc", content: [] });
  assert.deepEqual(await entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: first.id }), []);
  assert.deepEqual(await entryRepo.findById({ workspaceId: WORKSPACE_ID, id: second.id }), secondBefore);
  const secondRefs = await entryRefsRepo.findBySource({ workspaceId: WORKSPACE_ID, sourceEntryId: second.id });
  assert.deepEqual(secondRefs.map(ref => ({ targetId: ref.targetId, sourceKind: ref.sourceKind })),
    [{ targetId: instance.id, sourceKind: "widget-embed" }]);
});
