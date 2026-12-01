import assert from "node:assert/strict";
import test from "node:test";

import Database from "better-sqlite3";
import { sql } from "kysely";

import { chatKernel } from "../chat-kernel.js";
import { sqliteKernel } from "../kernel/drivers/sqlite.js";
import type { ChatDatabase } from "../chat-kernel.js";

test("chatKernel reuses a native connection through raw and $client handles without sharing another store's rows", async () => {
  const first = new Database(":memory:");
  const second = new Database(":memory:");
  try {
    first.exec("CREATE TABLE probe (value TEXT); INSERT INTO probe VALUES ('first chat')");
    second.exec("CREATE TABLE probe (value TEXT); INSERT INTO probe VALUES ('second chat')");
    const raw = chatKernel({ store: first });
    const wrapped = chatKernel({ store: { $client: first } });
    const other = chatKernel({ store: second });

    assert.equal(wrapped, raw);
    assert.equal(chatKernel({ store: first }), raw);
    assert.equal(sqliteKernel<ChatDatabase>({ source: first }), raw);
    assert.notEqual(other, raw);
    assert.deepEqual(await wrapped.query(sql`SELECT value FROM probe`), [{ value: "first chat" }]);
    assert.deepEqual(await other.query(sql`SELECT value FROM probe`), [{ value: "second chat" }]);
  } finally {
    first.close();
    second.close();
  }
});

test("chatKernel returns an existing kernel unchanged so nested writes roll back together and a later write commits", async () => {
  const client = new Database(":memory:");
  try {
    client.exec("CREATE TABLE probe (value TEXT); INSERT INTO probe VALUES ('committed before')");
    const original = sqliteKernel<ChatDatabase>({ source: client });
    const adapted = chatKernel({ store: original });
    assert.equal(adapted, original);

    const failure = new Error("cancel chat update");
    await assert.rejects(original.transaction(async () => {
      await adapted.transaction(() => adapted.execute(sql`INSERT INTO probe VALUES ('pending chat')`));
      assert.deepEqual(await original.query(sql`SELECT value FROM probe ORDER BY value`), [
        { value: "committed before" }, { value: "pending chat" },
      ]);
      throw failure;
    }), error => error === failure);
    assert.deepEqual(client.prepare("SELECT value FROM probe").all(), [{ value: "committed before" }]);

    await adapted.transaction(() => adapted.execute(sql`INSERT INTO probe VALUES ('committed after')`));
    assert.deepEqual(client.prepare("SELECT value FROM probe ORDER BY value").all(), [
      { value: "committed after" }, { value: "committed before" },
    ]);
  } finally {
    client.close();
  }
});
