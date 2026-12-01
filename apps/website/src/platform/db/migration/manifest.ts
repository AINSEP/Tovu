/**
 * @file The executable semantic SQLite→Postgres migration manifest.
 *
 * Why this exists: `generate-postgres-schema.ts` proves the two dialects' DDL agree structurally
 * (same tables, same constraints, same indexes). That is necessary but not sufficient — a schema
 * can compile on both dialects and still be wrong in ways structure alone cannot see: an
 * autoincrement column that silently rejects row 2,147,483,648 once real traffic accumulates, a
 * timestamp column that is byte-identical on both sides but ambiguous the moment anyone reads it,
 * an identity sequence left at 1 after a bulk copy that preserved the original row ids, a JSON
 * payload that survives as bytes but not as JSON. Those are semantic facts about specific columns
 * that Drizzle's type system does not encode and the structural generator/parity tests cannot see
 * (see `schema-postgres-parity.test.ts`'s own doc for why "does it look the same" and "does it mean
 * the same thing" are different questions — this file answers the second one).
 *
 * Why "manifest", and why executable rather than a document: per the 2026-08-12 postgres-foundation
 * handoff, this is meant to be the single thing both schema generation and migration verification
 * consume, so the two can never independently drift out of agreement the way two hand-written docs
 * would. A markdown table recording "these columns need bigint" would need someone to remember to
 * update it every time a table is added; this file's structural facts (table/column list, SQLite
 * column kind, primary-key/autoincrement-ness) are instead DERIVED from `schema.sqlite.ts` via the exact
 * same `drizzle-orm/sqlite-core` `getTableConfig()` introspection `generate-postgres-schema.ts`
 * already uses — so those facts cannot drift from the source schema either. Manual review only
 * happens where structure genuinely cannot answer the question (Drizzle has no concept of "this
 * integer column is an unbounded append-only log" — that is a fact about how the product uses the
 * table, not about its declared type), and every such manual judgment lives in one reviewed
 * registry below with its rationale attached, not scattered as tribal knowledge.
 *
 * Scope this round (per the dispatch brief): build the manifest and its migration-verification
 * consumer (`./verify.ts`, deleted 2026-10-03 with no production caller; see development/DELETED-CODE.md),
 * proven against a real local Postgres fixture (`__tests__/migration-manifest-postgres.test.ts`).
 * Plugin transfers read actual snapshot declarations through Jini's transfer catalogue.
 *
 * IMPORTANT — a decision landed underneath this manifest while it was being built, and this doc is
 * being honest about it rather than pretending the two still agree: `REVIEWED_INTEGER_ID_COLUMNS`
 * below was designed as the input `generate-postgres-schema.ts`'s `columnBuilder()` should consume
 * for its `bigint` vs `integer` choice — a narrower allowlist scoped to the handoff's named risk
 * categories (append-only logs + the watermark). Commit `b393752` (concurrent with this task, same
 * session) instead shipped a BROADER, already-merged policy: every one of the schema's 65
 * `SQLiteInteger` columns is `bigint(..., {mode:"number"})` now, not a hand-picked subset — reasoned
 * explicitly against a narrower allowlist like this registry, on two grounds: (1) this generator's
 * own design already commits to kind-based mapping plus exhaustive structural gates specifically so
 * a manually-maintained allowlist can never be the failure mode, and an allowlist is exactly what
 * this registry is; (2) all 11 autoincrement PKs get protected, not only the ones an audit judged
 * "obviously" high-volume — a narrower allowlist would leave e.g. `entry_refs.id`/`entry_terms.id`
 * on `int4`. That reasoning is sound and already live — `REVIEWED_INTEGER_ID_COLUMNS` is NOT
 * something the generator still needs to consume; the schema-generation question it was meant to
 * answer is already settled, more conservatively than this registry alone would have required.
 * The registry is kept, with its role changed and its vocabulary corrected to match: it is no longer
 * framed as a bigint-vs-int4 CLASSIFICATION (misleading now — nothing in the generated schema is
 * `int4`), it is a GROWTH-CLASS annotation (`IdGrowthClass`: `"unbounded"` | `"bounded"`) — which
 * columns are genuinely expected to approach large values and need range-aware copy handling and
 * reseed prioritisation vs. which are bounded by content/reference volume, for monitoring and
 * prioritisation purposes. `collectIdentityColumns` below (identity-reseed reasoning) is structural
 * and draws on neither this registry nor the shipped bigint policy — every autoincrement PK needs
 * reseeding regardless of growth class or column width.
 *
 * What this manifest deliberately does NOT do:
 * - It is not a migration completeness signal: the opt-in write watermark does not stop ordinary
 *   repository writes. A safe cutover requires write quiescence, not an unchanged watermark.
 * - It does not change the timestamp representation. Timestamps stay `text` ISO-8601 this round —
 *   see the timestamp representation note for why that is reversible only until a deadline, not indefinitely.
 * - It does not touch FTS5/search. See `DERIVED_OBJECTS` — search is rebuilt, never copied.
 */
