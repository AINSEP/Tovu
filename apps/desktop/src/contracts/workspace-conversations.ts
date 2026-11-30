/**
 * Browser-safe IPC channels and DTOs for the desktop transcript store.
 * Conversation identity is independent of live runs and their app-wide context reference.
 */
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

export interface WorkspaceConversationSummary {
  id: string;
  /** Assigned by desktop IPC, never inferred from the active site's tool scope.
   * Optional for older preload bridges; new main-process replies always include it. */
  kind?: 'desktop';
  /** `null` until a first user turn auto-titles it, or the operator renames it. */
  title: string | null;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface RenameConversationInput {
  id: string;
  title: string;
}

export interface SaveConversationMessageInput {
  conversationId: string;
  message: ChatMessage;
}
