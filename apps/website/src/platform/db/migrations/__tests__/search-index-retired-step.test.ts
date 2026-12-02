import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";
import { eachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { CONTENT_MIGRATIONS } from "../index.js";
import { runMigrations } from "../runner.js";
import { MIGRATION_CHECKSUMS } from "../checksums.js";
import { searchIndexRetired } from "../0028_search_index_retired.js";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { assertDdlFailureRollsBack } from "./ddl-failure.fixture.js";

/**
 * @file Migration 0028 (`0028_search_index_retired`) on SQLite and PGlite: registered at the head
 * with its pinned checksum, creates its table once, and keeps one row per retired (site, provider,
 * generation).
 */

const ID = "0028_search_index_retired";

test("sqlite: 0028 propagates a retired-table conflict and retries with generation isolation", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE search_index_retired (legacy text)`);
  const step = searchIndexRetired({ checksum: "b".repeat(64) }, {});
  await assertDdlFailureRollsBack({ kernel, step, id: "0028_search_index_retired", message: "table search_index_retired already exists" });
  await kernel.execute(sql`DROP TABLE search_index_retired`);
  await kernel.transaction(() => step.up(kernel, { note: () => {} }));
  await kernel.execute(sql`INSERT INTO search_index_retired VALUES ('site', 'provider', 3, 1760000000000), ('site', 'provider', 4, 1760000000001)`);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM search_index_retired ORDER BY generation`), [
    { site_id: "site", provider_id: "provider", generation: 3, retired_at_ms: 1760000000000 },
    { site_id: "site", provider_id: "provider", generation: 4, retired_at_ms: 1760000000001 },
  ]);
});
const DUPLICATE = { sqlite: /UNIQUE constraint failed/, pglite: /duplicate key value violates unique constraint/ };
const retire = (generation: number) =>
  sql`INSERT INTO search_index_retired (site_id, provider_id, generation, retired_at_ms) VALUES ('s', 'meilisearch', ${generation}, 1760000000000)`;

for (const adapter of eachDialect({ tables: ["search_index_retired"], make: kernel => kernel })) {
  const name = adapter.name as "sqlite" | "pglite";

  test(`[${name}] 0028 is registered in order, pinned, and creates its table once`, async () => {
    const kernel = adapter.make();
    try {
      const step = CONTENT_MIGRATIONS.find(entry => entry.id === ID);
      assert.ok(step, "0028 must be registered in the active history");
      assert.equal(step.checksum, MIGRATION_CHECKSUMS[ID]);
      // 0029+ shipped after this step; pin its slot rather than "head" (the test predated them).
      assert.equal(CONTENT_MIGRATIONS[CONTENT_MIGRATIONS.indexOf(step) + 1]?.id, "0029_mail_activity_indexes", "0028 is followed directly by 0029");
      await kernel.execute(sql.raw("DROP TABLE search_index_retired"));
      const options = { ledgerTable: "search_index_retired_step_contract_migrations" };
      assert.deepEqual((await runMigrations({ kernel: kernel as KyselyKernel<unknown>, steps: [step] }, options)).applied, [ID]);
      assert.deepEqual((await runMigrations({ kernel: kernel as KyselyKernel<unknown>, steps: [step] }, options)).applied, [], "a second run applies nothing");
      assert.deepEqual(await kernel.query(sql`SELECT * FROM search_index_retired`), []);
    } finally {
      if (name === "sqlite") await kernel.close();
    }
  });

  test(`[${name}] 0028 keeps one row per retired (site, provider, generation)`, async () => {
    const kernel = adapter.make();
    try {
      await kernel.execute(retire(1));
      await kernel.execute(retire(2));
      await assert.rejects(kernel.execute(retire(1)), DUPLICATE[name]);
      assert.equal((await kernel.query(sql`SELECT generation FROM search_index_retired`)).length, 2);
    } finally {
      if (name === "sqlite") await kernel.close();
    }
  });
}
