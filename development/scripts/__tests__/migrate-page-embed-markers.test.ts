import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import Database from "better-sqlite3";

import { openContentDb } from "../../../apps/website/src/platform/db/sqlite/content-db.js";
import { entries, posts, workspaces } from "../../../apps/website/src/platform/db/schema.sqlite.js";
import { missingDbPathMessage } from "../backfill-db-path.js";

/**
 * @file Data-safety proof for `migrate-page-embed-markers.ts` — the two guards every sibling
 * `backfill-*`/`convert-*`/`migrate-*` script in this directory now shares (see
 * `backfill-reset-admin-password.ts`'s own regression tests, the worked example this file follows):
 * a dry run must never migrate the schema or write anything, and a `--db` that does not already
 * exist must fail loudly via `resolveExistingDbPath` rather than silently opening (and migrating) a
 * brand-new empty database.
 *
 * Runs the real script as a child process (`execFileSync`), same reasoning every sibling
 * `development/scripts/*.test.ts` file already gives for its own identical choice: `main()` runs
 * unconditionally at import time (here via `void main();`, uncaught rejections included — see that
 * call site's own lack of a `.catch()` — so a bad `--db` surfaces as a nonzero exit either way), so
 * a child process is the only way to invoke it without also inheriting this test runner's own
 * argv/cwd.
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const SCRIPT = path.join("development", "scripts", "migrate-page-embed-markers.ts");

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

test("migrate-page-embed-markers: a dry run against a not-yet-migrated content.db must not migrate it — asserted on the actual file, not a log line", () => {
  const scratch = tmpDir("migrate-page-embed-markers-nomigrate-");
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

function formFixture({ dbPath, html, widgets }: {
  dbPath: string; html: string; widgets: Array<{ id: string; fields: string; workspaceId?: string; type?: string }>;
}, _options = {}): void {
  const db = openContentDb({ filePath: dbPath });
  const now = "2026-09-30T00:00:00.000Z";
  try {
    for (const id of ["ws-test", "ws-other"]) {
      db.insert(workspaces).values({ id, name: id, slug: id, createdAt: now }).run();
    }
    db.insert(posts).values({ id: "page-forms", workspaceId: "ws-test", title: "Forms", slug: "forms",
      kind: "page", status: "published", bodyFormat: "html", bodyHtml: html, bodyJson: null, updatedAt: now, version: 1 }).run();
    for (const { id, fields, workspaceId = "ws-test", type = "widget" } of widgets) {
      db.insert(entries).values({ id, workspaceId, type, slug: id, title: id, status: "published",
        fieldsJson: fields, createdAt: now, updatedAt: now, version: 1 }).run();
    }
  } finally { db.$client.close(); }
}

function storedFormState({ dbPath }: { dbPath: string }, _options = {}) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    return { page: db.prepare("SELECT body_html FROM posts WHERE id = 'page-forms'").get(),
      refs: db.prepare("SELECT source_entry_id, target_id, target_kind FROM entry_refs ORDER BY target_id").all(),
      widgets: db.prepare("SELECT * FROM entries ORDER BY id").all() };
  } finally { db.close(); }
}

function widgetFields({ payload }: { payload: unknown }, _options = {}): string {
  return JSON.stringify({ ext: { widget: { payload: JSON.stringify(payload) } } });
}

test("form markers select a live widget in their workspace, preserve authored attributes and reuse it for repeated definitions", t => {
  const scratch = tmpDir("migrate-forms-live-");
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const dbPath = path.join(scratch, "content.db");
  const payload = { widgetType: "contact-form", config: { formDefinitionId: "definition-1" }, status: "published" };
  const html = "<p>Owner's form</p>" + '<section class="author" data-embed-type="FORM" data-embed-id="definition-1" data-embed-name="Old" data-embed-variant="wide"></section><div data-embed-type="form" data-embed-id="definition-1"></div>';
  const widgets = [
    { id: "bad-json", fields: "{" }, { id: "no-ext", fields: "{}" },
    { id: "no-widget", fields: '{"ext":{}}' }, { id: "no-payload", fields: '{"ext":{"widget":{}}}' },
    { id: "numeric-payload", fields: '{"ext":{"widget":{"payload":42}}}' },
    { id: "invalid-payload", fields: '{"ext":{"widget":{"payload":"{"}}}' },
    { id: "other-widget", fields: widgetFields({ payload: { ...payload, widgetType: "banner" } }) },
    ...["trash", "purged"].map(status => ({ id: status, fields: widgetFields({ payload: { ...payload, status } }) })),
    { id: "no-config", fields: widgetFields({ payload: { widgetType: "contact-form" } }) },
    { id: "wrong-definition", fields: widgetFields({ payload: { ...payload, config: { formDefinitionId: "other" } } }) },
    { id: "other-workspace", workspaceId: "ws-other", fields: widgetFields({ payload }) },
    { id: "other-entry-type", type: "page", fields: widgetFields({ payload }) },
    { id: "live-widget", fields: widgetFields({ payload }) },
  ];
  formFixture({ dbPath, html, widgets });
  const before = storedFormState({ dbPath });
  assert.match(runScript(dbPath), /Would write 1 page body/);
  assert.deepEqual(storedFormState({ dbPath }), before);
  const applied = runScript(dbPath, ["--apply"]);
  assert.match(applied, /WROTE 1 page body/);
  assert.equal(applied.includes("UPDATE posts SET body_html = '<p>Owner''s form</p>"), true, 'reversal SQL must escape owner quotes');
  const after = storedFormState({ dbPath });
  assert.deepEqual(after.page, { body_html: `<p>Owner's form</p><section class="author" data-embed-config='{"type":"widget","id":"live-widget"}'></section><div data-embed-config='{"type":"widget","id":"live-widget"}'></div>` });
  assert.deepEqual(after.refs, [
    { source_entry_id: "page-forms", target_id: "live-widget", target_kind: "entry" },
    { source_entry_id: "page-forms", target_id: "live-widget", target_kind: "entry" },
  ]);
  assert.deepEqual(after.widgets, before.widgets, "migration must never create or repair widgets");
});

test("missing form IDs and unresolved definitions stay byte-for-byte intact while a resolvable sibling migrates", t => {
  const scratch = tmpDir("migrate-forms-blocked-");
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const dbPath = path.join(scratch, "content.db");
  const blocked = '<div data-embed-type="form"></div><div data-embed-type="form" data-embed-id="missing"></div>';
  const plain = '<section class="owner" data-embed-type="widget" data-embed-id="widget-2" data-embed-name="Signup" data-embed-variant="wide"></section>';
  formFixture({ dbPath, html: blocked + plain, widgets: [] });
  const before = storedFormState({ dbPath });
  const dry = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--db", dbPath], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(dry.status, 1, dry.stderr);
  assert.match(dry.stderr, /a "form" marker with no data-embed-id/);
  assert.match(dry.stderr, /no live contact-form widget instance references form definition missing/);
  assert.match(dry.stderr, /2 marker\(s\) BLOCKED/);
  assert.deepEqual(storedFormState({ dbPath }), before);
  const applied = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--db", dbPath, "--apply"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(applied.status, 1, applied.stderr);
  assert.deepEqual(storedFormState({ dbPath }).page, { body_html: blocked + `<section class="owner" data-embed-config='{"type":"widget","id":"widget-2","name":"Signup","variant":"wide"}'></section>` });
  assert.deepEqual(storedFormState({ dbPath }).refs, [{ source_entry_id: "page-forms", target_id: "widget-2", target_kind: "entry" }]);
  assert.deepEqual(storedFormState({ dbPath }).widgets, []);
});

test("a rejected rewrite aborts the whole apply before a valid sibling can be written", t => {
  const scratch = tmpDir("migrate-rejected-");
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const dbPath = path.join(scratch, "content.db");
  formFixture({ dbPath, html: `<div data-embed-config='{"type":"menu",}'></div><div data-embed-type="widget" data-embed-id="good"></div>`, widgets: [] });
  const before = storedFormState({ dbPath });
  const result = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--db", dbPath, "--apply"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /ABORT: .*failed the shared parser's own re-check/);
  assert.match(result.stderr, /forms \(page-forms\):/);
  assert.deepEqual(storedFormState({ dbPath }), before);
});

test("an empty retired type is rejected rather than silently rewritten into an unreadable marker", t => {
  const scratch = tmpDir("migrate-empty-type-");
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const dbPath = path.join(scratch, "content.db");
  formFixture({ dbPath, html: '<div data-embed-type=""></div>', widgets: [] });
  const before = storedFormState({ dbPath });
  const result = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--db", dbPath, "--apply"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /ABORT: .*failed the shared parser's own re-check/);
  assert.deepEqual(storedFormState({ dbPath }), before);
});

test("a JSON-null widget payload is ignored so a later live form widget can still migrate", t => {
  const scratch = tmpDir("migrate-null-payload-");
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const dbPath = path.join(scratch, "content.db");
  formFixture({ dbPath, html: '<div data-embed-type="form" data-embed-id="definition-1"></div>', widgets: [
    { id: "unreadable", fields: widgetFields({ payload: null }) },
    { id: "live-widget", fields: widgetFields({ payload: { widgetType: "contact-form", config: { formDefinitionId: "definition-1" } } }) },
  ] });
  const result = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--db", dbPath, "--apply"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(storedFormState({ dbPath }).page, { body_html: `<div data-embed-config='{"type":"widget","id":"live-widget"}'></div>` });
  assert.deepEqual(storedFormState({ dbPath }).refs, [{ source_entry_id: "page-forms", target_id: "live-widget", target_kind: "entry" }]);
});

test("migrate-page-embed-markers: a mistyped --db path fails loudly and creates nothing, instead of silently opening an empty database", () => {
  const scratch = tmpDir("migrate-page-embed-markers-missingdb-");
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
  // a false "no stored Page body carries a retired data-embed-type attribute" instead of the real
  // problem — no such database.
  assert.doesNotMatch(stderr, /no stored Page body carries/);
  assert.equal(fs.existsSync(missing), false, "the script must not have created a database at the missing path");

  fs.rmSync(scratch, { recursive: true, force: true });
});


test("migrate-page-embed-markers: dry run preserves content; apply rewrites only the marker, indexes references, and is idempotent", () => {
  const scratch = tmpDir("migrate-page-embed-markers-content-");
  const dbPath = path.join(scratch, "content.db");
  try {
    const db = openContentDb({ filePath: dbPath });
    const now = "2026-09-30T00:00:00.000Z";
    db.insert(workspaces).values({ id: "ws-test", name: "Test", slug: "test", createdAt: now }).run();
    const beforeHtml = '<p>Before &amp; after</p><section class="authored" data-embed-type="widget" data-embed-id="widget-1">Keep me</section><p>Tail</p>';
    const expectedHtml = `<p>Before &amp; after</p><section class="authored" data-embed-config='{"type":"widget","id":"widget-1"}'>Keep me</section><p>Tail</p>`;
    for (const [id, bodyHtml] of [["page-1", beforeHtml], ["untouched", "<p>Untouched sibling</p>"]]) {
      db.insert(posts).values({ id, workspaceId: "ws-test", title: id, slug: id, kind: "page", status: "published", bodyFormat: "html", bodyHtml, bodyJson: null, updatedAt: now, version: 1 }).run();
    }
    db.$client.close();
    const read = () => {
      const witness = new Database(dbPath, { readonly: true, fileMustExist: true });
      try { return { pages: witness.prepare("SELECT * FROM posts ORDER BY id").all() as Array<Record<string, unknown>>, refs: witness.prepare("SELECT * FROM entry_refs ORDER BY id").all() as Array<Record<string, unknown>> }; }
      finally { witness.close(); }
    };
    const before = read();
    const bytes = fs.readFileSync(dbPath);
    assert.match(runScript(dbPath), /Would write 1 page body/);
    assert.deepEqual(read(), before);
    assert.deepEqual(fs.readFileSync(dbPath), bytes);
    assert.match(runScript(dbPath, ["--apply"]), /WROTE 1 page body/);
    const after = read();
    assert.deepEqual(after.pages, before.pages.map((row) => row.id === "page-1" ? { ...row, body_html: expectedHtml } : row));
    assert.equal(after.refs.length, 1);
    assert.equal(after.refs[0].source_entry_id, "page-1");
    assert.equal(after.refs[0].target_id, "widget-1");
    assert.equal(after.refs[0].target_kind, "entry");
    assert.match(runScript(dbPath, ["--apply"]), /no stored Page body carries/);
    const rerun = read();
    assert.deepEqual(rerun.pages, after.pages);
    assert.deepEqual(rerun.refs.map(({ id, ...ref }) => ref), after.refs.map(({ id, ...ref }) => ref));
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
});
