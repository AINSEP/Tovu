import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sql } from "kysely";

import { openMemorySqliteKernel } from "../kernel/drivers/sqlite.js";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { readSchemaShape, type SchemaShape, listTables, tableExists } from "@jini-ai/db/kernel";
import { CHAT_TABLE_NAMES } from "../sqlite/chat-orphan-check.js";
import { LEDGER_TABLE } from "./runner.js";

/**
 * @file The FROZEN drizzle chain (`platform/db/drizzle/`, 0000–0077) as the SQLite half of
 * `0000_legacy_baseline` (ADR-066 §5): read it, reconcile a database's `__drizzle_migrations` against
 * it, apply a missing tail, verify the result.
 *
 * Drizzle's own migrator is never used on this chain again: it decides "applied" by comparing each
 * entry's journal `when` with the LAST recorded `created_at`, and 0068–0077 carry fake 2027 stamps, so
 * that rule is unsound here. This file decides by content hash (the same sha256 of the whole `.sql`
 * file drizzle records, under either line ending), and applies statements exactly as drizzle did: split on
 * `--> statement-breakpoint`, in journal order, with a `__drizzle_migrations` row per entry — so an
 * older runtime opening an adopted file still sees a fully migrated database.
 */

export const LEGACY_DRIZZLE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../drizzle");

/** The chain as frozen. Adding an entry to `drizzle/` is refused (use a TS step instead). */
export const FROZEN_CHAIN = { length: 78, lastTag: "0077_external_mcp_tool_approvals" } as const;

export const DRIZZLE_TABLE = "__drizzle_migrations";

/** The bundled journal's legacy timestamp key and migration identity. */
export type LegacyJournal = { entries: { when: number; idx: number; tag: string }[] };

/** Read the timestamp used by legacy schema stamps. Adoption still reconciles by hash. */
export async function readLatestLegacyTimestamp<DB>({ kernel }: { kernel: KyselyKernel<DB> }, _optional = {}): Promise<number | undefined> {
  if (!(await tableExists({ kernel, table: DRIZZLE_TABLE }))) return undefined;
  const [latest] = await kernel.query<{ created_at: number | string }>(
    sql`SELECT created_at FROM ${sql.table(DRIZZLE_TABLE)} ORDER BY created_at DESC LIMIT 1`
  );
  return latest === undefined ? undefined : Number(latest.created_at);
}

export function matchLegacyStamp(
  { timestamp, journal }: { timestamp: number; journal: LegacyJournal },
  _optional = {},
): { idx: number; tag: string } | undefined {
  const entry = journal.entries.find(({ when }) => when === timestamp);
  return entry && { idx: entry.idx, tag: entry.tag };
}

interface LegacyEntry {
  index: number;
  tag: string;
  /** The journal's `when` — informational only, never used to decide anything. */
  when: number;
  /** sha256 hex of the `.sql` file, as drizzle records it. */
  hash: string;
  /** `hash` under either line ending: a Windows checkout ships CRLF, so a database that crosses platforms records the other one. */
  knownHashes: readonly string[];
  statements: string[];
}

function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/** The frozen entries, in order. Throws when `drizzle/` no longer matches the freeze. */
export function readFrozenChain(
  _required: Record<string, never>,
  { dir = LEGACY_DRIZZLE_DIR }: { dir?: string } = {},
): LegacyEntry[] {
  const journal = JSON.parse(fs.readFileSync(path.join(dir, "meta/_journal.json"), "utf8")) as LegacyJournal;
  const last = journal.entries.at(-1);
  if (journal.entries.length !== FROZEN_CHAIN.length || last?.tag !== FROZEN_CHAIN.lastTag) {
    throw new Error(
      `the legacy drizzle chain is frozen at ${FROZEN_CHAIN.length} entries ending ${FROZEN_CHAIN.lastTag}; ` +
        `found ${journal.entries.length} ending ${last?.tag}. Schema changes are TS steps in platform/db/migrations (ADR-066).`
    );
  }
  return journal.entries.map((entry, index) => {
    const text = fs.readFileSync(path.join(dir, `${entry.tag}.sql`), "utf8");
    const lf = text.replaceAll("\r\n", "\n");
    return {
      index,
      tag: entry.tag,
      when: entry.when,
      hash: sha256Hex(text),
      knownHashes: [sha256Hex(lf), sha256Hex(lf.replaceAll("\n", "\r\n"))],
      statements: text.split("--> statement-breakpoint").filter((statement) => statement.trim() !== ""),
    };
  });
}

