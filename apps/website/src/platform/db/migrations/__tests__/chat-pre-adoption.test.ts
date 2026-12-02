import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import type { ChatMessage, ChatOwnerScope } from "@jini-ai/chat/core";

import { chatKernel } from "../../chat-kernel.js";
import { createChatHistoryStore } from "./chat-pre-adoption.fixture.js";
import { SQLITE_CHAT_STATEMENTS } from "./chat-pre-adoption-schema.fixture.js";

const T0 = 1_790_000_000_000;
const OWNER: ChatOwnerScope = { scopeId: "workspace-a", ownerKind: "user", ownerId: "alice" };

// Use the frozen schema too: rollback compatibility must not depend on today's bootstrap.
function rollbackFixture({ now }: { now: () => number }, _optional: Record<string, never> = {}) {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  for (const statement of SQLITE_CHAT_STATEMENTS) db.exec(statement);
  const kernel = chatKernel({ store: db });
  return { db, kernel, store: createChatHistoryStore(kernel, OWNER, now) };
}

test("rollback create persists defaults, explicit empty titles and zero expiry without replacing duplicate ids", async t => {
  const { db, store } = rollbackFixture({ now: () => T0 }, {});
  t.after(() => db.close());
  assert.deepEqual(await store.list(), []);
  assert.deepEqual(await store.create({ id: "default" }), {
    id: "default", title: null, titleSource: "fallback", messageCount: 0, createdAt: T0, updatedAt: T0,
  });
  assert.deepEqual(await store.create({ id: "explicit", title: "", titleSource: "manual", expiresAt: 0 }), {
    id: "explicit", title: "", titleSource: "manual", expiresAt: 0, messageCount: 0, createdAt: T0, updatedAt: T0,
  });
  await assert.rejects(store.create({ id: "explicit", title: "replacement" }), {
    name: "SqliteError", code: "SQLITE_CONSTRAINT_PRIMARYKEY", message: "UNIQUE constraint failed: ai_chats.id",
  });
  assert.deepEqual(db.prepare("SELECT id, scope_id, owner_kind, owner_id, title, title_source, expires_at FROM ai_chats ORDER BY id").all(), [
    { id: "default", scope_id: "workspace-a", owner_kind: "user", owner_id: "alice", title: null, title_source: "fallback", expires_at: null },
    { id: "explicit", scope_id: "workspace-a", owner_kind: "user", owner_id: "alice", title: "", title_source: "manual", expires_at: 0 },
  ]);
});

test("rollback rename promotes fallback titles and protects manual titles from generated replacements", async t => {
  let now = T0;
  const { db, store } = rollbackFixture({ now: () => now });
  t.after(() => db.close());
  await store.create({ id: "chat" });
  now = T0 + 1;
  assert.deepEqual(await store.rename("chat", "Generated title", "generated"), {
    id: "chat", title: "Generated title", titleSource: "generated", messageCount: 0, createdAt: T0, updatedAt: T0 + 1,
  });
  now = T0 + 2;
  assert.deepEqual(await store.rename("chat", "My title"), {
    id: "chat", title: "My title", titleSource: "manual", messageCount: 0, createdAt: T0, updatedAt: T0 + 2,
  });
  now = T0 + 3;
  assert.deepEqual(await store.rename("chat", "Must not overwrite", "generated"), {
    id: "chat", title: "My title", titleSource: "manual", messageCount: 0, createdAt: T0, updatedAt: T0 + 2,
  });
  assert.deepEqual(db.prepare("SELECT id, title, title_source, updated_at FROM ai_chats").all(),
    [{ id: "chat", title: "My title", title_source: "manual", updated_at: T0 + 2 }]);
  assert.equal(await store.rename("missing", "No row"), null);
});

