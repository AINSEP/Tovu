import { test } from "node:test";

import { openPgliteKernel } from "../../kernel/drivers/pglite.js";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { assertCurrentHistory } from "./history-parity.fixture.js";

/** The same literal history and persisted-ledger assertions run on real PG in runner.postgres.test.ts. */
for (const { name, open } of [
  { name: "SQLite", open: () => openMemorySqliteKernel<unknown>() },
  { name: "PGlite", open: () => openPgliteKernel<unknown>() },
]) {
  for (const history of ["content", "chat"] as const) {
    test(`${name}: the complete ${history} history records exact checksums and reruns without changing rows`, async t => {
      // SQLite content and chat belong in separate files; each fixture starts with its own empty DB.
      const kernel = open();
      t.after(() => kernel.close());
      await assertCurrentHistory({ kernel, history });
    });
  }
}
