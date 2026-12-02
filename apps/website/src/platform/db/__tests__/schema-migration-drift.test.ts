/**
 * @file Does `schema.sqlite.ts` agree with THE MIGRATIONS ON DISK?
 *
 * Why this exists — the 2026-09-02 outage this guard is the regression test for: an agent added
 * `memberAccessJson: text("member_access_json")` to `schema.sqlite.ts` and did not generate the matching
 * migration. Drizzle builds an EXPLICIT column list for every query, never `SELECT *`, so from the
 * moment that line was saved every `posts` query named a column SQLite did not have. `/` and
 * `/:slug` both run through `listPublishedPosts`, so the entire public site 500'd in 3ms. Nothing in
 * the failure named the schema — the admin UI showed only a 60s timeout.
 *
 * The sharp edge this file exists to blunt: **editing `schema.sqlite.ts` is a breaking change the moment
 * you save it, not when the new field is first read.** A feature nobody had wired up took the site
 * down. So the failure messages below name the exact `table.column`, never a count — the outage's
 * real symptom named nothing at all, and that is what made it expensive.
 *
 * WHY THE EXISTING GREEN SUITE DID NOT CATCH IT (this guard is not a duplicate of any of these):
 * - `site-dir/schema-guard.ts` compares a SITE's persisted stamp against the runtime's bundled
 *   migrations. That is "is this site's file behind the code", a different question entirely.
 * - `migration/manifest.ts` + `schema-postgres-parity.test.ts` prove the two DIALECTS agree. Both
 *   are DERIVED FROM `schema.sqlite.ts`. So when `schema.sqlite.ts` declares a column no migration creates, both
 *   agree perfectly and both are wrong — which is precisely how the outage sailed through a green
 *   suite. Every one of those checks is downstream of `schema.sqlite.ts`; none of them ever looks at the
 *   SQL that actually runs against the database.
 *
 * This file is the missing third thing: it applies the real migrations to a throwaway SQLite file
 * with the SAME migrator the product uses (`sqlite/content-db.ts`'s connection opener +
 * `migrateSqliteContentFile`) and compares the resulting physical shape against
 * `schema.sqlite.ts`'s declared shape IN BOTH DIRECTIONS.
 *
 * Why a test and not a `check:*` script: ten of this repo's nineteen `check:*` scripts are invoked
 * nowhere, and all eight wired into CI are `continue-on-error: true` — a `check:` script cannot fail
 * anything. Every `.test.ts` under `apps/website/src` is already inside `test:ci`'s glob, so this
 * file is wired in by existing, load-bearing configuration rather than by a new one.
 *
 * Nothing here touches a real database. `openContentDb` AUTO-APPLIES migrations, so opening a real
 * site db through app code would be a WRITE; the temp file below is created under `os.tmpdir()` and
 * removed afterward.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { openContentDb, openSqliteContentConnection, migrateSqliteContentFile } from "../sqlite/content-db.js";
import { openChatDb, openSiteChatDb } from "../sqlite/chat-db.js";
import { sqliteKernel, type NativeSqliteDatabase } from "../kernel/drivers/sqlite.js";
import { migrateContentDatabase } from "../migrations/index.js";
import { CORE_COMMERCE_ARCHIVE_TABLES } from "../migrations/0011_archive_legacy_commerce.js";
import { getTableConfig } from "drizzle-orm/sqlite-core";

import { collectCoreTables, DERIVED_OBJECTS } from "../migration/manifest.js";
import { testCopyPorts } from "../sqlite/__tests__/helpers/copy-ports.js";

/** `{ sql_table_name -> sorted sql column names }` — the shape both sides of the comparison take. */
type TableShape = ReadonlyMap<string, readonly string[]>;

// ---------------------------------------------------------------------------
// Side A — what schema.sqlite.ts DECLARES
// ---------------------------------------------------------------------------

/**
 * Derived from `manifest.ts`'s own `collectCoreTables()`, deliberately NOT a second copy of its
 * `Symbol.for("drizzle:IsDrizzleTable")` filter. This repo produced three separate hand-maintained
 * registry mirrors that drifted from their source inside a single day; a mirror of the table list
 * here would be a fourth, and it would drift in exactly the direction that hides drift. See that
 * function's own doc (and `SourceTable`'s) for why `table` is typed `never` and why
 * `getTableConfig()` accepts it without a per-call-site cast.
 */
