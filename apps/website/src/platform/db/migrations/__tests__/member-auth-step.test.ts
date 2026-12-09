/** Step 0034 adds credentials without rewriting existing members or live magic links. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { eachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { CONTENT_MIGRATIONS } from "../index.js";
import { runMigrations } from "../runner.js";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { memberAuth, memberAuthStatements } from "../0034_member_auth.js";

test("0034 bootstrap DDL uses bigint only for Postgres attempt counters", () => {
  assert.deepEqual(memberAuthStatements({ dialect: "postgres" }, {}), [
    "ALTER TABLE members ADD COLUMN password_hash text",
    "ALTER TABLE member_magic_tokens ADD COLUMN code_hash text",
    "ALTER TABLE member_magic_tokens ADD COLUMN failed_attempts bigint NOT NULL DEFAULT 0",
  ]);
  assert.deepEqual(memberAuthStatements({ dialect: "sqlite" }), [
    "ALTER TABLE members ADD COLUMN password_hash text",
    "ALTER TABLE member_magic_tokens ADD COLUMN code_hash text",
    "ALTER TABLE member_magic_tokens ADD COLUMN failed_attempts integer NOT NULL DEFAULT 0",
  ]);
});

test("0034 propagates a later DDL failure so the caller can roll back and retry", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE members (id text PRIMARY KEY)`);
  await kernel.execute(sql`CREATE TABLE member_magic_tokens (id text PRIMARY KEY, code_hash text)`);
  await kernel.execute(sql`INSERT INTO members VALUES ('legacy')`);
  const step = memberAuth({ checksum: "c".repeat(64) }, {});
  assert.equal(step.id, "0034_member_auth");
  assert.equal(step.checksum, "c".repeat(64));
  await assert.rejects(kernel.transaction(() => step.up(kernel, { note: assert.fail })), {
    code: "SQLITE_ERROR", message: "duplicate column name: code_hash",
  });
  assert.deepEqual(await kernel.query(sql`SELECT * FROM members`), [{ id: "legacy" }]);
  await kernel.execute(sql`ALTER TABLE member_magic_tokens DROP COLUMN code_hash`);
  await kernel.transaction(() => step.up(kernel, { note: assert.fail }));
  assert.deepEqual(await kernel.query(sql`SELECT * FROM members`), [{ id: "legacy", password_hash: null }]);
  await kernel.execute(sql`INSERT INTO member_magic_tokens (id) VALUES ('new')`);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM member_magic_tokens`), [{ id: "new", code_hash: null, failed_attempts: 0 }]);
});

for (const adapter of eachDialect({ tables: ["members", "member_magic_tokens"], make: db => db })) {
  test(`[${adapter.name}] 0034 preserves populated tables, defaults legacy attempts and applies once`, async t => {
    const db = adapter.make();
    if (adapter.dialect === "sqlite") t.after(() => db.close());
    // Start at the real preceding schema so indexes and all unrelated columns stay in the test.
    await db.execute(sql`ALTER TABLE members DROP COLUMN password_hash`);
    await db.execute(sql`ALTER TABLE member_magic_tokens DROP COLUMN code_hash`);
    await db.execute(sql`ALTER TABLE member_magic_tokens DROP COLUMN failed_attempts`);
    await db.execute(sql`INSERT INTO members (id,workspace_id,email,status,created_at,updated_at,version) VALUES ('member','w','member@example.com','active','2026-10-24','2026-10-24',1)`);
    await db.execute(sql`INSERT INTO member_magic_tokens (id,workspace_id,member_id,token_hash,purpose,created_at,expires_at) VALUES ('legacy','w','member','link-hash','signin','2026-10-24','2026-10-25')`);
    const membersBefore = await db.query<Record<string, unknown>>(sql`SELECT * FROM members`);
    const tokensBefore = await db.query<Record<string, unknown>>(sql`SELECT * FROM member_magic_tokens`);
    const step = CONTENT_MIGRATIONS.find(entry => entry.id === "0034_member_auth")!;
    const options = { ledgerTable: "member_auth_test_migrations" };
    assert.deepEqual((await runMigrations({ kernel: db as KyselyKernel<unknown>, steps: [step] }, options)).applied, [step.id]);
    assert.deepEqual(await db.query<Record<string, unknown>>(sql`SELECT * FROM members`), [{ ...membersBefore[0], password_hash: null }]);
    assert.deepEqual(await db.query<Record<string, unknown>>(sql`SELECT * FROM member_magic_tokens`), [{ ...tokensBefore[0], code_hash: null, failed_attempts: 0 }]);
    await db.execute(sql`UPDATE members SET password_hash = 'password-hash' WHERE id = 'member'`);
    await db.execute(sql`UPDATE member_magic_tokens SET code_hash = 'code-hash', failed_attempts = 2, purpose = 'password_reset' WHERE id = 'legacy'`);
    assert.deepEqual((await runMigrations({ kernel: db as KyselyKernel<unknown>, steps: [step] }, options)).applied, []);
    assert.deepEqual(await db.query(sql`SELECT password_hash FROM members`), [{ password_hash: "password-hash" }]);
    assert.deepEqual(await db.query(sql`SELECT code_hash,failed_attempts,purpose FROM member_magic_tokens`), [{ code_hash: "code-hash", failed_attempts: 2, purpose: "password_reset" }]);
  });
}
