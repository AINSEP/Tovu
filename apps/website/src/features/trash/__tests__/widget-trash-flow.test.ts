import { readLiveSnapshot } from "@jini-ai/cms/trash/sql";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import type { SqlEntryRepo } from "@jini-ai/cms/entries/sql";
import { contentTypeRepoFor } from "#src/features/content-types/content-type-repo";
import { entryRepoFor } from "#src/features/entries/entry-repo";
import { contentKernel } from "#src/platform/db/content-kernel";
import { buildWidgetHostPorts, READ_ONLY_WIDGET_POST_WRITES } from "#src/features/widgets/deps";
import { bindWidgetRemoval } from "@jini-ai/cms/trash/site/widget-removal";
import { removeEntityWithoutBlocker } from "@jini-ai/cms/trash/site/remove-without-blocker";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { openContentDb, type ContentDb } from "#src/platform/db/sqlite/content-db";
import * as schema from "#src/platform/db/schema.sqlite";
import { SqliteEntryRefsRepo } from "#src/platform/db/sqlite/entry-refs-repo.sqlite";
import { buildWidgetInstanceFieldsJson, parseWidgetInstancePayload } from "@jini-ai/cms/widgets";
import { adoptLegacyTrashedWidgets, createWidgetInstance, restoreWidgetPriorStatus, trashWidgetInstance, type WidgetTrashDeps } from "@jini-ai/cms/widgets";


import { moveToTrash } from "@jini-ai/cms/trash/site/move-to-trash";
import { buildTrashRegistry } from "../registry.js";
import { createTableTrashAdapter } from "@jini-ai/cms/trash/sql";
import { TRASH_TABLES } from "#src/features/trash/repo.sqlite";
import { withFollowUps, type UnhideFollowUp, type TrashRegistry } from "@jini-ai/cms/trash";
import { createContentDbTransactionRunner, SqliteTrashRepo } from "../repo.sqlite.js";
import { createTrashService } from "@jini-ai/cms/trash";
import type { TrashAdapter, TrashPort } from "@jini-ai/cms/trash";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { TRASH_RETENTION_DAYS } from "#src/server/runtime/composition/trash-retention";

/**
 * @file A `widget` moved to the Trash through the widgets domain's own delete (`trashWidgetInstance`,
 * with the Trash injected as `remove`), seen from the entries repo every widget reader goes through —
 * plan §5 G2's widgets list, plus the one-time adoption of the old "permanently deleted" widgets
 * (owner decision 6). Real SQLite, real repos, the real generic adapter.
 */

const WS = "workspace-1";
const AT = "2026-09-21T12:00:00.000Z";
const ACTOR = { principalId: "admin-1", kind: "user" } as const;

interface Harness {
  db: ContentDb;
  registry: TrashRegistry;
  trash: TrashPort;
  entries: SqlEntryRepo;
  deps: WidgetTrashDeps;
}

/** The widget adapter the way `deps.ts` builds it: the generic table adapter, plus the widgets
 *  domain's follow-up that brings back an adopted widget's recorded status on restore. */
function harness(options: { widgetRestoreFollowUp?: UnhideFollowUp } = {}): Harness {
  const db = openContentDb({ filePath: ":memory:" });
  db.$client
    .prepare(`INSERT OR IGNORE INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)`)
    .run(WS, WS, WS, "2026-01-01T00:00:00.000Z");
  const registry = buildTrashRegistry();
  const trashDb = contentKernel({ store: db });
  const adapters = new Map<string, TrashAdapter>(
    [...registry.values()].map((entry) => [entry.entityType, createTableTrashAdapter({ entry, kernel: trashDb, tables: TRASH_TABLES })])
  );
  const widgetRestoreFollowUp: UnhideFollowUp =
    options.widgetRestoreFollowUp ??
    ((required) =>
      restoreWidgetPriorStatus({
        deps: widgetDeps,
        input: { workspaceId: required.workspaceId, widgetInstanceId: required.entityId, priorStatus: required.priorMarker },
      }));
  adapters.set(
    "widget",
    withFollowUps({ adapter: adapters.get("widget")! }, { afterUnhide: widgetRestoreFollowUp })
  );
  let seq = 0;
  const transaction = createContentDbTransactionRunner({ store: db.$client });
  const trash = createTrashService({
    repo: new SqliteTrashRepo({ store: db.$client }),
    adapters,
    idGen: { newId: () => `trash-${(seq += 1)}` },
    transaction: ({ work }) => (transaction)(work),
    entityPolicy: ({ entityType }) => (adapters).has(entityType)
  }, { retentionDays: TRASH_RETENTION_DAYS, onError: ({ error }) => console.error("[trash] onChanged hook failed; the trash/restore/purge it followed already committed", error) });
  const entries = entryRepoFor({ store: db, mediaAccessEvidence: createMediaAccessEvidence() });
  const widgetDeps: WidgetTrashDeps = { host: buildWidgetHostPorts({ postWrites: READ_ONLY_WIDGET_POST_WRITES }, {}),
    entryRepo: entries,
    contentTypeRepo: contentTypeRepoFor({ store: db }),
    entryRefsRepo: new SqliteEntryRefsRepo({ store: db }),
    clock: { nowMs: () => Date.parse(AT) },
    ids: { newId: () => randomUUID() },
    authorize: async () => ({ allowed: true, reason: "test: always allow" }),
    outbox: new InMemoryOutbox(),
    remove: removeEntityWithoutBlocker({ remove: bindWidgetRemoval({ trash }) }),
  };
  return { db, registry, trash, entries, deps: widgetDeps };
}

