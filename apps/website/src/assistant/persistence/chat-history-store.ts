import { isDaemonRunId } from "#src/contracts/core/assistant-run-events";
import { createChatHistoryStore as createHistory } from "@jini-ai/chat/store/runtime";
import type { ChatOwnerScope, ChatStore } from "@jini-ai/chat/store";
import type { ChatKernel } from "#src/platform/db/chat-kernel";
import { redactAssistantReply } from "./reply-redaction.js";
/** Borrow the host kernel; transcript adapters and legacy order repair belong to Jini. */
export function createChatHistoryStore({ kernel, scope }: { kernel: ChatKernel; scope: ChatOwnerScope }, { now = Date.now }: { now?: () => number } = {}): ChatStore {
  return createHistory({ kernel, scope, isDaemonRunId }, { now, redactAssistantReply });
}
