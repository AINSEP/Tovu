import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { openPgliteKernel } from "../../kernel/drivers/pglite.js";
import { formSubmissionRemoteReceipts } from "../0018_form_submission_remote_receipts.js";
import { runMigrations } from "../runner.js";

for (const dialect of ["sqlite", "pglite"] as const) {
  test(`${dialect}: 0018 scopes replay receipts by workspace and destination and retains them after submission purge`, async t => {
    const kernel = dialect === "sqlite" ? openMemorySqliteKernel<unknown>() : openPgliteKernel<unknown>();
    t.after(() => kernel.close());
    await kernel.execute(sql`CREATE TABLE form_submissions (id text PRIMARY KEY)`);
    await kernel.execute(sql`INSERT INTO form_submissions VALUES ('local-a')`);
    const steps = [formSubmissionRemoteReceipts({ checksum: "a".repeat(64) })];
    assert.deepEqual((await runMigrations({ kernel, steps })).applied, ["0018_form_submission_remote_receipts"]);
    await kernel.execute(sql`INSERT INTO form_submission_remote_receipts
      (workspace_id,destination_key,remote_id,submission_id,imported_at) VALUES
      ('a','host-a','remote-1','local-a','2026-10-20'),
      ('b','host-a','remote-1','local-b','2026-10-21'),
      ('a','host-b','remote-1','local-c','2026-10-22'),
      ('a','host-a','remote-2','local-d','2026-10-23')`);
    await kernel.execute(sql`DELETE FROM form_submissions WHERE id='local-a'`);
    assert.deepEqual(await kernel.query(sql`SELECT id FROM form_submissions`), []);
    // A purged local submission must not allow a repeated remote pull to resurrect it.
    await assert.rejects(kernel.execute(sql`INSERT INTO form_submission_remote_receipts
      (workspace_id,destination_key,remote_id,submission_id,imported_at)
      VALUES ('a','host-a','remote-1','resurrected','2026-10-24')`),
      dialect === "sqlite" ? /UNIQUE constraint failed/ : /duplicate key value violates unique constraint/);
    const expected = [
      { workspace_id: "a", destination_key: "host-a", remote_id: "remote-1", submission_id: "local-a", imported_at: "2026-10-20" },
      { workspace_id: "a", destination_key: "host-a", remote_id: "remote-2", submission_id: "local-d", imported_at: "2026-10-23" },
      { workspace_id: "a", destination_key: "host-b", remote_id: "remote-1", submission_id: "local-c", imported_at: "2026-10-22" },
      { workspace_id: "b", destination_key: "host-a", remote_id: "remote-1", submission_id: "local-b", imported_at: "2026-10-21" },
    ];
    assert.deepEqual(await kernel.query(sql`SELECT * FROM form_submission_remote_receipts ORDER BY workspace_id,destination_key,remote_id`), expected);
    assert.deepEqual((await runMigrations({ kernel, steps })).applied, []);
    assert.deepEqual(await kernel.query(sql`SELECT * FROM form_submission_remote_receipts ORDER BY workspace_id,destination_key,remote_id`), expected);
  });
}