async function createTextWidget(h: Harness, title: string, slug?: string): Promise<{ id: string; slug: string }> {
  const { instance } = await createWidgetInstance({
    deps: h.deps,
    input: { workspaceId: WS, actor: ACTOR, widgetType: "text", title, config: { body: `${title} body` }, ...(slug ? { slug } : {}) },
  });
  return { id: instance.id, slug: instance.slug };
}

function rawRow(h: Harness, id: string): { fields_json: string; deleted_at: string | null; version: number } | undefined {
  return h.db.$client.prepare(`SELECT fields_json, deleted_at, version FROM entries WHERE id = ?`).get(id) as
    | { fields_json: string; deleted_at: string | null; version: number }
    | undefined;
}

function count(h: Harness, sql: string, ...params: unknown[]): number {
  return (h.db.$client.prepare(sql).get(...params) as { n: number }).n;
}

async function trashItemId(h: Harness, entityId: string): Promise<string> {
  const page = await h.trash.list({ workspaceId: WS, now: AT, limit: 50 });
  const item = page.items.find((row) => row.entityId === entityId);
  assert.ok(item, `a Trash row for '${entityId}' must exist`);
  return item.id;
}

test("a trashed widget is gone from findById, findBySlug and listByWorkspace, and its Trash row shows title and slug", async () => {
  const h = harness();
  const kept = await createTextWidget(h, "Kept");
  const gone = await createTextWidget(h, "Gone");
  const fieldsBefore = rawRow(h, gone.id)!.fields_json;

  const result = await trashWidgetInstance({ deps: h.deps, input: { workspaceId: WS, actor: ACTOR, widgetInstanceId: gone.id } });
  assert.deepEqual(result, { widgetInstanceId: gone.id, version: 2 });

  assert.equal(await h.entries.findById({ workspaceId: WS, id: gone.id }), null);
  assert.equal(await h.entries.findBySlug({ workspaceId: WS, type: "widget", slug: gone.slug }), null);
  const listed = await h.entries.listByWorkspace({ workspaceId: WS }, { type: "widget" });
  assert.deepEqual(listed.map((row) => row.id), [kept.id]);
  assert.equal(rawRow(h, gone.id)!.fields_json, fieldsBefore, "trashing never rewrites the payload");

  const page = await h.trash.list({ workspaceId: WS, now: AT, limit: 50 });
  const item = page.items.find((row) => row.entityId === gone.id);
  assert.equal(item?.entityType, "widget");
  assert.equal(item?.displayTitle, "Gone");
  assert.equal(item?.displaySubtitle, gone.slug);
});

test("a widget whose payload does not parse can be trashed, and restore brings it back byte-identical", async () => {
  const h = harness();
  const { id } = await createTextWidget(h, "Corrupt");
  const corrupt = JSON.stringify({ ext: { widget: { payload: "{not json" } } });
  h.db.$client.prepare(`UPDATE entries SET fields_json = ? WHERE id = ?`).run(corrupt, id);
  assert.throws(() => parseWidgetInstancePayload({ fieldsJson: JSON.parse(corrupt) }), "precondition: the payload really is unparseable");

  await trashWidgetInstance({ deps: h.deps, input: { workspaceId: WS, actor: ACTOR, widgetInstanceId: id } });
  assert.equal(await h.entries.findById({ workspaceId: WS, id }), null);

  assert.equal(await h.trash.restore({ workspaceId: WS, entityType: "widget", entityId: id, at: AT }), "restored");
  const row = rawRow(h, id)!;
  assert.equal(row.fields_json, corrupt);
  assert.equal(row.deleted_at, null);
  assert.ok(await h.entries.findById({ workspaceId: WS, id }), "a restored widget reads again");
});

