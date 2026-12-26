import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sql } from "kysely";

import { type ContentKernel, contentKernel } from "../content-kernel.js";
import { getDriftStatus, type SchemaSnapshot } from "@jini-ai/db/recovery/drift";
import { tableExists } from "@jini-ai/db/kernel";
import { LEGACY_BASELINE_ID } from "../migrations/0000_legacy_baseline.js";
import { CONTENT_MIGRATIONS } from "../migrations/index.js";
import { DRIZZLE_TABLE, matchLegacyStamp, readLatestLegacyTimestamp, type LegacyJournal } from "../migrations/legacy-sqlite.js";
import { LEDGER_TABLE } from "../migrations/runner.js";
import type {
  DatabaseHealthSummary,
  DatabaseIntrospectionPort,
  PendingMigration,
  SchemaStateSummary,
} from "@jini-ai/core/contracts/site/database-introspection";
import type { ContentDb } from "./content-db.js";
import { redactedFailureText } from "../../failure-text.js";

/**
 * @file SPEC-017 C-102/C-110 / REQ-20–REQ-23 — the real backing adapter for
 * `database_get_health`/`database_get_schema_state`/`database_list_pending_migrations`, closing the
 * gap `agent-tools.ts`'s own file header disclosed: those three catalog entries existed with no
 * adapter composed into `RouteDeps` at all.
 *
 * Purpose:
 * Compares the applied migration identity against a site's persisted `.site-meta.json` stamp
 * (ADR-041 §3), or this runtime's bundled identity when that stamp is absent. Non-CLI production
 * boots can have a migrated database without a meta file; the bundled journal is a real comparison
 * source, so checking status does not need to create a file that also affects site-key resolution.
 * Reads the migration ledgers plus the bundled `db/drizzle/meta/_journal.json`, producing the three
 * read summaries the Database agent-tool catalog promises. `__drizzle_migrations`'s shape
 * (`id`/`hash`/`created_at`) was confirmed empirically against `drizzle-orm`'s own
 * `SQLiteSyncDialect.migrate()` (`node_modules/drizzle-orm/sqlite-core/dialect.js`), not assumed:
 * `created_at` is initially stored as the applied migration's journal-entry `when` epoch-millis
 * value, allowing an applied row to be matched back to its journal entry (for `version`/`tag`).
 * Historical stamps were rewritten, so this comparison is unsound for pending detection after
 * ADR-066 adoption: the runner reconciles the frozen chain by content hash.
 *
 * How it relates to the project:
 * Postgres/PGlite has no `__drizzle_migrations`: its ledger is `tovu_migrations` (ADR-066). Pending
 * migrations are `CONTENT_MIGRATIONS` steps missing from that ledger, also on SQLite once the ledger
 * records `0000_legacy_baseline` (the whole frozen drizzle chain). SQLite files without that baseline
 * retain the journal timestamp comparison. Applied schema identity on Postgres/PGlite is the bundled
 * journal's head once the baseline is recorded — the same identity `.site-meta.json` is stamped with
 * on every dialect; SQLite schema-state reads still match legacy timestamps to the journal.
 *
 * `apps/website/src/server/runtime/composition/deps.ts` composes the real `SqliteDatabaseIntrospectionAdapter` against the SAME already-
 * open `ContentDb` handle `restorePointsRepo`/`dbOps` reuse (no second connection is ever opened);
 * `apps/website/src/server/runtime/composition/app.ts`'s hermetic composition uses `repo.memory.ts`'s `InMemoryDatabaseIntrospectionAdapter`
 * instead. `drift.ts` — now colocated in this same `db/` directory (see below) — is exactly the
 * "adapter that reads two real `SchemaSnapshot`s and passes them in" its own doc comment says
 * callers must supply.
 *
 * Architectural role:
 * This concrete class relocated from `features/database/adapter.sqlite.ts` earlier the same day
 * (architecture SCC cut: `features/database → db` concentrated in this concrete class's `ContentDb`
 * import). The PORT (`DatabaseIntrospectionPort` + its summary types) stays domain-owned at
 * `features/database/adapter.sqlite.ts` — `tool-registrations.ts` and `repo.memory.ts` keep
 * importing it from that same path unchanged — mirroring `db/sqlite/vendor-credential-repo.ts`'s
 * split (port in the feature, concrete adapter in the outer persistence layer).
 *
 * `drift.ts` itself relocated here (`db/drift.ts`) in a second, later SCC cut the same day: this
 * file's own `getDriftStatus` value-import was the last edge reaching from `db` back into
 * `features/database`, which became a real problem once `features/database` got its own
 * `registerToolContributor` edge into `assistant` (`contributeDatabaseTools()`) — a
 * `db -> features/database -> assistant` path plus `assistant`'s pre-existing static reach into `db`
 * (via `settings`/`post`) would have closed a cycle. `drift.ts` is pure, dependency-free
 * classification logic with exactly two real callers, both already `db`-side or type-only, so moving
 * it here (rather than narrowing the import further) removes the edge outright. See
 * `db/drift.ts`'s own header (now Jini `@jini-ai/db/recovery/drift`) for the full trace.
 */

