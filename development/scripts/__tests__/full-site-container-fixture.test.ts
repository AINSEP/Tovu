import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { writeProofContent, readProofContent, proofBlobKey } from "../../e2e/support/full-site-container-fixture.mjs";

function fixture({ t }: { t: test.TestContext }, _optional = {}) {
  const root = mkdtempSync(join(tmpdir(), "tovu-container-fixture-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const db = new Database(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT, body_json TEXT, status TEXT, version INTEGER, updated_at TEXT)");
  db.prepare("INSERT INTO posts VALUES (?, ?, ?, ?, ?, ?)").run("page-root", "Home", "{}", "published", 1, "initial");
  const uploadsDir = join(root, "uploads");
  mkdirSync(uploadsDir);
  return { db, uploadsDir };
}

test("container fixture persists a marker and content-addressed bytes without changing the homepage identity", t => {
  const f = fixture({ t });
  writeProofContent({ ...f, marker: "fresh-marker" });
  const first = readProofContent({ ...f, marker: "fresh-marker", freshMarker: "fresh-marker" });
  assert.deepEqual(first, { databaseOk: true, seedUploadOk: true, addedUploadOk: true });
  assert.equal(readFileSync(join(f.uploadsDir, proofBlobKey({ marker: "fresh-marker" })), "utf8"), "fresh-marker");
  writeProofContent({ ...f, marker: "repeat-marker" });
  assert.deepEqual(readProofContent({ ...f, marker: "repeat-marker", freshMarker: "fresh-marker" }), first);
  const row = f.db.prepare("SELECT * FROM posts").get() as { id: string; body_json: string; version: number };
  assert.equal(row.id, "page-root");
  assert.equal(row.version, 3);
  assert.equal(row.body_json.includes("fresh-marker"), false);
});

test("container fixture detects missing or corrupt upload bytes and stale database content", t => {
  const f = fixture({ t });
  writeProofContent({ ...f, marker: "fresh-marker" });
  assert.deepEqual(readProofContent({ ...f, marker: "repeat-marker", freshMarker: "fresh-marker" }),
    { databaseOk: false, seedUploadOk: true, addedUploadOk: false });
  const file = join(f.uploadsDir, proofBlobKey({ marker: "fresh-marker" }));
  writeFileSync(file, "wrong-bytes");
  assert.equal(readProofContent({ ...f, marker: "fresh-marker", freshMarker: "fresh-marker" }).seedUploadOk, false);
  rmSync(file);
  assert.equal(readProofContent({ ...f, marker: "fresh-marker", freshMarker: "fresh-marker" }).seedUploadOk, false);
});

test("container fixture refuses to silently update an absent homepage", t => {
  const f = fixture({ t });
  f.db.exec("DELETE FROM posts");
  assert.throws(() => writeProofContent({ ...f, marker: "fresh-marker" }), /homepage.*absent/);
});