function declaredShape(): TableShape {
  const shape = new Map<string, readonly string[]>();
  for (const { exportName, table } of collectCoreTables()) {
    const cfg = getTableConfig(table);
    if (shape.has(cfg.name)) {
      throw new Error(`schema.sqlite.ts exports two tables both named "${cfg.name}" (second one: "${exportName}")`);
    }
    shape.set(
      cfg.name,
      cfg.columns.map((c) => c.name).sort()
    );
  }
  return shape;
}

// ---------------------------------------------------------------------------
// Side B — what THE MIGRATIONS ON DISK actually build
// ---------------------------------------------------------------------------

/**
 * Objects that exist in the migrated database with no `sqliteTable` declaration behind them, and so
 * are NOT drift. Two of the three groups are derived rather than retyped:
 *
 * 1. `DERIVED_OBJECTS` (`post_search_document`, `post_search_fts`) — imported from `manifest.ts`,
 *    which already carries the reviewed rationale for each: both are raw-SQL objects from
 *    `0022_posts_fts_search_index.sql` with no Drizzle representation by construction. Naming them
 *    again here would be the mirror-drift failure mode this file's own `declaredShape()` doc rejects.
 * 2. `__drizzle_migrations` and `tovu_migrations` — the frozen legacy journal and the current
 *    runner's ledger, rather than application tables. These facts about the migrators are asserted
 *    against reality by the presence checks below rather than trusted.
 * 3. FTS5's shadow tables. **This is the one part that genuinely cannot be derived**, and the reason
 *    is worth stating rather than waving at: SQLite's FTS5 extension creates them itself, at
 *    `CREATE VIRTUAL TABLE` time, from its own internal storage design. Their names appear in no
 *    migration file, in no Drizzle declaration, and in no manifest entry — there is nothing in this
 *    repository to derive them FROM. What can be derived is the stem: every one of them is
 *    `<virtual table name>_<suffix>`, and the virtual table's name comes from the `DERIVED_OBJECTS`
 *    entry whose `kind` is `"fts5-virtual-table"`. So the prefix is derived and only the suffix set
 *    is a literal — and `fts5ShadowSuffixesAreExhaustive` below fails loudly if SQLite ever grows a
 *    suffix this list does not know about, rather than letting an unknown one read as drift.
 */
const FTS5_SHADOW_SUFFIXES = ["data", "idx", "content", "docsize", "config"] as const;

const MIGRATOR_BOOKKEEPING_TABLE = "__drizzle_migrations";

/** Raw-SQL authored tables need explicit rationale because they are invisible to the schema
 * catalog and its copy order; derived search objects instead belong in DERIVED_OBJECTS.
 * The legacy chat entries were retired from content.db by step 0002 (they live in chat.db now).
 */
const RAW_SQL_MANAGED_TABLES: Readonly<Record<string, string>> = {
  site_consent_revisions: 'ADR-066 step 0021 owns immutable policy snapshots; the consent SQL contract tests assert the exact columns. No Drizzle declaration (frozen).',
  site_consent_heads: 'ADR-066 step 0021 owns atomic draft/published pointers; the consent SQL contract tests assert the exact columns. No Drizzle declaration (frozen).',
  mail_send_ledger: 'ADR-066 step 0023 owns the per-recipient reserve/send/mark ledger; mail-ledgers-step.test.ts asserts its keys. No Drizzle declaration (frozen).',
  mail_suppression: 'ADR-066 step 0023 owns the provider-independent do-not-send list; mail-ledgers-step.test.ts asserts its keys. No Drizzle declaration (frozen).',
  mail_feedback_inbox: 'ADR-066 step 0023 owns webhook replay dedup on (provider, event id); mail-ledgers-step.test.ts asserts its keys. No Drizzle declaration (frozen).',
  mail_capture: 'ADR-066 step 0023 owns the test/capture-mode sink; mail-ledgers-step.test.ts asserts its keys. No Drizzle declaration (frozen).',
  mail_activity_attempts: 'ADR-066 step 0029 owns body-free delivery observations for features/mail/attempts.repo.ts and activity.repo.ts; attempts-retention.dialects.test.ts asserts its stored results. No Drizzle declaration, like the other mail tables.',
  domain_binding: 'ADR-066 step 0024 owns per-hostname DNS requirements and verification state; domain-bindings-step.test.ts asserts its keys. No Drizzle declaration (frozen).',
  search_index_state: 'ADR-066 step 0027 owns site-search index bookkeeping; the site-search store tests assert the exact columns. No Drizzle declaration (frozen).',
  search_index_watermarks: 'ADR-066 step 0027 owns resumable search backfill cursors; the site-search store tests assert the exact columns. No Drizzle declaration (frozen).',
  search_index_targets: 'ADR-066 step 0027 owns the per-site active/building search target pointer; the site-search store tests assert the exact columns. No Drizzle declaration (frozen).',
  search_index_retired: 'ADR-066 step 0028 owns replaced search generations awaiting their index drop; the site-search store tests assert the exact columns. No Drizzle declaration (frozen).',
  mail_suppression_removals: 'ADR-066 step 0030 owns the audit record of deliberate suppression removals; suppression-admin.repo.dialects.test.ts asserts its columns. No Drizzle declaration (frozen).',
};

