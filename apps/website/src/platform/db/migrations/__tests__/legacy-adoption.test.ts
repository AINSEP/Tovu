import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";

import Database from "better-sqlite3";
import { sql } from "kysely";

import { openMemorySqliteKernel, sqliteKernel } from "../../kernel/drivers/sqlite.js";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { readSchemaShape } from "@jini-ai/db/kernel";
import { CONTENT_MIGRATIONS, migrateContentDatabase, runMigrations } from "../index.js";
import { applyLegacyEntries, FROZEN_CHAIN, readFrozenChain, reconcileLegacyHistory, LegacyHistoryError } from "../legacy-sqlite.js";
import { hasLedger } from "../runner.js";
import { openLegacyContentDb } from "./legacy-content-db.fixture.js";

/**
 * @file SQLite adoption of the frozen drizzle chain (ADR-066 §5), on scratch databases only:
 * a brand-new file gets the whole chain; a drizzle-migrated one is adopted with no schema change; a
 * partial history gets exactly its missing tail (including the 0068+ fake-2027-stamp entries
 * drizzle's migrator would skip after a real-stamped one); an unknown hash, a gap, tables without
 * history, or a schema that differs from the chain's head stop adoption with nothing recorded; a
 * file-backed database is backed up first. Real site copies: see the M1 handoff (proof script).
 */

const BOOKKEEPING = ["__drizzle_migrations", "tovu_migrations"];
const chain = readFrozenChain({});
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-legacy-adoption-"));
const opened: Array<KyselyKernel<unknown>> = [];

