import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import type { MigrationStep } from "@jini-ai/core/contracts/storage";

/**
 * owner decision 2026-11-30: match the generated Postgres head with a new widening step;
 * shipped 0042/0048 and their recorded checksums must stay intact. SQLite INTEGER already
 * stores signed 64-bit values, so its schema needs no change.
 * Postgres preserves values, defaults and NOT NULL constraints while widening these columns.
 * @complexity O(rows) per table: Postgres may rewrite tables and hold exclusive DDL locks.
 */
const COLUMNS = [
  ["webhook_subscriptions", "version"],
  ["external_mcp_servers", "version"],
  ["identity_users", "version"],
  ["roles", "version"],
  ["policies", "version"],
  ["workspaces", "version"],
  ["blob_gc_journal", "attempts"],
] as const;

async function widenPostgresCounters({ kernel }: { kernel: KyselyKernel<unknown> }, _optional = {}): Promise<void> {
  if (kernel.dialect !== "postgres") return;
  for (const [table, column] of COLUMNS) {
    await kernel.execute(sql`ALTER TABLE ${sql.table(table)} ALTER COLUMN ${sql.ref(column)} TYPE bigint`);
  }
}

/** Append the correction to the ADR-066 history; the runner owns its transaction and ledger. */
export function postgresBigintCounters({ checksum }: { checksum: string }, _optional = {}): MigrationStep<KyselyKernel<unknown>> {
  return { id: "0051_postgres_bigint_counters", checksum, up: kernel => widenPostgresCounters({ kernel }, {}) };
}
