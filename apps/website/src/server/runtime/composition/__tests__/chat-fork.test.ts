import assert from "node:assert/strict";
import test from "node:test";
import { isForkSeed } from "@jini-ai/chat/core";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock } from "@jini-ai/platform/system";
import { createInMemoryChatHistory } from "#src/assistant/persistence/store-factory";
import { contributeChatConversationTools } from "../chat-conversation-tools.js";

test("a fork uses only the owner's messages through the chosen row without sending a turn", async () => {
  const { chatHistory } = createInMemoryChatHistory();
  const workspaceId = "site";
  const owner = chatHistory({ kind: "user", workspaceId, userId: "owner" });
  const surfaceExchanges = createSurfaceExchangeStore({
    scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => "exchange" }, defaultChannel: "mcp-ui",
  }, { idleTtlMs: 1000 });
  const tools = contributeChatConversationTools().build({
    workspaceId, chatHistory, authorize: async () => ({ allowed: true, reason: "matched" }),
  }, { surfaceExchanges });
  const tool = tools.find(item => item.descriptor.id === "assistant_chat_fork");
  assert.ok(tool, "The conversation fork tool should be registered");
  const fork = (id: string, messageId: string) => tool.handler({
    principal: { id }, input: { id: "source", messageId }, executionId: "call", run: { id: "run" }, signal: new AbortController().signal,
  });
  await owner.create({ id: "source" });
  for (const [index, content] of ["opening", "selected", "later"].entries()) {
    await owner.appendMessage({ conversationId: "source", message: { id: String(index), content, createdAt: index + 1, role: "user" } });
  }
  await assert.rejects(fork("other", "1"), /not found/);
  await assert.rejects(fork("owner", "missing"), /message/i);
  assert.equal((await owner.list()).length, 1);
  const result = await fork("owner", "1") as { id: string };
  assert.notEqual(result.id, "source");
  const messages = await owner.messages({ conversationId: result.id });
  assert.equal(messages.length, 1);
  const seed = messages[0];
  assert.ok(seed && isForkSeed(seed), "The fork should start with a context message");
  assert.match(seed.content, /opening/);
  assert.match(seed.content, /selected/);
  assert.doesNotMatch(seed.content, /later/);
  assert.equal((await owner.messages({ conversationId: "source" })).length, 3);
});
