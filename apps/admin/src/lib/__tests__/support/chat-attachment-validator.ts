import { createChatAttachmentValidator as createValidator, type ChatAttachmentValidatorOptions } from "@jini-ai/chat/transports/http";
import { CHAT_ATTACHMENT_ROUTE_RULES } from "../../chat-attachment-liveness";

/** Exercise Jini's real validator with the same route rules as the live Dock. */
export function createChatAttachmentValidator(options: ChatAttachmentValidatorOptions = {}, _optional: Record<string, never> = {}) {
  return createValidator({ fetch: options.fetchImpl ?? globalThis.fetch.bind(globalThis), ...CHAT_ATTACHMENT_ROUTE_RULES },
    { concurrency: options.concurrency, timeoutMs: options.timeoutMs });
}
