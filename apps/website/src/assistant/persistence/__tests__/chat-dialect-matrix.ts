import { after, before, describe } from "node:test";

import { sql } from "kysely";
import pg from "pg";
import { openPostgresKernel } from "@jini-ai/db/kernel/postgres";
import { openPgliteKernel } from "@jini-ai/db/kernel/pglite";
import { sqliteKernel } from "@jini-ai/db/kernel/sqlite";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import type { StorageDialect } from "@jini-ai/core/contracts/storage";
import { PGlite } from "@electric-sql/pglite";

import { type ChatDatabase, type ChatKernel, pgChatKernel } from "#src/platform/db/chat-kernel";
import { heldUntil } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { migrateChatDatabase } from "#src/platform/db/migrations/index";
import { openChatDb } from "#src/platform/db/sqlite/chat-db";

/**
 * @file `kernel/__tests__/dialect-matrix.ts`'s `describeEachDialect` for the CHAT database: one suite
 * on SQLite (a fresh `:memory:` `chat.db` per make, opened by `openChatDb` itself: every chat table,
 * foreign keys on) and PGlite (one instance per file, migrated by `migrateChatDatabase` into the
 * `ai_chat` schema and reached through `pgChatKernel`, as a site's store does; every chat table
 * emptied per make). Same rules as the content matrix: make before use, tests in
 * sequence.
 */

let sharedPg: KyselyKernel<unknown> | undefined;
let migrated: Promise<unknown> | undefined;
let sharedRealPg: KyselyKernel<unknown> | undefined;
let realPgMigrated: Promise<unknown> | undefined;
let realPgReady: Promise<void> | undefined;

/** Explicit acceptance only: a real server, guarded by a disposable database-name prefix. */
function emptiedPostgresChatKernel(): ChatKernel {
  const connectionString = process.env.TOVU_CHAT_TEST_POSTGRES_URL;
  if (!connectionString || !/^jini_chat_test_/.test(new URL(connectionString).pathname.slice(1))) {
    throw new Error("TOVU_CHAT_TEST_POSTGRES_URL must name a disposable jini_chat_test_* database");
  }
  if (sharedRealPg === undefined) {
    sharedRealPg = openPostgresKernel<unknown>({ pg, connectionString });
    realPgMigrated = migrateChatDatabase({ kernel: sharedRealPg });
  }
  const base = sharedRealPg;
  const pending = (realPgMigrated as Promise<unknown>).then(() =>
    base.execute(sql`TRUNCATE ai_chat.ai_chats, ai_chat.ai_chat_messages, ai_chat.assistant_agent_sessions, ai_chat.assistant_conversation_tool_approvals CASCADE`)
  );
  pending.catch(() => {});
  realPgReady = pending;
  return heldUntil(pgChatKernel({ kernel: base }), pending);
}

/** Real-Postgres sections share one `TOVU_CHAT_TEST_POSTGRES_URL` database and TRUNCATE every chat
 *  table per make, so two test processes on that database wiped each other's rows mid-test
 *  (combine-10 A7). Each section holds this session-level advisory lock on its own connection, so
 *  sections run one at a time across processes; PGlite and SQLite stay per-process and unlocked. */
const REAL_POSTGRES_CHAT_LOCK = 7_402_311;

export async function holdRealPostgresChatDatabase(
  { connectionString }: { connectionString: string },
  _optional = {}
): Promise<{ release: () => Promise<void> }> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  await client.query("SELECT pg_advisory_lock($1)", [REAL_POSTGRES_CHAT_LOCK]);
  return { release: () => client.query("SELECT pg_advisory_unlock($1)", [REAL_POSTGRES_CHAT_LOCK]).then(() => undefined).finally(() => client.end()) };
}

/** A fresh in-memory SQLite `chat.db` behind its kernel. */
export function freshSqliteChatKernel(): ChatKernel {
  return sqliteKernel<ChatDatabase>({ source: openChatDb({ filePath: ":memory:" }) });
}

/** The file's shared PGlite chat kernel, with every chat table emptied before its first call. */
export function emptiedPgChatKernel(): ChatKernel {
  if (sharedPg === undefined) {
    sharedPg = openPgliteKernel<unknown>({ PGlite });
    migrated = migrateChatDatabase({ kernel: sharedPg });
  }
  const base = sharedPg;
  const pending = (migrated as Promise<unknown>).then(() =>
    base.execute(sql`TRUNCATE ai_chat.ai_chats, ai_chat.ai_chat_messages, ai_chat.assistant_agent_sessions, ai_chat.assistant_conversation_tool_approvals CASCADE`)
  );
  pending.catch(() => {});
  return heldUntil(pgChatKernel({ kernel: base }), pending);
}

export function describeEachChatDialect<R>(
  title: string,
  make: (kernel: ChatKernel) => R,
  body: (make: () => R, dialect: StorageDialect) => void
): void {
  describe(`${title} [sqlite]`, () => body(() => make(freshSqliteChatKernel()), "sqlite"));
  describe(`${title} [pglite]`, () => {
    after(async () => {
      await sharedPg?.close();
      sharedPg = undefined;
      migrated = undefined;
    });
    body(() => make(emptiedPgChatKernel()), "postgres");
  });
  if (process.env.TOVU_CHAT_TEST_POSTGRES_URL !== undefined) {
    describe(`${title} [real postgres]`, () => {
      let held: { release: () => Promise<void> } | undefined;
      before(async () => {
        held = await holdRealPostgresChatDatabase({ connectionString: process.env.TOVU_CHAT_TEST_POSTGRES_URL as string });
      });
      after(async () => {
        const kernel = sharedRealPg;
        const ready = realPgReady;
        sharedRealPg = undefined;
        realPgMigrated = undefined;
        realPgReady = undefined;
        try {
          // A test can build a store and mock all its reads. Its lazy reset still owns the pool.
          await ready;
        } finally {
          try {
            await kernel?.close();
          } finally {
            await held?.release();
          }
        }
      });
      body(() => make(emptiedPostgresChatKernel()), "postgres");
    });
  }
}