test("trashing a missing or already-trashed widget is refused with WidgetInstanceNotFoundError", async () => {
  const h = harness();
  await assert.rejects(
    trashWidgetInstance({ deps: h.deps, input: { workspaceId: WS, actor: ACTOR, widgetInstanceId: "missing-widget" } }),
    { name: "WidgetInstanceNotFoundError", message: "widget instance 'missing-widget' was not found" }
  );
  const { id } = await createTextWidget(h, "Once");
  await trashWidgetInstance({ deps: h.deps, input: { workspaceId: WS, actor: ACTOR, widgetInstanceId: id } });

  await assert.rejects(
    trashWidgetInstance({ deps: h.deps, input: { workspaceId: WS, actor: ACTOR, widgetInstanceId: id } }),
    { name: "WidgetInstanceNotFoundError", message: `widget instance '${id}' was not found` }
  );
});

test("purge deletes the row, its own outgoing entry_refs and its revisions; refs other entries hold to it stay", async () => {
  const h = harness();
  const { id } = await createTextWidget(h, "Purged");
  h.db.$client
    .prepare(
      `INSERT INTO entry_refs (workspace_id, source_entry_id, source_kind, field_path, target_kind, target_id)
       VALUES (?, ?, 'widget-config', 'config.menuRef', 'menu', 'menu-1'),
              (?, 'area-1', 'region', 'doc', 'entry', ?)`
    )
    .run(WS, id, WS, id);
  await trashWidgetInstance({ deps: h.deps, input: { workspaceId: WS, actor: ACTOR, widgetInstanceId: id } });

  const report = await h.trash.purgeSelected({
    workspaceId: WS,
    ids: [await trashItemId(h, id)],
    actor: { principalId: ACTOR.principalId, pluginId: null },
    authorizeItem: async () => true,
  });
  assert.equal(report.purged, 1);
  assert.equal(rawRow(h, id), undefined);
  assert.equal(count(h, `SELECT COUNT(*) AS n FROM entry_refs WHERE source_entry_id = ?`, id), 0);
  assert.equal(count(h, `SELECT COUNT(*) AS n FROM entry_revisions WHERE entry_id = ?`, id), 0);
  assert.equal(count(h, `SELECT COUNT(*) AS n FROM entry_refs WHERE target_id = ?`, id), 1, "a placement pointing at it now dangles (REQ-43)");
});

test("the widget entry's scope: moveToTrash on a non-widget entries row reads not-found and changes nothing", async () => {
  const h = harness();
  h.db.$client
    .prepare(
      `INSERT INTO entries (id, workspace_id, type, slug, status, title, fields_json, created_at, updated_at, version)
       VALUES ('c1', ?, 'collection', 'c1', 'published', 'Collection row', '{}', ?, ?, 1)`
    )
    .run(WS, AT, AT);

  const outcome = await moveToTrash({ workspaceId: WS, entityType: "widget", entityId: "c1", actor: { principalId: "admin-1", pluginId: null } }, { registry: h.registry, trash: h.trash, authorize: async () => ({ allowed: true, reason: "matched" }), clock: { nowIso: () => AT }, readLiveSnapshot: input => readLiveSnapshot(input, { kernel: contentKernel({ store: h.db }), registry: h.registry }) });
  assert.deepEqual(outcome, { ok: false, reason: "not-found" });
  assert.equal(rawRow(h, "c1")!.deleted_at, null);
});

test("a stale save to a trashed widget does not bring it back", async () => {
  const h = harness();
  const { id } = await createTextWidget(h, "Stale");
  const stale = (await h.entries.findById({ workspaceId: WS, id }))!;
  await trashWidgetInstance({ deps: h.deps, input: { workspaceId: WS, actor: ACTOR, widgetInstanceId: id } });

  await h.entries.save({ ...stale, title: "Resurrected", version: stale.version + 1 });
  const row = h.db.$client.prepare(`SELECT title, deleted_at FROM entries WHERE id = ?`).get(id) as { title: string; deleted_at: string | null };
  assert.equal(row.title, "Stale");
  assert.equal(row.deleted_at, AT);
});