interface LegacyReconciliation {
  /** No drizzle history and no tables: a brand-new database. */
  fresh: boolean;
  /** The missing tail, in order. */
  pending: LegacyEntry[];
}

/** Tovu's frozen Drizzle history cannot be matched; legacy adoption remains host-owned. */
export class LegacyHistoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LegacyHistoryError";
  }
}

/**
 * Matches the database's drizzle history to the frozen chain by hash. Duplicate rows for one hash
 * (seen on real sites) count once.
 *
 * @throws LegacyHistoryError for tables without any drizzle history, a recorded hash that is not in
 *   the chain (an edited or foreign migration), or an entry missing BEFORE the last applied one.
 */
async function reconcileLegacyHistory({ kernel, chain }: { kernel: KyselyKernel<unknown>; chain: readonly LegacyEntry[] }, _optional: Record<string, never> = {}): Promise<LegacyReconciliation> {
  const tables = (await listTables({ kernel })).filter((name) => name !== LEDGER_TABLE);
  if (!tables.includes(DRIZZLE_TABLE)) {
    if (tables.length > 0) {
      throw new LegacyHistoryError(`the database has tables (${tables.slice(0, 5).join(", ")}…) but no drizzle migration history; it is not a Tovu content database this runtime can adopt`);
    }
    return { fresh: true, pending: [...chain] };
  }
  const rows = await kernel.query<{ hash: string }>(sql`SELECT hash FROM ${sql.table(DRIZZLE_TABLE)}`);
  const byHash = new Map(chain.flatMap((entry) => entry.knownHashes.map((hash) => [hash, entry] as const)));
  const unknown = [...new Set(rows.map((row) => row.hash))].filter((hash) => !byHash.has(hash));
  const [firstUnknown] = unknown;
  if (firstUnknown !== undefined) {
    throw new LegacyHistoryError(`__drizzle_migrations records ${unknown.length} migration(s) that are not in the frozen chain (hash ${firstUnknown.slice(0, 12)}…); the history was edited or comes from another branch`);
  }
  const applied = new Set(rows.map((row) => (byHash.get(row.hash) as LegacyEntry).index));
  const last = Math.max(-1, ...applied);
  const gaps = chain.filter((entry) => entry.index < last && !applied.has(entry.index));
  if (gaps.length > 0) {
    throw new LegacyHistoryError(`the drizzle history skips ${gaps.map((entry) => entry.tag).join(", ")} but has later entries; apply or reconcile them by hand`);
  }
  return { fresh: false, pending: chain.filter((entry) => entry.index > last) };
}

/** Applies `entries` with drizzle's statement semantics, recording each in `__drizzle_migrations`. */
export async function applyLegacyEntries({ kernel, entries }: { kernel: KyselyKernel<unknown>; entries: readonly LegacyEntry[] }, _optional: Record<string, never> = {}): Promise<void> {
  // Drizzle's own ledger DDL, verbatim (its `SERIAL` id is not a rowid alias on SQLite; ids stay null).
  await kernel.execute(sql`CREATE TABLE IF NOT EXISTS ${sql.table(DRIZZLE_TABLE)} (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)`);
  for (const entry of entries) {
    for (const statement of entry.statements) await kernel.execute(sql.raw(statement));
    await kernel.execute(sql`INSERT INTO ${sql.table(DRIZZLE_TABLE)} ("hash", "created_at") VALUES (${entry.hash}, ${entry.when})`);
  }
}

/** Tables the chain creates that `openContentDb` may later drop when empty (the two-db split). */
const DROPPABLE = new Set(CHAT_TABLE_NAMES);
const BOOKKEEPING = [DRIZZLE_TABLE, LEDGER_TABLE];