test("rollback touch reorders activity, preserves omitted expiry and accepts an explicit zero expiry", async t => {
  let now = T0;
  const { db, store } = rollbackFixture({ now: () => now });
  t.after(() => db.close());
  await store.create({ id: "old", expiresAt: T0 + 99 });
  now = T0 + 1;
  await store.create({ id: "new" });
  assert.deepEqual((await store.list()).map(chat => chat.id), ["new", "old"]);
  now = T0 + 2;
  await store.touch("old");
  assert.deepEqual((await store.list()).map(chat => chat.id), ["old", "new"]);
  assert.deepEqual(db.prepare("SELECT id, updated_at, expires_at FROM ai_chats WHERE id = 'old'").get(),
    { id: "old", updated_at: T0 + 2, expires_at: T0 + 99 });
  now = T0 + 3;
  await store.touch("old", {});
  assert.deepEqual(db.prepare("SELECT id, updated_at, expires_at FROM ai_chats WHERE id = 'old'").get(),
    { id: "old", updated_at: T0 + 3, expires_at: T0 + 99 });
  now = T0 + 4;
  await store.touch("old", { expiresAt: 0 });
  assert.deepEqual(await store.get("old"), {
    id: "old", title: null, titleSource: "fallback", createdAt: T0, updatedAt: T0 + 4, expiresAt: 0, messageCount: 0,
  });
  assert.deepEqual(db.prepare("SELECT id, expires_at FROM ai_chats ORDER BY id").all(),
    [{ id: "new", expires_at: null }, { id: "old", expires_at: 0 }]);
});

for (const [boundary, scope] of [
  ["workspace", { ...OWNER, scopeId: "workspace-b" }],
  ["owner kind", { ...OWNER, ownerKind: "guest" }],
  ["owner id", { ...OWNER, ownerId: "bob" }],
] as const) {
  test(`rollback ${boundary} isolation denies every read and write without changing the owner's data`, async t => {
    let now = T0;
    const { db, kernel, store } = rollbackFixture({ now: () => now });
    t.after(() => db.close());
    await store.create({ id: "owned", title: "Private title", titleSource: "manual", expiresAt: T0 + 99 });
    await store.appendMessage("owned", { id: "private", role: "user", content: "Private message" });
    const other = createChatHistoryStore(kernel, scope, () => now);
    now = T0 + 10;
    assert.deepEqual(await other.list(), []);
    assert.equal(await other.get("owned"), null);
    assert.deepEqual(await other.messages("owned"), []);
    assert.equal(await other.rename("owned", "Hijacked"), null);
    await other.touch("owned", { expiresAt: 0 });
    await other.delete("owned");
    assert.equal(await other.appendMessage("owned", { id: "intruder", role: "user", content: "Injected" }), null);
    assert.deepEqual(await store.get("owned"), {
      id: "owned", title: "Private title", titleSource: "manual", messageCount: 1,
      createdAt: T0, updatedAt: T0, expiresAt: T0 + 99,
    });
    assert.deepEqual(db.prepare("SELECT id, conversation_id, content FROM ai_chat_messages").all(),
      [{ id: "private", conversation_id: "owned", content: "Private message" }]);
    assert.deepEqual(await store.messages("owned"), [{ id: "private", role: "user", content: "Private message", createdAt: T0 }]);
  });
}

