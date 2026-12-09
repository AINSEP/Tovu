/** ADR-066 / amended Google login S1: additive identity schema, no credential rewrite. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { eachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { listColumns } from "@jini-ai/db/kernel";
import { CONTENT_MIGRATIONS } from "../index.js";
import { runMigrations } from "../runner.js";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { memberExternalIdentities, MEMBER_EXTERNAL_IDENTITIES_STATEMENTS } from "../0035_member_external_identities.js";

test("0035 bootstrap reserves an unlinked identity's subject and provider within its workspace", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  for (const statement of MEMBER_EXTERNAL_IDENTITIES_STATEMENTS) await kernel.execute(sql.raw(statement));
  await kernel.execute(sql`INSERT INTO member_external_identities VALUES ('old','w','owner','google','issuer','subject','linked','unlinked')`);
  await assert.rejects(kernel.execute(sql`INSERT INTO member_external_identities VALUES ('relink','w','other','other-provider','issuer','subject','linked',NULL)`), {
    code: "SQLITE_CONSTRAINT_UNIQUE", message: "UNIQUE constraint failed: member_external_identities.workspace_id, member_external_identities.issuer, member_external_identities.subject",
  });
  await assert.rejects(kernel.execute(sql`INSERT INTO member_external_identities VALUES ('replace','w','owner','google','different-issuer','different-subject','linked',NULL)`), {
    code: "SQLITE_CONSTRAINT_UNIQUE", message: "UNIQUE constraint failed: member_external_identities.workspace_id, member_external_identities.member_id, member_external_identities.provider_id",
  });
  await kernel.execute(sql`INSERT INTO member_external_identities VALUES ('foreign','other-workspace','owner','google','issuer','subject','linked',NULL)`);
  assert.deepEqual(await kernel.query(sql`SELECT id, workspace_id, unlinked_at FROM member_external_identities ORDER BY id`), [
    { id: "foreign", workspace_id: "other-workspace", unlinked_at: null },
    { id: "old", workspace_id: "w", unlinked_at: "unlinked" },
  ]);
});

test("0035 index failure rolls back the association table and permits a corrected retry", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE unrelated (id text)`);
  await kernel.execute(sql`CREATE INDEX member_external_identities_workspace_subject_unique ON unrelated (id)`);
  const step = memberExternalIdentities({ checksum: "d".repeat(64) }, {});
  assert.equal(step.id, "0035_member_external_identities");
  assert.equal(step.checksum, "d".repeat(64));
  await assert.rejects(kernel.transaction(() => step.up(kernel, { note: assert.fail })), {
    code: "SQLITE_ERROR", message: "index member_external_identities_workspace_subject_unique already exists",
  });
  assert.deepEqual(await kernel.query(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'member_external_identities'`), []);
  await kernel.execute(sql`DROP INDEX member_external_identities_workspace_subject_unique`);
  await kernel.transaction(() => step.up(kernel, { note: assert.fail }));
  assert.deepEqual(await kernel.query(sql`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'member_external_identities' AND sql IS NOT NULL ORDER BY name`), [
    { name: "member_external_identities_workspace_member_provider_unique" },
    { name: "member_external_identities_workspace_subject_unique" },
  ]);
});

for (const adapter of eachDialect({ tables: ["members", "member_external_identities"], make: kernel => kernel })) {
  test(`[${adapter.name}] 0035 adds only identity metadata, preserves members and applies once`, async t => {
    const kernel = adapter.make();
    if (adapter.dialect === "sqlite") t.after(() => kernel.close());
    // Reproduce the real preceding schema; the matrix starts at head for other suites.
    await kernel.execute(sql`DROP TABLE member_external_identities`);
    await kernel.execute(sql`INSERT INTO members (id,workspace_id,email,status,password_hash,created_at,updated_at,version)
      VALUES ('member','w','member@example.test','active','existing-password-hash','2026-10-24','2026-10-24',1)`);
    const before = await kernel.query(sql`SELECT * FROM members`);
    const stepIndex = CONTENT_MIGRATIONS.findIndex(entry => entry.id === "0035_member_external_identities");
    const step = CONTENT_MIGRATIONS[stepIndex]!;
    assert.ok(step);
    assert.equal(CONTENT_MIGRATIONS[stepIndex - 1]?.id, "0034_member_auth");
    const options = { ledgerTable: "member_external_identity_test_migrations" };
    assert.deepEqual((await runMigrations({ kernel: kernel as KyselyKernel<unknown>, steps: [step] }, options)).applied, [step.id]);
    assert.deepEqual(await kernel.query(sql`SELECT * FROM members`), before);
    assert.deepEqual((await listColumns({ kernel, table: "member_external_identities" })).map(column => column.name).sort(),
      ["id", "workspace_id", "member_id", "provider_id", "issuer", "subject", "linked_at", "unlinked_at"].sort());
    await kernel.execute(sql`INSERT INTO member_external_identities
      (id,workspace_id,member_id,provider_id,issuer,subject,linked_at,unlinked_at)
      VALUES ('identity','w','member','google','https://accounts.google.com','subject','2026-10-24','2026-10-25')`);
    assert.deepEqual((await runMigrations({ kernel: kernel as KyselyKernel<unknown>, steps: [step] }, options)).applied, []);
    assert.deepEqual(await kernel.query(sql`SELECT unlinked_at FROM member_external_identities`), [{ unlinked_at: "2026-10-25" }]);
    assert.deepEqual(await kernel.query(sql`SELECT * FROM members`), before);
  });
}
