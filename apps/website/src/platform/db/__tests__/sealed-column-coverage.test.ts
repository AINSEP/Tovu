import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { listColumns, listTables } from "@jini-ai/db/kernel";
import { openSqliteFileKernel } from "../kernel/drivers/sqlite.js";
import { SEALED_SECRET_TABLES } from "../sealed-secret-recovery.js";
import { openContentDb } from "../sqlite/content-db.js";

/**
 * @file A sealed column that site key recovery does not know about is left under the old key. This
 * reads the migrated schema and fails when a sealed column is neither found by the
 * `*sealed_ciphertext` scan nor listed in `SEALED_SECRET_TABLES`. Sealed files are not covered.
 */

const ENVELOPE_COLUMN = /^(.*)sealed_(?:ciphertext|key_id|nonce|alg)$/;

test("every sealed column in the content schema is one that site key recovery moves", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "tovu-sealed-columns-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "content.db");
  openContentDb({ filePath }).$client.close();
  const kernel = openSqliteFileKernel<unknown>({ filePath });
  t.after(() => kernel.close());

  const listed: string[] = [];
  const unknown: string[] = [];
  for (const table of await listTables({ kernel })) {
    const columns = (await listColumns({ kernel, table })).map(column => column.name);
    for (const name of columns.filter(column => column.includes("sealed"))) {
      const prefix = ENVELOPE_COLUMN.exec(name)?.[1];
      if (prefix !== undefined && columns.includes(`${prefix}sealed_ciphertext`)) continue;
      if (name === "sealed_secret") listed.push(table);
      else unknown.push(`${table}.${name}`);
    }
  }
  assert.deepEqual(unknown, []);
  assert.deepEqual(listed.sort(), [...SEALED_SECRET_TABLES].sort());
});
