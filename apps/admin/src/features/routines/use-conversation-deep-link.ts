import { createConversationLinkBuilder, createOwnedConversationLookup } from "@jini-ai/admin/shell/hooks/use-conversation-deep-link";
import { listConversations } from "../../lib/assistant-chats";

/** Tovu's assistant route and its signed-in conversation list. */
export const useConversationLinkBuilder = createConversationLinkBuilder({ routePath: "/ai-assistant", queryKey: "conversation" });

export const lookupOwnedConversation = createOwnedConversationLookup({ listConversations });
