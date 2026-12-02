import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import Database from "better-sqlite3";

import { openContentDb, type ContentDb } from "../sqlite/content-db.js";
import {
  emptyTemplateChoiceMigrationEntry,
  migrateToBeforeEmptyTemplateChoiceMigration,
  readRealJournal,
} from "./helpers/pre-empty-template-choice-db.js";

/**
 * @file "No template chosen" = bare page (2026-09-23), slice S1 — certification of the data-only
 * migration that reclassifies every PRE-EXISTING html Page `template_choice = ''` row as `NULL`
 * before the render behavior switch ships (design:
 * `ADS-memory/.local-artifacts/no-template-bare-plan-2026-09-23.md` §0, §5 S1). `NULL` already means
 * "theme default" and keeps that meaning; only `''` is about to start meaning "bare page", so any row
 * written under the OLD meaning of `''` must be moved to `NULL` first. Real migration files through
 * the real product opener (`openContentDb`), against temp-file databases only — `openContentDb`
 * auto-applies migrations, so it is never pointed at a real site.
 */

function tempDbPath(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "empty-template-choice-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "content.db");
}

interface RawPostRow {
  id: string;
  kind: string;
  body_format: string;
  template_choice: string | null;
}

function templateChoiceRows(db: ContentDb): RawPostRow[] {
  return db.$client
    .prepare("SELECT id, kind, body_format, template_choice FROM posts ORDER BY id")
    .all() as RawPostRow[];
}

function completeRows(db: ContentDb): Array<RawPostRow & Record<string, unknown>> {
  return db.$client.prepare("SELECT * FROM posts ORDER BY id").all() as Array<RawPostRow & Record<string, unknown>>;
}

function migrationSql(): string {
  const entry = emptyTemplateChoiceMigrationEntry();
  return fs.readFileSync(path.resolve(import.meta.dirname, "../drizzle", `${entry.tag}.sql`), "utf8");
}

function insertPost(
  db: ContentDb,
  overrides: {
    id: string;
    kind: "page" | "post";
    bodyFormat: "doc" | "html";
    templateChoice: string | null;
  }
): void {
  const isHtml = overrides.bodyFormat === "html";
  const client = db.$client as InstanceType<typeof Database>;
  client
    .prepare(
      `INSERT INTO posts
         (id, workspace_id, title, slug, body_json, body_format, body_html, status, kind, updated_at, version, template_choice)
       VALUES
         (@id, 'ws-1', @title, @slug, @body_json, @body_format, @body_html, 'draft', @kind, '2026-01-01T00:00:00.000Z', 1, @template_choice)`
    )
    .run({
      id: overrides.id,
      title: `Title of ${overrides.id}`,
      slug: overrides.id,
      body_json: isHtml ? null : JSON.stringify({ type: "doc", content: [] }),
      body_format: overrides.bodyFormat,
      body_html: isHtml ? `<section>${overrides.id}</section>` : null,
      kind: overrides.kind,
      template_choice: overrides.templateChoice,
    });
}

/** Every case the migration's WHERE clause must discriminate between: only the first row may change. */
function insertFullMatrix(db: ContentDb): void {
  insertPost(db, { id: "html-page-empty", kind: "page", bodyFormat: "html", templateChoice: "" });
  insertPost(db, { id: "doc-page-empty", kind: "page", bodyFormat: "doc", templateChoice: "" });
  insertPost(db, { id: "html-post-empty", kind: "post", bodyFormat: "html", templateChoice: "" });
  insertPost(db, { id: "post-empty", kind: "post", bodyFormat: "doc", templateChoice: "" });
  insertPost(db, { id: "html-page-null", kind: "page", bodyFormat: "html", templateChoice: null });
  insertPost(db, { id: "html-page-named", kind: "page", bodyFormat: "html", templateChoice: "pages-default.html" });
}

test("data migration: a pre-existing html Page with template_choice = '' becomes NULL, every other row is byte-identical", (t) => {
  const dbPath = tempDbPath(t);
  migrateToBeforeEmptyTemplateChoiceMigration(dbPath, insertFullMatrix);

  const db = openContentDb({ filePath: dbPath });
  try {
    assert.deepEqual(templateChoiceRows(db), [
      { id: "doc-page-empty", kind: "page", body_format: "doc", template_choice: "" },
      { id: "html-page-empty", kind: "page", body_format: "html", template_choice: null },
      { id: "html-page-named", kind: "page", body_format: "html", template_choice: "pages-default.html" },
      { id: "html-page-null", kind: "page", body_format: "html", template_choice: null },
      { id: "html-post-empty", kind: "post", body_format: "html", template_choice: "" },
      { id: "post-empty", kind: "post", body_format: "doc", template_choice: "" },
    ]);
  } finally {
    db.$client.close();
  }
});

