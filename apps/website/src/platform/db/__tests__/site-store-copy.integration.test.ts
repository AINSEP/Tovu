import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";

import { openPgliteKernel } from "../kernel/drivers/pglite.js";
import { nonEmptyTables, readCatalog } from "../site-store-copy.js";

test("store discovery excludes retained vault backups but keeps live tables in both moved schemas", async t => {
  const kernel = openPgliteKernel<unknown>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE SCHEMA ai_chat`);
  await kernel.execute(sql`CREATE SCHEMA unrelated`);
  for (const name of ["public.tovu_migrations", "ai_chat.tovu_chat_migrations", "public._vault_backup_old",
    "ai_chat._vault_backup_chat", "public.x_vault_backup_live", "public.live", "ai_chat.messages", "unrelated.external"]) {
    await kernel.execute(sql`CREATE TABLE ${sql.table(name)} (id text PRIMARY KEY)`);
    await kernel.execute(sql`INSERT INTO ${sql.table(name)} VALUES ('retained-row')`);
  }

  const catalog = await readCatalog({ kernel });
  assert.deepEqual(catalog.map(table => `${table.schema}.${table.name}`).sort(), [
    "ai_chat.messages", "ai_chat.tovu_chat_migrations", "public.live", "public.tovu_migrations", "public.x_vault_backup_live",
  ]);
  assert.deepEqual((await nonEmptyTables({ kernel })).sort(), [
    "ai_chat.messages", "public.live", "public.x_vault_backup_live",
  ]);
  await kernel.execute(sql`DELETE FROM public.live`);
  await kernel.execute(sql`DELETE FROM public.x_vault_backup_live`);
  await kernel.execute(sql`DELETE FROM ai_chat.messages`);
  assert.deepEqual(await nonEmptyTables({ kernel }), [], "retained backups and migration ledgers cannot make a destination busy");
  assert.deepEqual(await kernel.query(sql`SELECT id FROM public._vault_backup_old`), [{ id: "retained-row" }]);
  assert.deepEqual(await kernel.query(sql`SELECT id FROM ai_chat._vault_backup_chat`), [{ id: "retained-row" }]);
});
