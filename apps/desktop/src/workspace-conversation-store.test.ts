import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createJsonConversationStore } from "@jini-ai/daemon/host/store/json";
import type { ChatMessage } from "@jini-ai/chat/core";
import { desktopJsonFile } from "./durable-json-file.ts";

test("the desktop adapter reopens legacy transcript and audit JSON at the same path", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conversations-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "desktop-chat-conversations.json");
  const message = { id: "m", role: "user" as const, content: "Keep this", legacyField: ["retained"] };
  const gap = { id: "g", at: "2026-10-17T00:00:00Z", site: "desktop", chatId: "old", runId: "r",
    provider: "codex", toolUsed: "Edit", summary: "redacted", type: "tool_gap", gapLine: null };
  const original = JSON.stringify({
    conversations: [{ id: "old", title: "Manual title", createdAt: 10, updatedAt: 11, messages: [message] }],
    toolGaps: [gap],
  });
  fs.writeFileSync(filePath, original);
  const open = () => createJsonConversationStore<ChatMessage>({
    file: desktopJsonFile({ filePath }), now: () => 12, newId: () => randomUUID(),
  });
  const store = open();
  assert.deepEqual(await store.loadMessages({ conversationId: "old" }), [message]);
  assert.deepEqual(await store.listToolGaps({}), [gap]);
  assert.equal(fs.readFileSync(filePath, "utf8"), original, "opening is not a migration");

  const created = await store.create({});
  assert.match(created.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  await store.saveMessage({ conversationId: "old", message: { id: "reply", role: "assistant", content: "Kept" } });
  const reopened = open();
  assert.equal((await reopened.list({})).find(row => row.id === "old")?.title, "Manual title");
  assert.deepEqual(await reopened.loadMessages({ conversationId: "old" }), [message, { id: "reply", role: "assistant", content: "Kept" }]);
  assert.deepEqual(await reopened.listToolGaps({}), [gap]);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(filePath, "utf8"))), ["conversations", "toolGaps"]);
});

test("an unreadable desktop conversation file is never overwritten by a mutation", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conversations-damaged-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "desktop-chat-conversations.json");
  const original = '{"conversations": [';
  fs.writeFileSync(filePath, original);
  const store = createJsonConversationStore({
    file: desktopJsonFile({ filePath }), now: () => 12, newId: () => "replacement",
  });
  await assert.rejects(async () => store.create({}), /unreadable/);
  assert.equal(fs.readFileSync(filePath, "utf8"), original);
});