test("creating a widget with the slug a trashed widget holds is refused with a message naming the Trash", async () => {
  const h = harness();
  const { id } = await createTextWidget(h, "Hero", "hero");
  await trashWidgetInstance({ deps: h.deps, input: { workspaceId: WS, actor: ACTOR, widgetInstanceId: id } });

  await assert.rejects(createTextWidget(h, "Hero again", "hero"), {
    name: "ENTRY_SLUG_CONFLICT",
    message:
      "an entry with slug 'hero' is in the Trash — restore it, or delete it permanently from the Trash, to reuse the slug",
  });
});

/** Rewrites a widget's payload status the way the old delete ladder left it. */
function setLegacyStatus(h: Harness, id: string, status: "trash" | "purged"): void {
  const fieldsJson = buildWidgetInstanceFieldsJson({ payload: { widgetType: "text", config: { body: "x" }, status } });
  h.db.$client.prepare(`UPDATE entries SET fields_json = ? WHERE id = ?`).run(JSON.stringify(fieldsJson), id);
}

test("adoptLegacyTrashedWidgets moves every old trash/purged widget into the Trash with its payload status untouched, once", async () => {
  const h = harness();
  const live = await createTextWidget(h, "Live");
  const corruptWidget = await createTextWidget(h, "Corrupt candidate");
  const corrupt = '{"ext":{"widget":{"payload":"{not json"}}}';
  h.db.$client.prepare("UPDATE entries SET fields_json = ? WHERE id = ?").run(corrupt, corruptWidget.id);
  const corruptBefore = rawRow(h, corruptWidget.id);
  const oldTrash = await createTextWidget(h, "Old trash");
  const oldPurged = await createTextWidget(h, "Old purged");
  setLegacyStatus(h, oldTrash.id, "trash");
  setLegacyStatus(h, oldPurged.id, "purged");
  const versionsBefore = new Map([oldTrash.id, oldPurged.id].map((id) => [id, rawRow(h, id)!.version]));

  const first = await adoptLegacyTrashedWidgets({ deps: h.deps, input: { workspaceId: WS } });
  assert.deepEqual(
    [...first.adopted].sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: oldTrash.id, title: "Old trash" },
      { id: oldPurged.id, title: "Old purged" },
    ].sort((a, b) => a.id.localeCompare(b.id))
  );

  const page = await h.trash.list({ workspaceId: WS, now: AT, limit: 50 });
  assert.deepEqual(page.items.map((item) => item.entityId).sort(), [oldTrash.id, oldPurged.id].sort());
  for (const item of page.items) {
    assert.equal(item.priorMarker, "active", "the Trash row remembers the status a restore brings back");
    assert.equal(item.actorPrincipalId, "system");
  }
  // An older site build that knows nothing about `deleted_at` still reads these payloads, so they
  // must keep saying trash/purged until a restore — otherwise that build shows them as live.
  for (const [id, status] of [
    [oldTrash.id, "trash"],
    [oldPurged.id, "purged"],
  ] as const) {
    const row = rawRow(h, id)!;
    assert.equal(row.deleted_at, AT);
    assert.equal(parseWidgetInstancePayload({ fieldsJson: JSON.parse(row.fields_json) }).status, status);
    assert.equal(row.version, versionsBefore.get(id)! + 1, "only the Trash's own version bump");
  }
  assert.ok(await h.entries.findById({ workspaceId: WS, id: live.id }), "a live widget is left alone");
  assert.deepEqual(rawRow(h, corruptWidget.id), corruptBefore, "adoption skips corrupt candidates without writing them");

  const second = await adoptLegacyTrashedWidgets({ deps: h.deps, input: { workspaceId: WS } });
  assert.deepEqual(second.adopted, []);
  assert.equal((await h.trash.list({ workspaceId: WS, now: AT, limit: 50 })).items.length, 2);
});

