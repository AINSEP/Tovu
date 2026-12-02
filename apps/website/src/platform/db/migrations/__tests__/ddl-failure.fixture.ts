import assert from "node:assert/strict";
import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import type { MigrationStep } from "@jini-ai/core/contracts/storage";

/** Exercise the real step in the transaction its caller owns, including partial DDL rollback. */
export async function assertDdlFailureRollsBack({ kernel, step, id, message }: {
  kernel: KyselyKernel<unknown>;
  step: MigrationStep<KyselyKernel<unknown>>;
  id: string;
  message: string;
}, _options = {}): Promise<void> {
  assert.equal(step.id, id);
  assert.equal(step.checksum, "b".repeat(64));
  const before = await kernel.query(sql`SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name`);
  await assert.rejects(kernel.transaction(() => step.up(kernel, { note: () => {} })), {
    name: "SqliteError", code: "SQLITE_ERROR", message,
  });
  // Compare before repairing the conflict: cleanup must not hide leaked schema changes.
  assert.deepEqual(await kernel.query(sql`SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name`), before);
}