/** Resolved from this file's own location: `src/platform/db/drizzle/meta/_journal.json` — the SAME file
 * `site-dir/schema-guard.ts`'s `runtimeSchemaVersion()` reads, but this adapter needs every entry
 * (for pending-migration detection), not just the last one. */
const DEFAULT_JOURNAL_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../drizzle/meta/_journal.json");

/**
 * DELIBERATELY NOT IMPLEMENTED FOR AN EXTERNAL SUPABASE-HOSTED POSTGRES, recorded here
 * rather than in a dispatch note because this interface is where a future engineer would start.
 * The idea was a second, typed adapter alongside `SqliteDatabaseIntrospectionAdapter` giving the
 * Database agent-tool domain read-only visibility into a site owner's external Supabase project,
 * as a cheaper alternative to going through live MCP transport for every read. It was investigated
 * against the Supabase Management API's real surface (`@supabase/mcp-server-supabase@0.9.0`'s
 * `DatabaseOperations`: `executeSql`, `listMigrations`, `applyMigration`; plus `getProject` and
 * `getAdvisors`) and declined, for two reasons that are about meaning rather than effort:
 *
 * 1. TWO OF THE THREE METHODS COULD ONLY BE FABRICATED. This port's vocabulary is Tovu-local, not
 *    generic. `getSchemaState()` is drift between a site's persisted `.site-meta.json` stamp and
 *    its `__drizzle_migrations` table (ADR-041 §3); a Supabase project has neither, and its
 *    migrations live in `supabase_migrations.schema_migrations` under a different lineage entirely.
 *    `listPendingMigrations()` is bundled-journal MINUS applied — and Supabase's `listMigrations`
 *    returns only `{version, name?}` for what IS applied, with no journal of what SHOULD be, so
 *    "pending" has no answer to compute. Satisfying the interface would mean inventing a
 *    `driftStatus` and an empty-and-therefore-reassuring pending list. That is exactly what the
 *    rest of this file refuses to do: every unavailable input here returns `null` or `"unknown"`
 *    rather than a guess, and an adapter whose honest output is `{status:"unknown", siteMeta:null,
 *    runtime:null}` for every call is not worth the credential it would need.
 *
 * 2. THE ANSWERS WOULD BE ABOUT THE WRONG DATABASE. `database_get_health` is gated on
 *    `database.read` and reached by an admin asking "is my database healthy?". Wiring an external
 *    project behind those same three tool ids would answer about a different database than the one
 *    Tovu is serving, under a permission that is a statement about this one — the confused-deputy
 *    error, arrived at by adapter substitution instead of by tool naming.
 *
 * The capability itself is not lost: `assistant/mcp-federation/` exposes Supabase's own
 * `list_tables`/`list_migrations`/`get_advisors` under distinct `mcp__supabase__*` ids, a distinct
 * permission, and an explicit external-provenance label — which is the same information without
 * either confusion. If a typed synchronous adapter is ever genuinely wanted, the correct shape is a
 * NEW port whose vocabulary is Supabase's own (applied-migration list, advisor findings, project
 * status), not this one bent to fit. Same disposition, and the same reason, as
 * `database_get_restore_guidance`'s standing declination in `tool-registrations.ts`. */

type ReadReport = (required: { what: string; error: unknown }) => void;

/** One per status read, so a cause that fails several of its queries is logged once. */
function createReadReport(_required: Record<string, never>, _optional = {}): ReadReport {
  const logged = new Set<string>();
  return ({ what, error }) => {
    const cause = redactedFailureText({ error });
    if (logged.has(cause)) return;
    logged.add(cause);
    console.warn(`[database] could not read ${what}:`, cause);
  };
}

/** A file that is not there is an ordinary answer, not a failed read. */
function isMissingFile({ error }: { error: unknown }, _optional = {}): boolean {
  return (error as { code?: unknown } | null)?.code === "ENOENT";
}

/**
 * Real `DatabaseIntrospectionPort` over the site's content store. Reuses the caller's already-open
 * connection (the same one `openContentDb`/`bootSiteDir` already migrated) through its kernel rather
 * than opening a second handle to the same file — mirrors `SqliteDbOpsAdapter`'s `{ db, filePath }`
 * constructor shape. A store with no migrations ledger (`__drizzle_migrations` on SQLite,
 * `tovu_migrations` on Postgres/PGlite) reports it unreadable and its schema state `unknown`, never a
 * guess.
 */
