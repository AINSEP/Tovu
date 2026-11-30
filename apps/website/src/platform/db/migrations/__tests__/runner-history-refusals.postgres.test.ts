import { after, before, test } from "node:test";

import { dropDatabase, freshPostgresDatabase } from "../../__tests__/postgres-database.js";
import { openPostgresKernel } from "../../kernel/drivers/postgres.js";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { assertHistoryRefusal, prepareHistoryRefusals } from "./runner-history-refusals.postgres.fixture.js";

const DATABASE = "tovu_migrations_pg_history_refusals";
let kernel: KyselyKernel<unknown> | undefined;

before(async () => {
  kernel = openPostgresKernel<unknown>({ connectionString: freshPostgresDatabase(DATABASE) });
  await prepareHistoryRefusals({ kernel });
});

after(async () => {
  try { await kernel?.close(); } finally { dropDatabase({ database: DATABASE }); }
});

for (const history of ["content", "chat"] as const) {
  for (const refusal of ["checksum", "unknown"] as const) {
    test(`Postgres: ${history} ${refusal} history refuses pending DDL and data without changing either ledger`, async () => {
      await assertHistoryRefusal({ kernel: kernel!, history, refusal });
    });
  }
}