import { getTableConfig, type SQLiteColumn } from "drizzle-orm/sqlite-core";

import { topologicalTableCopyOrder, type TableCopyDependency } from "@jini-ai/db/transfer";
import * as schema from "../schema.sqlite.js";

const DRIZZLE_IS_TABLE = Symbol.for("drizzle:IsDrizzleTable");

// ---------------------------------------------------------------------------
// Structural derivation — same technique generate-postgres-schema.ts uses, deliberately
// reimplemented rather than imported: that file is a `development/scripts/` dev-time tool, and this
// manifest is product code the migration-verification path may run against a live database. Product
// code depending on a dev script would be a layering violation in the wrong direction, and the two
// tools are meant to stay decoupled until the explicit integration step named above.
// ---------------------------------------------------------------------------

/**
 * `table` is typed `never`, matching `generate-postgres-schema.ts`'s own `collectTables()` — each
 * `SQLiteTable`'s generic type parameter is unique per table (its own column shape), so no common
 * non-`never` type could describe "any one of schema.sqlite.ts's 63 tables" without erasing exactly the
 * column-shape information `getTableConfig()` needs back out. `never` is assignable to every
 * `getTableConfig()` call site below without an unsafe cast at each use.
 */
export interface SourceTable {
  readonly exportName: string;
  readonly table: never;
}

/** Every exported Drizzle table in `schema.sqlite.ts`. */
export function collectCoreTables(): SourceTable[] {
  return Object.entries(schema)
    .filter(([, v]) => Boolean(v && typeof v === "object" && (v as unknown as Record<symbol, unknown>)[DRIZZLE_IS_TABLE]))
    .map(([exportName, table]) => ({ exportName, table: table as never }));
}

/** Maps each column to its TypeScript property name (`bodyJson`, not `body_json`) by identity, the
 * same recovery technique `generate-postgres-schema.ts`'s `tsPropertyNames` uses — see that file's
 * own doc for why identity lookup rather than a naming-convention guess is required. */
function tsPropertyNames(table: object, columns: readonly SQLiteColumn[]): Map<SQLiteColumn, string> {
  const byColumn = new Map<SQLiteColumn, string>();
  for (const [key, value] of Object.entries(table)) {
    const match = columns.find((c) => c === value);
    if (match) byColumn.set(match, key);
  }
  return byColumn;
}

/**
 * `getTableConfig(table)` on a `SourceTable`'s `never`-typed `table` (see that interface's doc)
 * returns `.columns` typed as a differently-parameterized `SQLiteColumn` instantiation than this
 * file's own bare `SQLiteColumn` import — structurally identical at runtime (the same drizzle-orm
 * class), incompatible only because `Column`'s `config` member is `protected`, which makes
 * TypeScript require nominal rather than structural agreement between two instantiations. `unknown`
 * first is this codebase's established escape hatch for exactly this class of Drizzle-generic
 * friction (see e.g. `data-module.ts`'s `col as unknown as {autoIncrement?: boolean}`). Centralised
 * here so every call site downstream sees one ordinary `SQLiteColumn[]`, not a repeated cast.
 */
function coreColumnsOf(cfg: ReturnType<typeof getTableConfig>): readonly SQLiteColumn[] {
  return cfg.columns as unknown as readonly SQLiteColumn[];
}

// ---------------------------------------------------------------------------
// 1. 64-bit IDs
//
// NOTE ON THIS SECTION'S ROLE (see this file's own module doc for the full account): this registry
// was designed as the input generate-postgres-schema.ts's columnBuilder() should consume for its
// bigint-vs-integer choice. Commit b393752 shipped a broader, already-merged policy instead — EVERY
// SQLiteInteger column is bigint(..., {mode:"number"}) now, deliberately not a hand-picked subset.
// That decision is sound and live and is asserted directly against the generated schema by the "GATE
// A" test in migration-manifest.test.ts, not re-derived here. This registry is no longer something
// schema generation needs; it is kept as a GROWTH-CLASS annotation (which columns are genuinely
// expected to approach large values, and why) for monitoring/prioritisation and as the source
// `collectIdentityColumns` below draws reseed reasoning from — that reasoning is structural and
// applies to every autoincrement PK regardless of growth class or generated column width.
// ---------------------------------------------------------------------------

