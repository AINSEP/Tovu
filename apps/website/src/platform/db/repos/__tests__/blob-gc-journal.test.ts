import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { eachDialect } from "../../kernel/__tests__/dialect-matrix.js";
import { openContentDb } from "../../sqlite/content-db.js";
import { closeSqliteConnection, sqliteKernel } from "../../kernel/drivers/sqlite.js";
import { createBlobGcJournal } from "../blob-gc-journal.js";

const WS = "00000000-0000-4000-8000-000000000001";

for (const adapter of eachDialect({ tables: ["blob_gc_journal", "asset_blobs"], make: kernel => kernel as KyselyKernel<unknown> })) {
  test(`[${adapter.name}] journal reads stored provenance and lists only legacy orphans`, async t => {
    const kernel = adapter.make();
    if (adapter.dialect === "sqlite") t.after(() => kernel.close());
    for (const [sha, status] of [["aaa", "tombstoned"], ["bbb", "tombstoned"], ["ccc", "active"]] as const) {
      await kernel.execute(sql`INSERT INTO asset_blobs (id, workspace_id, sha256, storage_key, created_by_principal, created_at, status) VALUES (${`id-${sha}`}, ${WS}, ${sha}, ${`media/${sha}`}, 'owner', '2026-01-01T00:00:00.000Z', ${status})`);
    }
    const journal = createBlobGcJournal({ kernel }, {});
    assert.deepEqual(await journal.list({ workspaceId: WS }), []);
    const base = { id: "media/aaa", workspaceId: WS, sha256: "aaa", storageKey: "media/aaa", journaledAt: "2026-02-01T00:00:00.000Z" };
    await kernel.execute(sql`INSERT INTO blob_gc_journal (workspace_id, storage_key, sha256, kind, reason, journaled_at)
      VALUES (${WS}, ${base.storageKey}, ${base.sha256}, 'original', 'trash-ttl', ${base.journaledAt})`);
    await kernel.execute(sql`UPDATE asset_blobs SET purge_reason = 'trash-ttl' WHERE workspace_id = ${WS} AND sha256 = ${base.sha256}`);
    assert.deepEqual(await journal.list({ workspaceId: WS }), [{ ...base, kind: "original", reason: "trash-ttl" }]);
    assert.deepEqual(await journal.listLegacyOrphans({ workspaceId: WS }), [{ sha256: "bbb", storageKey: "media/bbb" }]);
  });
}

test("journal reads a stored rendition with its manual purge reason", async t => {
  const db = openContentDb({ filePath: ":memory:" });
  t.after(() => closeSqliteConnection({ source: db }));
  const kernel = sqliteKernel<unknown>({ source: db });
  const journal = createBlobGcJournal({ kernel });
  const base = { id: "media/abc", workspaceId: WS, storageKey: "media/abc", sha256: "abc", journaledAt: "2026-02-01T00:00:00.000Z", reason: "manual" } as const;
  assert.deepEqual(await journal.list({ workspaceId: WS }), []);
  await kernel.execute(sql`INSERT INTO blob_gc_journal (workspace_id, storage_key, sha256, kind, reason, journaled_at)
    VALUES (${WS}, ${base.storageKey}, ${base.sha256}, 'rendition', ${base.reason}, ${base.journaledAt})`);
  assert.deepEqual(await journal.list({ workspaceId: WS }), [{ ...base, kind: "rendition" }]);
});
