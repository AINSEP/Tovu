/** Step 0044: creator kind on scheduled sends/posts (existing rows stay `person`) + the resume-hold table. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { eachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { CONTENT_MIGRATIONS } from "../index.js";
import { runMigrations } from "../runner.js";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { agentPauseCreatorKind, AGENT_PAUSE_CREATOR_KIND_ID, AGENT_PAUSE_CREATOR_KIND_STATEMENTS } from "../0044_agent_pause_creator_kind.js";

test("0044 bootstrap preserves legacy posts and campaigns as people and persists one hold per workspace", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  assert.equal(AGENT_PAUSE_CREATOR_KIND_ID, "0044_agent_pause_creator_kind");
  await kernel.execute(sql`CREATE TABLE newsletter_campaigns (id text PRIMARY KEY, subject text)`);
  await kernel.execute(sql`CREATE TABLE posts (id text PRIMARY KEY, title text)`);
  await kernel.execute(sql`INSERT INTO newsletter_campaigns VALUES ('campaign','Kept subject')`);
  await kernel.execute(sql`INSERT INTO posts VALUES ('post','Kept title')`);
  for (const statement of AGENT_PAUSE_CREATOR_KIND_STATEMENTS) await kernel.execute(sql.raw(statement));
  assert.deepEqual(await kernel.query(sql`SELECT * FROM newsletter_campaigns`), [{ id: "campaign", subject: "Kept subject", created_by_kind: "person" }]);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM posts`), [{ id: "post", title: "Kept title", created_by_kind: "person" }]);
  await kernel.execute(sql`INSERT INTO agent_pause_holds VALUES ('w','2026-11-24'), ('other','2026-11-25')`);
  await assert.rejects(kernel.execute(sql`INSERT INTO agent_pause_holds VALUES ('w','2026-11-26')`), {
    code: "SQLITE_CONSTRAINT_PRIMARYKEY", message: "UNIQUE constraint failed: agent_pause_holds.workspace_id",
  });
  assert.deepEqual(await kernel.query(sql`SELECT * FROM agent_pause_holds ORDER BY workspace_id`), [
    { workspace_id: "other", held_since: "2026-11-25" }, { workspace_id: "w", held_since: "2026-11-24" },
  ]);
});

test("0044 propagates a second-table failure so partial creator attribution rolls back before retry", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE newsletter_campaigns (id text PRIMARY KEY)`);
  await kernel.execute(sql`CREATE TABLE posts (id text PRIMARY KEY, created_by_kind text)`);
  await kernel.execute(sql`INSERT INTO newsletter_campaigns VALUES ('legacy')`);
  const step = agentPauseCreatorKind({ checksum: "f".repeat(64) }, {});
  assert.equal(step.id, "0044_agent_pause_creator_kind");
  assert.equal(step.checksum, "f".repeat(64));
  await assert.rejects(kernel.transaction(() => step.up(kernel, { note: assert.fail })), {
    code: "SQLITE_ERROR", message: "duplicate column name: created_by_kind",
  });
  assert.deepEqual(await kernel.query(sql`SELECT * FROM newsletter_campaigns`), [{ id: "legacy" }]);
  assert.deepEqual(await kernel.query(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'agent_pause_holds'`), []);
  await kernel.execute(sql`ALTER TABLE posts DROP COLUMN created_by_kind`);
  await kernel.transaction(() => step.up(kernel, { note: assert.fail }));
  await kernel.execute(sql`INSERT INTO posts (id) VALUES ('new')`);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM newsletter_campaigns`), [{ id: "legacy", created_by_kind: "person" }]);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM posts`), [{ id: "new", created_by_kind: "person" }]);
  await kernel.execute(sql`INSERT INTO agent_pause_holds VALUES ('w','held')`);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM agent_pause_holds`), [{ workspace_id: "w", held_since: "held" }]);
});

const CAMPAIGN_COLUMNS = sql`id, workspace_id, status, subject, from_name, from_email, reply_to, list_id, counters_json, version, created_by_principal, created_at, updated_at`;
const campaignValues = (id: string) => sql`${id}, 'w', 'scheduled', 's', 'n', 'a@example.com', 'a@example.com', 'l', '{}', 1, 'p', '2026-11-24', '2026-11-24'`;

for (const adapter of eachDialect({ tables: ["newsletter_campaigns", "posts", "agent_pause_holds"], make: db => db })) {
  test(`[${adapter.name}] 0044 attributes existing scheduled sends to a person and adds the resume-hold table`, async t => {
    const db = adapter.make();
    if (adapter.dialect === "sqlite") t.after(() => db.close());
    // Reconstruct the preceding shape so the upgrade, rather than only fresh bootstrap, is tested.
    await db.execute(sql`DROP TABLE agent_pause_holds`);
    await db.execute(sql`ALTER TABLE newsletter_campaigns DROP COLUMN created_by_kind`);
    await db.execute(sql`ALTER TABLE posts DROP COLUMN created_by_kind`);
    await db.execute(sql`INSERT INTO newsletter_campaigns (${CAMPAIGN_COLUMNS}) VALUES (${campaignValues("legacy")})`);
    const step = CONTENT_MIGRATIONS.find(entry => entry.id === "0044_agent_pause_creator_kind")!;
    const options = { ledgerTable: "agent_pause_test_migrations" };
    assert.deepEqual((await runMigrations({ kernel: db as KyselyKernel<unknown>, steps: [step] }, options)).applied, [step.id]);
    assert.deepEqual(await db.query(sql`SELECT id, created_by_kind FROM newsletter_campaigns`), [{ id: "legacy", created_by_kind: "person" }]);
    await db.execute(sql`INSERT INTO newsletter_campaigns (${CAMPAIGN_COLUMNS}) VALUES (${campaignValues("unstated")})`);
    await db.execute(sql`INSERT INTO newsletter_campaigns (${CAMPAIGN_COLUMNS}, created_by_kind) VALUES (${campaignValues("agent-made")}, 'agent')`);
    assert.deepEqual(await db.query(sql`SELECT id, created_by_kind FROM newsletter_campaigns ORDER BY id`),
      [{ id: "agent-made", created_by_kind: "agent" }, { id: "legacy", created_by_kind: "person" }, { id: "unstated", created_by_kind: "person" }]);
    assert.deepEqual(await db.query(sql`SELECT created_by_kind FROM posts`), []);
    await db.execute(sql`INSERT INTO agent_pause_holds (workspace_id, held_since) VALUES ('w', '2026-11-24')`);
    await assert.rejects(db.execute(sql`INSERT INTO agent_pause_holds (workspace_id, held_since) VALUES ('w', '2026-11-25')`), "one hold per workspace");
    assert.deepEqual((await runMigrations({ kernel: db as KyselyKernel<unknown>, steps: [step] }, options)).applied, []);
  });
}
