import assert from "node:assert/strict";
import test from "node:test";
import type Database from "better-sqlite3";

import { openContentDb } from "#src/platform/db/sqlite/content-db";

import { createContentDbTransactionRunner, SqliteTrashRepo } from "../repo.sqlite.js";
import { bindRemoveEntity, createTrashService } from "@jini-ai/cms/trash";
import type { TrashAdapter, TrashMarkerResult, TrashPort } from "@jini-ai/cms/trash";
import { TRASH_RETENTION_DAYS } from "#src/server/runtime/composition/trash-retention";

/**
 * @file `priorMarker` (migration 0072) round-trips through the generic Trash store: `trash()`
 * writes whatever the adapter's `hide` reports, and `restore()` reads the stored value back and
 * hands it to the adapter's `unhide`.
 *
 * No G1a adapter is a status-marker adapter yet — that lands with `table-adapter.ts` (G1b/G2), when
 * `menu`/`term`/`taxonomy` register. This suite exercises the wiring itself (write-service + the
 * `prior_marker` column) with a stub adapter that behaves like a future status-marker one, so the
 * plumbing is proven before any real status adapter exists.
 */

const WS = "workspace-1";
const ACTOR = { principalId: "principal-1" };
const AT = "2026-09-21T12:00:00.000Z";
const STUB_ENTITY_TYPE = "stub-status";

function harness(
  hideResult: TrashMarkerResult,
  onUnhide: (required: { priorMarker?: string | null }) => void = () => {}
): {
  trash: TrashPort;
  client: Database.Database;
  unhideCalls: Parameters<TrashAdapter["unhide"]>[];
  purgeCalls: Parameters<TrashAdapter["purge"]>[];
} {
  const db = openContentDb({ filePath: ":memory:" });
  const client = (db as unknown as { $client: Database.Database }).$client;
  client
    .prepare(`INSERT OR IGNORE INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)`)
    .run(WS, WS, WS, "2026-01-01T00:00:00.000Z");

  const unhideCalls: Parameters<TrashAdapter["unhide"]>[] = [];
  const purgeCalls: Parameters<TrashAdapter["purge"]>[] = [];
  const adapter: TrashAdapter = {
    entityType: STUB_ENTITY_TYPE,
    async hide() {
      return hideResult;
    },
    async unhide(required, optional = {}) {
      unhideCalls.push([required, optional]);
      onUnhide(optional);
      return { ok: true, version: (required.expectedVersion ?? 0) + 1 };
    },
    async purge(required, optional = {}) {
      purgeCalls.push([required, optional]);
      return "purged";
    },
  };

  const repo = new SqliteTrashRepo({ store: client });
  let seq = 0;
  const trash = createTrashService({
    repo,
    adapters: new Map([[STUB_ENTITY_TYPE, adapter]]),
    idGen: { newId: () => `trash-${(seq += 1)}` },
    transaction: ({ work }) => (createContentDbTransactionRunner({ store: client }))(work),
    entityPolicy: ({ entityType }) => (new Map([[STUB_ENTITY_TYPE, adapter]])).has(entityType)
  }, { retentionDays: TRASH_RETENTION_DAYS, onError: ({ error }) => console.error("[trash] onChanged hook failed; the trash/restore/purge it followed already committed", error) });
  return { trash, client, unhideCalls, purgeCalls };
}

test("trash() persists the adapter's priorMarker on the TrashItem row", async () => {
  const { trash } = harness({ ok: true, version: 2, priorMarker: "draft" });
  await trash.trash({
    workspaceId: WS,
    entityType: STUB_ENTITY_TYPE,
    entityId: "e-1",
    actor: ACTOR,
    display: { title: "Entity e-1" },
    at: AT,
    expectedVersion: 1,
  });

  const page = await trash.list({ workspaceId: WS, now: AT, limit: 10 });
  assert.equal(page.items[0]?.priorMarker, "draft");
});

test("trash() stores null, not undefined, when the adapter's hide result carries no priorMarker key", async () => {
  const { trash } = harness({ ok: true, version: 2 });
  await trash.trash({
    workspaceId: WS,
    entityType: STUB_ENTITY_TYPE,
    entityId: "e-2",
    actor: ACTOR,
    display: { title: "Entity e-2" },
    at: AT,
    expectedVersion: 1,
  });

  const page = await trash.list({ workspaceId: WS, now: AT, limit: 10 });
  assert.equal(page.items[0]?.priorMarker, null);
});

test("restore() passes the trashed row's stored priorMarker back into the adapter's unhide", async () => {
  const seen: { priorMarker?: string | null }[] = [];
  const { trash } = harness({ ok: true, version: 2, priorMarker: "draft" }, (required) => seen.push(required));

  await trash.trash({
    workspaceId: WS,
    entityType: STUB_ENTITY_TYPE,
    entityId: "e-3",
    actor: ACTOR,
    display: { title: "Entity e-3" },
    at: AT,
    expectedVersion: 1,
  });

  const restored = await trash.restore({ workspaceId: WS, entityType: STUB_ENTITY_TYPE, entityId: "e-3", at: AT });
  assert.equal(restored, "restored");
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.priorMarker, "draft");
});