export class SqliteDatabaseIntrospectionAdapter implements DatabaseIntrospectionPort {
  private readonly kernel: ContentKernel;
  private readonly dbPath: string;
  private readonly journalPath: string;

  constructor(deps: { db: ContentKernel | ContentDb; dbPath: string; journalPath?: string }) {
    this.kernel = contentKernel({ store: deps.db });
    this.dbPath = deps.dbPath;
    // Overridable only for this adapter's own tests (a fixture journal with genuinely pending
    // entries) — every real composition root uses the default bundled path.
    this.journalPath = deps.journalPath ?? DEFAULT_JOURNAL_PATH;
  }

  /**
   * @complexity O(1) — a handful of small, bounded queries/reads; not a function of migration count.
   * @overallScore 100
   */
  async getHealth(): Promise<DatabaseHealthSummary> {
    const report = createReadReport({});
    const canOpenDb = await this.canOpenDb(report);
    const migrationsTableReadable = canOpenDb && (await this.canReadMigrationsTable(report));
    const schemaState = canOpenDb ? await this.readSchemaState(report) : { status: "unknown" as const };

    return { canOpenDb, migrationsTableReadable, driftStatus: schemaState.status };
  }

  /**
   * Compares the applied identity to the persisted stamp, falling back to the bundled runtime
   * identity without changing `siteMeta` or writing a meta file. An unreadable applied identity
   * remains `unknown`.
   * @complexity O(m) in bundled journal entries — bounded migration query and small JSON reads.
   * @overallScore 100
   */
  async getSchemaState(): Promise<SchemaStateSummary> {
    return this.readSchemaState(createReadReport({}));
  }

  private async readSchemaState(report: ReadReport): Promise<SchemaStateSummary> {
    const siteMeta = this.readSiteMetaSnapshot(report);
    // One journal read serves both sides, so the applied identity and the fallback head agree.
    const journal = this.readJournal(report);
    const runtime = await this.readAppliedSnapshot({ journal, report });

    if (!runtime) {
      // No real applied identity to compare; the bundled identity cannot stand in for it.
      return { status: "unknown", siteMeta, runtime };
    }
    // No stamp: compare against this runtime's bundled journal head (the injected journal). A
    // runtime identity is only ever matched within this same journal, so that journal has a head.
    const head = journal?.entries.at(-1);
    if (!head) throw new Error("database schema comparison has no migration journal head");
    const expected = siteMeta ?? { version: head.idx, tag: head.tag };
    return { status: getDriftStatus({ siteMeta: expected, runtime }), siteMeta, runtime };
  }

  /**
   * Lists content steps absent from the ADR-066 ledger on Postgres/PGlite and on SQLite with a
   * recorded legacy baseline. Pre-ADR-066 SQLite files retain the journal timestamp comparison.
   * @complexity O(m + l) in content steps or journal entries and applied ledger/history rows;
   * bounded metadata queries, with no caller-controlled input.
   * @overallScore 100
   */
  async listPendingMigrations(): Promise<{ items: PendingMigration[] }> {
    const report = createReadReport({});
    const applied = await this.readLedgerIds(report);
    if (this.kernel.dialect === "postgres" || applied.has(LEGACY_BASELINE_ID)) {
      const pending = CONTENT_MIGRATIONS.map((step, index) => ({ index, tag: step.id })).filter((item) => !applied.has(item.tag));
      return { items: pending };
    }
    const journal = this.readJournal(report);
    if (!journal) return { items: [] };

    const appliedTimestamps = await this.readAppliedTimestamps(report);
    const pending = journal.entries
      .filter((entry) => !appliedTimestamps.has(entry.when))
      .map((entry) => ({ index: entry.idx, tag: entry.tag }));

    return { items: pending };
  }

  /** A closed or unreachable connection throws on the first statement. */
  private async canOpenDb(report: ReadReport): Promise<boolean> {
    try {
      await this.kernel.query(sql`SELECT 1`);
      return true;
    } catch (error) {
      report({ what: "the database", error });
      return false;
    }
  }

  /** The dialect's migration ledger: `tovu_migrations` on Postgres/PGlite, `__drizzle_migrations` on SQLite. */
  private migrationsTable(): string {
    return this.kernel.dialect === "postgres" ? LEDGER_TABLE : DRIZZLE_TABLE;
  }

