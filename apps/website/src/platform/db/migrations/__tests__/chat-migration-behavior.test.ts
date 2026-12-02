import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";

import type { KyselyKernel } from "@jini-ai/db/kernel";
import { openPgliteKernel } from "../../kernel/drivers/pglite.js";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { activeRunIndex } from "../chat/0003_active_run_index.js";
import { chatBaseline } from "../chat/0000_chat_baseline.js";
import { sqliteChatTables } from "../chat/0001_sqlite_chat_tables.js";
import { durableRunAttempts } from "../chat/0002_durable_run_attempts.js";
import type { MigrationContext } from "@jini-ai/core/contracts/storage";

/** These steps take no backup and report nothing, so the runner's context is inert here. */
const migrationContext: MigrationContext = { note: () => {} };

const cases = [
  { name: "SQLite", prefix: "", open: () => openMemorySqliteKernel<unknown>(), step: sqliteChatTables("sqlite-literal") },
  { name: "PGlite", prefix: "ai_chat.", open: () => openPgliteKernel<unknown>(), step: chatBaseline("postgres-literal") },
] as const;

for (const fixture of cases) {
  // F4.4/F6.3: valid sibling fields ensure the named CHECK, FK or composite key is the sole failing guard.
  // Mutations: INTEGER for PG epoch times; omit defaults/CHECK/UNIQUE/CASCADE; shorten approval's key.
  test(`${fixture.name} chat migration preserves milliseconds, defaults, ownership constraints and child cascades`, async () => {
    const kernel: KyselyKernel<unknown> = fixture.open();
    const t = (name: string) => sql.table(`${fixture.prefix}${name}`);
    const constraint = fixture.name === "SQLite" ? { code: "SQLITE_CONSTRAINT_CHECK" } : { code: "23514" };
    const unique = fixture.name === "SQLite" ? { code: "SQLITE_CONSTRAINT_UNIQUE" } : { code: "23505" };
    const foreignKey = fixture.name === "SQLite" ? { code: "SQLITE_CONSTRAINT_FOREIGNKEY" } : { code: "23503" };
    try {
      await fixture.step.up(kernel, migrationContext);
      const addChat = (id: string, owner: string, titleSource?: string) => kernel.execute(sql`
        INSERT INTO ${t("ai_chats")} (id, scope_id, owner_kind, owner_id, title, title_source, created_at, updated_at, expires_at)
        VALUES (${id}, 'workspace-a', ${owner}, 'owner-a', 'café chat', ${titleSource ?? "manual"}, 1790000000123, 1790000000456, 1790000000789)`);
      await addChat("parent", "user");
      await kernel.execute(sql`INSERT INTO ${t("ai_chats")} (id, scope_id, owner_kind, owner_id, created_at, updated_at)
        VALUES ('sibling', 'workspace-b', 'guest', 'owner-b', 1790000000999, 1790000000999)`);
      assert.deepEqual(await kernel.query(sql`SELECT id, scope_id, owner_kind, owner_id, title, title_source, created_at, updated_at, expires_at
        FROM ${t("ai_chats")} ORDER BY id`), [
        { id: "parent", scope_id: "workspace-a", owner_kind: "user", owner_id: "owner-a", title: "café chat", title_source: "manual", created_at: 1790000000123, updated_at: 1790000000456, expires_at: 1790000000789 },
        { id: "sibling", scope_id: "workspace-b", owner_kind: "guest", owner_id: "owner-b", title: null, title_source: "fallback", created_at: 1790000000999, updated_at: 1790000000999, expires_at: null },
      ]);
      await assert.rejects(addChat("invalid-owner", "robot"), constraint);
      await assert.rejects(addChat("invalid-title-source", "user", "automatic"), constraint);
      await addChat("generated", "guest", "generated");

      const message = (id: string, parent: string, role: string, position: number) => kernel.execute(sql`
        INSERT INTO ${t("ai_chat_messages")} (id, conversation_id, role, content, position, created_at, started_at, ended_at)
        VALUES (${id}, ${parent}, ${role}, 'stored message', ${position}, 1790000000123, 1790000000456, 1790000000789)`);
      await message("message-parent", "parent", "assistant", 7);
      await message("message-sibling", "sibling", "user", 7);
      assert.deepEqual(await kernel.query(sql`SELECT id, created_at, started_at, ended_at FROM ${t("ai_chat_messages")} WHERE id = 'message-parent'`),
        [{ id: "message-parent", created_at: 1790000000123, started_at: 1790000000456, ended_at: 1790000000789 }]);
      await assert.rejects(message("duplicate-position", "parent", "user", 7), unique);
      await assert.rejects(message("orphan-message", "missing", "user", 8), foreignKey);
      await assert.rejects(message("invalid-role", "parent", "system", 8), constraint);

      const session = (parent: string, agent: string) => kernel.execute(sql`INSERT INTO ${t("assistant_agent_sessions")}
        VALUES (${parent}, ${agent}, 'opaque-session', 1790000000123)`);
      await session("parent", "agent-a");
      await session("parent", "agent-b");
      await session("sibling", "agent-a");
      // SQLite reports PRIMARYKEY for the composite primary key, unlike UNIQUE position above.
      const primary = fixture.name === "SQLite" ? { code: "SQLITE_CONSTRAINT_PRIMARYKEY" } : { code: "23505" };
      await assert.rejects(session("parent", "agent-a"), primary);
      await assert.rejects(session("missing", "agent-a"), foreignKey);
      const approval = (parent: string, principal: string, connection: string, tool: string) => kernel.execute(sql`
        INSERT INTO ${t("assistant_conversation_tool_approvals")} VALUES (${parent}, ${principal}, ${connection}, ${tool}, 'fingerprint', '2026-10-04T00:00:00.000Z')`);
      await approval("parent", "principal-a", "connection-a", "read");
      await approval("parent", "principal-b", "connection-a", "read");
      await approval("parent", "principal-a", "connection-b", "read");
      await approval("parent", "principal-a", "connection-a", "write");
      await approval("sibling", "principal-a", "connection-a", "read");
      await assert.rejects(approval("parent", "principal-a", "connection-a", "read"), primary);
      await assert.rejects(approval("missing", "principal-a", "connection-a", "read"), foreignKey);
      assert.deepEqual(await kernel.query(sql`SELECT conversation_id, agent_id, session_id, updated_at FROM ${t("assistant_agent_sessions")}
        WHERE conversation_id = 'parent' ORDER BY agent_id`), [
        { conversation_id: "parent", agent_id: "agent-a", session_id: "opaque-session", updated_at: 1790000000123 },
        { conversation_id: "parent", agent_id: "agent-b", session_id: "opaque-session", updated_at: 1790000000123 },
      ]);
      assert.deepEqual(await kernel.query(sql`SELECT principal_id, connection_id, tool_name FROM ${t("assistant_conversation_tool_approvals")}
        WHERE conversation_id = 'parent' ORDER BY principal_id, connection_id, tool_name`), [
        { principal_id: "principal-a", connection_id: "connection-a", tool_name: "read" },
        { principal_id: "principal-a", connection_id: "connection-a", tool_name: "write" },
        { principal_id: "principal-a", connection_id: "connection-b", tool_name: "read" },
        { principal_id: "principal-b", connection_id: "connection-a", tool_name: "read" },
      ]);
      await kernel.execute(sql`DELETE FROM ${t("ai_chats")} WHERE id = 'parent'`);
      assert.deepEqual(await kernel.query(sql`SELECT id, conversation_id, content FROM ${t("ai_chat_messages")}`),
        [{ id: "message-sibling", conversation_id: "sibling", content: "stored message" }]);
      assert.deepEqual(await kernel.query(sql`SELECT conversation_id, agent_id FROM ${t("assistant_agent_sessions")}`),
        [{ conversation_id: "sibling", agent_id: "agent-a" }]);
      assert.deepEqual(await kernel.query(sql`SELECT conversation_id, principal_id, connection_id, tool_name FROM ${t("assistant_conversation_tool_approvals")}`),
        [{ conversation_id: "sibling", principal_id: "principal-a", connection_id: "connection-a", tool_name: "read" }]);
      if (fixture.name === "SQLite") {
        await fixture.step.up(kernel, migrationContext);
        assert.deepEqual(await kernel.query(sql`SELECT id FROM ai_chats ORDER BY id`), [{ id: "generated" }, { id: "sibling" }]);
      }
    } finally {
      await kernel.close();
    }
  });
}

