import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import Database from "better-sqlite3";

import { openSqliteFileKernel } from "../kernel/drivers/sqlite.js";

import { findKeyDependentData, scanOpenedKernel } from "../key-dependent-data.js";

/**
 * @file `findKeyDependentData` (`platform/db/key-dependent-data.ts`) against real SQLite files.
 */

// ---------------------------------------------------------------------------
// findKeyDependentData — moved here from `features/webhooks/site-key-sources.ts` with the scan
// itself (storage plan N2: onto the storage kernel). `site-key-ensure.ts` receives it injected;
// the admin site key route imports it directly.
//
// These 4 cases were originally written against the CLI's `tovu site-key ensure` command
// (`cli/__tests__/unit/site-key-ensure.unit.test.ts`, deleted in `abc4807d5` when that command was
// absorbed into `ensureSiteKeyForBoot`) and lost with it. `site-key-ensure.unit.test.ts` only
// exercises this function indirectly (via `ensureSiteKey`'s own "refuse" case, sealed_ciphertext
// only) — restored here as direct tests against the function itself, covering the 3 cases that
// indirect exercise never reached (webhook_subscriptions, a clean DB, and an unreadable DB path)
// plus the sealed_ciphertext case for a complete, self-contained direct suite at this function's
// new home.
// ---------------------------------------------------------------------------

function buildSealedCiphertextDb(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    db.exec("CREATE TABLE publish_credential_sets (id INTEGER PRIMARY KEY, sealed_ciphertext TEXT)");
    db.exec("INSERT INTO publish_credential_sets (sealed_ciphertext) VALUES ('cipher-bytes')");
  } finally {
    db.close();
  }
}

function buildWebhookSubscriptionsDb(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    db.exec("CREATE TABLE webhook_subscriptions (id INTEGER PRIMARY KEY)");
    db.exec("INSERT INTO webhook_subscriptions (id) VALUES (1)");
  } finally {
    db.close();
  }
}

function buildEmptyDb(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    db.exec("CREATE TABLE unrelated (id INTEGER PRIMARY KEY)");
  } finally {
    db.close();
  }
}

