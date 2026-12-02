import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import Database from "better-sqlite3";

import { addedByTail, assertVaultPreserved, contentOver, fillEveryTable, hashRows, missingRows, readContent, rewrittenByTail } from "./fixtures/legacy-content-history.js";

test("history digests preserve blob bytes and duplicate rows while ignoring row and column order", () => {
  const rows = [{ z: "second", a: Buffer.from([0, 255]) }, { z: "first", a: null }, { z: "second", a: Buffer.from([0, 255]) }];
  const blob = createHash("sha256").update('["blob:00ff","second"]').digest("hex");
  const absent = createHash("sha256").update('[null,"first"]').digest("hex");
  assert.deepEqual(hashRows(rows, ["z", "a"]), [blob, absent, blob].sort());
  assert.deepEqual(hashRows([...rows].reverse(), ["a", "z"]), [blob, absent, blob].sort());
  assert.deepEqual(rows[0]!.a, Buffer.from([0, 255]));
});

test("missing rows consumes duplicate occurrences without treating newly seeded rows as loss", () => {
  assert.deepEqual(missingRows(["b", "a", "b", "c", "b"], ["new", "b", "c", "a"]), ["b", "b"]);
  assert.deepEqual(missingRows(["a", "a"], ["a", "a", "new"]), []);
  assert.deepEqual(missingRows([], ["new"]), []);
});

test("history reads include empty tables and hash only the requested common columns", () => {
  const db = new Database(":memory:");
  try {
    assert.deepEqual(readContent(db), {});
    db.exec("CREATE TABLE empty (id TEXT); CREATE TABLE sample (id TEXT, bytes BLOB, added TEXT)");
    db.prepare("INSERT INTO sample VALUES (?, ?, ?)").run("original", Buffer.from([1, 2]), "new column");
    const full = createHash("sha256").update('["new column","blob:0102","original"]').digest("hex");
    assert.deepEqual(readContent(db), {
      empty: { columns: ["id"], rows: 0, rowHashes: [] },
      sample: { columns: ["id", "bytes", "added"], rows: 1, rowHashes: [full] },
    });
    const common = createHash("sha256").update('["blob:0102","original"]').digest("hex");
    assert.deepEqual(contentOver(db, "sample", ["id", "bytes"]), [common]);
    assert.deepEqual(db.prepare("SELECT id, added FROM sample").all(), [{ id: "original", added: "new column" }]);
  } finally { db.close(); }
});

test("pending history identifies the page rewrite and only the selected table's added columns", () => {
  assert.deepEqual([...rewrittenByTail(73)], ["posts"]);
  assert.deepEqual([...rewrittenByTail(74)], []);
  assert.deepEqual([...addedByTail(71, "form_definitions")].sort(), ["deleted_at", "version"]);
  assert.deepEqual([...addedByTail(72, "form_definitions")], []);
  assert.deepEqual([...addedByTail(72, "form_submissions")].sort(), ["deleted_at", "version"]);
  assert.deepEqual([...addedByTail(78, "form_submissions")], []);
});

test("history seeding gives doc posts valid bodies and distinctive typed values", () => {
  const db = new Database(":memory:");
  try {
    db.exec(`CREATE TABLE posts (id TEXT PRIMARY KEY, body_format TEXT CHECK(body_format IN ('doc','html')), body_html TEXT, body_json TEXT);
      CREATE TABLE typed (id INTEGER PRIMARY KEY, whole INT, fraction REAL, amount NUMERIC, bytes BLOB, choice TEXT CHECK(choice IN ('alpha','beta')));
      CREATE TABLE omitted (id TEXT)`);
    assert.deepEqual(fillEveryTable(db, { except: ["omitted"] }), ["posts", "typed"]);
    assert.deepEqual(db.prepare("SELECT * FROM posts ORDER BY id").all(), [
      { id: "k1", body_format: "doc", body_html: null, body_json: '"posts.body_json.1"' },
      { id: "k2", body_format: "doc", body_html: null, body_json: '"posts.body_json.2"' },
    ]);
    assert.deepEqual(db.prepare("SELECT * FROM typed ORDER BY id").all(), [
      { id: 1, whole: 11, fraction: 1.5, amount: 1.5, bytes: Buffer.from("typed.bytes.1"), choice: "beta" },
      { id: 2, whole: 21, fraction: 2.5, amount: 2.5, bytes: Buffer.from("typed.bytes.2"), choice: "alpha" },
    ]);
    assert.deepEqual(db.prepare("SELECT * FROM omitted").all(), []);
    assert.equal(db.pragma("foreign_keys", { simple: true }), 1);
  } finally { db.close(); }
});

