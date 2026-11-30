import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import Database from "better-sqlite3";
import { CHAT_HISTORY_DDL, createChatHistoryStore } from "@jini-ai/chat/store/sqlite";
import { activeRunIndexStatement } from "../../../platform/db/migrations/chat/0003_active_run_index.js";
import { chatPinnedStatements } from "../../../platform/db/migrations/chat/0004_chat_pinned.js";
import { CHAT_MIGRATIONS } from "../../../platform/db/migrations/index.js";

/**
 * @file Guards the one hazard created by copying Jini's chat-history DDL into a Tovu migration
 * instead of letting Jini create the tables: silent drift.
 *
 * Migration `0023` explains why the copy exists: the host owns its database and migrations, and
 * a second migrator would bypass Tovu's snapshot and backup tooling. The
 * cost of that choice is that the schema now has two spellings, and nothing in the type system
 * notices when a Jini upgrade changes one of them. A drifted column would not fail loudly: the
 * Jini store would simply query a column Tovu's table does not have, at runtime, in production.
 *
 * These tests compare the frozen baseline plus its registered forward index migration against the
 * package constant structurally rather than by string equality. The C3 source-hash fixture separately
 * forbids every byte change to applied migration files, including comments. A mismatch rejects the
 * new package release; applied history must never be rewritten to match it.
 */

const MIGRATION_PATH = join(process.cwd(), "apps/website/src/platform/db/drizzle/0023_ai_chat_history.sql");

/**
 * Reduces DDL to its comparable shape: comments stripped, drizzle's statement markers removed,
 * whitespace collapsed, lowercased. What survives is exactly the set of characters SQLite acts on.
 */
function normalizeDdl(sql: string): string {
  return sql
    .replace(/^\s*--.*$/gm, "")
    .replace(/-->\s*statement-breakpoint/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Apply the existing host-owned forward steps (0003 active-run index, 0004 pinned column and
 *  cleanup index) without rewriting the frozen baseline. */
function migratedChatHistoryDdl(): string {
  const forward = [activeRunIndexStatement({ dialect: "sqlite" }, {}), ...chatPinnedStatements({ dialect: "sqlite" }, {})];
  return `${normalizeDdl(readFileSync(MIGRATION_PATH, "utf8"))}\n${forward.map(statement => `${statement};`).join("\n")}`;
}

/** Applies a DDL blob to a fresh in-memory database and returns its resulting shape. */
function schemaShapeOf(ddl: string): { tables: string[]; columns: Record<string, string[]>; indexes: string[] } {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(ddl);
  const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`).all() as { name: string }[])
    .map((r) => r.name)
    .filter((name) => !name.startsWith("sqlite_"));
  const columns: Record<string, string[]> = {};
  for (const table of tables) {
    columns[table] = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number }[])
      .map((c) => `${c.name}:${c.type}:${c.notnull}`)
      .sort();
  }
  const indexes = (db.prepare(`SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[])
    .map((r) => r.name);
  db.close();
  return { tables, columns, indexes };
}

describe("ai_chats DDL parity with @jini-ai/chat/store/sqlite", () => {
  it("produces the identical schema to CHAT_HISTORY_DDL", () => {
    assert.ok(CHAT_MIGRATIONS.some(step => step.id === "0003_active_run_index"), "the forward index step must remain registered");
    assert.ok(CHAT_MIGRATIONS.some(step => step.id === "0004_chat_pinned"), "the forward pinned-column step must remain registered");
    assert.deepEqual(
      schemaShapeOf(migratedChatHistoryDdl()),
      schemaShapeOf(CHAT_HISTORY_DDL),
      "chat migration history has drifted from @jini-ai/chat/store/sqlite's CHAT_HISTORY_DDL — reject the package release; commission a forward migration separately, never edit migration 0023",
    );
  });

  it("creates tables the Jini store can actually query", () => {
    // Structural equality above would still pass if both sides were wrong together. This runs the
    // real store against the real migration, which is the property that actually matters.
    const db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    db.exec(migratedChatHistoryDdl());
    const store = createChatHistoryStore({ db: db, scope: {
      scopeId: "workspace-local",
      ownerKind: "user",
      ownerId: "u1",
    }, clock: { nowMs: () => Date.now() } });
    return (async () => {
      await store.create({ id: "c1", title: "Parity check" });
      await store.appendMessage({ conversationId: "c1", message: { id: "m1", role: "user", content: "hello" } });
      const listed = await store.list();
      assert.equal(listed.length, 1);
      assert.equal(listed[0]?.messageCount, 1);
      db.close();
    })();
  });

  it("enforces the cascade the migration declares", () => {
    const db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    db.exec(migratedChatHistoryDdl());
    const store = createChatHistoryStore({ db: db, scope: {
      scopeId: "workspace-local",
      ownerKind: "user",
      ownerId: "u1",
    }, clock: { nowMs: () => Date.now() } });
    return (async () => {
      await store.create({ id: "c1" });
      await store.appendMessage({ conversationId: "c1", message: { id: "m1", role: "user", content: "hello" } });
      await store.delete({ id: "c1" });
      const orphans = db.prepare(`SELECT COUNT(*) AS n FROM ai_chat_messages`).get() as { n: number };
      assert.equal(orphans.n, 0, "messages outlived their conversation — is foreign_keys ON?");
      db.close();
    })();
  });
});