/**
 * `"unbounded"`: reviewed and expected to genuinely grow without a natural ceiling tied to authored
 * content (event/attempt/revision logs, or a counter incremented on every gated write).
 * `"bounded"`: reviewed and judged bounded by content/reference volume rather than by traffic or
 * time. NOT a claim about the column's actual generated Postgres type — every SQLiteInteger column,
 * `"bounded"` or not, is `bigint` in the generated schema today (see the section note above and
 * "GATE A" in migration-manifest.test.ts). This is a risk/monitoring label, not a DDL decision.
 */
export type IdGrowthClass = "unbounded" | "bounded";

/**
 * The safe-integer ceiling `PgBigInt53` columns are actually subject to, documented for the same
 * reason the timestamp representation note below is: a fact someone must not have to remember from a handoff
 * document alone. The ceiling is Number.MAX_SAFE_INTEGER (2^53 - 1 = 9_007_199_254_740_991).
 *
 * `bigint(..., { mode: "number" })` (what every `SQLiteInteger` column generates as — see this
 * section's own note above and "GATE A" in migration-manifest.test.ts) routes every value through
 * `Number(value)`. Postgres's `int8` itself can hold up to ~9.2×10^18, but the JS `number` this
 * manifest's own generated schema chose to read it back as cannot represent every int8 value exactly
 * past 2^53 — `9007199254740993` round-trips as `...992`.
 *
 * The fix is NOT `mode: "bigint"`. Two independent auditors flagged that switching modes would make
 * Drizzle return a native JS `BigInt` for these columns instead of `number`, which breaks two things
 * across the API layer, not just here: `JSON.stringify` throws on a `BigInt` with no replacer (every
 * response serializing one of these ids breaks), and JS refuses mixed `Number`/`BigInt` arithmetic
 * (`1n + 1` throws `TypeError`) — every existing call site doing arithmetic on one of these ids would
 * need an audited rewrite. Not attempted this round; `mode: "number"` stays.
 *
 * Instead: document the ceiling as an explicit, monitorable invariant. At 1,000,000 ids/sec sustained
 * — a rate this schema's actual write paths (gated mutations, one row per HTTP-triggered save) are
 * nowhere near — `2^53 / (1_000_000 * 86_400 * 365)` ≈ 285.6 years. That is not a proof the ceiling can
 * never matter; a future append-only table fed by a genuinely different growth mechanism (e.g. an
 * import job replaying an external system's own id space) must be re-evaluated against this ceiling
 * explicitly, not assumed safe by association with the tables reviewed here.
 */

export interface AutoIncrementReview {
  readonly growthClass: IdGrowthClass;
  readonly rationale: string;
}

/**
 * Every autoincrement-identity integer column, PLUS the write watermark (a monotonically
 * incrementing counter, not a row id, but the identical overflow shape) — reviewed by hand against
 * `schema.sqlite.ts` and the 2026-08-12 handoff's named risk categories: append-only revision/event/attempt
 * logs, and the watermark. Keyed by `"{sql_table_name}.{sql_column_name}"`.
 *
 * This map IS the review, not a cache of one performed elsewhere. `classifyCoreColumn`'s
 * completeness gate below throws for any autoincrement PK not present here — a newly added
 * autoincrement table can never silently fall through into "must be fine, nobody said otherwise."
 * `migration-manifest.test.ts` separately asserts every key here still names a real column ("GATE
 * B"), so a renamed or removed column cannot leave a stale, misleading entry behind either.
 */
