import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";
import { listColumns } from "@jini-ai/db/kernel";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { eachDialect } from "../../kernel/__tests__/dialect-matrix.js";
import { MIGRATION_CHECKSUMS } from "../checksums.js";
import { CONTENT_MIGRATIONS } from "../index.js";
import { runMigrations } from "../runner.js";
import { MAIL_SEND_LEDGER_ERROR_MESSAGE_ID, MAIL_SEND_LEDGER_ERROR_MESSAGE_STATEMENTS } from "../0052_mail_send_ledger_error_message.js";

/** Bug 2737: migration 0052 adds the nullable `mail_send_ledger.error_message` column the mail ledger
 *  writes once `storeErrorMessage` is on. Additive only, applied once, pinned checksum, no backfill and
 *  no CHECK, on SQLite and PGlite alike. Rows written before it keep NULL: no text was recorded. */
const AT = "2026-01-01T00:00:00.000Z";

test("0052 is registered after 0051 with its pinned checksum and only an ADD COLUMN statement", () => {
  const index = CONTENT_MIGRATIONS.findIndex(step => step.id === MAIL_SEND_LEDGER_ERROR_MESSAGE_ID);
  assert.ok(index > 0, "the mail ledger error message step must be registered in the content history");
  assert.equal(CONTENT_MIGRATIONS[index - 1]?.id, "0051_postgres_bigint_counters");
  assert.equal(CONTENT_MIGRATIONS[index]?.checksum, MIGRATION_CHECKSUMS[MAIL_SEND_LEDGER_ERROR_MESSAGE_ID]);
  for (const statement of MAIL_SEND_LEDGER_ERROR_MESSAGE_STATEMENTS) {
    assert.match(statement, /^ALTER TABLE mail_send_ledger ADD COLUMN error_message text$/, "nullable, no default, no CHECK, no backfill");
  }
});

for (const adapter of eachDialect({ tables: ["workspaces", "mail_send_ledger"], make: kernel => kernel })) {
  test(`[${adapter.name}] a fresh database has a nullable error_message on the ledger`, async t => {
    const kernel = adapter.make() as KyselyKernel<unknown>;
    if (adapter.dialect === "sqlite") t.after(() => kernel.close());
    const column = (await listColumns({ kernel, table: "mail_send_ledger" })).find(entry => entry.name === "error_message");
    assert.ok(column, "fresh mail_send_ledger has error_message");
    assert.equal(column.notNull, false, "error_message is nullable");
  });

  test(`[${adapter.name}] a database at 0051 migrates and its existing ledger rows keep a NULL message`, async t => {
    const kernel = adapter.make() as KyselyKernel<unknown>;
    if (adapter.dialect === "sqlite") t.after(() => kernel.close());
    await kernel.execute(sql.raw("ALTER TABLE mail_send_ledger DROP COLUMN error_message"));
    await kernel.execute(sql`INSERT INTO workspaces (id, name, slug, created_at) VALUES ('w', 'W', 'w', ${AT})`);
    await kernel.execute(sql`INSERT INTO mail_send_ledger (workspace_id, idempotency_key, recipient, payload_hash, lane, provider_id, outcome, error_code, created_at, updated_at, activity_id)
      VALUES ('w', 'mail:old', 'a@example.com', 'hash', 'transactional', 'smtp', 'failed', 'rejected', ${AT}, ${AT}, 'activity-1')`);
    const step = CONTENT_MIGRATIONS.find(entry => entry.id === MAIL_SEND_LEDGER_ERROR_MESSAGE_ID);
    assert.ok(step, "the step is registered");
    const options = { ledgerTable: "mail_ledger_error_message_test_migrations" };
    assert.deepEqual((await runMigrations({ kernel, steps: [step] }, options)).applied, [MAIL_SEND_LEDGER_ERROR_MESSAGE_ID]);
    const column = (await listColumns({ kernel, table: "mail_send_ledger" })).find(entry => entry.name === "error_message");
    assert.equal(column?.notNull ?? true, false, "error_message is nullable");
    assert.deepEqual(await kernel.query(sql`SELECT outcome, error_code, error_message FROM mail_send_ledger`),
      [{ outcome: "failed", error_code: "rejected", error_message: null }]);
    assert.deepEqual((await runMigrations({ kernel, steps: [step] }, options)).applied, [], "applied once");
  });
}