test("rollback append round-trips metadata and zero timestamps while assigning positions and recording activity", async t => {
  let now = T0;
  const { db, store } = rollbackFixture({ now: () => now });
  t.after(() => db.close());
  await store.create({ id: "chat" });
  const message: ChatMessage = {
    id: "z-first", role: "assistant", content: "é 中 😀\u0000answer", agentId: "agent-a", agentName: "Agent A",
    events: [{ kind: "text", text: "saved event" }],
    attachments: [{ path: "attachment:report", name: "report.txt", kind: "file" }],
    runId: "run-a", runStatus: "succeeded", createdAt: 0, startedAt: 0, endedAt: 0,
  };
  now = T0 + 5;
  assert.deepEqual(await store.appendMessage("chat", message), message);
  now = T0 + 6;
  assert.deepEqual(await store.appendMessage("chat", { id: "a-second", role: "user", content: "Follow up" }),
    { id: "a-second", role: "user", content: "Follow up", createdAt: T0 + 6 });
  assert.deepEqual(await store.messages("chat"), [message, { id: "a-second", role: "user", content: "Follow up", createdAt: T0 + 6 }]);
  assert.deepEqual(db.prepare("SELECT * FROM ai_chat_messages ORDER BY position").all(), [
    { id: "z-first", conversation_id: "chat", role: "assistant", content: "é 中 😀\u0000answer", agent_id: "agent-a", agent_name: "Agent A",
      position: 0, run_id: "run-a", run_status: "succeeded", events_json: '[{"kind":"text","text":"saved event"}]',
      attachments_json: '[{"path":"attachment:report","name":"report.txt","kind":"file"}]', created_at: 0, started_at: 0, ended_at: 0 },
    { id: "a-second", conversation_id: "chat", role: "user", content: "Follow up", agent_id: null, agent_name: null,
      position: 1, run_id: null, run_status: null, events_json: null, attachments_json: null,
      created_at: T0 + 6, started_at: null, ended_at: null },
  ]);
  assert.deepEqual(await store.get("chat"), {
    id: "chat", title: null, titleSource: "fallback", messageCount: 2, createdAt: T0, updatedAt: T0 + 6,
  });
});

test("rollback upsert replaces mutable fields in place while retaining original role, agent and creation time", async t => {
  const { db, store } = rollbackFixture({ now: () => T0 });
  t.after(() => db.close());
  await store.create({ id: "chat" });
  await store.appendMessage("chat", { id: "first", role: "user", content: "Question" });
  await store.appendMessage("chat", { id: "answer", role: "assistant", content: "Draft", agentId: "original", agentName: "Original",
    events: [{ kind: "text", text: "Draft" }], attachments: [{ path: "attachment:old", name: "old.txt", kind: "file" }],
    runId: "old-run", runStatus: "running", createdAt: T0 - 1, startedAt: T0 - 2, endedAt: T0 - 1 });
  await store.appendMessage("chat", { id: "third", role: "user", content: "Next" });
  assert.deepEqual(await store.appendMessage("chat", {
    id: "answer", role: "user", content: "Final", agentId: "replacement", agentName: "Replacement",
    events: [{ kind: "text", text: "Final" }], attachments: [{ path: "attachment:new", name: "new.txt", kind: "file" }],
    runId: "new-run", runStatus: "succeeded", createdAt: T0 + 10, startedAt: 0, endedAt: T0 + 1,
  }), {
    id: "answer", role: "assistant", content: "Final", agentId: "original", agentName: "Original",
    events: [{ kind: "text", text: "Final" }], attachments: [{ path: "attachment:new", name: "new.txt", kind: "file" }],
    runId: "new-run", runStatus: "succeeded", createdAt: T0 - 1, startedAt: 0, endedAt: T0 + 1,
  });
  assert.deepEqual(db.prepare("SELECT id, content, position FROM ai_chat_messages ORDER BY position").all(), [
    { id: "first", content: "Question", position: 0 }, { id: "answer", content: "Final", position: 1 }, { id: "third", content: "Next", position: 2 },
  ]);
  await store.appendMessage("chat", { id: "answer", role: "assistant", content: "Cleared metadata" });
  assert.deepEqual(db.prepare("SELECT id, events_json, attachments_json, run_id, run_status, started_at, ended_at FROM ai_chat_messages WHERE id = 'answer'").get(),
    { id: "answer", events_json: null, attachments_json: null, run_id: null, run_status: null, started_at: null, ended_at: null });
  assert.deepEqual(await store.messages("chat"), [
    { id: "first", role: "user", content: "Question", createdAt: T0 },
    { id: "answer", role: "assistant", content: "Cleared metadata", agentId: "original", agentName: "Original", createdAt: T0 - 1 },
    { id: "third", role: "user", content: "Next", createdAt: T0 },
  ]);
});

