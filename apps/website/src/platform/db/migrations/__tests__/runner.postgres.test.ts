import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { sql } from "kysely";

import { dropDatabase, freshPostgresDatabase } from "../../__tests__/postgres-database.js";

import { openPostgresKernel } from "../../kernel/drivers/postgres.js";
import { collectCoreTables } from "../../migration/manifest.js";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { CONTENT_MIGRATIONS } from "../index.js";
import { assertCurrentHistory } from "./history-parity.fixture.js";

/**
 * @file The complete content and chat histories on REAL Postgres. The shared ledger assertions
 * also run on SQLite and PGlite; runner-locks.postgres.test.ts observes real lock contention.
 * Needs the local server (`pg_ctl -D /usr/local/var/postgresql@14 start`);
 * fails, never skips, when it is down.
 */

let baseline: KyselyKernel<unknown>;

before(() => {
  baseline = openPostgresKernel<unknown>({ connectionString: freshPostgresDatabase("tovu_migrations_pg_baseline") });
});

after(async () => {
  await baseline?.close();
  dropDatabase({ database: "tovu_migrations_pg_baseline" });
});

test("the content history through the current head applies on real Postgres", async () => {
  await assertCurrentHistory({ kernel: baseline, history: "content" });
  const [busyIndex] = await baseline.query<{ indexdef: string }>(sql`SELECT indexdef FROM pg_indexes
    WHERE schemaname = current_schema() AND indexname = 'idx_newsletter_campaigns_status'`);
  assert.match(busyIndex!.indexdef, /ON .*newsletter_campaigns USING btree \(workspace_id, status\)/);
  const [{ n }] = await baseline.query<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND left(table_name, 14) <> '_vault_backup_'`
  );
  const nonCoreTables = [
    "post_search_document", "tovu_migrations", "site_consent_revisions", "site_consent_heads",
    "mail_send_ledger", "mail_suppression", "mail_feedback_inbox", "mail_capture",
    "mail_activity_attempts", "mail_suppression_removals", "domain_binding", "search_index_state",
    "search_index_watermarks", "search_index_targets", "search_index_retired",
  ];
  assert.equal(n, collectCoreTables().length + nonCoreTables.length, "declared content tables plus search document, ledger and TS-only tables; 0035's member_external_identities is already core");
  // 0044 adds agent_pause_holds and 0048 adds blob_gc_journal to the 97 tables through 0041_owner_passkeys.
  assert.equal(n, 99, "99 tables through 0051_postgres_bigint_counters: widening counters adds no tables");
  assert.deepEqual(await baseline.query(sql`SELECT udt_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'publish_history' AND column_name = 'config_fields_json'`), [{ udt_name: "jsonb" }]);
  const [{ cfg }] = await baseline.query<{ cfg: number }>(sql`SELECT count(*)::int AS cfg FROM pg_ts_config WHERE cfgname = 'tovu_search'`);
  assert.equal(cfg, 1);
});

test("the chat history lands in ai_chat with its own ledger there; public gets no chat table", async () => {
  await assertCurrentHistory({ kernel: baseline, history: "chat" });
  const [busyIndex] = await baseline.query<{ indexdef: string }>(sql`SELECT indexdef FROM pg_indexes
    WHERE schemaname = 'ai_chat' AND indexname = 'idx_ai_chat_messages_active'`);
  assert.match(busyIndex!.indexdef, /ON ai_chat.ai_chat_messages USING btree \(role, run_status, id\) WHERE/);
  assert.match(busyIndex!.indexdef, /'queued'.*'running'/);
  const rows = await baseline.query<{ schema: string; name: string }>(
    sql`SELECT table_schema AS schema, table_name AS name FROM information_schema.tables
        WHERE table_name IN ('ai_chats', 'ai_chat_messages', 'assistant_agent_sessions', 'assistant_conversation_tool_approvals', 'assistant_run_attempts', 'tovu_chat_migrations')
        ORDER BY table_name`
  );
  assert.deepEqual(rows, [
    { schema: "ai_chat", name: "ai_chat_messages" },
    { schema: "ai_chat", name: "ai_chats" },
    { schema: "ai_chat", name: "assistant_agent_sessions" },
    { schema: "ai_chat", name: "assistant_conversation_tool_approvals" },
    { schema: "ai_chat", name: "assistant_run_attempts" },
    { schema: "ai_chat", name: "tovu_chat_migrations" },
  ]);
  const contentSteps = await baseline.query<{ id: string }>(sql`SELECT id FROM tovu_migrations ORDER BY id`);
  assert.deepEqual(contentSteps.map(({ id }) => id), CONTENT_MIGRATIONS.map(({ id }) => id).sort(), "the content ledger holds exactly the current content steps, without chat steps");
});