export const REVIEWED_INTEGER_ID_COLUMNS: Readonly<Record<string, AutoIncrementReview>> = {
  "setting_revisions.seq": {
    growthClass: "unbounded",
    rationale: "append-only settings-revision log — one row per gated setting write, unbounded over an install's life",
  },
  "redirect_revisions.id": {
    growthClass: "unbounded",
    rationale: "append-only redirect-revision log",
  },
  "member_revisions.seq": {
    growthClass: "unbounded",
    rationale: "append-only member-revision log",
  },
  "newsletter_campaign_revisions.seq": {
    growthClass: "unbounded",
    rationale: "append-only newsletter-campaign-revision log",
  },
  "content_type_revisions.seq": {
    growthClass: "unbounded",
    rationale: "append-only content-type-revision log",
  },
  "entry_revisions.seq": {
    growthClass: "unbounded",
    rationale:
      "append-only entry-revision log — one row per gated entry save, written exclusively by " +
      "@jini-ai/cms/entries/sql. Posts are a structurally distinct repo (features/post/repo.sqlite.ts) " +
      "and never write here — corrected 2026-08-12 (audit LOW #12) after a prior version of this rationale " +
      "claimed posts wrote here too.",
  },
  "taxonomy_revisions.seq": {
    growthClass: "unbounded",
    rationale: "append-only taxonomy-revision log",
  },
  "agent_tool_attempts.id": {
    growthClass: "unbounded",
    rationale: "append-only agent tool-call attempt log — one row per tool invocation, unbounded by design",
  },
  "analytics_events.id": {
    growthClass: "unbounded",
    rationale: "append-only analytics-event log — the single highest-volume table in this schema by construction",
  },
  "publish_history.id": {
    growthClass: "unbounded",
    rationale: "append-only publish-history log — one row per successful/partial static publish, unbounded over an install's life (2026-08-16 rework of the original single-row-per-target file store)",
  },
  "database_write_watermark.value": {
    growthClass: "unbounded",
    rationale:
      "monotonically incremented by exactly 1 inside every gated mutation for the life of the install — not a row " +
      "id, but the identical overflow shape, and named explicitly in the 2026-08-12 handoff's 'cheap now, expensive " +
      "later' list",
  },
  "entry_refs.id": {
    growthClass: "bounded",
    rationale:
      "bounded by (entries × outbound references per entry) — grows with authored content volume, not with " +
      "traffic or time, unlike the append-only logs above",
  },
  "entry_terms.id": {
    growthClass: "bounded",
    rationale:
      "bounded by (entries × terms assigned), deduplicated by entry_terms_unique — grows with authored content " +
      "volume, not with traffic or time",
  },
};

// ---------------------------------------------------------------------------
// 2. UTC timestamps
// ---------------------------------------------------------------------------

/**
 * The timestamp representation decision and its reversibility deadline, kept as documentation so it is
 * not only tribal knowledge in a handoff document. Timestamps stay `text` ISO-8601 this round —
 * this note records the ONE condition that revisits that decision, so it is not forgotten by
 * the time it matters.
 *
 * Proven live in `migration-manifest-postgres.test.ts`: the identical naive-local string casts to a
 * DIFFERENT instant depending on the Postgres session's timezone, while a UTC-offset string does
 * not — the concrete mechanism behind "reversible only until noncanonical data accumulates."
 *
 * Representation: text (ISO-8601, UTC)
 * unchanged this round
 * reversible to timestamptz ONLY until noncanonical (non-UTC / naive-local) data lands in a column this
 * manifest classifies utc-timestamp-text. A WordPress import introduces naive local timestamps immediately
 * (WordPress stores post dates in the site's configured local time, not UTC) — this is not a distant
 * deadline.
 * Postgres has no way to distinguish a naive-local timestamp string from a UTC one once it is sitting in a
 * text column. The ambiguity is invisible until the column is cast to timestamptz, at which point Postgres
 * applies the CURRENT SESSION's timezone to any string with no explicit offset — silently reinterpreting
 * the identical stored string differently depending on who runs the cast and when.
 */
// TIMESTAMP_REPRESENTATION (apps/website/src/platform/db/migration/manifest.ts) was deleted 2026-10-03: unused; see development/DELETED-CODE.md.