test("rollback append refuses missing chats and globally colliding message ids without overwriting the original", async t => {
  const { db, store } = rollbackFixture({ now: () => T0 });
  t.after(() => db.close());
  await store.create({ id: "original" });
  await store.create({ id: "target" });
  await store.appendMessage("original", { id: "shared", role: "user", content: "Keep this" });
  assert.equal(await store.appendMessage("missing", { id: "missing-message", role: "user", content: "No parent" }), null);
  assert.equal(await store.appendMessage("target", { id: "shared", role: "assistant", content: "Must not overwrite" }), null);
  assert.deepEqual(await store.messages("target"), []);
  assert.deepEqual(await store.messages("original"), [{ id: "shared", role: "user", content: "Keep this", createdAt: T0 }]);
  assert.deepEqual(db.prepare("SELECT id, conversation_id, content, position FROM ai_chat_messages").all(),
    [{ id: "shared", conversation_id: "original", content: "Keep this", position: 0 }]);
});

test("rollback readers tolerate malformed optional JSON without losing other message fields", async t => {
  const { db, store } = rollbackFixture({ now: () => T0 });
  t.after(() => db.close());
  await store.create({ id: "chat" });
  await store.appendMessage("chat", { id: "bad-events", role: "user", content: "First" });
  await store.appendMessage("chat", { id: "bad-attachments", role: "assistant", content: "Second" });
  db.prepare("UPDATE ai_chat_messages SET events_json = ?, attachments_json = ? WHERE id = ?")
    .run("{broken", '[{"path":"attachment:valid","name":"valid.txt","kind":"file"}]', "bad-events");
  db.prepare("UPDATE ai_chat_messages SET events_json = ?, attachments_json = ? WHERE id = ?")
    .run('[{"kind":"text","text":"valid event"}]', "[broken", "bad-attachments");
  assert.deepEqual(await store.messages("chat"), [
    { id: "bad-events", role: "user", content: "First", createdAt: T0, events: undefined,
      attachments: [{ path: "attachment:valid", name: "valid.txt", kind: "file" }] },
    { id: "bad-attachments", role: "assistant", content: "Second", createdAt: T0,
      events: [{ kind: "text", text: "valid event" }], attachments: undefined },
  ]);
});

