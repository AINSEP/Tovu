import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { sql } from "kysely";
import { sqliteKernel } from "@jini-ai/db/kernel/sqlite";

import { AI_CHAT_SCHEMA, chatKernel, pgChatKernel, type ChatDatabase } from "../chat-kernel.js";
import { openPgliteKernel } from "../kernel/drivers/pglite.js";

test("chatKernel preserves a supplied kernel and shares the native-handle cache across connection wrappers", () => {
  const first = new Database(":memory:");
  const second = new Database(":memory:");
  try {
    const kernel = chatKernel({ store: first });
    assert.equal(kernel, sqliteKernel<ChatDatabase>({ source: first }));
    assert.equal(chatKernel({ store: { $client: first } }, {}), kernel);
    assert.equal(chatKernel({ store: kernel }), kernel);
    assert.equal(chatKernel({ store: kernel }, {}), kernel);
    assert.notEqual(chatKernel({ store: second }), kernel);
  } finally {
    first.close();
    second.close();
  }
});

test("chatKernel views join the same SQLite transaction and roll back writes from both views", async () => {
  const source = new Database(":memory:");
  try {
    const native = chatKernel({ store: source });
    const wrapped = chatKernel({ store: { $client: source } }, {});
    await native.execute(sql`CREATE TABLE chat_probe (id text PRIMARY KEY, body text NOT NULL)`);
    await native.execute(sql`INSERT INTO chat_probe VALUES ('kept', 'committed before transaction')`);
    await assert.rejects(native.transaction(async () => {
      await native.execute(sql`INSERT INTO chat_probe VALUES ('native', 'first view')`);
      await wrapped.transaction(async () => {
        await wrapped.execute(sql`INSERT INTO chat_probe VALUES ('wrapped', 'second view')`);
      });
      assert.deepEqual(await wrapped.query(sql`SELECT id, body FROM chat_probe ORDER BY id`), [
        { id: "kept", body: "committed before transaction" },
        { id: "native", body: "first view" },
        { id: "wrapped", body: "second view" },
      ]);
      throw new Error("abort both chat views");
    }), { name: "Error", message: "abort both chat views" });
    assert.deepEqual(source.prepare("SELECT id, body FROM chat_probe").all(), [
      { id: "kept", body: "committed before transaction" },
    ]);
  } finally {
    source.close();
  }
});

test("pgChatKernel selects and updates ai_chat tables while public and chat namesakes stay unchanged", async () => {
  const kernel = openPgliteKernel<unknown>();
  try {
    assert.equal(AI_CHAT_SCHEMA, "ai_chat");
    await kernel.execute(sql`CREATE SCHEMA ai_chat`);
    await kernel.execute(sql`CREATE SCHEMA chat`);
    for (const schema of ["public", "chat", "ai_chat"]) {
      await kernel.execute(sql`CREATE TABLE ${sql.id(schema, "ai_chats")} (id text PRIMARY KEY, title text NOT NULL)`);
      await kernel.execute(sql`INSERT INTO ${sql.id(schema, "ai_chats")} VALUES ('same-id', ${schema})`);
    }
    const scoped = pgChatKernel({ kernel });
    const explicitOptions = pgChatKernel({ kernel }, {});
    assert.deepEqual(await scoped.run(db => db.selectFrom("ai_chats").select(["id", "title"]).execute()), [
      { id: "same-id", title: "ai_chat" },
    ]);
    await explicitOptions.run(db => db.updateTable("ai_chats").set({ title: "updated chat" }).where("id", "=", "same-id").execute());
    assert.deepEqual(await kernel.query(sql`SELECT id, title FROM ai_chat.ai_chats`), [{ id: "same-id", title: "updated chat" }]);
    assert.deepEqual(await kernel.query(sql`SELECT id, title FROM public.ai_chats`), [{ id: "same-id", title: "public" }]);
    assert.deepEqual(await kernel.query(sql`SELECT id, title FROM chat.ai_chats`), [{ id: "same-id", title: "chat" }]);
    await assert.rejects(scoped.transaction(async () => {
      await scoped.run(db => db.updateTable("ai_chats").set({ title: "must roll back" }).where("id", "=", "same-id").execute());
      throw new Error("abort scoped chat write");
    }), { name: "Error", message: "abort scoped chat write" });
    assert.deepEqual(await kernel.query(sql`SELECT id, title FROM ai_chat.ai_chats`), [{ id: "same-id", title: "updated chat" }]);
  } finally {
    await kernel.close();
  }
});
