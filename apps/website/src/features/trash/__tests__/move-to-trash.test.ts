import { readLiveSnapshot } from "@jini-ai/cms/trash/sql";
import { contentKernel } from "#src/platform/db/content-kernel";
import assert from "node:assert/strict";
import test from "node:test";

import { openContentDb, type ContentDb } from "#src/platform/db/sqlite/content-db";
import * as schema from "#src/platform/db/schema.sqlite";


import { moveToTrash } from "@jini-ai/cms/trash/site/move-to-trash";
import { buildTrashRegistry } from "../registry.js";
import { createTableTrashAdapter } from "@jini-ai/cms/trash/sql";
import { TRASH_TABLES } from "#src/features/trash/repo.sqlite";
import { createContentDbTransactionRunner, SqliteTrashRepo } from "../repo.sqlite.js";
import { createTrashService, type TrashRegistry } from "@jini-ai/cms/trash";
import type { TrashAuthorizeFn } from "@jini-ai/core/contracts/site/cms-trash";
import type { TrashAdapter, TrashPort } from "@jini-ai/cms/trash";
import { TRASH_RETENTION_DAYS } from "#src/server/runtime/composition/trash-retention";

/**
 * @file `moveToTrash` (plan §3) — the generic entry point every `POST /trash/items` call resolves
 * through. Proves the branch order (unknown type -> forbidden -> not-found -> real trash) against a
 * real migrated SQLite and the real `form` registry entry, plus the two race-outcome mappings
 * (`not-found`/`version-changed` surfacing from `TrashPort.trash` itself) against a fake port, since
 * provoking that race through the real service deterministically would need concurrent writers.
 */

const WS = "workspace-1";
const AT = "2026-09-21T12:00:00.000Z";

interface Harness {
  db: ContentDb;
  registry: TrashRegistry;
  trash: TrashPort;
  authorize: TrashAuthorizeFn;
  granted: Set<string>;
}

function harness(): Harness {
  const db = openContentDb({ filePath: ":memory:" });
  const client = (db as unknown as { $client: { prepare(sql: string): { run(...args: unknown[]): unknown } } }).$client;
  client
    .prepare(`INSERT OR IGNORE INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)`)
    .run(WS, WS, WS, "2026-01-01T00:00:00.000Z");

  const registry = buildTrashRegistry();
  const trashDb = contentKernel({ store: db });
  const adapters = new Map<string, TrashAdapter>(
    [...registry.values()].map((entry) => [entry.entityType, createTableTrashAdapter({ entry, kernel: trashDb, tables: TRASH_TABLES })])
  );
  let seq = 0;
  const trash = createTrashService({
    repo: new SqliteTrashRepo({ store: db.$client }),
    adapters,
    idGen: { newId: () => `trash-${(seq += 1)}` },
    transaction: ({ work }) => (createContentDbTransactionRunner({ store: db.$client }))(work),
    entityPolicy: ({ entityType }) => (adapters).has(entityType)
  }, { retentionDays: TRASH_RETENTION_DAYS, onError: ({ error }) => console.error("[trash] onChanged hook failed; the trash/restore/purge it followed already committed", error) });

  const granted = new Set<string>(["admin.forms.manage"]);
  const authorize: TrashAuthorizeFn = async (params) =>
    granted.has(params.permission)
      ? { allowed: true, reason: "matched" }
      : { allowed: false, reason: `missing ${params.permission}` };

  return { db, registry, trash, authorize, granted };
}

function seedTaxonomy(h: Harness, id: string, overrides: { status?: string; version?: number } = {}): void {
  h.db.$client
    .prepare(
      `INSERT INTO taxonomies (id, workspace_id, name, hierarchical, status, updated_at, version) VALUES (?, ?, ?, 1, ?, ?, ?)`
    )
    .run(id, WS, `Taxonomy ${id}`, overrides.status ?? "active", AT, overrides.version ?? 1);
}

function seedTerm(h: Harness, id: string, taxonomyId: string, overrides: { status?: string; version?: number } = {}): void {
  h.db.$client
    .prepare(
      `INSERT INTO terms (id, workspace_id, taxonomy_id, parent_id, name, status, updated_at, version)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`
    )
    .run(id, WS, taxonomyId, `Term ${id}`, overrides.status ?? "active", AT, overrides.version ?? 1);
}

