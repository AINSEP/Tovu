import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import { sql } from "kysely";

import { openPgliteKernel } from "../../kernel/drivers/pglite.js";
import { openMemorySqliteKernel, sqliteKernel } from "../../kernel/drivers/sqlite.js";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { readSchemaShape, listTables } from "@jini-ai/db/kernel";
import { openChatDb } from "../../sqlite/chat-db.js";
import { CHAT_MIGRATIONS, CONTENT_MIGRATIONS, migrateChatDatabase, migrateContentDatabase } from "../index.js";
import { LEDGER_TABLE, runMigrations } from "../runner.js";
import { hasLedger } from "@jini-ai/db/migrate";
import { openLegacyContentDb } from "./legacy-content-db.fixture.js";

/**
 * @file Step `0001_post_search` on SQLite (recorded, changes nothing: FTS5 is in the legacy chain)
 * and PGlite (the `tovu_search` configuration, `post_search_document` and its GIN index), and the
 * chat history on both (SQLite: a site's `chat.db`). Real Postgres:
 * `runner.postgres.test.ts`.
 */

const opened: KyselyKernel<unknown>[] = [];
after(async () => {
  for (const kernel of opened) await kernel.close();
});

function open<K extends KyselyKernel<unknown>>(kernel: K): K {
  opened.push(kernel);
  return kernel;
}

describe("0001_post_search", () => {
  test("SQLite: recorded, the schema is unchanged", async () => {
    const kernel = open(sqliteKernel<unknown>({ source: openLegacyContentDb({ filePath: ":memory:" }) }));
    assert.equal(await hasLedger({ kernel, ledgerTable: LEDGER_TABLE }), false, "the fixture starts at the frozen Drizzle chain");
    // Steps 0002 and 0004 drop the empty legacy chat and unused deployment tables;
    // later steps also alter columns/add tables. Isolate the SQLite search step so its
    // schema-neutral contract stays meaningful as the full content history grows.
    const before = await readSchemaShape({ kernel }, { exclude: ["__drizzle_migrations", "tovu_migrations"] });
    const throughSearch = CONTENT_MIGRATIONS.slice(0, 2);
    const report = await runMigrations({ kernel, steps: throughSearch });
    assert.deepEqual(report.applied, throughSearch.map(step => step.id));
    assert.deepEqual(await readSchemaShape({ kernel }, { exclude: ["__drizzle_migrations", "tovu_migrations"] }), before);
    assert.deepEqual((await migrateContentDatabase({ kernel })).applied, CONTENT_MIGRATIONS.slice(2).map(step => step.id));
    assert.deepEqual((await migrateContentDatabase({ kernel })).applied, [], "a rerun applies nothing");
  });

  test("PGlite: builds the search configuration, the projection table and its GIN index", async () => {
    const kernel = open(openPgliteKernel<unknown>());
    await migrateContentDatabase({ kernel });
    const [row] = await kernel.query<{ cfg: number; idx: number; cols: string }>(
      sql`SELECT (SELECT count(*)::int FROM pg_ts_config WHERE cfgname = 'tovu_search') AS cfg,
                 (SELECT count(*)::int FROM pg_indexes WHERE indexname = 'post_search_document_search_idx') AS idx,
                 (SELECT string_agg(column_name, ',' ORDER BY ordinal_position) FROM information_schema.columns
                   WHERE table_schema = 'public' AND table_name = 'post_search_document') AS cols`
    );
    assert.deepEqual(row, { cfg: 1, idx: 1, cols: "post_id,title,slug,body_text,search" });
    assert.deepEqual((await migrateContentDatabase({ kernel })).applied, [], "a rerun applies nothing");
  });
});

describe("chat history", () => {
  test("PGlite: ai_chat schema, own ledger, second run is a no-op", async () => {
    const kernel = open(openPgliteKernel<unknown>());
    assert.deepEqual((await migrateChatDatabase({ kernel })).applied, CHAT_MIGRATIONS.map((step) => step.id));
    const [{ n }] = await kernel.query<{ n: number }>(sql`SELECT count(*)::int AS n FROM ai_chat.tovu_chat_migrations`);
    assert.equal(n, CHAT_MIGRATIONS.length);
    assert.deepEqual(await listTables({ kernel }), [], "nothing in public");
    assert.deepEqual((await migrateChatDatabase({ kernel })).applied, []);
  });

  test("SQLite (chat.db): the chat tables and their own ledger in the file, second run is a no-op", async () => {
    const kernel = open(openMemorySqliteKernel<unknown>());
    assert.deepEqual((await migrateChatDatabase({ kernel })).applied, CHAT_MIGRATIONS.map((step) => step.id));
    assert.deepEqual(await listTables({ kernel }), [
      "ai_chat_messages",
      "ai_chats",
      "assistant_agent_sessions",
      "assistant_conversation_tool_approvals",
      "assistant_run_attempts",
      "tovu_chat_migrations",
    ]);
    assert.deepEqual((await migrateChatDatabase({ kernel })).applied, []);
  });

  test("SQLite (chat.db): an existing file made by the old bootstrap is adopted as it is", async () => {
    const db = openChatDb({ filePath: ":memory:" });
    db.prepare("INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, created_at, updated_at) VALUES ('c1', 'ws', 'user', 'u', 1, 1)").run();
    const kernel = sqliteKernel<unknown>({ source: db });
    const before = await readSchemaShape({ kernel }, { exclude: ["tovu_chat_migrations"] });
    await migrateChatDatabase({ kernel });
    assert.deepEqual(await readSchemaShape({ kernel }, { exclude: ["tovu_chat_migrations"] }), before);
    const [{ n }] = await kernel.query<{ n: number }>(sql`SELECT count(*) AS n FROM ai_chats`);
    assert.equal(n, 1);
    db.close();
  });
});