after(async () => {
  for (const kernel of opened) await kernel.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function memory(): KyselyKernel<unknown> {
  const kernel = openMemorySqliteKernel<unknown>();
  opened.push(kernel);
  return kernel;
}

async function drizzleRows(kernel: KyselyKernel<unknown>): Promise<number> {
  const [{ n }] = await kernel.query<{ n: number }>(sql`SELECT count(*) AS n FROM __drizzle_migrations`);
  return n;
}

async function ledgerIds(kernel: KyselyKernel<unknown>): Promise<string[]> {
  if (!(await hasLedger({ kernel }))) return [];
  return (await kernel.query<{ id: string }>(sql`SELECT id FROM tovu_migrations ORDER BY id`)).map((row) => row.id);
}

/** A kernel whose database has the first `count` chain entries, recorded the way drizzle does. */
async function partial(count: number): Promise<KyselyKernel<unknown>> {
  const kernel = memory();
  await kernel.transaction(() => applyLegacyEntries({ kernel, entries: chain.slice(0, count) }));
  return kernel;
}

describe("0000_legacy_baseline on SQLite", () => {
  test("the chain is the frozen one", () => {
    assert.equal(chain.length, FROZEN_CHAIN.length);
    assert.equal(chain.at(-1)?.tag, FROZEN_CHAIN.lastTag);
  });

  test("a brand-new database and an adopted Drizzle database reach the same current schema", async () => {
    const kernel = memory();
    const report = await migrateContentDatabase({ kernel });
    assert.deepEqual(report.applied, CONTENT_MIGRATIONS.map(step => step.id));
    assert.equal(await drizzleRows(kernel), 78);
    const viaDrizzle = sqliteKernel<unknown>({ source: openLegacyContentDb({ filePath: ":memory:" }) });
    opened.push(viaDrizzle);
    assert.equal(await hasLedger({ kernel: viaDrizzle }), false, "the comparison starts at the frozen chain, before adoption");
    // Steps 0002 and 0004 drop the empty legacy chat and unused deployment tables
    // drizzle's chain creates; steps 0005/0006 also evolve columns. Bring both paths to head
    // before comparing every remaining schema object, including future steps.
    assert.deepEqual((await migrateContentDatabase({ kernel: viaDrizzle })).applied, CONTENT_MIGRATIONS.map(step => step.id));
    const mine = await readSchemaShape({ kernel }, { exclude: BOOKKEEPING });
    assert.deepEqual(mine, await readSchemaShape({ kernel: viaDrizzle }, { exclude: BOOKKEEPING }));
  });

  test("a drizzle-migrated database is adopted with no schema change and no new drizzle rows", async () => {
    const db = openLegacyContentDb({ filePath: ":memory:" });
    const kernel = sqliteKernel<unknown>({ source: db });
    opened.push(kernel);
    assert.equal(await hasLedger({ kernel }), false, "a frozen-chain fixture has no Tovu ledger");
    const before = await readSchemaShape({ kernel }, { exclude: BOOKKEEPING });
    // Baseline adoption is schema-neutral. Later content steps deliberately alter the schema.
    const baseline = CONTENT_MIGRATIONS.slice(0, 1);
    const report = await runMigrations({ kernel, steps: baseline });
    assert.deepEqual(report.applied, baseline.map(step => step.id));
    assert.deepEqual(await readSchemaShape({ kernel }, { exclude: BOOKKEEPING }), before, "adoption itself preserves every legacy schema object");
    assert.equal(await drizzleRows(kernel), 78);
    assert.deepEqual((await migrateContentDatabase({ kernel })).applied, CONTENT_MIGRATIONS.slice(1).map(step => step.id));
    assert.equal(await drizzleRows(kernel), 78, "later steps add no Drizzle rows either");
    assert.deepEqual(await ledgerIds(kernel), CONTENT_MIGRATIONS.map(step => step.id));
    assert.deepEqual((await migrateContentDatabase({ kernel })).applied, [], "a rerun applies nothing");
  });

  test("a partial history gets exactly its missing tail, fake-2027 entries included", async () => {
    const kernel = await partial(58);
    const report = await migrateContentDatabase({ kernel });
    assert.equal(await drizzleRows(kernel), 78);
    assert.ok(report.notes.some((note) => note.includes("0058_keen_mauler") && note.includes("0077_external_mcp_tool_approvals") && note.includes("(20)")));
    assert.deepEqual(await ledgerIds(kernel), CONTENT_MIGRATIONS.map(step => step.id));
  });

  test("duplicate legacy hashes count once and timestamps never decide the missing tail", async () => {
    const kernel = await partial(3);
    await kernel.execute(sql`UPDATE __drizzle_migrations SET created_at = 9999999999999`);
    for (const entry of chain.slice(0, 3)) {
      await kernel.execute(sql`INSERT INTO __drizzle_migrations (hash, created_at) VALUES (${entry.hash}, -1)`);
    }
    const before = await kernel.query(sql`SELECT hash, created_at FROM __drizzle_migrations ORDER BY hash, created_at`);
    const result = await reconcileLegacyHistory({ kernel, chain }, {});
    assert.equal(result.fresh, false);
    assert.equal(result.applied, 3);
    assert.deepEqual(result.pending, chain.slice(3));
    assert.deepEqual(await kernel.query(sql`SELECT hash, created_at FROM __drizzle_migrations ORDER BY hash, created_at`), before);
  });

  test("the content ledger alone is fresh but an empty Drizzle ledger is recognized as existing history", async () => {
    const kernel = memory();
    await kernel.execute(sql`CREATE TABLE tovu_migrations (id text PRIMARY KEY)`);
    assert.deepEqual(await reconcileLegacyHistory({ kernel, chain }), { fresh: true, applied: 0, pending: chain });
    await applyLegacyEntries({ kernel, entries: [] }, {});
    assert.deepEqual(await reconcileLegacyHistory({ kernel, chain }), { fresh: false, applied: 0, pending: chain });
    assert.deepEqual(await kernel.query(sql`SELECT hash, created_at FROM __drizzle_migrations`), []);
    assert.deepEqual(await kernel.query(sql`SELECT id FROM tovu_migrations`), []);
  });

  test("a recorded hash that is not in the chain stops adoption, nothing recorded", async () => {
    const kernel = await partial(10);
    await kernel.execute(sql`INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('deadbeef', 1)`);
    await assert.rejects(migrateContentDatabase({ kernel }), (error: unknown) => error instanceof LegacyHistoryError && /not in the frozen chain/.test(error.message));
    assert.deepEqual(await ledgerIds(kernel), []);
    assert.equal(await drizzleRows(kernel), 11, "the tail was not applied");
  });

  test("an entry missing before the last applied one stops adoption", async () => {
    const kernel = await partial(12);
    await kernel.execute(sql`DELETE FROM __drizzle_migrations WHERE hash = ${chain[5].hash}`);
    await assert.rejects(migrateContentDatabase({ kernel }), (error: unknown) => error instanceof LegacyHistoryError && error.message.includes(chain[5].tag));
  });

  test("tables without any drizzle history are not adopted", async () => {
    const kernel = memory();
    await kernel.execute(sql`CREATE TABLE posts (id text)`);
    await assert.rejects(migrateContentDatabase({ kernel }), (error: unknown) => error instanceof LegacyHistoryError && /no drizzle migration history/.test(error.message));
  });

  test("a schema that differs from the chain's head stops adoption and names the difference", async () => {
    const kernel = await partial(78);
    await kernel.execute(sql`DROP INDEX member_tiers_workspace_slug_unique`);
    await assert.rejects(
      migrateContentDatabase({ kernel }),
      (error: unknown) => error instanceof LegacyHistoryError && error.message.includes("member_tiers_workspace_slug_unique")
    );
    assert.deepEqual(await ledgerIds(kernel), []);
  });

  test("extra tables (plugin data modules) are kept and reported, not refused", async () => {
    const kernel = await partial(78);
      await kernel.execute(sql`CREATE TABLE p_demo__things (id text PRIMARY KEY)`);
      await kernel.execute(sql`INSERT INTO p_demo__things (id) VALUES ('plugin-row-a'), ('plugin-row-b')`);
      const schemaBefore = await kernel.query<{ type: string; name: string; tbl_name: string; sql: string | null }>(
        sql`SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE tbl_name = 'p_demo__things' ORDER BY type, name`
      );
      const rowsBefore = await kernel.query<{ id: string }>(sql`SELECT * FROM p_demo__things ORDER BY id`);
      assert.deepEqual(rowsBefore, [{ id: "plugin-row-a" }, { id: "plugin-row-b" }]);
      const report = await migrateContentDatabase({ kernel });
      assert.ok(report.notes.some((note) => note.includes("p_demo__things")));
      assert.deepEqual(await kernel.query(
        sql`SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE tbl_name = 'p_demo__things' ORDER BY type, name`
      ), schemaBefore);
      assert.deepEqual(await kernel.query(sql`SELECT * FROM p_demo__things ORDER BY id`), rowsBefore);
  });

  test("a file-backed database is backed up before adoption", async () => {
    const file = path.join(tmp, "content.db");
    const db = openLegacyContentDb({ filePath: file });
    const backupPath = path.join(tmp, "backup.db");
    const report = await migrateContentDatabase({ kernel: sqliteKernel<unknown>({ source: db }) }, { backupPath });
    assert.ok(report.notes.some((note) => note.includes(backupPath)));
    const copy = new Database(backupPath, { readonly: true });
    try {
      assert.equal((copy.prepare("SELECT count(*) AS n FROM __drizzle_migrations").get() as { n: number }).n, 78);
      const hasLedger = copy.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'tovu_migrations'").get() as { n: number };
      assert.equal(hasLedger.n, 0, "the backup is the database as it was before adoption");
    } finally {
      copy.close();
      db.$client.close();
    }
  });
});

test("readFrozenChain refuses a drizzle journal that no longer matches the freeze, by length or by last tag", () => {
  const journalDir = (entries: Array<{ idx: number; tag: string; when: number }>) => {
    const dir = fs.mkdtempSync(path.join(tmp, "journal-"));
    fs.mkdirSync(path.join(dir, "meta"));
    fs.writeFileSync(path.join(dir, "meta", "_journal.json"), JSON.stringify({ entries }));
    return dir;
  };
  const frozen = `the legacy drizzle chain is frozen at ${FROZEN_CHAIN.length} entries ending ${FROZEN_CHAIN.lastTag}`;
  const sameLength = chain.map(entry => ({ idx: entry.index, tag: entry.tag, when: entry.when }));
  sameLength[sameLength.length - 1] = { ...sameLength[sameLength.length - 1]!, tag: "0077_renamed" };
  assert.throws(() => readFrozenChain({}, { dir: journalDir(sameLength) }), {
    message: `${frozen}; found ${FROZEN_CHAIN.length} ending 0077_renamed. Schema changes are TS steps in platform/db/migrations (ADR-066).`,
  });
  assert.throws(() => readFrozenChain({}, { dir: journalDir([{ idx: 0, tag: FROZEN_CHAIN.lastTag, when: 0 }]) }), {
    message: `${frozen}; found 1 ending ${FROZEN_CHAIN.lastTag}. Schema changes are TS steps in platform/db/migrations (ADR-066).`,
  });
  assert.throws(() => readFrozenChain({}, { dir: journalDir([]) }), {
    message: `${frozen}; found 0 ending undefined. Schema changes are TS steps in platform/db/migrations (ADR-066).`,
  });
});