function seedForm(h: Harness, id: string, overrides: { deletedAt?: string | null; version?: number } = {}): void {
  h.db.$client
    .prepare(
      `INSERT INTO form_definitions
         (id, workspace_id, name, slug, fields_json, notify_json, status, created_at, updated_at, deleted_at, version)
       VALUES (?, ?, ?, ?, '{"fields":[]}', '{"enabled":false,"recipients":[]}', 'active', ?, ?, ?, ?)`
    )
    .run(id, WS, `Form ${id}`, `slug-${id}`, "2026-09-01T00:00:00.000Z", "2026-09-01T00:00:00.000Z", overrides.deletedAt ?? null, overrides.version ?? 1);
}

test("an unregistered kind is refused before any read or authorize call", async () => {
  const h = harness();
  const outcome = await moveToTrash({ workspaceId: WS, entityType: "gizmo", entityId: "g-1", actor: { principalId: "p-1" } }, { registry: h.registry, trash: h.trash, authorize: async () => { throw new Error("unknown kinds must not authorize"); }, clock: { nowIso: () => AT }, readLiveSnapshot: input => readLiveSnapshot(input, { kernel: new Proxy(contentKernel({ store: h.db }), {
        get() { throw new Error("unknown kinds must not read the database"); },
      }), registry: h.registry }) });
  assert.deepEqual(outcome, { ok: false, reason: "unknown-type" });
});

test("a principal without the kind's own permission is forbidden, and the row is never read", async () => {
  const h = harness();
  seedForm(h, "form-1");
  h.granted.clear();

  const unreadableDb = new Proxy(contentKernel({ store: h.db }), {
    get() { throw new Error("denied requests must not read the database"); },
  });
  for (const entityId of ["form-1", "does-not-exist"]) {
    const outcome = await moveToTrash({ workspaceId: WS, entityType: "form", entityId, actor: { principalId: "p-1" } }, { registry: h.registry, trash: h.trash, authorize: h.authorize, clock: { nowIso: () => AT }, readLiveSnapshot: input => readLiveSnapshot(input, { kernel: unreadableDb, registry: h.registry }) });
    assert.deepEqual(outcome, { ok: false, reason: "forbidden", permission: "admin.forms.manage" });
  }

  const row = h.db.$client.prepare(`SELECT deleted_at FROM form_definitions WHERE id = ?`).get("form-1") as { deleted_at: string | null };
  assert.equal(row.deleted_at, null, "a forbidden call must never trash the row");
});

test("a missing row reports not-found", async () => {
  const h = harness();
  const outcome = await moveToTrash({ workspaceId: WS, entityType: "form", entityId: "does-not-exist", actor: { principalId: "p-1" } }, { registry: h.registry, trash: h.trash, authorize: h.authorize, clock: { nowIso: () => AT }, readLiveSnapshot: input => readLiveSnapshot(input, { kernel: contentKernel({ store: h.db }), registry: h.registry }) });
  assert.deepEqual(outcome, { ok: false, reason: "not-found" });
});

test("an already-trashed row reads as not-found — moveToTrash never re-trashes", async () => {
  const h = harness();
  seedForm(h, "form-1", { deletedAt: AT, version: 2 });
  const outcome = await moveToTrash({ workspaceId: WS, entityType: "form", entityId: "form-1", actor: { principalId: "p-1" } }, { registry: h.registry, trash: h.trash, authorize: h.authorize, clock: { nowIso: () => AT }, readLiveSnapshot: input => readLiveSnapshot(input, { kernel: contentKernel({ store: h.db }), registry: h.registry }) });
  assert.deepEqual(outcome, { ok: false, reason: "not-found" });
});

test("a live, permitted row is trashed through the real service, with its own display snapshot", async () => {
  const h = harness();
  seedForm(h, "form-1", { version: 1 });

  const outcome = await moveToTrash({ workspaceId: WS, entityType: "form", entityId: "form-1", actor: { principalId: "p-1" } }, { registry: h.registry, trash: h.trash, authorize: h.authorize, clock: { nowIso: () => AT }, readLiveSnapshot: input => readLiveSnapshot(input, { kernel: contentKernel({ store: h.db }), registry: h.registry }) });
  assert.deepEqual(outcome, { ok: true, version: 2 });

  const row = h.db.$client.prepare(`SELECT deleted_at FROM form_definitions WHERE id = ?`).get("form-1") as { deleted_at: string | null };
  assert.notEqual(row.deleted_at, null);

  const page = await h.trash.list({ workspaceId: WS, now: AT, limit: 10 });
  assert.equal(page.items[0]?.displayTitle, "Form form-1");
  assert.equal(page.items[0]?.displaySubtitle, "slug-form-1");
});

