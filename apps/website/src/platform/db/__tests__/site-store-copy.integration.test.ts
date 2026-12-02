import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { sql } from "kysely";
import { openPgliteKernel } from "../kernel/drivers/pglite.js";
import { readCatalog as readJiniCatalog, StoreCopyError } from "@jini-ai/db/kernel/store-copy";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { copyPgStore, nonEmptyTables, SITE_STORE_COPY_SCOPE } from "../site-store-copy.js";

// The w2 cut (A08) removed the Tovu readCatalog wrapper; read with Jini directly over the live scope.
const readCatalog = ({ kernel }: { kernel: KyselyKernel<unknown> }, _optional = {}) => readJiniCatalog({ kernel, scope: SITE_STORE_COPY_SCOPE });

/** Real catalogs and transactions keep the host's scope policy observable without a Postgres service. */
async function stores({ t }: { t: TestContext }, _options: Record<string, never> = {}) {
  const source = openPgliteKernel<unknown>();
  const target = openPgliteKernel<unknown>();
  t.after(async () => { await target.close(); await source.close(); });
  for (const kernel of [source, target]) {
    await kernel.execute(sql`CREATE SCHEMA ai_chat`);
    await kernel.execute(sql`CREATE TABLE public.tovu_migrations (id text PRIMARY KEY, checksum text NOT NULL, applied_at text)`);
    await kernel.execute(sql`CREATE TABLE ai_chat.tovu_chat_migrations (id text PRIMARY KEY, checksum text NOT NULL, applied_at text)`);
    await kernel.execute(sql`INSERT INTO public.tovu_migrations VALUES ('content-step', 'content-checksum', 'content-local')`);
    await kernel.execute(sql`INSERT INTO ai_chat.tovu_chat_migrations VALUES ('chat-step', 'chat-checksum', 'chat-local')`);
    await kernel.execute(sql`CREATE TABLE public._vault_backup_shared (id text PRIMARY KEY, payload text)`);
  }
  await source.execute(sql`CREATE TABLE public.pages (id text PRIMARY KEY, title text NOT NULL)`);
  await source.execute(sql`CREATE TABLE ai_chat.messages (id text PRIMARY KEY, body text NOT NULL)`);
  await source.execute(sql`INSERT INTO public.pages VALUES ('page-2', 'Second page'), ('page-1', 'First page')`);
  await source.execute(sql`INSERT INTO ai_chat.messages VALUES ('chat-1', 'Keep this conversation')`);
  await source.execute(sql`INSERT INTO public._vault_backup_shared VALUES ('source-copy', 'source recovery')`);
  await target.execute(sql`INSERT INTO public._vault_backup_shared VALUES ('target-copy', 'target recovery')`);
  return { source, target };
}

test("the copy catalog and emptiness check include live content and chat but exclude restore artifacts and other schemas", async t => {
  const { source, target } = await stores({ t });
  await source.execute(sql`CREATE SCHEMA unrelated`);
  await source.execute(sql`CREATE TABLE unrelated.pages (id text PRIMARY KEY)`);
  await source.execute(sql`INSERT INTO unrelated.pages VALUES ('foreign')`);
  await source.execute(sql`CREATE TABLE ai_chat._vault_backup_messages (id text PRIMARY KEY)`);
  await source.execute(sql`INSERT INTO ai_chat._vault_backup_messages VALUES ('retained-chat')`);
  await source.execute(sql`CREATE TABLE public.plugin_vault_backup_live (id text PRIMARY KEY)`);
  await source.execute(sql`INSERT INTO public.plugin_vault_backup_live VALUES ('live-plugin-row')`);

  const catalog = await readCatalog({ kernel: source }, {});
  assert.deepEqual(catalog.map(table => `${table.schema}.${table.name}`), [
    "ai_chat.messages", "ai_chat.tovu_chat_migrations", "public.pages", "public.plugin_vault_backup_live", "public.tovu_migrations",
  ]);
  const pages = catalog.find(table => table.schema === "public" && table.name === "pages");
  assert.deepEqual(pages, {
    schema: "public", name: "pages", primaryKey: ["id"], columns: [
      { name: "id", type: "text", notNull: true, expression: null, identity: "", generated: false },
      { name: "title", type: "text", notNull: true, expression: null, identity: "", generated: false },
    ],
  });
  assert.deepEqual(await nonEmptyTables({ kernel: source }), ["ai_chat.messages", "public.pages", "public.plugin_vault_backup_live"]);
  assert.deepEqual(await nonEmptyTables({ kernel: target }, {}), [], "populated ledgers and retained backups do not make a destination busy");
});