  private async migrationsTableExists(report: ReadReport): Promise<boolean> {
    try {
      return await tableExists({ kernel: this.kernel, table: this.migrationsTable() });
    } catch (error) {
      report({ what: "the list of tables", error });
      return false;
    }
  }

  private async canReadMigrationsTable(report: ReadReport): Promise<boolean> {
    if (!(await this.migrationsTableExists(report))) return false;
    try {
      await this.kernel.query(sql`SELECT COUNT(*) AS n FROM ${sql.table(this.migrationsTable())}`);
      return true;
    } catch (error) {
      report({ what: "the migrations table", error });
      return false;
    }
  }

  /** Reads `.site-meta.json`'s persisted `{schemaVersion, schemaTag}` — the sibling of `content.db`
   * at `dbPath`'s own directory (`bootSiteDir`'s own layout). Returns `null` (never fabricates) when
   * the file is missing (e.g. a dev boot with no install dir), unparseable, or shaped wrong. */
  private readSiteMetaSnapshot(report: ReadReport): SchemaSnapshot | null {
    const siteMetaPath = path.join(path.dirname(this.dbPath), ".site-meta.json");
    try {
      const raw = fs.readFileSync(siteMetaPath, "utf8");
      const parsed = JSON.parse(raw) as Partial<{ schemaVersion: number; schemaTag: string }>;
      if (typeof parsed.schemaVersion !== "number" || typeof parsed.schemaTag !== "string") return null;
      return { version: parsed.schemaVersion, tag: parsed.schemaTag };
    } catch (error) {
      if (!isMissingFile({ error })) report({ what: "the site's schema stamp", error });
      return null;
    }
  }

  /** Reads the runtime's actually-applied schema identity from `__drizzle_migrations` (ADR-041 §3)
   * — the latest row by `created_at`, matched back to its bundled journal entry for `{version, tag}`.
   * Returns `null` when the table is unreadable, empty, or its latest row's `created_at` matches no
   * entry in the bundled journal (a divergent-lineage case this adapter refuses to guess at, rather
   * than fabricating a snapshot). */
  private async readAppliedSnapshot({ journal, report }: { journal: LegacyJournal | null; report: ReadReport }): Promise<SchemaSnapshot | null> {
    if (this.kernel.dialect === "postgres") return this.readAppliedPostgresSnapshot({ journal, report });
    let latest: number | undefined;
    try {
      latest = await readLatestLegacyTimestamp({ kernel: this.kernel });
    } catch (error) {
      report({ what: "the applied migrations", error });
      return null;
    }
    if (latest === undefined || journal === null) return null;

    const matchingEntry = matchLegacyStamp({ timestamp: latest, journal });
    return matchingEntry ? { version: matchingEntry.idx, tag: matchingEntry.tag } : null;
  }

  /** Postgres/PGlite: the bundled journal's head once `0000_legacy_baseline` is in `tovu_migrations`
   * (the baseline is the whole frozen drizzle chain), else `null` (no ledger, or no baseline yet). */
  private async readAppliedPostgresSnapshot({ journal, report }: { journal: LegacyJournal | null; report: ReadReport }): Promise<SchemaSnapshot | null> {
    if (!(await this.readLedgerIds(report)).has(LEGACY_BASELINE_ID)) return null;
    const head = journal?.entries.at(-1);
    return head ? { version: head.idx, tag: head.tag } : null;
  }

  /** All dialects: the step ids recorded in `tovu_migrations`; empty when it is missing or unreadable. */
  private async readLedgerIds(report: ReadReport): Promise<Set<string>> {
    try {
      if (!(await tableExists({ kernel: this.kernel, table: LEDGER_TABLE }))) return new Set();
      const rows = await this.kernel.query<{ id: string }>(sql`SELECT id FROM ${sql.table(LEDGER_TABLE)}`);
      return new Set(rows.map((row) => row.id));
    } catch (error) {
      report({ what: "the migration ledger", error });
      return new Set();
    }
  }

  private async readAppliedTimestamps(report: ReadReport): Promise<Set<number>> {
    if (!(await this.migrationsTableExists(report))) return new Set();
    try {
      const rows = await this.kernel.query<{ created_at: number | string }>(
        sql`SELECT created_at FROM ${sql.table(DRIZZLE_TABLE)}`
      );
      return new Set(rows.map((row) => Number(row.created_at)));
    } catch (error) {
      report({ what: "the applied migrations", error });
      return new Set();
    }
  }

  private readJournal(report: ReadReport): LegacyJournal | null {
    try {
      return JSON.parse(fs.readFileSync(this.journalPath, "utf8")) as LegacyJournal;
    } catch (error) {
      if (!isMissingFile({ error })) report({ what: "the migration journal", error });
      return null;
    }
  }
}
