import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";

import { openPgliteKernel } from "../../kernel/drivers/pglite.js";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { projectVault } from "../project/0000_project_vault.js";
import { projectCredentialKinds } from "../project/0001_project_credential_kinds.js";
import { migrateProjectDatabase, PROJECT_MIGRATIONS } from "../index.js";
import { runMigrations } from "../runner.js";

const context = { note() {} };
const providerRow = {
  workspace_id: "project", id: "provider-settings", kind: "api-connection", owner_key: "tovu",
  principal_id: null, binding: "plugin-config", provider: "example", label: "Provider settings", is_default: 0, revision: 4,
  sealed_key_id: "key-v1", sealed_ciphertext: "ciphertext", sealed_nonce: "nonce", sealed_alg: "aes-256-gcm",
  last4: "1234", token_length: 20, meta: '{"settings":{"region":"eu"}}',
  created_at: "2026-10-01T00:00:00.000Z", updated_at: "2026-10-02T00:00:00.000Z",
};

async function insertProviderRow({ kernel }: { kernel: KyselyKernel<unknown> }, _optional = {}): Promise<void> {
  await kernel.execute(sql`INSERT INTO secrets_vault
    (workspace_id, id, kind, owner_key, principal_id, binding, provider, label, is_default, revision,
     sealed_key_id, sealed_ciphertext, sealed_nonce, sealed_alg, last4, token_length, meta, created_at, updated_at)
    VALUES ('project', 'provider-settings', 'api-connection', 'tovu', NULL, 'plugin-config', 'example', 'Provider settings', 0, 4,
      'key-v1', 'ciphertext', 'nonce', 'aes-256-gcm', '1234', 20, '{"settings":{"region":"eu"}}',
      '2026-10-01T00:00:00.000Z', '2026-10-02T00:00:00.000Z')`);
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

test("the SQLite project baseline can be reapplied without altering a provider's sealed settings", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  const baseline = projectVault("a".repeat(64));
  await baseline.up(kernel, context);
  await insertProviderRow({ kernel });
  await baseline.up(kernel, context);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM secrets_vault`), [providerRow]);
  assert.deepEqual(await kernel.query(sql`SELECT name FROM pragma_index_info('secrets_vault_scope') ORDER BY seqno`), [
    { name: "workspace_id" }, { name: "kind" }, { name: "owner_key" }, { name: "principal_id" }, { name: "provider" },
  ]);
  await assert.rejects(kernel.execute(sql`UPDATE secrets_vault SET kind = 'custom' WHERE id = 'provider-settings'`), {
    code: "SQLITE_CONSTRAINT_CHECK", message: /CHECK constraint failed/,
  });
  assert.deepEqual(await kernel.query(sql`SELECT * FROM secrets_vault`), [providerRow]);
});

test("widening project credential kinds preserves every provider column and enforces credential label uniqueness", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  await projectVault("a".repeat(64)).up(kernel, context);
  await insertProviderRow({ kernel });
  await kernel.transaction(() => projectCredentialKinds("b".repeat(64)).up(kernel, context));
  assert.deepEqual(await kernel.query(sql`SELECT * FROM secrets_vault`), [providerRow]);
  for (const kind of ["vendor", "custom", "source-control", "publish-peer", "media-provider"]) {
    const provider = kind === "media-provider" ? "images" : null;
    await kernel.execute(sql`INSERT INTO secrets_vault
      (workspace_id, id, kind, owner_key, provider, label, is_default, revision, meta, created_at, updated_at)
      VALUES ('project', ${kind}, ${kind}, 'tovu', ${provider}, 'Saved key', 0, 1, '{}', 'created', 'updated')`);
  }
  assert.deepEqual(await kernel.query(sql`SELECT id, kind FROM secrets_vault WHERE id <> 'provider-settings' ORDER BY id`), [
    { id: "custom", kind: "custom" }, { id: "media-provider", kind: "media-provider" },
    { id: "publish-peer", kind: "publish-peer" }, { id: "source-control", kind: "source-control" }, { id: "vendor", kind: "vendor" },
  ]);
  await assert.rejects(kernel.execute(sql`INSERT INTO secrets_vault
    (workspace_id, id, kind, owner_key, label, is_default, revision, meta, created_at, updated_at)
    VALUES ('project', 'duplicate', 'custom', 'tovu', 'Saved key', 0, 1, '{}', 'created', 'updated')`), {
    code: "SQLITE_CONSTRAINT_UNIQUE", message: /UNIQUE constraint failed: secrets_vault.workspace_id, secrets_vault.kind, secrets_vault.label/,
  });
  assert.deepEqual(await kernel.query(sql`SELECT id FROM secrets_vault WHERE kind = 'custom'`), [{ id: "custom" }]);
});

test("project upgrades use their own ledger, keep provider settings unattached, and retain explicit grants on restart", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  await runMigrations({ kernel, steps: PROJECT_MIGRATIONS.slice(0, 1) }, { ledgerTable: "tovu_project_migrations" });
  await insertProviderRow({ kernel });
  const report = await migrateProjectDatabase({ kernel });
  assert.deepEqual(report.applied, ["0001_project_credential_kinds", "0002_site_key_attachments"]);
  assert.deepEqual(report.alreadyApplied, ["0000_project_vault"]);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM secrets_vault`), [providerRow]);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM site_key_attachments`), []);
  await kernel.execute(sql`INSERT INTO site_key_attachments VALUES ('site-a', 'provider-settings', 'Site A', 'attached')`);
  assert.deepEqual((await migrateProjectDatabase({ kernel }, {})).applied, []);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM site_key_attachments`), [
    { site_id: "site-a", key_id: "provider-settings", site_name: "Site A", attached_at: "attached" },
  ]);
  assert.deepEqual(await kernel.query(sql`SELECT name FROM pragma_index_info('site_key_attachments_key') ORDER BY seqno`), [{ name: "key_id" }]);
  assert.deepEqual(await kernel.query(sql`SELECT id FROM tovu_project_migrations ORDER BY id`), [
    { id: "0000_project_vault" }, { id: "0001_project_credential_kinds" }, { id: "0002_site_key_attachments" },
  ]);
  assert.deepEqual(await kernel.query(sql`SELECT name FROM sqlite_master WHERE name IN ('tovu_migrations', 'tovu_chat_migrations', 'tovu_commerce_migrations')`), []);
});