/**
 * A SEPARATE hazard from the timestamp representation decision above, carried as its own invariant because the
 * two have different triggers and different fixes: that decision is about a naive-local string being
 * ambiguous once cast to `timestamptz`; this one is about two forms that are BOTH
 * fully valid — a trailing `Z` and an explicit `+HH:MM`/`-HH:MM` offset — sorting WRONG
 * against each other under plain string collation, even though neither is ambiguous on its own.
 *
 * `"...T10:00:00-05:00"` (15:00 UTC) sorts BEFORE `"...T12:00:00Z"` (12:00 UTC) under byte/string
 * comparison, because collation compares characters left-to-right with no awareness that `-05:00`
 * shifts the instant later — it only sees the digit `1` at the hour position of one string beating the
 * digit `1`...`2` at the same position of the other. Confirmed live in
 * migration-manifest-postgres.test.ts: a real `ORDER BY` on a Postgres `text` column disagrees with
 * `ORDER BY ...::timestamptz` on the identical two rows.
 *
 * This app sorts these columns by plain string collation at multiple call sites — confirmed at
 * `@jini-ai/cms/entries/sql`'s `.orderBy(... entries.updatedAt)` or `desc(entries.updatedAt)`,
 * and other `.orderBy()`/raw `ORDER BY` calls over `*_at` text columns follow the same pattern — none
 * of which cast to `timestamptz` first.
 *
 * NOT broken today: the app writes only `toISOString()` (always `Z`), and a live scan of
 * `infra/content.db` found zero non-`Z` text timestamps in any `schema.sqlite.ts`-declared table — see this
 * manifest's own 2026-08-12 audit. A validity check must keep accepting BOTH forms
 * (both are valid UTC-designated instants; rejecting the offset form would be a false rejection, not a
 * fix for this). The obligation this invariant records is forward-looking: any importer capable of
 * introducing the offset form — a WordPress import is exactly such a path — MUST normalize to
 * canonical `Z` before insert, because passing a validity check proves the value is a valid
 * instant, not that it will sort correctly next to the `Z`-form values already present.
 */

/** Matches this schema's timestamp naming convention: `*_at`, or the bare column literally named
 * `at` (`agent_tool_attempts.at`) — deliberately NOT `/_at$/` alone, which would miss the bare case,
 * and deliberately NOT a substring match, which would wrongly catch `from_path_at_capture` /
 * `to_path_at_capture` (point-in-time path snapshots, not timestamps of the row itself). */
export function isTimestampColumnName({ sqlColumnName }: { sqlColumnName: string }, _optional: Record<string, never> = {}): boolean {
  return sqlColumnName === "at" || sqlColumnName.endsWith("_at");
}

// ---------------------------------------------------------------------------
// 3. JSON vs text
// ---------------------------------------------------------------------------

/** Historical migration rationale (the unused runtime declaration below was removed):
 * SQLite stores JSON documents as TEXT; the generated Postgres schema stores every json-text column as
 * native jsonb, still typed string (generate-postgres-schema.ts's
 * JSON_TEXT_DECLARATION). SQLite does not enforce JSON validity, so a corrupted payload that SQLite kept is
 * REJECTED by the jsonb insert — the copy fails loudly instead of carrying it across. jsonb also normalises
 * the document (key order, whitespace, duplicate keys), so a row-copy check must compare JSON
 * values, not bytes (the deleted verify.ts's verifyJsonDocumentCopy did).
 */
// JSON_TEXT_NOTE (apps/website/src/platform/db/migration/manifest.ts) was deleted 2026-10-03: unused; see development/DELETED-CODE.md.

/** Matches this schema's JSON-payload naming convention: SQL name ends `_json`. */
export function isJsonColumnName({ sqlColumnName }: { sqlColumnName: string }, _optional: Record<string, never> = {}): boolean {
  return sqlColumnName.endsWith("_json");
}

/**
 * Columns that ARE genuinely JSON but whose SQL/TS names do not follow this schema's `_json`/`Json`
 * naming convention (`isJsonColumnName`) — so the convention-based check in `classifyCoreColumn` below
 * cannot see them at all, on its own. Keyed by `"{sql_table_name}.{sql_column_name}"`, the same idiom
 * as `REVIEWED_INTEGER_ID_COLUMNS` above: this map IS the review, not a cache of one performed
 * elsewhere, so each entry carries its own rationale rather than being a bare name list.
 *
 * Found by the 2026-08-12 round-3 audit: `composio_config.auth_config_ids` (a table since dropped by
 * migration 0075) was a JSON object per its own doc comment, but neither its SQL name
 * (`auth_config_ids` — no `_json` suffix) nor its TS name (`authConfigIds` — ends `Ids`, not `Json`)
 * matched the convention, so it silently classified `plain-text` and `verifyJsonText`
 * never ran on it (see `classifyCoreColumn`'s `SQLiteText` case). Both of this schema's `_json`-scan
 * regression tests in `migration-manifest.test.ts` stayed green right alongside the gap, because both
 * read one of the two naming conventions this column fails on both sides of — see that file's own
 * LEDGER #14 comment for exactly what those tests do and do not prove. A follow-up scan of every
 * `text()` column in `schema.sqlite.ts` whose doc comment mentions "JSON" (or defaults to the JSON literal
 * `"{}"`/`"[]"`) found four more instances of the identical gap — five total, none renamed here (a
 * rename touches every reader/writer of the column and is a separate change with its own blast
 * radius).
 *
 * Deliberately an ALLOWLIST, not a broader heuristic (e.g. "any text column whose doc comment mentions
 * JSON") — a hand-reviewed, hand-maintained list is exactly the failure mode
 * `REVIEWED_INTEGER_ID_COLUMNS`'s own doc rejected for the bigint policy, so this one is paired with
 * the same kind of gate that registry has: `migration-manifest.test.ts`'s own staleness test asserts
 * every key here still names a real column in `schema.sqlite.ts` today, and a separate test asserts no entry
 * here is redundant with `isJsonColumnName` (which would mean the allowlist grew a stale duplicate
 * instead of staying exactly the columns the naming convention cannot see).
 */
