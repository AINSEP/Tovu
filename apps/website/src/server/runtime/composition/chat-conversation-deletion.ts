import { deleteCodexSession } from "@jini-ai/agent-runtime";
import type { ChatHistoryStore } from "@jini-ai/chat/core";
import type { ChatOwnerScope } from "@jini-ai/chat/store";
import type { ChatBulkDeletion, OpenConversations } from "#src/assistant/persistence/store-factory";
import { codexSessionStoreDirectory } from "#src/server/inbound/assistant/agent-daemon-scope-runtime";
import type { RouteDeps } from "#src/server/routes/types";
import { closeAssistantChat, closeAssistantLiveChats } from "./modules/assistant-daemon-client.js";
import type { AssistantRunFinalizer } from "./modules/run-finalizer/entry.js";
import { assistantRunFinalizerFor } from "./modules/run-finalizer/shared.js";

export type ChatDeletionPorts = Pick<RouteDeps, "workspaceId" | "chatHistory" | "chatRunLedger" | "siteStoragePaths">
  & Partial<Pick<RouteDeps, "tracker" | "observability" | "agentSessions">>;

function removeCodexHistory({ deps, threadId }: { deps: Pick<RouteDeps, "siteStoragePaths">; threadId: string }): void {
  const dir = codexSessionStoreDirectory({ contentDbPath: deps.siteStoragePaths.contentDbPath });
  deleteCodexSession({ dir, threadId });
}

/** Cancel before deleting the binding. Once cascaded away, recovery cannot recreate it. */
async function cancelUnfinishedRuns({ context, store, id }: { context: { deps: ChatDeletionPorts; finalizer: AssistantRunFinalizer }; store: ChatHistoryStore; id: string }): Promise<void> {
  const messages = await store.messages({ conversationId: id }, { includeEvents: false });
  for (const message of messages) {
    if (!message.runId || !["queued", "running"].includes(message.runStatus ?? "")) continue;
    await context.deps.chatRunLedger.durable?.cancel({ runId: message.runId, reason: "conversation-deleted" }, {});
    await context.finalizer.recover({ messageId: message.id, trigger: "browser" }, {});
  }
}

async function deleteOwnedChat({ deps, store, id }: { deps: ChatDeletionPorts; store: ChatHistoryStore; id: string }): Promise<void> {
  const threadId = await deps.agentSessions?.getSessionId({ conversationId: id, agentId: "codex" });
  // The binding lookup is site-wide. Check ownership before touching files and retain the
  // binding if cleanup fails so the deletion can be retried.
  if (threadId && await store.get({ id })) removeCodexHistory({ deps, threadId });
  await store.delete({ id });
}

/** The HTTP and confirmed chat actions both cancel runs before deleting the owner’s saved chat. */
export async function deleteOwnedConversation({ deps, principalId, id }: {
  deps: ChatDeletionPorts; principalId: string; id: string;
}, { finalizer = assistantRunFinalizerFor({ ledger: deps.chatRunLedger, tracker: deps.tracker, observability: deps.observability }) }: { finalizer?: AssistantRunFinalizer } = {}): Promise<void> {
  const store = deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: principalId });
  await cancelUnfinishedRuns({ context: { deps, finalizer }, store, id });
  await closeAssistantChat({ conversationId: id, principalId });
  await deleteOwnedChat({ deps, store, id });
}

export type BulkChatDeletionPorts = Pick<RouteDeps, "siteStoragePaths" | "chatBulkDeletionFor"> & Partial<Pick<RouteDeps, "agentSessions">>;

/** The browser and assistant share the owner-scoped bulk operation and daemon cleanup. */
export function bulkConversationDeletionFor({ deps, principalId, scope, openConversations }: {
  deps: BulkChatDeletionPorts; principalId: string; scope: ChatOwnerScope; openConversations: OpenConversations;
}, _optional = {}): ChatBulkDeletion | undefined {
  const bulkDeletion = deps.chatBulkDeletionFor?.({ scope, openConversations });
  return bulkDeletion && closingDeletedChats({ bulkDeletion, principalId, deps });
}

/** A bulk delete closes each deleted chat's process, as deleting one chat does. */
function closingDeletedChats({ bulkDeletion, principalId, deps }: { bulkDeletion: ChatBulkDeletion; principalId: string; deps: BulkChatDeletionPorts }): ChatBulkDeletion {
  return {
    preview: (...args) => bulkDeletion.preview(...args),
    apply: async (input, options) => {
      // The chat database cascades its session bindings away on deletion.
      const threads = new Map(await Promise.all(input.ids.map(async conversationId =>
        [conversationId, await deps.agentSessions?.getSessionId({ conversationId, agentId: "codex" })] as const)));
      const result = await bulkDeletion.apply(input, options);
      if (result.deleted.length > 0) await closeAssistantLiveChats({ principalId, body: { conversationIds: result.deleted } });
      for (const conversationId of result.deleted) {
        const threadId = threads.get(conversationId);
        if (threadId) removeCodexHistory({ deps, threadId });
      }
      return result;
    },
  };
}