test("Postgres chat baseline performs no work on SQLite", async () => {
  const kernel = openMemorySqliteKernel<unknown>();
  try {
    await chatBaseline("ignored-pg").up(kernel, migrationContext);
    assert.deepEqual(await kernel.query(sql`SELECT name FROM sqlite_master WHERE type = 'table'`), []);
    await sqliteChatTables("sqlite-checksum").up(kernel, migrationContext);
    assert.deepEqual(await kernel.query(sql`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`), [
      { name: "ai_chat_messages" }, { name: "ai_chats" }, { name: "assistant_agent_sessions" }, { name: "assistant_conversation_tool_approvals" },
    ]);
  } finally {
    await kernel.close();
  }
});

test("SQLite chat step performs no work on Postgres and baseline failure preserves pre-existing tables", async () => {
  const kernel = openPgliteKernel<unknown>();
  try {
    await sqliteChatTables("ignored-sqlite").up(kernel, migrationContext);
    assert.deepEqual(await kernel.query(sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`), []);
    await kernel.execute(sql`CREATE SCHEMA ai_chat`);
    await kernel.execute(sql`CREATE TABLE ai_chat.ai_chat_messages (payload text)`);
    await kernel.execute(sql`INSERT INTO ai_chat.ai_chat_messages VALUES ('pre-existing message')`);
    await assert.rejects(kernel.transaction(() => chatBaseline("conflict").up(kernel, migrationContext)), { code: "42P07" });
    assert.deepEqual(await kernel.query(sql`SELECT tablename FROM pg_tables WHERE schemaname = 'ai_chat' ORDER BY tablename`),
      [{ tablename: "ai_chat_messages" }]);
    assert.deepEqual(await kernel.query(sql`SELECT * FROM ai_chat.ai_chat_messages`), [{ payload: "pre-existing message" }]);
  } finally {
    await kernel.close();
  }
});

// F6.2/F6.3: a partially initialized legacy table must surface the DDL error, not report adoption.
test("SQLite chat migration propagates an incompatible existing table error without losing its rows", async () => {
  const kernel = openMemorySqliteKernel<unknown>();
  try {
    await kernel.execute(sql`CREATE TABLE ai_chats (id text PRIMARY KEY, payload text)`);
    await kernel.execute(sql`INSERT INTO ai_chats VALUES ('legacy', 'retain this row')`);
    await assert.rejects(kernel.transaction(() => sqliteChatTables("conflict").up(kernel, migrationContext)), /no such column: scope_id/);
    assert.deepEqual(await kernel.query(sql`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`), [{ name: "ai_chats" }]);
    assert.deepEqual(await kernel.query(sql`SELECT * FROM ai_chats`), [{ id: "legacy", payload: "retain this row" }]);
  } finally {
    await kernel.close();
  }
});

for (const fixture of cases) {
  test(`${fixture.name} active-run index is added idempotently through the migration step`, async () => {
    const kernel: KyselyKernel<unknown> = fixture.open();
    try {
      await fixture.step.up(kernel, migrationContext);
      const step = activeRunIndex({ checksum: 'new-index' });
      await step.up(kernel, migrationContext);
      await step.up(kernel, migrationContext);
      const rows = fixture.name === 'SQLite'
        ? await kernel.query(sql`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_ai_chat_messages_active'`)
        : await kernel.query(sql`SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'ai_chat' AND indexname = 'idx_ai_chat_messages_active'`);
      assert.deepEqual(rows, [{ name: 'idx_ai_chat_messages_active' }]);
    } finally { await kernel.close(); }
  });
}

for (const fixture of cases) {
  test(`${fixture.name} durable attempts preserve defaults, recovery metadata and millisecond times across reapplication`, async () => {
    const kernel: KyselyKernel<unknown> = fixture.open();
    const chats = sql.table(`${fixture.prefix}ai_chats`);
    const messages = sql.table(`${fixture.prefix}ai_chat_messages`);
    const attempts = sql.table(`${fixture.prefix}assistant_run_attempts`);
    try {
      await fixture.step.up(kernel, migrationContext);
      const step = durableRunAttempts({ checksum: "durable-literal" });
      assert.equal(step.id, "0002_durable_run_attempts");
      assert.equal(step.checksum, "durable-literal");
      await step.up(kernel, migrationContext);
      await kernel.execute(sql`INSERT INTO ${chats} (id, scope_id, owner_kind, owner_id, created_at, updated_at)
        VALUES ('chat', 'workspace', 'user', 'owner', 1790000000123, 1790000000456)`);
      await kernel.execute(sql`INSERT INTO ${messages} (id, conversation_id, role, content, position, created_at)
        VALUES ('answer', 'chat', 'assistant', 'partial answer', 0, 1790000000123)`);
      await kernel.execute(sql`INSERT INTO ${attempts} (message_id, engine, accepted_json, attempt_started_at, last_progress_at)
        VALUES ('answer', 'local', '{"prompt":"continue"}', 1790000000123, 1790000000456)`);
      const defaults = {
        message_id: "answer", engine: "local", accepted_json: '{"prompt":"continue"}',
        recovery_count: 0, recovery_deadline: null, recovery_elapsed_ms: 0,
        attempt_started_at: 1790000000123, last_progress_at: 1790000000456,
        cancel_reason: null, session_id: null, session_confirmed: 0,
        child_pid: null, child_started_at: null, attempt_base_json: "[]",
      };
      assert.deepEqual(await kernel.query(sql`SELECT * FROM ${attempts} WHERE message_id = 'answer'`), [defaults]);
      await kernel.execute(sql`UPDATE ${attempts} SET recovery_count = 2, recovery_deadline = 1790000300123,
        recovery_elapsed_ms = 6543, session_id = 'native-session', session_confirmed = 1,
        child_pid = 4321, child_started_at = '2026-10-04T00:00:00.000Z', cancel_reason = 'shutdown',
        attempt_base_json = '[{"kind":"text","text":"saved progress"}]' WHERE message_id = 'answer'`);
      await step.up(kernel, migrationContext);
      assert.deepEqual(await kernel.query(sql`SELECT * FROM ${attempts} WHERE message_id = 'answer'`), [{
        ...defaults, recovery_count: 2, recovery_deadline: 1790000300123, recovery_elapsed_ms: 6543,
        session_id: "native-session", session_confirmed: 1, child_pid: 4321,
        child_started_at: "2026-10-04T00:00:00.000Z", cancel_reason: "shutdown",
        attempt_base_json: '[{"kind":"text","text":"saved progress"}]',
      }]);
    } finally { await kernel.close(); }
  });

  test(`${fixture.name} durable attempts reject orphans and duplicates and cascade only with their own conversation`, async () => {
    const kernel: KyselyKernel<unknown> = fixture.open();
    const chats = sql.table(`${fixture.prefix}ai_chats`);
    const messages = sql.table(`${fixture.prefix}ai_chat_messages`);
    const attempts = sql.table(`${fixture.prefix}assistant_run_attempts`);
    try {
      await fixture.step.up(kernel, migrationContext);
      await durableRunAttempts({ checksum: "durable-constraints" }, {}).up(kernel, migrationContext);
      await kernel.execute(sql`INSERT INTO ${chats} (id, scope_id, owner_kind, owner_id, created_at, updated_at)
        VALUES ('first', 'workspace', 'user', 'owner', 100, 100), ('second', 'workspace', 'guest', 'other', 200, 200)`);
      await kernel.execute(sql`INSERT INTO ${messages} (id, conversation_id, role, content, position, created_at)
        VALUES ('answer-first', 'first', 'assistant', 'first answer', 0, 100),
          ('answer-second', 'second', 'assistant', 'second answer', 0, 200)`);
      await kernel.execute(sql`INSERT INTO ${attempts} (message_id, engine, accepted_json, attempt_started_at, last_progress_at)
        VALUES ('answer-first', 'local', '{"prompt":"first"}', 100, 101),
          ('answer-second', 'remote', '{"prompt":"second"}', 200, 201)`);
      const before = [
        { message_id: "answer-first", engine: "local", accepted_json: '{"prompt":"first"}' },
        { message_id: "answer-second", engine: "remote", accepted_json: '{"prompt":"second"}' },
      ];
      assert.deepEqual(await kernel.query(sql`SELECT message_id, engine, accepted_json FROM ${attempts} ORDER BY message_id`), before);
      await assert.rejects(kernel.execute(sql`INSERT INTO ${attempts}
        (message_id, engine, accepted_json, attempt_started_at, last_progress_at) VALUES ('absent', 'local', '{}', 300, 301)`),
        fixture.name === "SQLite"
          ? { code: "SQLITE_CONSTRAINT_FOREIGNKEY", message: /FOREIGN KEY constraint failed/ }
          : { code: "23503", message: /violates foreign key constraint/ });
      await assert.rejects(kernel.execute(sql`INSERT INTO ${attempts}
        (message_id, engine, accepted_json, attempt_started_at, last_progress_at) VALUES ('answer-first', 'local', '{}', 300, 301)`),
        fixture.name === "SQLite"
          ? { code: "SQLITE_CONSTRAINT_PRIMARYKEY", message: /UNIQUE constraint failed: assistant_run_attempts.message_id/ }
          : { code: "23505", message: /duplicate key value violates unique constraint/ });
      assert.deepEqual(await kernel.query(sql`SELECT message_id, engine, accepted_json FROM ${attempts} ORDER BY message_id`), before);
      await kernel.execute(sql`DELETE FROM ${chats} WHERE id = 'first'`);
      assert.deepEqual(await kernel.query(sql`SELECT message_id, engine, accepted_json FROM ${attempts}`), [
        { message_id: "answer-second", engine: "remote", accepted_json: '{"prompt":"second"}' },
      ]);
      await kernel.execute(sql`DELETE FROM ${messages} WHERE id = 'answer-second'`);
      assert.deepEqual(await kernel.query(sql`SELECT message_id FROM ${attempts}`), []);
    } finally { await kernel.close(); }
  });
}

test("SQLite active-run probes use the covering partial index and return only queued or running assistant messages", async () => {
  const kernel = openMemorySqliteKernel<unknown>();
  try {
    await sqliteChatTables("active-probe-tables").up(kernel, migrationContext);
    await activeRunIndex({ checksum: "active-probe-index" }, {}).up(kernel, migrationContext);
    await kernel.execute(sql`INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, created_at, updated_at)
      VALUES ('chat', 'workspace', 'user', 'owner', 100, 100)`);
    await kernel.execute(sql`INSERT INTO ai_chat_messages (id, conversation_id, role, content, run_status, position, created_at)
      VALUES ('queued', 'chat', 'assistant', 'queued content', 'queued', 0, 100),
        ('running', 'chat', 'assistant', 'running content', 'running', 1, 101),
        ('finished', 'chat', 'assistant', 'finished content', 'succeeded', 2, 102),
        ('user-queued', 'chat', 'user', 'user content', 'queued', 3, 103),
        ('no-status', 'chat', 'assistant', 'idle content', NULL, 4, 104)`);
    assert.deepEqual(await kernel.query(sql`SELECT name, partial FROM pragma_index_list('ai_chat_messages')
      WHERE name = 'idx_ai_chat_messages_active'`), [{ name: "idx_ai_chat_messages_active", partial: 1 }]);
    assert.deepEqual(await kernel.query(sql`SELECT name FROM pragma_index_info('idx_ai_chat_messages_active') ORDER BY seqno`),
      [{ name: "role" }, { name: "run_status" }, { name: "id" }]);
    // Force this index so losing either active status makes SQLite refuse the probe plan.
    const probe = sql`SELECT id FROM ai_chat_messages INDEXED BY idx_ai_chat_messages_active
      WHERE role = 'assistant' AND run_status IN ('queued', 'running') ORDER BY id`;
    const plan = await kernel.query<{ detail: string }>(sql`EXPLAIN QUERY PLAN ${probe}`);
    assert.equal(plan.some(row => row.detail.includes("USING COVERING INDEX idx_ai_chat_messages_active")), true);
    assert.deepEqual(await kernel.query(probe), [{ id: "queued" }, { id: "running" }]);
  } finally { await kernel.close(); }
});