export const REVIEWED_JSON_COLUMNS: Readonly<Record<string, { readonly rationale: string }>> = {
  "secrets_vault.meta": {
    rationale: "a JSON object of safe per-kind metadata and migration provenance; credential payloads stay sealed",
  },
  "posts.ext": {
    rationale:
      'the plugin extension-field bag, `{ [pluginId]: { ...fields } }` per schema.sqlite.ts\'s own doc comment on this ' +
      'column; defaults to the literal JSON object \'{}\', not an empty string',
  },
  "external_mcp_servers.args": {
    rationale: "a JSON array of argv strings for the federated MCP server's launch command, per schema.sqlite.ts's own doc comment",
  },
  "external_mcp_servers.allowed_tool_names": {
    rationale:
      "a JSON array of admissible remote tool names — a SECURITY column per schema.sqlite.ts's own doc comment " +
      "(default-deny federation: an empty array correctly yields zero tools), not merely a convenience field",
  },
  "external_mcp_servers.env_names": {
    rationale: "a JSON array of environment-variable NAMES (plaintext; the values themselves are sealed separately), per schema.sqlite.ts's own doc comment",
  },
  "external_mcp_servers.write_allowed_tool_names": {
    rationale:
      "a JSON array of remote tool names separately authorized to write — trust.ts R3's override, a SECOND " +
      "security column with the identical never-backfilled-from-the-server status as allowed_tool_names, per " +
      "schema.sqlite.ts's own doc comment",
  },
};

// ---------------------------------------------------------------------------
// 5. Copy transforms — boolean is the one real case in the core schema today
// ---------------------------------------------------------------------------

/** Historical migration rationale (the unused runtime declaration below was removed):
 * 0 | 1 (SQLite has no native boolean type)
 * native boolean
 * sqlite 1 -> postgres true; sqlite 0 -> postgres false; any other stored value is a data-integrity bug
 * This applies ONLY to columns Drizzle declares SQLiteBoolean (integer(..., {mode:"boolean"})) — today
 * posts.overrides_theme_page, plugin_activations.enabled, external_mcp_servers.enabled,
 * secrets_vault.is_default, publish_history.reachable. Several other integer columns are
 * conceptually 0/1 flags too (tombstoned, hierarchical, is_builtin, is_frozen, visible_in_portal) but are
 * declared plain `integer`, not `{mode:"boolean"}` — those get NO transform (correct passthrough as a
 * numeric 0/1 on both dialects, whatever integer width each side uses) precisely because schema.sqlite.ts
 * itself did not choose the boolean representation for them. This manifest follows the schema's own type
 * choice; it does not redesign it.
 */
// BOOLEAN_COPY_TRANSFORM (apps/website/src/platform/db/migration/manifest.ts) was deleted 2026-10-03: unused; see development/DELETED-CODE.md.

// ---------------------------------------------------------------------------
// Core-schema column classification
// ---------------------------------------------------------------------------

export type SemanticColumnClass =
  | { readonly kind: "reviewed-id"; readonly growthClass: IdGrowthClass; readonly rationale: string }
  | { readonly kind: "plain-integer" }
  | { readonly kind: "boolean-flag" }
  | { readonly kind: "json-text" }
  | { readonly kind: "utc-timestamp-text" }
  | { readonly kind: "plain-text" };

/**
 * The `SQLiteInteger` half of `classifyCoreColumn` — extracted so the top-level switch stays a flat
 * dispatch and this case's own two-step review-then-autoincrement logic reads (and is measured) on
 * its own. Throws if an autoincrement primary key has no entry in `REVIEWED_INTEGER_ID_COLUMNS` — see
 * that registry's own doc for why that is a feature, not a bug: a schema change this manifest has not
 * been updated for must fail loudly here, not silently classify as "must be fine."
 */
