import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";
import { eachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { mailActivityIndexes, MAIL_ACTIVITY_INDEXES_ID } from "../0029_mail_activity_indexes.js";
import { mailLedgers, MAIL_LEDGERS_ID } from "../0023_mail_ledgers.js";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { assertDdlFailureRollsBack } from "./ddl-failure.fixture.js";
import { CONTENT_MIGRATIONS } from "../index.js";
import { runMigrations } from "../runner.js";
import { MIGRATION_CHECKSUMS } from "../checksums.js";

/**
 * @file Migration 0029 (`0029_mail_activity_indexes`) on SQLite and PGlite: registered after 0028
 * with its pinned checksum, adds activity indexes and body-free observations once, and preserves
 * 0023's send results while backfilling their opaque activity identities.
 */

const AT = "2026-10-22T12:00:00.000Z";

test("sqlite: 0029 rolls back partial activity DDL and backfills only after a repaired retry", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE workspaces (id text PRIMARY KEY)`);
  await kernel.execute(sql`INSERT INTO workspaces VALUES ('w')`);
  await mailLedgers({ checksum: "b".repeat(64) }).up(kernel, { note: () => {} });
  await kernel.execute(sql`INSERT INTO mail_send_ledger (workspace_id,idempotency_key,recipient,payload_hash,lane,provider_id,outcome,created_at,updated_at)
    VALUES ('w','historical','a@example.test','hash','bulk','smtp','sent',${AT},${AT})`);
  await kernel.execute(sql`CREATE INDEX idx_mail_feedback_inbox_workspace_message ON workspaces (id)`);
  const step = mailActivityIndexes({ checksum: "b".repeat(64) }, {});
  await assertDdlFailureRollsBack({ kernel, step, id: "0029_mail_activity_indexes", message: "index idx_mail_feedback_inbox_workspace_message already exists" });
  assert.deepEqual(await kernel.query(sql`SELECT idempotency_key, outcome FROM mail_send_ledger`), [{ idempotency_key: "historical", outcome: "sent" }]);
  await kernel.execute(sql`DROP INDEX idx_mail_feedback_inbox_workspace_message`);
  await kernel.transaction(() => step.up(kernel, { note: () => {} }));
  const rows = await kernel.query<{ idempotency_key: string; outcome: string; activity_id: string; activity_retained: number }>(
    sql`SELECT idempotency_key, outcome, activity_id, activity_retained FROM mail_send_ledger`);
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0], activity_id: "opaque" }, { idempotency_key: "historical", outcome: "sent", activity_id: "opaque", activity_retained: 1 });
  assert.match(rows[0]!.activity_id, /^[a-f0-9]{32}$/);
});

async function indexNames(kernel: KyselyKernel<unknown>, name: "sqlite" | "pglite"): Promise<string[]> {
  const rows = name === "sqlite"
    ? await kernel.query<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_mail_%'`)
    : await kernel.query<{ name: string }>(sql`SELECT indexname AS name FROM pg_indexes WHERE indexname LIKE 'idx_mail_%'`);
  return rows.map(row => row.name).sort();
}

for (const adapter of eachDialect({ tables: ["mail_send_ledger", "workspaces"], make: kernel => kernel })) {
  const name = adapter.name as "sqlite" | "pglite";
  test(`[${name}] 0029 follows 0028 and adds activity storage once, preserving send results`, async () => {
    const kernel = adapter.make() as KyselyKernel<unknown>;
    try {
      const ids = CONTENT_MIGRATIONS.map(entry => entry.id);
      assert.equal(ids.indexOf(MAIL_ACTIVITY_INDEXES_ID), ids.indexOf("0028_search_index_retired") + 1, "0029 follows 0028");
      const step = CONTENT_MIGRATIONS.find(entry => entry.id === MAIL_ACTIVITY_INDEXES_ID);
      const ledgers = CONTENT_MIGRATIONS.find(entry => entry.id === MAIL_LEDGERS_ID);
      assert.ok(step && ledgers);
      assert.equal(step.checksum, MIGRATION_CHECKSUMS[MAIL_ACTIVITY_INDEXES_ID]);
      await kernel.execute(sql`INSERT INTO workspaces (id, name, slug, created_at) VALUES ('w', 'W', 'w', ${AT})`);
      // The dialect matrix built the head schema; rebuild 0023 alone, then apply 0029 to it.
      for (const table of ["mail_activity_attempts", "mail_suppression_removals", "mail_send_ledger", "mail_suppression", "mail_feedback_inbox", "mail_capture"]) await kernel.execute(sql.raw(`DROP TABLE ${table}`));
      const options = { ledgerTable: "mail_activity_indexes_step_migrations" };
      await runMigrations({ kernel, steps: [ledgers] }, options);
      await kernel.execute(sql`INSERT INTO mail_send_ledger (workspace_id, idempotency_key, recipient, payload_hash, lane, provider_id, outcome, created_at, updated_at)
        VALUES ('w', 'members:signin:h', 'a@x.test', 'p', 'transactional', 'smtp', 'sent', ${AT}, ${AT})`);
      assert.deepEqual(await indexNames(kernel, name), ["idx_mail_capture_workspace_created"]);
      assert.deepEqual((await runMigrations({ kernel, steps: [ledgers, step] }, options)).applied, [MAIL_ACTIVITY_INDEXES_ID]);
      assert.deepEqual(await indexNames(kernel, name), ["idx_mail_attempts_workspace_created", "idx_mail_capture_workspace_created", "idx_mail_feedback_inbox_workspace_message", "idx_mail_send_ledger_workspace_created"]);
      assert.deepEqual(await kernel.query(sql`SELECT idempotency_key, outcome FROM mail_send_ledger`), [{ idempotency_key: "members:signin:h", outcome: "sent" }]);
      const [historical] = await kernel.query<{ activity_id: string; activity_retained: number }>(sql`SELECT activity_id, activity_retained FROM mail_send_ledger`);
      assert.match(historical!.activity_id, /^[a-f0-9]{32}$/);
      assert.equal(historical!.activity_retained, 1);
      assert.deepEqual((await runMigrations({ kernel, steps: [ledgers, step] }, options)).applied, [], "a second run applies nothing");
      assert.deepEqual(await kernel.query(sql`SELECT activity_id, activity_retained FROM mail_send_ledger`), [historical], "a rerun preserves the backfilled identity");
      assert.deepEqual(await kernel.query(sql`SELECT * FROM mail_activity_attempts`), [], "historical sends remain in the ledger projection");
    } finally {
      if (name === "sqlite") await kernel.close();
    }
  });
}
