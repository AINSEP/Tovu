import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { sql } from "kysely";

import type { MigrationStep } from "@jini-ai/core/contracts/storage";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { dropDatabase, freshPostgresDatabase } from "../../__tests__/postgres-database.js";
import { openPostgresKernel } from "../../kernel/drivers/postgres.js";
import { runMigrations } from "../runner.js";

type Kernel = KyselyKernel<unknown>;
interface Connections { first: Kernel; second: Kernel; observer: Kernel }
const ID = "0001_lock_probe";
const CHECKSUM = "e".repeat(64);

function gate(_required = {}, _optional = {}) {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

function heldStep({ failFirst }: { failFirst: boolean }, _optional = {}) {
  const entered = gate();
  const finish = gate();
  let runs = 0;
  const step: MigrationStep<Kernel> = {
    id: ID, checksum: CHECKSUM,
    up: async kernel => {
      runs += 1;
      await kernel.execute(sql`CREATE TABLE lock_probe (id integer PRIMARY KEY, attempt integer NOT NULL)`);
      await kernel.execute(sql`INSERT INTO lock_probe VALUES (1, ${runs})`);
      if (runs !== 1) return;
      entered.release();
      await finish.promise;
      if (failFirst) throw new Error("lock probe: deliberately reject the first migration attempt");
    },
  };
  return { step, entered, finish, runs: () => runs };
}

/** Observe server state, rather than guessing contention from elapsed time or a scheduled sleep. */
async function waitForBlocker(
  { observer, holderPid, waiterPid }: { observer: Kernel; holderPid: number; waiterPid: number }, _optional = {},
): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const [row] = await observer.query<{ blocked: boolean }>(sql`SELECT EXISTS (
      SELECT 1 FROM pg_locks WHERE pid = ${waiterPid} AND locktype = 'advisory' AND NOT granted
      AND ${holderPid} = ANY(pg_blocking_pids(pid))
    ) AS blocked`);
    if (row.blocked) return;
    await delay(10);
  }
  assert.fail("the second migration session never waited for the first session's advisory lock");
}

async function exerciseContention(
  { first, second, observer, failFirst }: Connections & { failFirst: boolean }, _optional = {},
): Promise<void> {
  const [{ pid: holderPid }] = await first.query<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
  const [{ pid: waiterPid }] = await second.query<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
  assert.notEqual(holderPid, waiterPid);
  const probe = heldStep({ failFirst });
  const held = runMigrations({ kernel: first, steps: [probe.step] });
  // Attach the expected rejection immediately, before the intentionally failed holder can settle.
  const holder = failFirst ? assert.rejects(held, /deliberately reject the first migration attempt/).then(() => null) : held;
  let waiting: ReturnType<typeof runMigrations> | undefined;
  try {
    await Promise.race([probe.entered.promise, holder.then(() => { throw new Error("lock probe: holder finished before entering the migration"); })]);
    waiting = runMigrations({ kernel: second, steps: [probe.step] });
    // Observe early waiter failures immediately too; otherwise a rejected runner could go unhandled while polling.
    await Promise.race([
      waitForBlocker({ observer, holderPid, waiterPid }),
      waiting.then(() => { throw new Error("lock probe: waiter finished before advisory contention was observed"); }),
    ]);
    probe.finish.release();
    const [firstReport, secondReport] = await Promise.all([holder, waiting]);
    assert.equal(probe.runs(), failFirst ? 2 : 1);
    assert.deepEqual(secondReport.applied, failFirst ? [ID] : []);
    assert.deepEqual(secondReport.alreadyApplied, failFirst ? [] : [ID]);
    if (!failFirst) {
      assert.ok(firstReport);
      assert.deepEqual(firstReport.applied, [ID]);
      assert.deepEqual(firstReport.alreadyApplied, []);
    }
    assert.deepEqual(await observer.query(sql`SELECT id, checksum FROM tovu_migrations`), [{ id: ID, checksum: CHECKSUM }]);
    assert.deepEqual(await observer.query(sql`SELECT id, attempt FROM lock_probe`), [{ id: 1, attempt: failFirst ? 2 : 1 }]);
  } finally {
    probe.finish.release();
    await Promise.allSettled([holder, ...(waiting === undefined ? [] : [waiting])]);
  }
}

export async function assertContendedMigration({ failFirst }: { failFirst: boolean }, _optional = {}): Promise<void> {
  const database = `tovu_migrations_pg_lock_${failFirst ? "rollback" : "commit"}`;
  const connectionString = freshPostgresDatabase(database);
  // One connection per pool keeps each observed PID attached to the runner whose wait we inspect.
  const open = () => openPostgresKernel<unknown>({ connectionString, max: 1 });
  const connections = { first: open(), second: open(), observer: open() };
  try {
    await exerciseContention({ ...connections, failFirst });
  } finally {
    await Promise.all(Object.values(connections).map(kernel => kernel.close()));
    dropDatabase({ database });
  }
}