test("trash() stores a caller-supplied priorMarker when the adapter reports none (an adopted legacy widget)", async () => {
  const { trash } = harness({ ok: true, version: 2 });
  await trash.trash({
    workspaceId: WS,
    entityType: STUB_ENTITY_TYPE,
    entityId: "e-4",
    actor: ACTOR,
    display: { title: "Entity e-4" },
    at: AT,
    expectedVersion: 1  }, {
    priorMarker: "active"  });

  const page = await trash.list({ workspaceId: WS, now: AT, limit: 10 });
  assert.equal(page.items[0]?.priorMarker, "active");
});

test("trash() keeps the adapter's own priorMarker over a caller-supplied one — the marker column is the truth", async () => {
  const { trash } = harness({ ok: true, version: 2, priorMarker: "draft" });
  await trash.trash({
    workspaceId: WS,
    entityType: STUB_ENTITY_TYPE,
    entityId: "e-5",
    actor: ACTOR,
    display: { title: "Entity e-5" },
    at: AT,
    expectedVersion: 1  }, {
    priorMarker: "active"  });

  const page = await trash.list({ workspaceId: WS, now: AT, limit: 10 });
  assert.equal(page.items[0]?.priorMarker, "draft");
});

test("bindRemoveEntity passes a domain's priorMarker through, and restore hands it back to unhide", async () => {
  const seen: { priorMarker?: string | null }[] = [];
  const { trash } = harness({ ok: true, version: 2 }, (required) => seen.push(required));
  const remove = bindRemoveEntity({
    trash: trash,
    entityType: STUB_ENTITY_TYPE
  });

  const removed = await remove({
    workspaceId: WS,
    id: "e-6",
    display: { title: "Entity e-6" },
    at: AT,
    expectedVersion: 1,
    actor: ACTOR,
  }, { priorMarker: "active" });
  assert.deepEqual(removed, { ok: true, version: 2 });

  assert.equal(await trash.restore({ workspaceId: WS, entityType: STUB_ENTITY_TYPE, entityId: "e-6", at: AT }), "restored");
  assert.equal(seen[0]?.priorMarker, "active");
});

test("restore forwards null version and marker for an unversioned entity and removes its index", async (t) => {
  const { trash, client, unhideCalls } = harness({ ok: true, version: null });
  t.after(() => client.close());
  const target = { workspaceId: WS, entityType: STUB_ENTITY_TYPE, entityId: "unversioned" };
  assert.deepEqual(await trash.trash({
    ...target, actor: ACTOR, display: { title: "Unversioned entity" }, at: AT, expectedVersion: null,
  }), { ok: true, version: null });
  assert.deepEqual(client.prepare("SELECT entity_id, entity_version, prior_marker FROM trashed_items").all(), [
    { entity_id: "unversioned", entity_version: null, prior_marker: null },
  ]);

  assert.equal(await trash.restore({ ...target, at: AT }), "restored");
  assert.deepEqual(unhideCalls, [[
    { workspaceId: WS, entityId: "unversioned", at: AT, expectedVersion: null },
    { priorMarker: null },
  ]]);
  assert.deepEqual(client.prepare("SELECT id FROM trashed_items").all(), []);
  assert.deepEqual(await trash.list({ workspaceId: WS, now: AT, limit: 10 }), { items: [], nextCursor: null });
});

test("purging a prior-marker row forwards its saved version and actor and preserves the other row", async (t) => {
  const { trash, client, purgeCalls } = harness({ ok: true, version: 8, priorMarker: "draft" });
  t.after(() => client.close());
  for (const entityId of ["purge-me", "keep-me"]) {
    assert.deepEqual(await trash.trash({
      workspaceId: WS, entityType: STUB_ENTITY_TYPE, entityId,
      actor: ACTOR, display: { title: entityId }, at: AT, expectedVersion: 7,
    }), { ok: true, version: 8, priorMarker: "draft" });
  }
  const before = client.prepare("SELECT * FROM trashed_items WHERE entity_id = ?").get("keep-me");
  assert.ok(before);
  assert.deepEqual(client.prepare("SELECT entity_id FROM trashed_items ORDER BY entity_id").all(), [
    { entity_id: "keep-me" }, { entity_id: "purge-me" },
  ]);

  assert.deepEqual(await trash.purgeSelected({
    workspaceId: WS, ids: ["trash-1"], actor: ACTOR, authorizeItem: async () => true,
  }), { purged: 1, results: [{ id: "trash-1", outcome: "purged" }] });
  assert.deepEqual(purgeCalls, [[
    { workspaceId: WS, entityId: "purge-me", expectedVersion: 8 }, { actor: ACTOR },
  ]]);
  assert.equal(client.prepare("SELECT id FROM trashed_items WHERE entity_id = ?").get("purge-me"), undefined);
  assert.deepEqual(client.prepare("SELECT * FROM trashed_items WHERE entity_id = ?").get("keep-me"), before);
  const page = await trash.list({ workspaceId: WS, now: AT, limit: 10 });
  assert.deepEqual(page.items.map(({ entityId, entityVersion, priorMarker }) => ({ entityId, entityVersion, priorMarker })), [
    { entityId: "keep-me", entityVersion: 8, priorMarker: "draft" },
  ]);
});