test("a stale confirmation version leaves the newer row and the Trash index unchanged", async () => {
  const h = harness();
  seedForm(h, "form-1", { version: 2 });
  const before = h.db.$client.prepare("SELECT * FROM form_definitions WHERE id = ?").get("form-1");
  const outcome = await moveToTrash({ workspaceId: WS, entityType: "form", entityId: "form-1", actor: { principalId: "p-1" }, expectedVersion: 1 }, { registry: h.registry, trash: h.trash, authorize: h.authorize, clock: { nowIso: () => AT }, readLiveSnapshot: input => readLiveSnapshot(input, { kernel: contentKernel({ store: h.db }), registry: h.registry }) });
  assert.deepEqual(outcome, { ok: false, reason: "version-changed" });
  assert.deepEqual(h.db.$client.prepare("SELECT * FROM form_definitions WHERE id = ?").get("form-1"), before);
  assert.deepEqual(await h.trash.list({ workspaceId: WS, now: AT, limit: 10 }), { items: [], nextCursor: null });
});

test("a not-found race from TrashPort.trash itself surfaces as not-found, not thrown", async () => {
  const h = harness();
  seedForm(h, "form-1");
  const racingTrash: TrashPort = {
    ...h.trash,
    trash: async () => ({ ok: false, reason: "not-found" }),
  };
  const outcome = await moveToTrash({ workspaceId: WS, entityType: "form", entityId: "form-1", actor: { principalId: "p-1" } }, { registry: h.registry, trash: racingTrash, authorize: h.authorize, clock: { nowIso: () => AT }, readLiveSnapshot: input => readLiveSnapshot(input, { kernel: contentKernel({ store: h.db }), registry: h.registry }) });
  assert.deepEqual(outcome, { ok: false, reason: "not-found" });
});

test("a version-changed race from TrashPort.trash itself surfaces as version-changed", async () => {
  const h = harness();
  seedForm(h, "form-1");
  const racingTrash: TrashPort = {
    ...h.trash,
    trash: async () => ({ ok: false, reason: "version-changed" }),
  };
  const outcome = await moveToTrash({ workspaceId: WS, entityType: "form", entityId: "form-1", actor: { principalId: "p-1" } }, { registry: h.registry, trash: racingTrash, authorize: h.authorize, clock: { nowIso: () => AT }, readLiveSnapshot: input => readLiveSnapshot(input, { kernel: contentKernel({ store: h.db }), registry: h.registry }) });
  assert.deepEqual(outcome, { ok: false, reason: "version-changed" });
});

test("a blocked race from TrashPort.trash itself passes the code and count straight through", async () => {
  const h = harness();
  seedForm(h, "form-1");
  const racingTrash: TrashPort = {
    ...h.trash,
    trash: async () => ({ ok: false, reason: "blocked", code: "TERM_HAS_CHILDREN", count: 2 }),
  };
  const outcome = await moveToTrash({ workspaceId: WS, entityType: "form", entityId: "form-1", actor: { principalId: "p-1" } }, { registry: h.registry, trash: racingTrash, authorize: h.authorize, clock: { nowIso: () => AT }, readLiveSnapshot: input => readLiveSnapshot(input, { kernel: contentKernel({ store: h.db }), registry: h.registry }) });
  assert.deepEqual(outcome, { ok: false, reason: "blocked", code: "TERM_HAS_CHILDREN", count: 2 });
});

// ---------------------------------------------------------------------------
// `hiddenWithParent` (registry.ts's `term` entry): a term is trashed the moment its taxonomy is,
// with no second write. `not-trashed.ts`'s `notTrashed` ANDs the parent check into moveToTrash's own
// read, so a live term under a trashed taxonomy must read exactly like an already-trashed row does
// elsewhere in this file: `not-found`, never touching the term's own row. Real SQLite, real `term`
// registry entry — not a fake port, since the whole point is `notTrashed`'s SQL-built `NOT EXISTS`.
// ---------------------------------------------------------------------------