function fts5ShadowPrefixes(): string[] {
  return DERIVED_OBJECTS.filter((o) => o.kind === "fts5-virtual-table").map((o) => `${o.name}_`);
}

function isNotDrift(tableName: string): boolean {
  if (tableName === MIGRATOR_BOOKKEEPING_TABLE || tableName === "tovu_migrations") return true;
  if (CORE_COMMERCE_ARCHIVE_TABLES.includes(tableName)) return true; // Retained 0011 upgrade artifacts.
  if (tableName.startsWith("_vault_backup_")) return true; // 0012 restore artifacts are not application schema.
  if (tableName.startsWith("sqlite_")) return true; // SQLite's own internal catalog objects
  if (DERIVED_OBJECTS.some((o) => o.name === tableName)) return true;
  if (Object.hasOwn(RAW_SQL_MANAGED_TABLES, tableName)) return true;
  return fts5ShadowPrefixes().some(
    (prefix) => tableName.startsWith(prefix) && (FTS5_SHADOW_SUFFIXES as readonly string[]).includes(tableName.slice(prefix.length))
  );
}

test("commerce archive artifacts are retained without hiding unrelated schema drift", () => {
  for (const table of CORE_COMMERCE_ARCHIVE_TABLES) assert.equal(isNotDrift(table), true, table);
  assert.equal(isNotDrift("_archive_0011_unexpected"), false);
  assert.equal(isNotDrift("commerce_products"), false, "live legacy tables remain drift");
});

test("only the exact vault restore prefix is excluded from schema drift", () => {
  assert.equal(isNotDrift("_vault_backup_secrets_vault"), true);
  assert.equal(isNotDrift("_vault_backup_external_mcp_servers"), true);
  assert.equal(isNotDrift("vault_backup_secrets_vault"), false);
  assert.equal(isNotDrift("plugin_vault_backup_secrets_vault"), false);
  assert.equal(isNotDrift("_vault_backup"), false);
});

test("FTS5 drift exemptions require both an exact virtual-table stem and a recognized shadow suffix", () => {
  assert.equal(isNotDrift("post_search_fts"), true);
  assert.equal(isNotDrift("post_search_fts_data"), true);
  assert.equal(isNotDrift("post_search_fts_idx"), true);
  assert.equal(isNotDrift("post_search_fts_content"), true);
  assert.equal(isNotDrift("post_search_fts_docsize"), true);
  assert.equal(isNotDrift("post_search_fts_config"), true);
  assert.equal(isNotDrift("post_search_fts_custom"), false);
  assert.equal(isNotDrift("post_search_fts_data_extra"), false);
  assert.equal(isNotDrift("other_post_search_fts_data"), false);
  assert.equal(isNotDrift("post_search_ftsdata"), false);
});

interface MigratedDatabase {
  readonly shape: TableShape;
  /** Every table name present after migration, allowlisted ones included — for the gates below. */
  readonly allTableNames: readonly string[];
}

