import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import Database from "better-sqlite3";

import { openContentDb } from "../../../apps/website/src/platform/db/sqlite/content-db.js";
import { posts, workspaces } from "../../../apps/website/src/platform/db/schema.sqlite.js";
import { missingDbPathMessage } from "../backfill-db-path.js";

/**
 * @file Data-safety proof for `convert-legacy-doc-pages-to-html.ts` — the two guards every sibling
 * `backfill-*`/`convert-*`/`migrate-*` script in this directory now shares (see
 * `backfill-reset-admin-password.ts`'s own regression tests, the worked example this file follows):
 * a dry run must never migrate the schema or write anything, and a `--db` that does not already
 * exist must fail loudly via `resolveExistingDbPath` rather than silently opening (and migrating) a
 * brand-new empty database.
 *
 * Runs the real script as a child process (`execFileSync`), same reasoning every sibling
 * `development/scripts/*.test.ts` file already gives for its own identical choice: `main()` runs
 * unconditionally at import time, so a child process is the only way to invoke it without also
 * inheriting this test runner's own argv/cwd.
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const SCRIPT = path.join("development", "scripts", "convert-legacy-doc-pages-to-html.ts");

function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Counts real tables in a SQLite file via a fresh read-only connection — never through the
 *  content-db helpers under test, so this stays an independent witness of the file's actual state. */
function countTables(dbPath: string): number {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const row = db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").get() as { n: number };
    return row.n;
  } finally {
    db.close();
  }
}

function runScript(dbPath: string, extraArgs: string[] = []): string {
  return execFileSync("node", ["--import", "tsx", SCRIPT, "--db", dbPath, ...extraArgs], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
}

test("convert-legacy-doc-pages-to-html: a dry run against a not-yet-migrated content.db must not migrate it — asserted on the actual file, not a log line", () => {
  const scratch = tmpDir("convert-legacy-doc-pages-nomigrate-");
  const dbPath = path.join(scratch, "content.db");

  // A bare SQLite file with zero tables. Nothing has ever opened this through `openContentDb`, so if
  // the dry-run path calls it unconditionally (the defect), the ENTIRE schema gets created — not a
  // subtle diff, a jump from 0 tables to the full migrated set.
  new Database(dbPath).close();
  assert.equal(countTables(dbPath), 0, "fixture must start with zero tables");
  const bytesBefore = fs.readFileSync(dbPath);

  assert.throws(
    () => runScript(dbPath),
    /no such table: posts/,
    "a dry run against an unmigrated db must fail loudly (no such table: posts), not silently succeed"
  );

  assert.equal(countTables(dbPath), 0, "dry run must not have created any tables — it must never call migrate()");
  assert.deepEqual(fs.readFileSync(dbPath), bytesBefore, "dry run must not modify the database file at all");

  fs.rmSync(scratch, { recursive: true, force: true });
});

function legacyFixture({ dbPath, rows }: {
  dbPath: string; rows: Array<{ slug: string; kind?: string; format?: string; body?: string }>;
}, _options = {}): void {
  const db = openContentDb({ filePath: dbPath });
  const now = "2026-09-30T00:00:00.000Z";
  try {
    db.insert(workspaces).values({ id: "ws-test", name: "Test", slug: "test", createdAt: now }).run();
    // A legacy unsupported format cannot be inserted through today's shape constraint.
    // Only the fixture connection bypasses it; the script must refuse rather than repair it.
    db.$client.pragma("ignore_check_constraints = ON");
    for (const { slug, kind = "page", format = "doc", body = '{"type":"doc","content":[]}' } of rows) {
      db.insert(posts).values({ id: slug, workspaceId: "ws-test", title: slug, slug, kind, status: "published",
        bodyFormat: format, bodyJson: format === "html" ? null : body,
        bodyHtml: format === "html" ? "<p>Owner HTML</p>" : null, updatedAt: now, version: 1 }).run();
    }
  } finally { db.$client.close(); }
}

function legacyRows({ dbPath }: { dbPath: string }, _options = {}) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try { return db.prepare("SELECT * FROM posts ORDER BY id").all(); }
  finally { db.close(); }
}

test("legacy conversion refuses wrong kinds and unsupported formats even when every allowlisted page exists", t => {
  const scratch = tmpDir("convert-legacy-refusals-");
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const dbPath = path.join(scratch, "content.db");
  legacyFixture({ dbPath, rows: [
    { slug: "contact", kind: "post" }, { slug: "team", format: "markdown" }, { slug: "faq", format: "html" },
    ...["terms-of-service", "privacy-policy", "untitled", "untitled-2", "untitled-3", "untitled-4"].map(slug => ({ slug, format: "html" })),
  ] });
  const before = legacyRows({ dbPath });
  const result = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--db", dbPath, "--apply"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /SKIPPED \(wrong kind\): 'contact' is kind='post', not 'page'\. Refusing to touch\./);
  assert.match(result.stderr, /SKIPPED \(unexpected format\): 'team' has bodyFormat='markdown'\./);
  assert.doesNotMatch(result.stderr, /NOT FOUND:/);
  assert.match(result.stdout, /ALREADY HTML: 'faq' — no-op/);
  assert.doesNotMatch(result.stdout, /RESTORE POINT CAPTURED|CONVERTED:/);
  assert.deepEqual(legacyRows({ dbPath }), before);
});