/** The chain's head schema, built fresh in memory. */
async function frozenHeadShape({ chain }: { chain: readonly LegacyEntry[] }, _optional: Record<string, never> = {}): Promise<SchemaShape> {
  const scratch = openMemorySqliteKernel<unknown>();
  try {
    await scratch.transaction(async () => applyLegacyEntries({ kernel: scratch, entries: chain }));
    return await readSchemaShape({ kernel: scratch }, { exclude: BOOKKEEPING });
  } finally {
    await scratch.close();
  }
}

interface ShapeDifference {
  /** Expected, absent: tables, columns, indexes or constraints the database lacks or defines differently. */
  problems: string[];
  /** Present, not expected (plugin data-module tables and the like): reported, not refused. */
  extraTables: string[];
}

function missingEntries({ name, part, entries, present, direction }: {
  name: string; part: string; entries: string[]; present: Set<string>; direction: "expected" | "unexpected";
}, _options = {}): string[] {
  return entries.filter(item => !present.has(item)).map(item => `${name}: ${direction} ${part} entry "${item}"`);
}

function compareTableParts({ name, want, have }: {
  name: string; want: SchemaShape["tables"][string]; have: SchemaShape["tables"][string];
}, _options = {}): string[] {
  const problems: string[] = [];
  for (const part of ["columns", "indexes", "constraints"] as const) {
    const wanted = new Set(want[part]);
    const had = new Set(have[part]);
    problems.push(...missingEntries({ name, part, entries: want[part], present: had, direction: "expected" }));
    problems.push(...missingEntries({ name, part, entries: have[part], present: wanted, direction: "unexpected" }));
  }
  return problems;
}

/** `actual` against `expected`, table by table, in both directions for shared tables. */
export function compareShapes({ expected, actual }: { expected: SchemaShape; actual: SchemaShape }, optional: { optionalTables?: ReadonlySet<string> } = {}): ShapeDifference {
  const problems: string[] = [];
  for (const [name, want] of Object.entries(expected.tables)) {
    const have = actual.tables[name];
    if (have === undefined) {
      if (!optional.optionalTables?.has(name)) problems.push(`missing table ${name}`);
      continue;
    }
    problems.push(...compareTableParts({ name, want, have }));
  }
  const actualOthers = new Set(actual.others);
  for (const other of expected.others) if (!actualOthers.has(other)) problems.push(`missing ${other}`);
  const extraTables = Object.keys(actual.tables).filter((name) => expected.tables[name] === undefined);
  return { problems, extraTables };
}

/**
 * The SQLite `up` of `0000_legacy_baseline`: reconcile, apply the missing tail, verify against the
 * chain's head built fresh. Runs inside the runner's transaction (a failure rolls the tail back).
 */
export async function adoptLegacySqlite(
  { kernel, note }: { kernel: KyselyKernel<unknown>; note: (message: string) => void },
  _optional: Record<string, never> = {},
): Promise<void> {
  const chain = readFrozenChain({});
  const state = await reconcileLegacyHistory({ kernel, chain });
  await applyLegacyEntries({ kernel, entries: state.pending });
  const [firstPending] = state.pending;
  if (!state.fresh && firstPending !== undefined) {
    note(`applied legacy migrations ${firstPending.tag} … ${state.pending.at(-1)?.tag} (${state.pending.length})`);
  }
  const difference = compareShapes({ expected: await frozenHeadShape({ chain }), actual: await readSchemaShape({ kernel }, { exclude: BOOKKEEPING }) }, {
    optionalTables: DROPPABLE,
  });
  if (difference.problems.length > 0) {
    throw new LegacyHistoryError(
      `the database's schema does not match the frozen drizzle chain (${difference.problems.length} difference(s)):\n  ` +
        difference.problems.slice(0, 20).join("\n  ")
    );
  }
  if (difference.extraTables.length > 0) note(`tables outside the core schema kept as they are: ${difference.extraTables.join(", ")}`);
}
