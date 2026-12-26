import assert from "node:assert/strict";
import { test } from "node:test";

import { createLiveChatPool, DEFAULT_LIVE_CHAT_IDLE_MS } from "@jini-ai/daemon";

import { chatCloseRequests, liveChatIdentity, scopeLiveChats } from "../assistant-live-chats.js";

function liveChats({ env, persisted = [] }: { env: NodeJS.ProcessEnv; persisted?: unknown[] }) {
  return scopeLiveChats({ env, pool: createLiveChatPool(), hold: () => () => {}, revoke: () => {},
    persist: async (record) => { persisted.push(record); } });
}

test("the off switch and hosted sites turn live chats off explicitly", () => {
  assert.equal(liveChats({ env: {} }).allow, true);
  assert.equal(liveChats({ env: { TOVU_WARM_CLAUDE: "0" } }).allow, false);
  assert.equal(liveChats({ env: { TOVU_HOSTED: "1" } }).allow, false);
});

test("at most four chats stay up, each for 15 idle minutes, with no mailbox", () => {
  const options = liveChats({ env: {} });
  assert.equal(options.pool?.limit, 4);
  assert.equal(options.idleMs, 15 * 60_000);
  assert.equal(options.idleMs, DEFAULT_LIVE_CHAT_IDLE_MS);
  assert.equal(options.mailbox, false);
});

test("a peer turn is saved in the shape chat history stores", async () => {
  const persisted: unknown[] = [];
  await liveChats({ env: {}, persisted }).peerTurns?.record({
    id: "p1", chat: { workspaceId: "w", principalId: "o", chatId: "c" }, address: "a", plane: "native", mode: "gated",
    messageId: "m1", sender: "other", text: "hello", status: "answered", reply: "hi", ownerRunId: "r1", at: 1,
  } as Parameters<NonNullable<ReturnType<typeof liveChats>["peerTurns"]>["record"]>[0]);
  assert.deepEqual(persisted, [{ uuid: "m1", sender: "other", text: "hello", runId: "r1", reply: "hi" }]);
});

const ownerChat = { isOwner: true, runId: "r1", durableMessageId: "m", conversationId: "c", routine: undefined,
  workspaceId: "w", principalId: "o", siteName: "Site", alwaysOn: true };

test("only an owner's saved chat message may stay live", () => {
  assert.deepEqual(liveChatIdentity(ownerChat), { workspaceId: "w", principalId: "o", chatId: "c", label: "Site", alwaysOn: true });
  const quiet = liveChatIdentity({ ...ownerChat, alwaysOn: false });
  assert.equal(quiet && quiet.alwaysOn, false);
  assert.equal(liveChatIdentity({ ...ownerChat, isOwner: false }), false);
});

test("an owner routine after an owner chat keeps the same principal and its own chat", () => {
  const chat = liveChatIdentity(ownerChat);
  for (const other of [{ routine: {} }, { durableMessageId: undefined }, { conversationId: undefined }]) {
    const run = liveChatIdentity({ ...ownerChat, runId: "r2", ...other });
    assert.ok(run && chat, "the response supplies both run and chat identifiers");
    assert.equal(run.principalId, chat.principalId);
    assert.equal(run.chatId, "run:r2");
    assert.equal(run.alwaysOn, false);
  }
});

test("close requests name one chat, several, one person's chats or everyone's", () => {
  assert.deepEqual(chatCloseRequests({ principalId: "o", body: { conversationId: "c" } }), [{ principalId: "o", chatId: "c" }]);
  assert.deepEqual(chatCloseRequests({ principalId: "o", body: { conversationIds: ["a", "b"] } }),
    [{ principalId: "o", chatId: "a" }, { principalId: "o", chatId: "b" }]);
  assert.deepEqual(chatCloseRequests({ principalId: "o", body: { allMine: true } }), [{ principalId: "o", afterTurn: true }]);
  assert.deepEqual(chatCloseRequests({ principalId: "o", body: { everyone: true } }), [{ afterTurn: true }]);
  for (const body of [undefined, {}, { conversationId: "" }, { conversationIds: ["a", ""] }]) {
    assert.equal(chatCloseRequests({ principalId: "o", body }), undefined);
  }
  assert.equal(chatCloseRequests({ principalId: undefined, body: { allMine: true } }), undefined);
});
