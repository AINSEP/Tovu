import { test } from "node:test";

import { assertContendedMigration } from "./runner-locks.postgres.fixture.js";

test("Postgres: a waiting runner rereads the committed ledger and applies the step exactly once", { timeout: 15_000 }, async () => {
  await assertContendedMigration({ failFirst: false });
});

test("Postgres: a failed lock holder rolls back DDL and data, then the waiting runner applies the step", { timeout: 15_000 }, async () => {
  await assertContendedMigration({ failFirst: true });
});