test("rollback delete cascades only the selected chat's messages, sessions and approvals", async t => {
  const { db, store } = rollbackFixture({ now: () => T0 });
  t.after(() => db.close());
  for (const id of ["deleted", "retained"]) {
    await store.create({ id });
    await store.appendMessage(id, { id: `message-${id}`, role: "user", content: id });
    db.prepare("INSERT INTO assistant_agent_sessions VALUES (?, ?, ?, ?)").run(id, "agent", `session-${id}`, T0);
    db.prepare("INSERT INTO assistant_conversation_tool_approvals VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, "alice", "connection", "read", `fingerprint-${id}`, "2026-11-29T00:00:00.000Z");
  }
  await store.delete("deleted");
  await store.delete("deleted");
  assert.equal(await store.get("deleted"), null);
  assert.deepEqual(await store.messages("deleted"), []);
  assert.deepEqual(await store.list(), [{
    id: "retained", title: null, titleSource: "fallback", messageCount: 1, createdAt: T0, updatedAt: T0,
  }]);
  assert.deepEqual(db.prepare("SELECT id, conversation_id, content FROM ai_chat_messages").all(),
    [{ id: "message-retained", conversation_id: "retained", content: "retained" }]);
  assert.deepEqual(db.prepare("SELECT * FROM assistant_agent_sessions").all(),
    [{ conversation_id: "retained", agent_id: "agent", session_id: "session-retained", updated_at: T0 }]);
  assert.deepEqual(db.prepare("SELECT * FROM assistant_conversation_tool_approvals").all(), [{
    conversation_id: "retained", principal_id: "alice", connection_id: "connection", tool_name: "read",
    fingerprint: "fingerprint-retained", granted_at: "2026-11-29T00:00:00.000Z",
  }]);
});

test("rollback append failure after insertion rolls back both message and activity, then retries at position zero", async t => {
  let now = T0;
  const { db, store } = rollbackFixture({ now: () => now });
  t.after(() => db.close());
  await store.create({ id: "chat" });
  db.exec("CREATE TRIGGER refuse_activity BEFORE UPDATE OF updated_at ON ai_chats BEGIN SELECT RAISE(ABORT, 'activity write refused'); END");
  now = T0 + 10;
  await assert.rejects(store.appendMessage("chat", { id: "message", role: "user", content: "Retry me" }), {
    name: "SqliteError", code: "SQLITE_CONSTRAINT_TRIGGER", message: "activity write refused",
  });
  assert.deepEqual(db.prepare("SELECT * FROM ai_chat_messages").all(), []);
  assert.deepEqual(await store.get("chat"), {
    id: "chat", title: null, titleSource: "fallback", messageCount: 0, createdAt: T0, updatedAt: T0,
  });
  db.exec("DROP TRIGGER refuse_activity");
  assert.deepEqual(await store.appendMessage("chat", { id: "message", role: "user", content: "Retry me" }),
    { id: "message", role: "user", content: "Retry me", createdAt: T0 + 10 });
  assert.deepEqual(db.prepare("SELECT id, position FROM ai_chat_messages").all(), [{ id: "message", position: 0 }]);
  assert.deepEqual(await store.get("chat"), {
    id: "chat", title: null, titleSource: "fallback", messageCount: 1, createdAt: T0, updatedAt: T0 + 10,
  });
});

test("rollback append joins an outer transaction so aborting it restores messages and conversation activity", async t => {
  let now = T0;
  const { db, kernel, store } = rollbackFixture({ now: () => now });
  t.after(() => db.close());
  await store.create({ id: "chat" });
  now = T0 + 20;
  await assert.rejects(kernel.transaction(async () => {
    await store.appendMessage("chat", { id: "rolled-back", role: "user", content: "Do not commit" });
    assert.deepEqual(db.prepare("SELECT id, position FROM ai_chat_messages").all(), [{ id: "rolled-back", position: 0 }]);
    throw new Error("abort outer transaction");
  }), { name: "Error", message: "abort outer transaction" });
  assert.deepEqual(await store.messages("chat"), []);
  assert.deepEqual(db.prepare("SELECT id, updated_at FROM ai_chats").all(), [{ id: "chat", updated_at: T0 }]);
  assert.deepEqual(await store.get("chat"), {
    id: "chat", title: null, titleSource: "fallback", messageCount: 0, createdAt: T0, updatedAt: T0,
  });
});

test("rollback append acquires its conversation lock before writing and can retry a refused lock", async t => {
  const { db, kernel, store } = rollbackFixture({ now: () => T0 });
  t.after(() => db.close());
  await store.create({ id: "chat:one" });
  const locks: string[] = [];
  let refuse = true;
  // The injected lock port delegates to the real kernel once the refusal is removed.
  const guarded = createChatHistoryStore({ ...kernel, lockKey: async key => {
    locks.push(key);
    if (refuse) throw new Error("conversation lock refused");
    await kernel.lockKey(key);
  } }, OWNER, () => T0 + 1);
  await assert.rejects(guarded.appendMessage("chat:one", { id: "message", role: "user", content: "Locked write" }),
    { name: "Error", message: "conversation lock refused" });
  assert.deepEqual(db.prepare("SELECT id, position FROM ai_chat_messages").all(), []);
  assert.deepEqual(db.prepare("SELECT id, updated_at FROM ai_chats").all(), [{ id: "chat:one", updated_at: T0 }]);
  refuse = false;
  assert.deepEqual(await guarded.appendMessage("chat:one", { id: "message", role: "user", content: "Locked write" }),
    { id: "message", role: "user", content: "Locked write", createdAt: T0 + 1 });
  assert.deepEqual(locks, ["chat-conversation:chat:one", "chat-conversation:chat:one"]);
  assert.deepEqual(db.prepare("SELECT id, conversation_id, position FROM ai_chat_messages").all(),
    [{ id: "message", conversation_id: "chat:one", position: 0 }]);
  assert.deepEqual(await store.get("chat:one"), {
    id: "chat:one", title: null, titleSource: "fallback", messageCount: 1, createdAt: T0, updatedAt: T0 + 1,
  });
});