function classifyCoreIntegerColumn({ key, col }: { key: string; col: SQLiteColumn }, _optional: Record<string, never> = {}): SemanticColumnClass {
  const review = REVIEWED_INTEGER_ID_COLUMNS[key];
  if (review) return { kind: "reviewed-id", growthClass: review.growthClass, rationale: review.rationale };
  const isAutoIncrementPk = Boolean(col.primary) && Boolean((col as unknown as { autoIncrement?: boolean }).autoIncrement);
  if (isAutoIncrementPk) {
    throw new Error(
      `autoincrement primary key "${key}" has no entry in REVIEWED_INTEGER_ID_COLUMNS. A new autoincrement ` +
        `column must be explicitly reviewed and assigned a growth class ("unbounded" or "bounded") before this ` +
        `manifest can vouch for it — see that registry's doc for why this fails closed instead of guessing.`
    );
  }
  return { kind: "plain-integer" };
}

/**
 * The `SQLiteText` half of `classifyCoreColumn` — extracted for the same reason as
 * `classifyCoreIntegerColumn` above.
 *
 * `REVIEWED_JSON_COLUMNS` checked ALONGSIDE the naming convention, not only as a fallback after it —
 * a column can be genuinely JSON while matching neither `isJsonColumnName` nor `isTimestampColumnName`,
 * which is exactly the round-3-audit gap that registry closes (see its own doc). Order between the two
 * checks does not matter (either can be genuinely JSON on its own), but JSON is checked before the
 * timestamp convention so a hypothetical future registry entry could never be shadowed by a column
 * also matching `_at`/`at` — not possible for any column in `schema.sqlite.ts` today (no name both ends
 * `_json`-or-registry AND `_at`), but the ordering documents the intended precedence regardless.
 */
function classifyCoreTextColumn({ key, col }: { key: string; col: SQLiteColumn }, _optional: Record<string, never> = {}): SemanticColumnClass {
  if (isJsonColumnName({ sqlColumnName: col.name }) || REVIEWED_JSON_COLUMNS[key]) return { kind: "json-text" };
  if (isTimestampColumnName({ sqlColumnName: col.name })) return { kind: "utc-timestamp-text" };
  return { kind: "plain-text" };
}

/**
 * Classifies one column of one CORE (schema.sqlite.ts) table. See `classifyCoreIntegerColumn` and
 * `classifyCoreTextColumn` above for the `SQLiteInteger`/`SQLiteText` cases' own logic and rationale.
 */
export function classifyCoreColumn({ sqlTableName, col }: { sqlTableName: string; col: SQLiteColumn }, _optional: Record<string, never> = {}): SemanticColumnClass {
  const key = `${sqlTableName}.${col.name}`;
  switch (col.columnType) {
    case "SQLiteBoolean":
      return { kind: "boolean-flag" };
    case "SQLiteInteger":
      return classifyCoreIntegerColumn({ key, col });
    case "SQLiteText":
      return classifyCoreTextColumn({ key, col });
    default:
      throw new Error(
        `unmapped column kind "${col.columnType}" on "${key}". This manifest was written against the same ` +
          `measured surface generate-postgres-schema.ts was (SQLiteText/SQLiteInteger/SQLiteBoolean only) — a new ` +
          `kind needs this classifier taught about it before the manifest can vouch for it.`
      );
  }
}

export interface ClassifiedColumn {
  readonly exportName: string;
  readonly tsName: string;
  readonly sqlTableName: string;
  readonly sqlColumnName: string;
  readonly columnClass: SemanticColumnClass;
}

/** Classifies every column of every core table. Throwing anywhere here means the schema has grown a
 * case this manifest has not been reviewed against yet — see `classifyCoreColumn`'s doc. */
