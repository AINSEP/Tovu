import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { sql } from "kysely";

import type { ContentDatabase } from "#src/platform/db/content-database.generated";
import type { ContentKernel } from "#src/platform/db/content-kernel";
import { openPostgresKernel } from "#src/platform/db/kernel/drivers/postgres";
import { freshPostgresContentDatabase } from "./postgres-database.js";

export function openPostgresContentionFixture({ database, t }: { database: string; t: TestContext }) {
  const connectionString = freshPostgresContentDatabase(database);
  const first = openPostgresKernel<ContentDatabase>({ connectionString });
  const second = openPostgresKernel<ContentDatabase>({ connectionString });
  const observer = openPostgresKernel<ContentDatabase>({ connectionString });
  t.after(async () => {
    await Promise.all([first.close(), second.close(), observer.close()]);
  });
  return { first, second, observer };
}

/** Observe the competing connection waiting before the first transaction is allowed to commit. */
export async function waitForPostgresLock({
  observer, event,
}: { observer: ContentKernel; event: "advisory" | "transactionid" }): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [activity] = await observer.query(sql<{ waiting: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND wait_event = ${event}
          AND cardinality(pg_blocking_pids(pid)) > 0
      ) AS waiting
    `);
    // Releasing the writer before a waiter is visible would make this a sequential test.
    if (activity?.waiting) return;
    await delay(25);
  }
  assert.fail(`The competing write did not wait for the PostgreSQL ${event} lock`);
}
