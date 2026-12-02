import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";
import { eachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { DOMAIN_BINDINGS_ID } from "../0024_domain_bindings.js";
import { domainBindingVersion, DOMAIN_BINDING_VERSION_ID } from "../0026_domain_binding_version.js";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { assertDdlFailureRollsBack } from "./ddl-failure.fixture.js";
import { CONTENT_MIGRATIONS } from "../index.js";
import { runMigrations } from "../runner.js";
import { MIGRATION_CHECKSUMS } from "../checksums.js";

/**
 * @file Migration 0026 (`0026_domain_binding_version`) on SQLite and PGlite: registered after 0025
 * with its pinned checksum, adds `domain_binding.version` once, starts rows that predate it at 0
 * (what the compare-and-swap store then expects) and refuses a negative version.
 */

const CHECK = { sqlite: /CHECK constraint failed/, pglite: /violates check constraint/ };
const AT = "2026-10-21T12:00:00.000Z";

test("sqlite: 0026 rejects a duplicate version column and retries with historical versions at zero", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE domain_binding (hostname text, version integer)`);
  await kernel.execute(sql`INSERT INTO domain_binding VALUES ('retry.example', 7)`);
  const step = domainBindingVersion({ checksum: "b".repeat(64) }, {});
  await assertDdlFailureRollsBack({ kernel, step, id: "0026_domain_binding_version", message: "duplicate column name: version" });
  assert.deepEqual(await kernel.query(sql`SELECT * FROM domain_binding`), [{ hostname: "retry.example", version: 7 }]);
  await kernel.execute(sql`ALTER TABLE domain_binding DROP COLUMN version`);
  await kernel.transaction(() => step.up(kernel, { note: () => {} }));
  assert.deepEqual(await kernel.query(sql`SELECT * FROM domain_binding`), [{ hostname: "retry.example", version: 0 }]);
});

for (const adapter of eachDialect({ tables: ["domain_binding", "workspaces"], make: kernel => kernel })) {
  const name = adapter.name as "sqlite" | "pglite";
  test(`[${name}] 0026 is registered after 0025 and adds a version column starting at 0`, async () => {
    const kernel = adapter.make() as KyselyKernel<unknown>;
    try {
      const ids = CONTENT_MIGRATIONS.map(entry => entry.id);
      assert.equal(ids.indexOf(DOMAIN_BINDING_VERSION_ID), ids.indexOf("0025_mail_feedback_processed") + 1, "0026 follows 0025");
      const step = CONTENT_MIGRATIONS.find(entry => entry.id === DOMAIN_BINDING_VERSION_ID);
      const bindings = CONTENT_MIGRATIONS.find(entry => entry.id === DOMAIN_BINDINGS_ID);
      assert.ok(step && bindings);
      assert.equal(step.checksum, MIGRATION_CHECKSUMS[DOMAIN_BINDING_VERSION_ID]);
      await kernel.execute(sql`INSERT INTO workspaces (id, name, slug, created_at) VALUES ('w', 'W', 'w', ${AT})`);
      // Rebuild the 0024 table, add a row from before 0026, then apply 0026 to it.
      await kernel.execute(sql.raw("DROP TABLE domain_binding"));
      const options = { ledgerTable: "domain_binding_version_step_migrations" };
      await runMigrations({ kernel, steps: [bindings] }, options);
      await kernel.execute(sql`INSERT INTO domain_binding (workspace_id, hostname, zone, requirements_json, status, started_at, created_at, updated_at)
        VALUES ('w', 'www.example.com', 'example.com', '[]', 'pending', ${AT}, ${AT}, ${AT})`);
      assert.deepEqual((await runMigrations({ kernel, steps: [bindings, step] }, options)).applied, [DOMAIN_BINDING_VERSION_ID]);
      assert.deepEqual((await runMigrations({ kernel, steps: [bindings, step] }, options)).applied, [], "a second run applies nothing");
      const [row] = await kernel.query<{ version: number | string }>(sql`SELECT version FROM domain_binding`);
      assert.equal(Number(row?.version), 0);
      await assert.rejects(kernel.execute(sql`UPDATE domain_binding SET version = -1`), CHECK[name]);
    } finally {
      if (name === "sqlite") await kernel.close();
    }
  });
}