export function classifyAllCoreColumns(): ClassifiedColumn[] {
  const out: ClassifiedColumn[] = [];
  for (const { exportName, table } of collectCoreTables()) {
    const cfg = getTableConfig(table);
    const columns = coreColumnsOf(cfg);
    const tsNames = tsPropertyNames(table, columns);
    for (const col of columns) {
      out.push({
        exportName,
        tsName: tsNames.get(col) ?? col.name,
        sqlTableName: cfg.name,
        sqlColumnName: col.name,
        columnClass: classifyCoreColumn({ sqlTableName: cfg.name, col }),
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 4. Identity/sequence reseeding
// ---------------------------------------------------------------------------

export interface IdentityColumn {
  readonly exportName: string;
  readonly sqlTableName: string;
  readonly sqlColumnName: string;
}

/** Every autoincrement primary key in the core schema — purely structural, derived from `schema.sqlite.ts`
 * (no manual review needed: EVERY autoincrement PK needs reseeding after a bulk copy that preserves
 * original row ids, regardless of its growth-class annotation above or its generated column width). */
export function collectIdentityColumns(): IdentityColumn[] {
  const out: IdentityColumn[] = [];
  for (const { exportName, table } of collectCoreTables()) {
    const cfg = getTableConfig(table);
    for (const col of coreColumnsOf(cfg)) {
      const isAutoIncrementPk = Boolean(col.primary) && Boolean((col as unknown as { autoIncrement?: boolean }).autoIncrement);
      if (isAutoIncrementPk) out.push({ exportName, sqlTableName: cfg.name, sqlColumnName: col.name });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 4b. Copy ordering — a topological order derived from the FK graph, so a copier does not have to
// invent one
// ---------------------------------------------------------------------------

/** A core-schema foreign key: the shared dependency fields plus the SQL table names on both ends
 * (the dependency fields' docs live on `TableCopyDependency` in `@jini-ai/db/transfer`). */
export interface ForeignKeyEdge extends TableCopyDependency {
  readonly fromSqlTableName: string;
  readonly toSqlTableName: string;
}

/**
 * Every foreign key in the core schema, as an edge from the table declaring it to the table it
 * targets — the same `getTableConfig().foreignKeys` / `.reference()` introspection
 * `generate-postgres-schema.ts` already uses for the identical purpose (deliberately reimplemented,
 * not imported — see this file's module doc on why product code and the `development/scripts/`
 * generator stay decoupled).
 */
export function collectForeignKeyEdges(): ForeignKeyEdge[] {
  const tables = collectCoreTables();
  const exportNameByTable = new Map<object, string>(tables.map(({ exportName, table }) => [table as object, exportName]));
  const edges: ForeignKeyEdge[] = [];
  for (const { exportName, table } of tables) {
    const cfg = getTableConfig(table);
    for (const fk of cfg.foreignKeys) {
      const ref = (fk as unknown as { reference: () => { foreignTable: object } }).reference();
      const toExportName = exportNameByTable.get(ref.foreignTable);
      if (!toExportName) {
        throw new Error(
          `foreign key on "${exportName}" targets a table that is not exported from schema.sqlite.ts. A copy order ` +
            `cannot be derived without every foreign-key target being a known, exported table.`
        );
      }
      edges.push({
        fromExportName: exportName,
        fromSqlTableName: cfg.name,
        toExportName,
        toSqlTableName: getTableConfig(ref.foreignTable as never).name,
        selfReferencing: toExportName === exportName,
      });
    }
  }
  return edges;
}

// The table-level copy order (Kahn's algorithm, alphabetical tie-break, duplicate edges counted once,
// self-references excluded, `TableCopyOrderCycleError` on a cycle) lives in `@jini-ai/db/transfer`
// (`topologicalTableCopyOrder`); Tovu derives the names and edges from schema.sqlite.ts here.

/** Convenience wrapper: the real core schema's tables, in an order safe for an INSERT/COPY-based
 * bulk copier to walk (referenced tables first). A function, not a module-level constant — see
 * `topologicalTableCopyOrder`'s doc for why a real cycle must fail only the caller that asks for this,
 * never every importer of this module. */
export function computeCoreTableCopyOrder(): string[] {
  const allExportNames = collectCoreTables().map(({ exportName }) => exportName);
  return topologicalTableCopyOrder({ allExportNames, edges: collectForeignKeyEdges() });
}

// ---------------------------------------------------------------------------
// 7. Derived objects needing rebuild (never copied as rows)
// ---------------------------------------------------------------------------

export interface DerivedObject {
  readonly name: string;
  readonly kind: "fts5-virtual-table" | "fts5-content-table";
}

// Both are derived from posts: extractPostPlainText builds the ordinary document table, then
// triggers sync its FTS5 index. Skip both during transfer; rebuild search from canonical posts.
export const DERIVED_OBJECTS: readonly DerivedObject[] = [
  { name: "post_search_document", kind: "fts5-content-table" },
  { name: "post_search_fts", kind: "fts5-virtual-table" },
];