test("empty legacy document strings render an empty body during dry run without changing the stored document", t => {
  const scratch = tmpDir("convert-legacy-empty-");
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const dbPath = path.join(scratch, "content.db");
  legacyFixture({ dbPath, rows: [{ slug: "contact", body: "" }] });
  const before = legacyRows({ dbPath });
  const result = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--db", dbPath], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(result.status, 1, "missing siblings still make the dry run unsuccessful");
  assert.match(result.stdout, /DRY RUN: 'contact' would convert\. Rendered body length: 0 chars\./);
  assert.match(result.stderr, /NOT FOUND: 'team'/);
  assert.deepEqual(legacyRows({ dbPath }), before);
});

test("malformed document JSON exits with its parse error and preserves every page before any backup or write", t => {
  const scratch = tmpDir("convert-legacy-malformed-");
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const dbPath = path.join(scratch, "content.db");
  legacyFixture({ dbPath, rows: [{ slug: "terms-of-service", body: "{" }] });
  const before = legacyRows({ dbPath });
  const result = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--db", dbPath, "--apply"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /SyntaxError:.*JSON/);
  assert.doesNotMatch(result.stdout, /RESTORE POINT CAPTURED|CONVERTED:/);
  assert.deepEqual(legacyRows({ dbPath }), before);
});


test("convert-legacy-doc-pages-to-html: a mistyped --db path fails loudly and creates nothing, instead of silently opening an empty database", () => {
  const scratch = tmpDir("convert-legacy-doc-pages-missingdb-");
  const missing = path.join(scratch, "content.db"); // deliberately never created

  let stderr = "";
  try {
    runScript(missing);
    assert.fail("expected the script to throw");
  } catch (err) {
    stderr = `${(err as { stderr?: string }).stderr ?? ""}`;
  }
  assert.equal(stderr.includes(missingDbPathMessage(path.resolve(missing))), true, `expected the exact missing-db message. Got:\n${stderr}`);
  // The defect this guards: a typo'd path used to open (and migrate) a brand-new empty db and report
  // every allowlisted slug as "NOT FOUND" instead of the real problem — no such database.
  assert.doesNotMatch(stderr, /NOT FOUND/);
  assert.equal(fs.existsSync(missing), false, "the script must not have created a database at the missing path");

  fs.rmSync(scratch, { recursive: true, force: true });
});


test("convert-legacy-doc-pages-to-html: dry run preserves authored pages; apply converts exact HTML and is idempotent", () => {
  const scratch = tmpDir("convert-legacy-doc-pages-content-");
  const dbPath = path.join(scratch, "content.db");
  try {
    const db = openContentDb({ filePath: dbPath });
    const now = "2026-09-30T00:00:00.000Z";
    db.insert(workspaces).values({ id: "ws-test", name: "Test", slug: "test", createdAt: now }).run();
    const doc = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello & goodbye" }] }] });
    const slugs = ["terms-of-service", "privacy-policy", "contact", "team", "faq", "untitled", "untitled-2", "untitled-3", "untitled-4", "our-story"];
    for (const slug of slugs) {
      db.insert(posts).values({ id: slug, workspaceId: "ws-test", title: `Title ${slug}`, slug, kind: "page", status: "published", bodyFormat: "doc", bodyJson: doc, updatedAt: now, version: 1 }).run();
    }
    db.$client.close();
    const readRows = () => {
      const witness = new Database(dbPath, { readonly: true, fileMustExist: true });
      try { return witness.prepare("SELECT * FROM posts ORDER BY id").all() as Array<Record<string, unknown>>; }
      finally { witness.close(); }
    };
    const before = readRows();
    const bytes = fs.readFileSync(dbPath);
    assert.match(runScript(dbPath), /DRY RUN: 'contact' would convert/);
    assert.deepEqual(readRows(), before);
    assert.deepEqual(fs.readFileSync(dbPath), bytes);
    assert.match(runScript(dbPath, ["--apply"]), /CONVERTED: 'contact'/);
    const after = readRows();
    for (const row of after) {
      const original = before.find((prior) => prior.id === row.id)!;
      if (row.slug === "our-story") {
        assert.deepEqual(row, original, "a page outside the allowlist stays untouched");
      } else {
        assert.equal(row.body_format, "html");
        assert.equal(row.body_html, "<p>Hello &amp; goodbye</p>");
        assert.equal(row.body_json, null);
        assert.equal(row.version, 2);
        for (const key of ["id", "workspace_id", "slug", "title", "kind", "status", "ext"]) assert.equal(row[key], original[key]);
      }
    }
    assert.match(runScript(dbPath, ["--apply"]), /ALREADY HTML: 'contact'/);
    assert.deepEqual(readRows(), after);
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
});