test("a live term whose taxonomy is trashed reads as not-found — hiddenWithParent, never a second write", async () => {
  const h = harness();
  h.granted.add("admin.taxonomy.manage");
  seedTaxonomy(h, "tax-1", { status: "trash", version: 1 });
  seedTerm(h, "term-1", "tax-1", { status: "active", version: 1 });

  const outcome = await moveToTrash({ workspaceId: WS, entityType: "term", entityId: "term-1", actor: { principalId: "p-1" } }, { registry: h.registry, trash: h.trash, authorize: h.authorize, clock: { nowIso: () => AT }, readLiveSnapshot: input => readLiveSnapshot(input, { kernel: contentKernel({ store: h.db }), registry: h.registry }) });
  assert.deepEqual(outcome, { ok: false, reason: "not-found" });

  const row = h.db.$client.prepare(`SELECT status, version FROM terms WHERE id = ?`).get("term-1") as { status: string; version: number };
  assert.deepEqual(row, { status: "active", version: 1 }, "moveToTrash must never write to a term hidden through its parent");
});

test("a live term whose taxonomy is LIVE trashes normally — hiddenWithParent only fires when the parent actually is trashed", async () => {
  const h = harness();
  h.granted.add("admin.taxonomy.manage");
  seedTaxonomy(h, "tax-1", { status: "active", version: 1 });
  seedTerm(h, "term-1", "tax-1", { status: "active", version: 1 });

  const outcome = await moveToTrash({ workspaceId: WS, entityType: "term", entityId: "term-1", actor: { principalId: "p-1" } }, { registry: h.registry, trash: h.trash, authorize: h.authorize, clock: { nowIso: () => AT }, readLiveSnapshot: input => readLiveSnapshot(input, { kernel: contentKernel({ store: h.db }), registry: h.registry }) });
  assert.deepEqual(outcome, { ok: true, version: 2 });

  const row = h.db.$client.prepare(`SELECT status, version FROM terms WHERE id = ?`).get("term-1") as { status: string; version: number };
  assert.deepEqual(row, { status: "trash", version: 2 });
});

for (const expectedVersion of [undefined, null, 4, 3]) {
  test(`moveToTrash confirmation ${String(expectedVersion)} pins the snapshot write contract`, async () => {
    const h = harness();
    seedForm(h, "l128-form", { version: 4 });
    const calls: Parameters<TrashPort["trash"]>[0][] = [];
    const outcome = await moveToTrash({
      workspaceId: WS, entityType: "form", entityId: "l128-form", actor: { principalId: "l128-actor" }, expectedVersion,
    }, { registry: h.registry, authorize: h.authorize, clock: { nowIso: () => AT }, trash: { ...h.trash, trash: async (args) => {
        calls.push(args);
        return { ok: true, version: 5, noop: true, priorMarker: "ignored" };
      } }, readLiveSnapshot: input => readLiveSnapshot(input, { kernel: contentKernel({ store: h.db }), registry: h.registry }) });
    if (expectedVersion === null || expectedVersion === 3) {
      assert.deepEqual(outcome, { ok: false, reason: "version-changed" });
      assert.deepEqual(calls, []);
      return;
    }
    assert.deepEqual(outcome, { ok: true, version: 5 });
    assert.deepEqual(calls, [{ workspaceId: WS, entityType: "form", entityId: "l128-form",
      actor: { principalId: "l128-actor" }, display: { title: "Form l128-form", subtitle: "slug-l128-form" },
      at: AT, expectedVersion: 4 }]);
  });
}

const l128Markers: Awaited<ReturnType<TrashPort["trash"]>>[] = [
  { ok: true, version: null }, { ok: false, reason: "not-found" },
  { ok: false, reason: "version-changed" }, { ok: false, reason: "blocked", code: "CHILDREN", count: 2 },
];
for (const marker of l128Markers) {
  test(`moveToTrash preserves the marker outcome ${JSON.stringify(marker)} for an unversioned kind`, async () => {
    const h = harness();
    seedForm(h, "l128-unversioned");
    const entry = { ...h.registry.get("form")!, versionColumn: undefined, display: { title: "form_definitions.name" } };
    const registry = new Map([["form", entry]]);
    const outcome = await moveToTrash({ workspaceId: WS, entityType: "form", entityId: "l128-unversioned",
      actor: { principalId: "actor" }, expectedVersion: 999 }, { registry, authorize: h.authorize, clock: { nowIso: () => AT }, trash: { ...h.trash, trash: async (args) => {
        assert.deepEqual(args.display, { title: "Form l128-unversioned", subtitle: null });
        assert.equal(args.expectedVersion, null);
        return marker;
      } }, readLiveSnapshot: input => readLiveSnapshot(input, { kernel: contentKernel({ store: h.db }), registry: registry }) });
    assert.deepEqual(outcome, marker);
  });
}