test("findKeyDependentData: a non-null sealed_ciphertext row counts as key-dependent data", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-key-dependent-data-"));
  try {
    const dbPath = join(dir, "content.db");
    buildSealedCiphertextDb(dbPath);
    assert.equal(await findKeyDependentData({ dbPaths: [dbPath] }), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("findKeyDependentData: a webhook_subscriptions row counts as key-dependent data", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-key-dependent-data-"));
  try {
    const dbPath = join(dir, "content.db");
    buildWebhookSubscriptionsDb(dbPath);
    assert.equal(await findKeyDependentData({ dbPaths: [dbPath] }), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("findKeyDependentData: a DB with neither table counts as clean", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-key-dependent-data-"));
  try {
    const dbPath = join(dir, "content.db");
    buildEmptyDb(dbPath);
    assert.equal(await findKeyDependentData({ dbPaths: [dbPath] }), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("findKeyDependentData: an unreadable DB path fails closed (counts as data present)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-key-dependent-data-"));
  try {
    const dbPath = join(dir, "does-not-exist.db");
    assert.equal(await findKeyDependentData({ dbPaths: [dbPath] }), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("findKeyDependentData: a non-null column ending in sealed_ciphertext (oauth_sealed_ciphertext) counts too", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-key-dependent-data-"));
  try {
    const dbPath = join(dir, "content.db");
    const db = new Database(dbPath);
    try {
      db.exec("CREATE TABLE external_mcp_servers (id INTEGER PRIMARY KEY, oauth_sealed_ciphertext TEXT)");
      db.exec("INSERT INTO external_mcp_servers (oauth_sealed_ciphertext) VALUES ('cipher-bytes')");
    } finally {
      db.close();
    }
    assert.equal(await findKeyDependentData({ dbPaths: [dbPath] }), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function buildKeylessTablesDb(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    db.exec("CREATE TABLE publish_credential_sets (id INTEGER PRIMARY KEY, sealed_ciphertext TEXT)");
    db.exec("INSERT INTO publish_credential_sets (sealed_ciphertext) VALUES (NULL)");
    db.exec("CREATE TABLE external_mcp_servers (id INTEGER PRIMARY KEY, oauth_sealed_ciphertext TEXT)");
    db.exec("INSERT INTO external_mcp_servers (oauth_sealed_ciphertext) VALUES (NULL)");
    db.exec("CREATE TABLE webhook_subscriptions (id INTEGER PRIMARY KEY)");
  } finally {
    db.close();
  }
}

test("findKeyDependentData: empty webhook and all-NULL sealed tables count as clean", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-key-dependent-data-"));
  try {
    const clean = join(dir, "clean.db");
    buildKeylessTablesDb(clean);
    assert.equal(await findKeyDependentData({ dbPaths: [clean] }), false);
    const populated = join(dir, "populated.db");
    buildSealedCiphertextDb(populated);
    assert.equal(await findKeyDependentData({ dbPaths: [clean, populated] }), true, "a clean first file must not hide a populated second file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scanOpenedKernel: a catalog failure fails closed and closes the opened kernel even if close rejects", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-key-dependent-data-"));
  try {
    const dbPath = join(dir, "clean.db");
    buildEmptyDb(dbPath);
    for (const closeRejects of [false, true]) {
      const kernel = openSqliteFileKernel<unknown>({ filePath: dbPath }, { readOnly: true });
      let queries = 0;
      let closes = 0;
      const opened = { ...kernel,
        query: async () => { queries += 1; throw new Error("catalog unavailable"); },
        close: async () => { closes += 1; await kernel.close(); if (closeRejects) throw new Error("close failed"); },
      };
      assert.equal(await scanOpenedKernel({ open: () => opened }), true);
      assert.equal(queries, 1, "the catalog query must actually have been attempted");
      assert.equal(closes, 1, "a failed scan must close its kernel exactly once");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scanOpenedKernel: a close rejection does not turn a successfully scanned clean DB into a failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-key-dependent-data-"));
  try {
    const dbPath = join(dir, "clean.db");
    buildEmptyDb(dbPath);
    const kernel = openSqliteFileKernel<unknown>({ filePath: dbPath }, { readOnly: true });
    let closes = 0;
    assert.equal(await scanOpenedKernel({ open: () => ({ ...kernel,
      close: async () => { closes += 1; await kernel.close(); throw new Error("close failed"); },
    }) }), false);
    assert.equal(closes, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("restore artifacts and metadata-only vault rows do not block minting; a live envelope does", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-vault-key-dependent-"));
  try {
    const dbPath = join(dir, "content.db");
    const db = new Database(dbPath);
    try {
      db.exec("CREATE TABLE _vault_backup_credentials (sealed_ciphertext TEXT NOT NULL)");
      db.exec("INSERT INTO _vault_backup_credentials VALUES ('backup-envelope')");
      db.exec("CREATE TABLE secrets_vault (id TEXT, sealed_ciphertext TEXT)");
      db.exec("INSERT INTO secrets_vault VALUES ('settings', NULL)");
      assert.equal(await findKeyDependentData({ dbPaths: [dbPath] }), false);
      db.exec("INSERT INTO secrets_vault VALUES ('credential', 'live-envelope')");
      assert.equal(await findKeyDependentData({ dbPaths: [dbPath] }), true);
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("findKeyDependentData: a populated column that only contains sealed_ciphertext (not as its suffix) is not key-dependent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-key-dependent-data-"));
  try {
    const dbPath = join(dir, "content.db");
    const db = new Database(dbPath);
    try {
      db.exec("CREATE TABLE plugin_notes (id INTEGER PRIMARY KEY, sealed_ciphertext_hint TEXT, note TEXT)");
      db.exec("INSERT INTO plugin_notes (sealed_ciphertext_hint, note) VALUES ('hint', 'note')");
    } finally { db.close(); }
    assert.equal(await findKeyDependentData({ dbPaths: [dbPath] }), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("findKeyDependentData: no paths means nothing to scan", async () => {
  assert.equal(await findKeyDependentData({ dbPaths: [] }), false);
});

test("findKeyDependentData: an empty string in a later sealed column still counts after an all-NULL column", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-key-dependent-columns-"));
  try {
    const dbPath = join(dir, "content.db");
    const db = new Database(dbPath);
    try {
      db.exec("CREATE TABLE plugin_credentials (id INTEGER PRIMARY KEY, note TEXT, sealed_ciphertext TEXT, oauth_sealed_ciphertext TEXT)");
      db.exec("INSERT INTO plugin_credentials VALUES (1, 'metadata only', NULL, NULL)");
      assert.equal(await findKeyDependentData({ dbPaths: [dbPath] }), false);
      db.exec("UPDATE plugin_credentials SET oauth_sealed_ciphertext = '' WHERE id = 1");
      assert.equal(await findKeyDependentData({ dbPaths: [dbPath] }), true);
      assert.deepEqual(db.prepare("SELECT sealed_ciphertext, oauth_sealed_ciphertext FROM plugin_credentials WHERE id = 1").get(), {
        sealed_ciphertext: null, oauth_sealed_ciphertext: "",
      });
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("scanOpenedKernel: an open that throws fails closed without a kernel to close", async () => {
  assert.equal(await scanOpenedKernel({ open: () => { throw new Error("cannot open"); } }), true);
});
