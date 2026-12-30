import { createHash } from "node:crypto";
import type { ChatHistoryStore } from "@jini-ai/chat/core";
import { createSseStream } from "@jini-ai/core/contracts/server";
import { sendWebResponse } from "@jini-ai/http-kit/node-bridge";
import type { Response } from "express";
import { nodeIntervalScheduler, nodeSessionTimer } from "#src/platform/express/jini-routes";
import { respondToApiError } from "#src/server/error-mapping/respond";

const VERSION_CHECK_MS = 2_000;
const RECENT_MESSAGES = 20;

/** A rewrite can leave a chat's update time and count unchanged (same millisecond, run checkpoint),
 * so the newest messages are compared too. Owner-scoped: another person's write stays silent. */
async function readOwnerVersion({ store }: { store: ChatHistoryStore }) {
  const [owned, recent] = await Promise.all([store.list(), store.recentMessages?.({}, { limit: RECENT_MESSAGES })]);
  const rows = owned.map(({ id, updatedAt, messageCount }) => [id, updatedAt, messageCount]);
  return createHash("sha256").update(JSON.stringify([rows, recent])).digest("base64");
}

async function readVersion({ store, conversationId }: { store: ChatHistoryStore; conversationId?: string }) {
  if (conversationId === undefined) return readOwnerVersion({ store });
  if (store.messagesVersion) return store.messagesVersion({ conversationId }, {});
  const conversation = await store.get({ id: conversationId });
  return conversation ? `${conversation.updatedAt}:${conversation.messageCount}` : null;
}

/** Watch the owner's persisted validator so a write by another process also invalidates history. */
export async function sendChatMessageEvents({ store, conversationId, res, stillAuthenticated, report }: {
  store: ChatHistoryStore;
  conversationId?: string;
  res: Response;
  stillAuthenticated: () => Promise<boolean>;
  report: (error: unknown) => void;
}, _optional = {}): Promise<void> {
  const input = { store, conversationId };
  let version = await readVersion(input);
  if (version === null) {
    respondToApiError({ res, code: "NOT_FOUND", message: "not found" }, { status: 404 });
    return;
  }
  let timer: ReturnType<typeof nodeSessionTimer> | undefined;
  const stream = createSseStream({ scheduler: nodeIntervalScheduler }, {
    headers: { "cache-control": "private, no-store, no-transform" },
    formatEvent: () => "data: {}\n\n",
    onClose: () => timer?.cancel(),
  });
  const schedule = () => {
    timer = nodeSessionTimer({ delayMs: VERSION_CHECK_MS, callback: () => {
      void check().catch(error => { stream.end(); report(error); });
    } });
  };
  async function check() {
    const nextVersion = await readVersion(input);
    if (nextVersion === null) { stream.end(); return; }
    if (nextVersion !== version) {
      if (!(await stillAuthenticated())) { stream.end(); return; }
      version = nextVersion;
      stream.send({ event: { kind: "message", opaqueCursor: "" } });
    }
    if (!stream.closed) schedule();
  }
  schedule();
  await sendWebResponse({ res, response: stream.response });
}
