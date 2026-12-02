import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { openPgliteKernel } from "../../kernel/drivers/pglite.js";
import { formSubmissionRemoteReceipts } from "../0018_form_submission_remote_receipts.js";
import { runMigrations } from "../runner.js";

for (const dialect of ["sqlite", "pglite"] as const) {
  test(`${dialect}: remote receipt identity includes workspace and destination and survives submission purge`, async () => {
    const kernel = dialect === "sqlite" ? openMemorySqliteKernel<unknown>() : openPgliteKernel<unknown>();
    try {
      await kernel.execute(sql`CREATE TABLE form_submissions (workspace_id text, id text, PRIMARY KEY(workspace_id,id))`);
      await kernel.execute(sql`INSERT INTO form_submissions VALUES ('w1','s1')`);
      const step = formSubmissionRemoteReceipts({ checksum: "a".repeat(64) });
      assert.deepEqual((await runMigrations({ kernel, steps: [step] })).applied, ["0018_form_submission_remote_receipts"]);
      await kernel.execute(sql`INSERT INTO form_submission_remote_receipts VALUES
        ('w1','host-a','remote-1','s1','2026-10-20T12:00:00Z'),
        ('w2','host-a','remote-1','s2','2026-10-20T12:01:00Z'),
        ('w1','host-b','remote-1','s3','2026-10-20T12:02:00Z'),
        ('w1','host-a','remote-2','s4','2026-10-20T12:03:00Z')`);
      const before = await kernel.query(sql`SELECT * FROM form_submission_remote_receipts ORDER BY workspace_id,destination_key,remote_id`);
      assert.deepEqual(before, [
        { workspace_id: "w1", destination_key: "host-a", remote_id: "remote-1", submission_id: "s1", imported_at: "2026-10-20T12:00:00Z" },
        { workspace_id: "w1", destination_key: "host-a", remote_id: "remote-2", submission_id: "s4", imported_at: "2026-10-20T12:03:00Z" },
        { workspace_id: "w1", destination_key: "host-b", remote_id: "remote-1", submission_id: "s3", imported_at: "2026-10-20T12:02:00Z" },
        { workspace_id: "w2", destination_key: "host-a", remote_id: "remote-1", submission_id: "s2", imported_at: "2026-10-20T12:01:00Z" },
      ]);
      await kernel.execute(sql`DELETE FROM form_submissions WHERE workspace_id='w1' AND id='s1'`);
      assert.deepEqual(await kernel.query(sql`SELECT * FROM form_submissions`), []);
      await assert.rejects(kernel.execute(sql`INSERT INTO form_submission_remote_receipts VALUES
        ('w1','host-a','remote-1','replacement','2026-10-20T13:00:00Z')`),
        dialect === "sqlite" ? /UNIQUE constraint failed/ : /duplicate key value violates unique constraint/);
      assert.deepEqual((await runMigrations({ kernel, steps: [step] })).applied, []);
      assert.deepEqual(await kernel.query(sql`SELECT * FROM form_submission_remote_receipts ORDER BY workspace_id,destination_key,remote_id`), before);
    } finally { await kernel.close(); }
  });
}