test("copying transfers live rows and leaves each store's restore artifacts and destination ledger metadata intact", async t => {
  const { source, target } = await stores({ t });
  await source.execute(sql`CREATE TABLE public._vault_backup_source_only (id text PRIMARY KEY)`);
  await source.execute(sql`INSERT INTO public._vault_backup_source_only VALUES ('source-only')`);
  await source.execute(sql`UPDATE public.tovu_migrations SET applied_at = 'source-content-time'`);
  await source.execute(sql`UPDATE ai_chat.tovu_chat_migrations SET applied_at = 'source-chat-time'`);

  assert.deepEqual(await copyPgStore({ source, target }), [
    { table: "ai_chat.messages", rows: 1, created: true },
    { table: "public.pages", rows: 2, created: true },
  ]);
  assert.deepEqual(await target.query(sql`SELECT * FROM public.pages ORDER BY id`), [
    { id: "page-1", title: "First page" }, { id: "page-2", title: "Second page" },
  ]);
  assert.deepEqual(await target.query(sql`SELECT * FROM ai_chat.messages`), [{ id: "chat-1", body: "Keep this conversation" }]);
  assert.deepEqual(await target.query(sql`SELECT * FROM public._vault_backup_shared`), [{ id: "target-copy", payload: "target recovery" }]);
  assert.deepEqual(await source.query(sql`SELECT * FROM public._vault_backup_shared`), [{ id: "source-copy", payload: "source recovery" }]);
  assert.deepEqual(await source.query(sql`SELECT * FROM public._vault_backup_source_only`), [{ id: "source-only" }]);
  assert.deepEqual(await target.query(sql`SELECT to_regclass('public._vault_backup_source_only')::text AS name`), [{ name: null }]);
  assert.deepEqual(await target.query(sql`SELECT * FROM public.tovu_migrations`), [
    { id: "content-step", checksum: "content-checksum", applied_at: "content-local" },
  ]);
  assert.deepEqual(await target.query(sql`SELECT * FROM ai_chat.tovu_chat_migrations`), [
    { id: "chat-step", checksum: "chat-checksum", applied_at: "chat-local" },
  ]);
});

test("an onCopied refusal sees the copied rows, rolls back their tables, and permits a later retry", async t => {
  const { source, target } = await stores({ t });
  const failure = new Error("destination switch refused");
  const delivered: unknown[][] = [];
  const observed: unknown[] = [];
  await assert.rejects(copyPgStore({ source, target }, { onCopied: async (...args: unknown[]) => {
    delivered.push(args);
    observed.push(await target.query(sql`SELECT * FROM ai_chat.messages`));
    throw failure;
  } }), error => error === failure);
  assert.deepEqual(delivered, [[]]);
  assert.deepEqual(observed, [[{ id: "chat-1", body: "Keep this conversation" }]]);
  assert.deepEqual((await readCatalog({ kernel: target })).map(table => `${table.schema}.${table.name}`), [
    "ai_chat.tovu_chat_migrations", "public.tovu_migrations",
  ]);
  assert.deepEqual(await target.query(sql`SELECT * FROM public._vault_backup_shared`), [{ id: "target-copy", payload: "target recovery" }]);
  assert.deepEqual(await copyPgStore({ source, target }), [
    { table: "ai_chat.messages", rows: 1, created: true }, { table: "public.pages", rows: 2, created: true },
  ]);
  assert.deepEqual(await target.query(sql`SELECT * FROM ai_chat.messages`), [{ id: "chat-1", body: "Keep this conversation" }]);
});

for (const ledger of ["public.tovu_migrations", "ai_chat.tovu_chat_migrations"]) {
  test(`a differing ${ledger} checksum refuses the copy before changing the destination`, async t => {
    const { source, target } = await stores({ t });
    await target.execute(sql`UPDATE ${sql.table(ledger)} SET checksum = 'different'`);
    const content = ledger === "public.tovu_migrations";
    const step = content ? "content-step" : "chat-step";
    const checksum = content ? "content-checksum" : "chat-checksum";
    await assert.rejects(copyPgStore({ source, target }), (error: unknown) => {
      assert.ok(error instanceof StoreCopyError);
      assert.equal(error.name, "StoreCopyError");
      assert.equal(error.message, `the migration ledger ${ledger} differs between the source (${step}:${checksum}) and the target (${step}:different)`);
      return true;
    });
    assert.deepEqual(await target.query(sql`SELECT checksum FROM ${sql.table(ledger)}`), [{ checksum: "different" }]);
    assert.deepEqual(await target.query(sql`SELECT to_regclass('public.pages')::text AS pages, to_regclass('ai_chat.messages')::text AS messages`), [
      { pages: null, messages: null },
    ]);
    assert.deepEqual(await target.query(sql`SELECT * FROM public._vault_backup_shared`), [{ id: "target-copy", payload: "target recovery" }]);
  });
}