/**
 * Applies the complete content migration history to a fresh throwaway file and reads back the PHYSICAL
 * shape. Mirrors `sqlite/content-db.ts`'s own open sequence (same driver, same pragmas, same
 * migration runner) so what is measured here is what the product actually gets — not a
 * reimplementation that could diverge from it.
 */
async function migratedDatabase(): Promise<MigratedDatabase> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-schema-drift-"));
  const file = path.join(dir, "probe.db");
  try {
    // The opener returns the typed Drizzle handle (its pragmas already set); the shape reads below
    // need the raw better-sqlite3 connection underneath it.
    const db = openSqliteContentConnection({ filePath: file });
    const sqlite = db.$client;
    try {
      await migrateSqliteContentFile({ db, filePath: file, ...testCopyPorts({ filePath: file }) });

      const rows = sqlite.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>;
      const allTableNames = rows.map((r) => r.name).sort();
      const shape = new Map<string, readonly string[]>();
      for (const name of allTableNames) {
        if (isNotDrift(name)) continue;
        const info = sqlite.prepare(`pragma table_info("${name}")`).all() as Array<{ name: string }>;
        shape.set(
          name,
          info.map((c) => c.name).sort()
        );
      }
      return { shape, allTableNames };
    } finally {
      sqlite.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// The comparison — a pure function over two shapes, so both drift directions can be proven at this
// seam with synthetic input as well as end-to-end against the real schema.
// ---------------------------------------------------------------------------

interface DriftReport {
  /** Tables `schema.sqlite.ts` declares that no migration creates. */
  readonly missingTables: readonly string[];
  /** Tables the migrations create that `schema.sqlite.ts` no longer declares. */
  readonly extraTables: readonly string[];
  /** `"table.column"` — declared in `schema.sqlite.ts`, created by no migration. THE OUTAGE'S SHAPE. */
  readonly missingColumns: readonly string[];
  /** `"table.column"` — created by a migration, no longer declared in `schema.sqlite.ts`. */
  readonly extraColumns: readonly string[];
}

function diffShapes(declared: TableShape, migrated: TableShape): DriftReport {
  const missingTables: string[] = [];
  const extraTables: string[] = [];
  const missingColumns: string[] = [];
  const extraColumns: string[] = [];

  for (const [table, declaredColumns] of declared) {
    const migratedColumns = migrated.get(table);
    if (!migratedColumns) {
      missingTables.push(table);
      continue; // every column of a missing table would otherwise be reported twice
    }
    const present = new Set(migratedColumns);
    for (const column of declaredColumns) if (!present.has(column)) missingColumns.push(`${table}.${column}`);
  }
  for (const [table, migratedColumns] of migrated) {
    const declaredColumns = declared.get(table);
    if (!declaredColumns) {
      extraTables.push(table);
      continue;
    }
    const present = new Set(declaredColumns);
    for (const column of migratedColumns) if (!present.has(column)) extraColumns.push(`${table}.${column}`);
  }

  return {
    missingTables: missingTables.sort(),
    extraTables: extraTables.sort(),
    missingColumns: missingColumns.sort(),
    extraColumns: extraColumns.sort(),
  };
}

const OUTAGE_REMINDER =
  "Drizzle builds an EXPLICIT column list for every query (never SELECT *), so a column declared in schema.sqlite.ts " +
  "with no migration behind it breaks EVERY query against that table the moment schema.sqlite.ts is saved — not when " +
  "the new field is first read. On 2026-09-02 one such column (posts.member_access_json) 500'd the entire " +
  "public site in 3ms. Add the column with a TS migration step in platform/db/migrations (ADR-066; the drizzle chain is frozen).";

/** Explicit index pins supplement column drift: both boot paths could otherwise omit an index.
 * Query plans also pin the reason for these indexes: LIMIT 1 must not scan payload rows when idle.
 */
function assertBusyIndex({ sqlite, name, table, columns, partial, query, args }: {
  sqlite: NativeSqliteDatabase; name: string; table: string; columns: string[];
  partial: number; query: string; args: string[];
}): void {
  const info = sqlite.prepare("SELECT name FROM pragma_index_info(?) ORDER BY seqno").all(name) as Array<{ name: string }>;
  assert.deepEqual(info.map(column => column.name), columns, name);
  const index = sqlite.prepare("SELECT partial FROM pragma_index_list(?) WHERE name = ?").get(table, name) as { partial: number };
  assert.equal(index?.partial, partial, name);
  const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...args) as Array<{ detail: string }>;
  assert.ok(plan.some(row => row.detail.includes(`USING COVERING INDEX ${name}`)), JSON.stringify(plan));
}

test("0038 newsletter busy index matches on fresh and migrated content databases and covers the probe", async () => {
  const fresh = openContentDb({ filePath: ":memory:" });
  const migrated = openSqliteContentConnection({ filePath: ":memory:" });
  try {
    await migrateContentDatabase({ kernel: sqliteKernel<unknown>({ source: migrated }) });
    for (const db of [fresh, migrated]) assertBusyIndex({ sqlite: db.$client,
      name: "idx_newsletter_campaigns_status", table: "newsletter_campaigns",
      columns: ["workspace_id", "status"], partial: 0,
      query: "SELECT workspace_id FROM newsletter_campaigns WHERE workspace_id = ? AND status = ? LIMIT 1",
      args: ["ws", "sending"],
    });
  } finally { fresh.$client.close(); migrated.$client.close(); }
});

test("0003 active-run index matches on fresh and migrated chat databases and covers the probe", async () => {
  const fresh = openChatDb({ filePath: ":memory:" });
  const migrated = await openSiteChatDb({ filePath: ":memory:" });
  try {
    for (const sqlite of [fresh, migrated]) {
      assertBusyIndex({ sqlite, name: "idx_ai_chat_messages_active", table: "ai_chat_messages",
        columns: ["role", "run_status", "id"], partial: 1,
        query: "SELECT id FROM ai_chat_messages WHERE role = ? AND run_status IN ('queued', 'running') LIMIT 1",
        args: ["assistant"],
      });
      const index = sqlite.prepare("SELECT sql FROM sqlite_schema WHERE name = 'idx_ai_chat_messages_active'").get() as { sql: string };
      assert.match(index.sql, /WHERE run_status IN \('queued', 'running'\)/);
    }
  } finally { fresh.close(); migrated.close(); }
});

// ---------------------------------------------------------------------------
// End-to-end gates against the real schema and the real migrations
// ---------------------------------------------------------------------------

test("schema.sqlite.ts declares no COLUMN that the migrations on disk do not create", async () => {
  const report = diffShapes(declaredShape(), (await migratedDatabase()).shape);
  assert.deepEqual(
    report.missingColumns,
    [],
    `schema.sqlite.ts declares ${report.missingColumns.length} column(s) no migration creates: ` +
      `${report.missingColumns.join(", ")}. ${OUTAGE_REMINDER}`
  );
});

test("the migrations on disk create no COLUMN that schema.sqlite.ts has dropped", async () => {
  const report = diffShapes(declaredShape(), (await migratedDatabase()).shape);
  assert.deepEqual(
    report.extraColumns,
    [],
    `the migrations create ${report.extraColumns.length} column(s) schema.sqlite.ts no longer declares: ` +
      `${report.extraColumns.join(", ")}. Either schema.sqlite.ts dropped a column without a migration to drop it ` +
      `(reads stay fine, but the column is now unmanaged and any NOT NULL default it carries will fight ` +
      `inserts), or this column is a derived object that belongs in manifest.ts's DERIVED_OBJECTS.`
  );
});

test("schema.sqlite.ts declares no TABLE that the migrations on disk do not create", async () => {
  const report = diffShapes(declaredShape(), (await migratedDatabase()).shape);
  assert.deepEqual(
    report.missingTables,
    [],
    `schema.sqlite.ts declares ${report.missingTables.length} table(s) no migration creates: ` +
      `${report.missingTables.join(", ")}. ${OUTAGE_REMINDER}`
  );
});

test("the migrations on disk create no TABLE that schema.sqlite.ts has dropped", async () => {
  const report = diffShapes(declaredShape(), (await migratedDatabase()).shape);
  assert.deepEqual(
    report.extraTables,
    [],
    `the migrations create ${report.extraTables.length} table(s) schema.sqlite.ts does not declare: ` +
      `${report.extraTables.join(", ")}. A table with no sqliteTable declaration is unreachable through ` +
      `Drizzle. If it is a rebuildable search index, it belongs in manifest.ts's DERIVED_OBJECTS with its ` +
      `rationale; if it holds real data and is read through raw prepared statements, add it to ` +
      `RAW_SQL_MANAGED_TABLES above WITH a rationale naming the migration and the owning module — never as a ` +
      `bare name.`
  );
});

// ---------------------------------------------------------------------------
// Gates on the allowlist itself — an allowlist that quietly stops matching anything is how a guard
// goes vacuous. Each of these fails if the thing it excuses is no longer really there.
// ---------------------------------------------------------------------------

test("every allowlisted non-drift object is actually present in the migrated database", async () => {
  const { allTableNames } = await migratedDatabase();
  const present = new Set(allTableNames);

  assert.ok(
    present.has(MIGRATOR_BOOKKEEPING_TABLE),
    `"${MIGRATOR_BOOKKEEPING_TABLE}" is allowlisted as the migrator's own bookkeeping table but does not exist ` +
      `after migration — the allowlist is excusing something that is not there. Tables found: ${allTableNames.join(", ")}`
  );
  assert.ok(present.has("tovu_migrations"), "the current migration runner's ledger is present");
  for (const derived of DERIVED_OBJECTS) {
    assert.ok(
      present.has(derived.name),
      `manifest.ts's DERIVED_OBJECTS names "${derived.name}", allowlisted here as not-drift, but no such table ` +
        `exists after migration. Either the migration that creates it was removed, or the entry is stale.`
    );
  }
  for (const name of Object.keys(RAW_SQL_MANAGED_TABLES)) {
    assert.ok(
      present.has(name),
      `RAW_SQL_MANAGED_TABLES excuses "${name}" from the table gate, but no migration creates it — a stale entry ` +
        `in that registry is a standing excuse for a table that is not there, which is how an allowlist rots into ` +
        `a blanket exemption. Remove the entry.`
    );
  }
});

/**
 * The other half of the `RAW_SQL_MANAGED_TABLES` gate: an entry is only legitimate while the table
 * really has NO `sqliteTable` declaration. The moment someone declares one in `schema.sqlite.ts`, that
 * table must go back under the ordinary column-level comparison — otherwise this registry would be
 * silently exempting a fully Drizzle-managed table from the exact check that catches the outage.
 */
test("no RAW_SQL_MANAGED_TABLES entry has since acquired a schema.sqlite.ts declaration", () => {
  const declared = declaredShape();
  const nowDeclared = Object.keys(RAW_SQL_MANAGED_TABLES).filter((name) => declared.has(name)).sort();
  assert.deepEqual(
    nowDeclared,
    [],
    `${nowDeclared.join(", ")} now has a sqliteTable declaration in schema.sqlite.ts but is still listed in ` +
      `RAW_SQL_MANAGED_TABLES. Remove the entry so its columns are compared against the migrations like every ` +
      `other declared table — leaving it excuses exactly the drift this file exists to catch.`
  );
});

/**
 * The one hand-written part of the allowlist (see `FTS5_SHADOW_SUFFIXES`'s doc for why it cannot be
 * derived) held to the same standard as the derived parts: if SQLite's FTS5 creates a shadow table
 * whose suffix this list does not know, it must surface HERE, naming the suffix, instead of being
 * misreported by the table gate above as schema drift.
 */
test("FTS5 shadow-table suffixes are exhaustive — an unknown one is a stale allowlist, not drift", async () => {
  const { allTableNames } = await migratedDatabase();
  const prefixes = fts5ShadowPrefixes();
  assert.ok(prefixes.length > 0, "DERIVED_OBJECTS no longer names any fts5-virtual-table; the prefix rule derives from it");

  const unknown: string[] = [];
  for (const name of allTableNames) {
    for (const prefix of prefixes) {
      if (!name.startsWith(prefix)) continue;
      const suffix = name.slice(prefix.length);
      if (!(FTS5_SHADOW_SUFFIXES as readonly string[]).includes(suffix)) unknown.push(`${name} (suffix "${suffix}")`);
    }
  }
  assert.deepEqual(
    unknown,
    [],
    `unrecognized FTS5 shadow table(s): ${unknown.join(", ")}. Add the suffix to FTS5_SHADOW_SUFFIXES if SQLite ` +
      `really does create it, or investigate — an unexpected table sharing an FTS5 index's name prefix is not ` +
      `automatically benign.`
  );
});

test("the derived shape is non-trivial — a guard comparing two empty sets proves nothing", async () => {
  const declared = declaredShape();
  const { shape: migrated } = await migratedDatabase();
  assert.ok(declared.size > 50, `expected schema.sqlite.ts to declare dozens of tables, got ${declared.size}`);
  assert.ok(migrated.size > 50, `expected the migrations to create dozens of tables, got ${migrated.size}`);
  const postsColumns = migrated.get("posts");
  assert.ok(postsColumns && postsColumns.length > 5, `expected a migrated "posts" table with real columns, got ${String(postsColumns)}`);
});

// ---------------------------------------------------------------------------
// Seam proofs — `diffShapes` is exercised against synthetic shapes so both drift directions are
// proven to be DETECTED and to NAME THE COLUMN, without touching a migration file (regenerating one
// corrupts the hash chain; migrations auto-apply on every openContentDb, so writing one is not a
// reversible act in this repo).
// ---------------------------------------------------------------------------

test("seam: a column in schema.sqlite.ts with no migration is reported as missing, by name", () => {
  const declared = new Map([["posts", ["id", "slug", "member_access_json"]]]);
  const migrated = new Map([["posts", ["id", "slug"]]]);
  const report = diffShapes(declared, migrated);
  assert.deepEqual(report.missingColumns, ["posts.member_access_json"]);
  assert.deepEqual(report.extraColumns, []);
  assert.deepEqual(report.missingTables, []);
  assert.deepEqual(report.extraTables, []);
});

test("seam: a column the migrations create but schema.sqlite.ts dropped is reported as extra, by name", () => {
  const declared = new Map([["posts", ["id", "slug"]]]);
  const migrated = new Map([["posts", ["id", "slug", "legacy_body_html"]]]);
  const report = diffShapes(declared, migrated);
  assert.deepEqual(report.extraColumns, ["posts.legacy_body_html"]);
  assert.deepEqual(report.missingColumns, []);
});

test("seam: a table missing on either side is reported once, and not re-reported as N missing columns", () => {
  const declared = new Map([
    ["posts", ["id"]],
    ["members", ["id", "email"]],
  ]);
  const migrated = new Map([
    ["posts", ["id"]],
    ["orphaned_legacy_table", ["id"]],
  ]);
  const report = diffShapes(declared, migrated);
  assert.deepEqual(report.missingTables, ["members"]);
  assert.deepEqual(report.extraTables, ["orphaned_legacy_table"]);
  assert.deepEqual(report.missingColumns, [], "a missing table must not also emit one entry per column");
  assert.deepEqual(report.extraColumns, [], "an extra table must not also emit one entry per column");
});

test("seam: an in-agreement pair reports no drift at all", () => {
  const shape = new Map([
    ["posts", ["id", "slug"]],
    ["members", ["id", "email"]],
  ]);
  const report = diffShapes(shape, new Map(shape));
  assert.deepEqual(report, { missingTables: [], extraTables: [], missingColumns: [], extraColumns: [] });
});

test("0012 head declares the vault and MCP pointers, retires folded stores, and retains device attempts", async () => {
  const { shape } = await migratedDatabase();
  assert.ok(shape.has("secrets_vault"));
  assert.ok(shape.has("oauth_device_authorizations"));
  for (const retired of ["site_assistant_credentials", "admin_execution_credentials", "media_provider_credentials",
    "custom_credential_sets", "publish_content_peers", "database_transfer_destinations", "vendor_credential_sets",
    "source_control_credential_sets", "publish_credential_sets", "oauth_pending_authorizations"]) assert.equal(shape.has(retired), false, retired);
  const mcp = shape.get("external_mcp_servers")!;
  assert.ok(mcp.includes("env_secret_id"));
  assert.ok(mcp.includes("oauth_secret_id"));
  assert.equal(mcp.some(column => column.includes("sealed_") || column.includes("aad_version")), false);
});