test("an adopted widget corrupted before restore comes back byte-identical", async (t) => {
  const h = harness();
  t.after(() => h.db.$client.close());
  const widget = await createTextWidget(h, "Adopted corrupt");
  setLegacyStatus(h, widget.id, "purged");
  await adoptLegacyTrashedWidgets({ deps: h.deps, input: { workspaceId: WS } });
  const corrupt = '{"ext":{"widget":{"payload":"{not json"}}}';
  h.db.$client.prepare("UPDATE entries SET fields_json = ? WHERE id = ?").run(corrupt, widget.id);
  const before = rawRow(h, widget.id)!;
  assert.equal(await h.trash.restore({ workspaceId: WS, entityType: "widget", entityId: widget.id, at: AT }), "restored");
  assert.deepEqual(rawRow(h, widget.id), { fields_json: corrupt, deleted_at: null, version: before.version + 1 });
  assert.ok(await h.entries.findById({ workspaceId: WS, id: widget.id }));
  assert.deepEqual((await h.trash.list({ workspaceId: WS, now: AT, limit: 50 })).items, []);
});

test("a restored adopted widget comes back active and readable with its outgoing refs rebuilt", async () => {
  const h = harness();
  const target = await createTextWidget(h, "Referenced target");
  const { instance: oldPurged } = await createWidgetInstance({ deps: h.deps, input: {
    workspaceId: WS, actor: ACTOR, widgetType: "menu", title: "Old purged", config: { menuRef: target.id },
  } });
  const legacy = buildWidgetInstanceFieldsJson({ payload: { widgetType: "menu", config: { menuRef: target.id }, status: "purged" } });
  h.db.$client.prepare("UPDATE entries SET fields_json = ? WHERE id = ?").run(JSON.stringify(legacy), oldPurged.id);
  h.db.$client.prepare("DELETE FROM entry_refs WHERE source_entry_id = ?").run(oldPurged.id);
  assert.deepEqual(await h.deps.entryRefsRepo.findBySource({ workspaceId: WS, sourceEntryId: oldPurged.id }), []);
  await adoptLegacyTrashedWidgets({ deps: h.deps, input: { workspaceId: WS } });

  assert.equal(await h.trash.restore({ workspaceId: WS, entityType: "widget", entityId: oldPurged.id, at: AT }), "restored");

  const restored = await h.entries.findById({ workspaceId: WS, id: oldPurged.id });
  assert.ok(restored, "a restored adopted widget reads again");
  assert.equal(parseWidgetInstancePayload({ fieldsJson: restored.fieldsJson }).status, "active", "a restored old widget renders");
  assert.deepEqual(await h.deps.entryRefsRepo.findBySource({ workspaceId: WS, sourceEntryId: oldPurged.id }), [
    { workspaceId: WS, sourceEntryId: oldPurged.id, sourceKind: "config-field", fieldPath: "fields.ext.widget.config.menuRef", targetKind: "entry", targetId: target.id },
  ]);
  assert.equal(rawRow(h, oldPurged.id)!.deleted_at, null);
  assert.equal((await h.trash.list({ workspaceId: WS, now: AT, limit: 50 })).items.length, 0);
});

test("a widget trashed the normal way is restored with its payload untouched — no prior status, no rewrite", async () => {
  const h = harness();
  const widget = await createTextWidget(h, "Plain");
  await trashWidgetInstance({ deps: h.deps, input: { workspaceId: WS, actor: ACTOR, widgetInstanceId: widget.id } });
  const trashedRow = rawRow(h, widget.id)!;

  assert.equal(await h.trash.restore({ workspaceId: WS, entityType: "widget", entityId: widget.id, at: AT }), "restored");

  const row = rawRow(h, widget.id)!;
  assert.equal(row.fields_json, trashedRow.fields_json);
  assert.equal(row.version, trashedRow.version + 1, "only the Trash's own version bump — no payload update");
});

test("when the restore follow-up fails, the whole restore rolls back: the widget stays in the Trash", async () => {
  const h = harness({
    widgetRestoreFollowUp: async () => {
      throw new Error("follow-up failed");
    },
  });
  const oldPurged = await createTextWidget(h, "Old purged");
  setLegacyStatus(h, oldPurged.id, "purged");
  await adoptLegacyTrashedWidgets({ deps: h.deps, input: { workspaceId: WS } });

  await assert.rejects(
    () => h.trash.restore({ workspaceId: WS, entityType: "widget", entityId: oldPurged.id, at: AT }),
    /follow-up failed/
  );
  assert.equal(rawRow(h, oldPurged.id)!.deleted_at, AT, "the marker clear must roll back with the failed follow-up");
  assert.equal((await h.trash.list({ workspaceId: WS, now: AT, limit: 50 })).items.length, 1, "the Trash row stays");
});
