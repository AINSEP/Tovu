import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { openPgliteKernel } from "../../kernel/drivers/pglite.js";
import { siteConsentRevisions } from "../0021_site_consent_revisions.js";
import { runMigrations } from "../runner.js";

for (const dialect of ["sqlite", "pglite"] as const) {
  test(`${dialect}: 0021 retains workspace-scoped policy revisions and independent draft and published heads`, async t => {
    const kernel = dialect === "sqlite" ? openMemorySqliteKernel<unknown>() : openPgliteKernel<unknown>();
    t.after(() => kernel.close());
    const steps = [siteConsentRevisions({ checksum: "b".repeat(64) })];
    assert.deepEqual((await runMigrations({ kernel, steps })).applied, ["0021_site_consent_revisions"]);
    const published = '{"analytics":false,"title":"Published policy"}';
    const draft = '{"analytics":true,"title":"Review this draft"}';
    const other = '{"analytics":false,"title":"Other workspace"}';
    await kernel.execute(sql`INSERT INTO site_consent_revisions (workspace_id,id,config_json,actor_id,created_at) VALUES
      ('a','v1',${published},'owner-a','2026-10-20'),
      ('a','v2',${draft},'editor-a','2026-10-21'),
      ('b','v1',${other},'owner-b','2026-10-22')`);
    await kernel.execute(sql`INSERT INTO site_consent_heads (workspace_id,draft_id,published_id)
      VALUES ('a','v2','v1'),('b',NULL,'v1')`);
    await kernel.execute(sql`INSERT INTO site_consent_heads (workspace_id) VALUES ('unconfigured')`);
    await assert.rejects(kernel.execute(sql`INSERT INTO site_consent_revisions (workspace_id,id,config_json,actor_id,created_at)
      VALUES ('a','v1','{}','intruder','2026-10-23')`),
      dialect === "sqlite" ? /UNIQUE constraint failed/ : /duplicate key value violates unique constraint/);
    await assert.rejects(kernel.execute(sql`INSERT INTO site_consent_heads (workspace_id) VALUES ('a')`),
      dialect === "sqlite" ? /UNIQUE constraint failed/ : /duplicate key value violates unique constraint/);
    assert.deepEqual((await runMigrations({ kernel, steps })).applied, []);
    assert.deepEqual(await kernel.query(sql`SELECT * FROM site_consent_revisions ORDER BY workspace_id,id`), [
      { workspace_id: "a", id: "v1", config_json: published, actor_id: "owner-a", created_at: "2026-10-20" },
      { workspace_id: "a", id: "v2", config_json: draft, actor_id: "editor-a", created_at: "2026-10-21" },
      { workspace_id: "b", id: "v1", config_json: other, actor_id: "owner-b", created_at: "2026-10-22" },
    ]);
    assert.deepEqual(await kernel.query(sql`SELECT * FROM site_consent_heads ORDER BY workspace_id`), [
      { workspace_id: "a", draft_id: "v2", published_id: "v1" },
      { workspace_id: "b", draft_id: null, published_id: "v1" },
      { workspace_id: "unconfigured", draft_id: null, published_id: null },
    ]);
  });
}
