import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { sql } from "kysely";
import Database from "better-sqlite3";

import { contentKernel, schemaErasedKernel } from "../content-kernel.js";
import { openContentDb } from "../sqlite/content-db.js";

/**
 * @file `schemaErasedKernel` is `contentKernel` seen through a schema-less type: the SAME kernel
 * object, never a wrapper, so a transaction opened through one is the transaction the other joins
 * (the storage kernel's nested-call rule) and a rollback through either undoes both writes.
 */

describe("schemaErasedKernel", () => {
  test("explicit options preserve per-connection identity and committed writes across both views", async t => {
    const raw = new Database(":memory:");
    const otherRaw = new Database(":memory:");
    t.after(() => { raw.close(); otherRaw.close(); });
    const typed = contentKernel({ store: raw }, {});
    const erased = schemaErasedKernel({ store: { $client: raw } }, {});
    const other = contentKernel({ store: otherRaw }, {});
    assert.equal(contentKernel({ store: typed }, {}), typed);
    assert.equal(schemaErasedKernel({ store: typed }, {}), typed);
    assert.equal(erased, typed);
    assert.notEqual(other, typed);
    await erased.execute(sql`CREATE TABLE erased_probe (id INTEGER PRIMARY KEY)`);
    await other.execute(sql`CREATE TABLE erased_probe (id INTEGER PRIMARY KEY)`);
    await erased.transaction(async () => {
      await typed.execute(sql`INSERT INTO erased_probe (id) VALUES (17)`);
      await erased.execute(sql`INSERT INTO erased_probe (id) VALUES (29)`);
    });
    assert.deepEqual(await typed.query(sql`SELECT id FROM erased_probe ORDER BY id`), [{ id: 17 }, { id: 29 }]);
    assert.deepEqual(await erased.query(sql`SELECT id FROM erased_probe ORDER BY id`), [{ id: 17 }, { id: 29 }]);
    assert.deepEqual(await other.query(sql`SELECT id FROM erased_probe`), []);
  });

  test("returns the kernel contentKernel returns for the same content db handle", () => {
    const db = openContentDb({ filePath: ":memory:" });
    assert.equal(schemaErasedKernel({ store: db }), contentKernel({ store: db }));
  });

  test("returns a kernel passed as the store unchanged", () => {
    const kernel = contentKernel({ store: openContentDb({ filePath: ":memory:" }) });
    assert.equal(schemaErasedKernel({ store: kernel }), kernel);
  });

  test("a transaction opened through one view is joined by the other and rolls back both writes", async () => {
    const db = openContentDb({ filePath: ":memory:" });
    const erased = schemaErasedKernel({ store: db });
    const typed = contentKernel({ store: db });
    await typed.execute(sql`CREATE TABLE erased_probe (id INTEGER PRIMARY KEY)`);
    await assert.rejects(
      typed.transaction(async () => {
        await typed.execute(sql`INSERT INTO erased_probe (id) VALUES (1)`);
        await erased.transaction(async () => {
          await erased.run(async (handle) => {
            await sql`INSERT INTO erased_probe (id) VALUES (2)`.execute(handle);
          });
        });
        throw new Error("force rollback");
      }),
      /force rollback/,
    );
    const rows = await typed.query<{ id: number }>(sql`SELECT id FROM erased_probe`);
    assert.deepEqual(rows, []);
  });
});