// This is a self-test of the preservation oracle: a broken candidate database must be rejected,
// otherwise a migration could destroy data while every migration test remained green.
function vaultPair(required: { table: string; kind: string; extraSource?: Record<string, unknown>; extraMeta?: Record<string, unknown> }, _optional: Record<string, never> = {}) {
  const original = new Database(":memory:");
  const migrated = new Database(":memory:");
  const source = { workspace_id: "ws-history", sealed_key_id: "key-old", sealed_ciphertext: "cipher-old", sealed_nonce: "nonce-old", sealed_alg: "AES-GCM",
    created_at: "2020-created", updated_at: "2021-updated", ...required.extraSource };
  original.exec(`CREATE TABLE ${required.table} (${Object.keys(source).map(key => `"${key}"`).join(", ")})`);
  original.prepare(`INSERT INTO ${required.table} VALUES (${Object.keys(source).map(() => "?").join(", ")})`).run(...Object.values(source));
  const meta = { migration: { table: required.table, id: "ws-history", principalId: null, provider: null, serverId: null,
    originalLabel: null, originalDefault: false, mappedId: "vault-new", mappedLabel: "Retained" }, legacyAad: { aadVersion: 1 }, ...required.extraMeta };
  migrated.exec(`CREATE TABLE secrets_vault (id, label, kind, workspace_id, owner_key, principal_id, provider, sealed_key_id, sealed_ciphertext, sealed_nonce, sealed_alg, created_at, updated_at, last4, token_length, meta)`);
  migrated.prepare("INSERT INTO secrets_vault VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    "vault-new", "Retained", required.kind, "ws-history", "tovu", null, null, "key-old", "cipher-old", "nonce-old", "AES-GCM", "2020-created", "2021-updated", null, null, JSON.stringify(meta));
  return { original, migrated, meta };
}

test("vault preservation rejects a changed update timestamp even when creation time survives", () => {
  const pair = vaultPair({ table: "admin_execution_credentials", kind: "personal-execution" });
  try {
    assertVaultPreserved(pair);
    pair.migrated.exec("UPDATE secrets_vault SET updated_at = created_at");
    assert.throws(() => assertVaultPreserved(pair), { code: "ERR_ASSERTION", actual: "2020-created", expected: "2021-updated" });
  } finally { pair.original.close(); pair.migrated.close(); }
});

test("vault preservation checks custom additional hosts rather than just sealed payloads", () => {
  const pair = vaultPair({ table: "custom_credential_sets", kind: "vendor", extraSource: { additional_hosts_json: '["api.extra.test"]' },
    extraMeta: { credentialType: "custom", worksFor: [], additionalHosts: ["api.extra.test"] } });
  try {
    assertVaultPreserved(pair);
    pair.migrated.prepare("UPDATE secrets_vault SET meta = ?").run(JSON.stringify({ ...pair.meta, additionalHosts: [] }));
    assert.throws(() => assertVaultPreserved(pair), { code: "ERR_ASSERTION", actual: [], expected: ["api.extra.test"] });
  } finally { pair.original.close(); pair.migrated.close(); }
});

test("vault preservation checks database destination descriptions and parsed last-run metadata", () => {
  const pair = vaultPair({ table: "database_transfer_destinations", kind: "database-destination",
    extraSource: { host: "db.example.test", port: 5433, database_name: "archive", user_name: "backup", last_run_json: '{"rows":17}' },
    extraMeta: { description: { host: "db.example.test", port: 5433, database: "archive", user: "backup" }, lastRun: { rows: 17 } } });
  try {
    assertVaultPreserved(pair);
    pair.migrated.prepare("UPDATE secrets_vault SET meta = ?").run(JSON.stringify({ ...pair.meta, lastRun: null }));
    assert.throws(() => assertVaultPreserved(pair), { code: "ERR_ASSERTION", actual: null, expected: { rows: 17 } });
    pair.migrated.prepare("UPDATE secrets_vault SET meta = ?").run(JSON.stringify({ ...pair.meta, description: { host: "wrong-host", port: 5433, database: "archive", user: "backup" } }));
    assert.throws(() => assertVaultPreserved(pair), { code: "ERR_ASSERTION", expected: { host: "db.example.test", port: 5433, database: "archive", user: "backup" } });
  } finally { pair.original.close(); pair.migrated.close(); }
});

test("vault preservation treats absent custom hosts as an empty list and rejects invented hosts", () => {
  const pair = vaultPair({ table: "custom_credential_sets", kind: "vendor", extraSource: { additional_hosts_json: null },
    extraMeta: { credentialType: "custom", worksFor: [], additionalHosts: [] } });
  try {
    assertVaultPreserved(pair);
    pair.migrated.prepare("UPDATE secrets_vault SET meta = ?").run(JSON.stringify({ ...pair.meta, additionalHosts: ["invented.test"] }));
    assert.throws(() => assertVaultPreserved(pair), { code: "ERR_ASSERTION", actual: ["invented.test"], expected: [] });
  } finally { pair.original.close(); pair.migrated.close(); }
});

test("vault preservation retains a null database last run rather than inventing a result", () => {
  const pair = vaultPair({ table: "database_transfer_destinations", kind: "database-destination",
    extraSource: { host: "db.example.test", port: 5433, database_name: "archive", user_name: "backup", last_run_json: null },
    extraMeta: { description: { host: "db.example.test", port: 5433, database: "archive", user: "backup" }, lastRun: null } });
  try {
    assertVaultPreserved(pair);
    pair.migrated.prepare("UPDATE secrets_vault SET meta = ?").run(JSON.stringify({ ...pair.meta, lastRun: { rows: 0 } }));
    assert.throws(() => assertVaultPreserved(pair), { code: "ERR_ASSERTION", actual: { rows: 0 }, expected: null });
  } finally { pair.original.close(); pair.migrated.close(); }
});

test("vault preservation rejects changed provider metadata even when the ciphertext survives", () => {
  const pair = vaultPair({ table: "site_assistant_credentials", kind: "site-assistant", extraSource: { base_url: "https://provider.test", max_tokens: 1234 },
    extraMeta: { baseUrl: "https://provider.test", maxTokens: 1234 } });
  try {
    assertVaultPreserved(pair);
    pair.migrated.prepare("UPDATE secrets_vault SET meta = ?").run(JSON.stringify({ ...pair.meta, maxTokens: 9999 }));
    // Node 24 appends the value diff to a custom assertion message, so pin the label as the prefix.
    assert.throws(() => assertVaultPreserved(pair), { code: "ERR_ASSERTION", actual: 9999, expected: 1234, message: /^site_assistant_credentials\.max_tokens\n/ });
  } finally { pair.original.close(); pair.migrated.close(); }
});
