/**
 * Browser-safe IPC channels and DTOs for the desktop transcript store.
 * Conversation identity is independent of live runs and their app-wide context reference.
 */
import type { ConversationSummary } from "@jini-ai/daemon/host";
import type { ChatMessage } from "@jini-ai/chat/core";

export const WORKSPACE_CONVERSATION_CHANNELS = {
  /** Most-recently-active first. */
  list: 'workspace:conversations:list',
  create: 'workspace:conversations:create',
  rename: 'workspace:conversations:rename',
  /** Drops the conversation row and every message in it. Irreversible. */
  delete: 'workspace:conversations:delete',
  loadMessages: 'workspace:conversations:load-messages',
  /** Upserts one message by id into a conversation's transcript. */
  saveMessage: 'workspace:conversations:save-message',
} as const;

export type WorkspaceConversationSummary = ConversationSummary;

export interface RenameConversationInput {
  id: string;
  title: string;
}

export interface SaveConversationMessageInput {
  conversationId: string;
  message: ChatMessage;
}
