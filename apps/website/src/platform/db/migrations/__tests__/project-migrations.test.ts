import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";

import { openPgliteKernel } from "../../kernel/drivers/pglite.js";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { projectVault } from "../project/0000_project_vault.js";
import { projectCredentialKinds } from "../project/0001_project_credential_kinds.js";
import { PROJECT_LEDGER_TABLE, PROJECT_MIGRATIONS, migrateProjectDatabase } from "../index.js";
import { runMigrations } from "../runner.js";

function insertCredential(
  { kernel, id, kind }: { kernel: KyselyKernel<unknown>; id: string; kind: string },
  { provider = null, principalId = null, ownerKey = "tovu", label = id, isDefault = 0 }: {
    provider?: string | null; principalId?: string | null; ownerKey?: string; label?: string; isDefault?: number;
  } = {},
) {
  return kernel.execute(sql`INSERT INTO secrets_vault
    (workspace_id, id, kind, owner_key, principal_id, binding, provider, label, is_default, revision,
     sealed_key_id, sealed_ciphertext, sealed_nonce, sealed_alg, last4, token_length, meta, created_at, updated_at)
    VALUES ('project', ${id}, ${kind}, ${ownerKey}, ${principalId}, 'plugin:mail', ${provider}, ${label}, ${isDefault}, 7,
      'key-7', 'opaque-ciphertext', 'nonce-7', 'aes-gcm', 'abcd', 18, '{"plugin":"mail"}', '2026-11-27', '2026-11-28')`);
}

test("SQLite-only project vault steps leave an existing Postgres site vault untouched", async t => {
  const kernel = openPgliteKernel<unknown>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE secrets_vault (id TEXT PRIMARY KEY, kind TEXT NOT NULL, revision BIGINT NOT NULL)`);
  await kernel.execute(sql`INSERT INTO secrets_vault VALUES ('site-assistant-key', 'site-assistant', 4)`);
  const migrationContext = { note() {} };
  const readVault = () => kernel.query(sql`SELECT id, kind, CAST(revision AS text) AS revision FROM secrets_vault`);
  const readTables = () => kernel.query(sql`SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name LIKE 'secrets_vault%' ORDER BY table_name`);
  const siteRow = [{ id: "site-assistant-key", kind: "site-assistant", revision: "4" }];

  await projectVault("a".repeat(64)).up(kernel, migrationContext);
  assert.deepEqual(await readVault(), siteRow);
  assert.deepEqual(await readTables(), [{ table_name: "secrets_vault" }]);
  await projectCredentialKinds("b".repeat(64)).up(kernel, migrationContext);
  assert.deepEqual(await readVault(), siteRow);
  assert.deepEqual(await readTables(), [{ table_name: "secrets_vault" }]);
});

test("SQLite project baseline adopts settings idempotently and rejects personal, foreign-owner and credential rows", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  const step = projectVault("baseline-pin");
  const context = { note() {} };
  await step.up(kernel, context);
  await insertCredential({ kernel, id: "settings", kind: "api-connection" });
  for (const [id, kind, options] of [
    ["personal", "api-connection", { principalId: "person" }],
    ["foreign", "api-connection", { ownerKey: "plugin" }],
    ["credential", "vendor", {}],
  ] as const) {
    await assert.rejects(insertCredential({ kernel, id, kind }, options), {
      code: "SQLITE_CONSTRAINT_CHECK", message: /CHECK constraint failed/,
    });
  }
  await step.up(kernel, context);
  assert.deepEqual(await kernel.query(sql`SELECT id, kind, owner_key, principal_id, revision, sealed_ciphertext FROM secrets_vault`),
    [{ id: "settings", kind: "api-connection", owner_key: "tovu", principal_id: null, revision: 7, sealed_ciphertext: "opaque-ciphertext" }]);
});

test("project history preserves sealed settings while widening credential kinds and leaves all keys unattached", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  await runMigrations({ kernel, steps: PROJECT_MIGRATIONS.slice(0, 1) }, { ledgerTable: PROJECT_LEDGER_TABLE });
  await insertCredential({ kernel, id: "settings", kind: "api-connection" }, { provider: "mail-provider" });
  assert.deepEqual((await migrateProjectDatabase({ kernel }, {})).applied,
    ["0001_project_credential_kinds", "0002_site_key_attachments"]);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM secrets_vault WHERE id = 'settings'`), [{
    workspace_id: "project", id: "settings", kind: "api-connection", owner_key: "tovu", principal_id: null,
    binding: "plugin:mail", provider: "mail-provider", label: "settings", is_default: 0, revision: 7,
    sealed_key_id: "key-7", sealed_ciphertext: "opaque-ciphertext", sealed_nonce: "nonce-7", sealed_alg: "aes-gcm",
    last4: "abcd", token_length: 18, meta: '{"plugin":"mail"}', created_at: "2026-11-27", updated_at: "2026-11-28",
  }]);
  for (const kind of ["vendor", "custom", "source-control", "publish-peer", "media-provider"]) {
    await insertCredential({ kernel, id: kind, kind }, { provider: kind === "media-provider" ? "image-provider" : null });
  }
  assert.deepEqual(await kernel.query(sql`SELECT id, kind FROM secrets_vault ORDER BY id`), [
    { id: "custom", kind: "custom" }, { id: "media-provider", kind: "media-provider" },
    { id: "publish-peer", kind: "publish-peer" }, { id: "settings", kind: "api-connection" },
    { id: "source-control", kind: "source-control" }, { id: "vendor", kind: "vendor" },
  ]);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM site_key_attachments`), []);
  assert.deepEqual((await migrateProjectDatabase({ kernel })).applied, []);
  assert.deepEqual(await kernel.query(sql`SELECT id FROM tovu_project_migrations ORDER BY id`), [
    { id: "0000_project_vault" }, { id: "0001_project_credential_kinds" }, { id: "0002_site_key_attachments" },
  ]);
});

test("upgraded project vault enforces null-provider defaults, labels and provider-kind constraints", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  await migrateProjectDatabase({ kernel });
  await insertCredential({ kernel, id: "default", kind: "vendor" }, { label: "Shared", isDefault: 1 });
  for (const [id, kind, options, code] of [
    ["second-default", "vendor", { isDefault: 1 }, "SQLITE_CONSTRAINT_UNIQUE"],
    ["same-label", "vendor", { label: "Shared" }, "SQLITE_CONSTRAINT_UNIQUE"],
    ["missing-provider", "media-provider", {}, "SQLITE_CONSTRAINT_CHECK"],
    ["custom-provider", "custom", { provider: "forbidden" }, "SQLITE_CONSTRAINT_CHECK"],
    ["peer-provider", "publish-peer", { provider: "forbidden" }, "SQLITE_CONSTRAINT_CHECK"],
    ["site-assistant", "site-assistant", {}, "SQLITE_CONSTRAINT_CHECK"],
  ] as const) {
    await assert.rejects(insertCredential({ kernel, id, kind }, options), {
      code, message: code === "SQLITE_CONSTRAINT_CHECK" ? /CHECK constraint failed/ : /UNIQUE constraint failed/,
    });
  }
  await insertCredential({ kernel, id: "other-provider", kind: "vendor" }, { provider: "other", label: "Shared", isDefault: 1 });
  assert.deepEqual(await kernel.query(sql`SELECT id, provider, label, is_default FROM secrets_vault ORDER BY id`), [
    { id: "default", provider: null, label: "Shared", is_default: 1 },
    { id: "other-provider", provider: "other", label: "Shared", is_default: 1 },
  ]);
});
