import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { openPgliteKernel } from "../../kernel/drivers/pglite.js";
import { siteConsentRevisions } from "../0021_site_consent_revisions.js";
import { runMigrations } from "../runner.js";

for (const dialect of ["sqlite", "pglite"] as const) {
  test(`${dialect}: consent revisions keep tenant identity and independent nullable draft and published heads`, async () => {
    const kernel = dialect === "sqlite" ? openMemorySqliteKernel<unknown>() : openPgliteKernel<unknown>();
    try {
      const step = siteConsentRevisions({ checksum: "b".repeat(64) });
      assert.deepEqual((await runMigrations({ kernel, steps: [step] })).applied, ["0021_site_consent_revisions"]);
      await kernel.execute(sql`INSERT INTO site_consent_revisions VALUES
        ('w1','r1','{"analytics":false}','owner-a','2026-10-20T12:00:00Z'),
        ('w1','r2','{"analytics":true}','owner-b','2026-10-20T13:00:00Z'),
        ('w2','r1','{"essential":true}','owner-c','2026-10-20T14:00:00Z')`);
      await assert.rejects(kernel.execute(sql`INSERT INTO site_consent_revisions VALUES ('w1','r1','{}','other','later')`),
        dialect === "sqlite" ? /UNIQUE constraint failed/ : /duplicate key value violates unique constraint/);
      await kernel.execute(sql`INSERT INTO site_consent_heads (workspace_id) VALUES ('w1'),('w2')`);
      assert.deepEqual(await kernel.query(sql`SELECT * FROM site_consent_heads ORDER BY workspace_id`), [
        { workspace_id: "w1", draft_id: null, published_id: null }, { workspace_id: "w2", draft_id: null, published_id: null },
      ]);
      await assert.rejects(kernel.execute(sql`INSERT INTO site_consent_heads (workspace_id) VALUES ('w1')`),
        dialect === "sqlite" ? /UNIQUE constraint failed/ : /duplicate key value violates unique constraint/);
      await kernel.execute(sql`UPDATE site_consent_heads SET draft_id='r2',published_id='r1' WHERE workspace_id='w1'`);
      const heads = await kernel.query(sql`SELECT * FROM site_consent_heads ORDER BY workspace_id`);
      assert.deepEqual(heads, [
        { workspace_id: "w1", draft_id: "r2", published_id: "r1" }, { workspace_id: "w2", draft_id: null, published_id: null },
      ]);
      await assert.rejects(kernel.transaction(async () => {
        await kernel.execute(sql`UPDATE site_consent_heads SET published_id=draft_id WHERE workspace_id='w1'`);
        await kernel.execute(sql`INSERT INTO site_consent_revisions VALUES ('w1','r3','{}','owner-d','later')`);
        throw new Error("injected consent publication failure");
      }), { name: "Error", message: "injected consent publication failure" });
      assert.deepEqual(await kernel.query(sql`SELECT * FROM site_consent_heads ORDER BY workspace_id`), heads);
      assert.deepEqual(await kernel.query(sql`SELECT * FROM site_consent_revisions ORDER BY workspace_id,id`), [
        { workspace_id: "w1", id: "r1", config_json: '{"analytics":false}', actor_id: "owner-a", created_at: "2026-10-20T12:00:00Z" },
        { workspace_id: "w1", id: "r2", config_json: '{"analytics":true}', actor_id: "owner-b", created_at: "2026-10-20T13:00:00Z" },
        { workspace_id: "w2", id: "r1", config_json: '{"essential":true}', actor_id: "owner-c", created_at: "2026-10-20T14:00:00Z" },
      ]);
      assert.deepEqual((await runMigrations({ kernel, steps: [step] })).applied, []);
    } finally { await kernel.close(); }
  });
}