test("the actual data migration changes only template_choice and preserves complete row payloads", (t) => {
  migrateToBeforeEmptyTemplateChoiceMigration(tempDbPath(t), (db) => {
    insertFullMatrix(db);
    const before = completeRows(db);
    assert.equal(before.find((row) => row.id === "html-page-empty")?.template_choice, "");
    db.$client.exec(migrationSql());
    assert.deepEqual(completeRows(db), before.map((row) => row.id === "html-page-empty" ? { ...row, template_choice: null } : row));
  });
});

test("data migration: running it twice (idempotent WHERE clause) leaves the already-migrated rows unchanged", (t) => {
  const dbPath = tempDbPath(t);
  migrateToBeforeEmptyTemplateChoiceMigration(dbPath, insertFullMatrix);

  const first = openContentDb({ filePath: dbPath });
  const afterFirst = completeRows(first);
  first.$client.close();

  const second = openContentDb({ filePath: dbPath });
  try {
    assert.deepEqual(completeRows(second), afterFirst, "re-opening (no pending migrations left) must not change any row again");
    second.$client.exec(migrationSql());
    assert.deepEqual(completeRows(second), afterFirst, "executing the actual SQL again must leave every column unchanged");
  } finally {
    second.$client.close();
  }
});

test("the data migration's journal timestamp is later than every earlier entry's, or drizzle skips it on every existing database", () => {
  // drizzle-orm's SQLite migrator applies an entry only when its `when` is later than the newest
  // applied `created_at`, whatever its hash or index says.
  const journal = readRealJournal();
  const migration = emptyTemplateChoiceMigrationEntry(journal);
  for (const entry of journal.entries.filter((candidate) => candidate.idx < migration.idx)) {
    assert.ok(migration.when > entry.when, `${migration.tag} (when=${migration.when}) must be later than ${entry.tag} (when=${entry.when})`);
  }
});

test("the pre-template fixture refuses journals without the exact data-migration suffix", () => {
  for (const tag of ["unrelated_migration", "0080_page_empty_template_choice_to_null_backup"]) {
    assert.throws(() => emptyTemplateChoiceMigrationEntry({
      version: "7", dialect: "sqlite",
      entries: [{ idx: 80, version: "6", when: 123, tag, breakpoints: true }],
    }), { name: "Error", message: "no migration tagged *_page_empty_template_choice_to_null in the real journal" });
  }
  assert.throws(() => emptyTemplateChoiceMigrationEntry({ version: "7", dialect: "sqlite", entries: [] }), {
    name: "Error", message: "no migration tagged *_page_empty_template_choice_to_null in the real journal",
  });
});

test("the pre-template fixture accepts an omitted population callback and stops before the data migration", (t) => {
  const dbPath = tempDbPath(t);
  const last = migrateToBeforeEmptyTemplateChoiceMigration(dbPath);
  const sqlite = new Database(dbPath, { readonly: true });
  try {
    const journal = readRealJournal();
    const target = emptyTemplateChoiceMigrationEntry(journal);
    assert.deepEqual(last, journal.entries[journal.entries.indexOf(target) - 1]);
    assert.deepEqual(sqlite.prepare('SELECT created_at FROM "__drizzle_migrations" ORDER BY created_at DESC LIMIT 1').get(), {
      created_at: last.when,
    });
    assert.deepEqual(sqlite.prepare("SELECT count(*) AS n FROM posts").get(), { n: 0 });
    assert.equal(last.idx < target.idx, true);
  } finally {
    sqlite.close();
  }
});

test("the pre-template fixture propagates population failures and closes the callback's database", (t) => {
  const dbPath = tempDbPath(t);
  const failure = new Error("pre-template population failed");
  let populated: ContentDb | undefined;
  assert.throws(() => migrateToBeforeEmptyTemplateChoiceMigration(dbPath, (db) => {
    populated = db;
    throw failure;
  }), failure);
  assert.ok(populated, "the population callback must have run");
  assert.equal(populated.$client.open, false, "the fixture owns and closes its connection even on failure");
});
