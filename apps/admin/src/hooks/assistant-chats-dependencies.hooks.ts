import { deriveContentConversationTitle } from "@tovu/contracts/content-chat-title";
import { deriveConversationTitle, type ChatMessage } from "@jini-ai/chat/core";
import { useCallback, useMemo, useState } from "react";
import { createLastConversationStore, defaultConversationListHooks, type LastConversationStore } from "@jini-ai/chat/react";
import type { AssistantConversation } from "@jini-ai/chat/transports/http";

import {
  applyChatCleanup,
  deleteSelectedConversations,
  previewChatCleanup,
  setConversationPinned,
  createConversation,
  deleteConversation,
  HttpError,
  listConversations,
  loadMessages,
  renameConversation,
  saveMessage,
  subscribeMessages,
} from "../lib/assistant-chats";
import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { useAdminBootScope } from "@jini-ai/admin/shell/lib/admin-boot-scope";
import { useConversationRefreshSignal } from "@jini-ai/admin/shell/components/AssistantDock/hooks/conversation-refresh.hooks";
import type { AssistantChatsPort } from "@jini-ai/admin/shell/hooks/assistant-chats-port.hooks";
import {
  cleanupErrorText, useChatListOverlay, useCleanupPreview, useSelectedDeletion,
  type ChatCleanupClient, type ChatCleanupKit, type ChatCleanupCopy, type WiredChatCleanup,
} from "@jini-ai/chat/react/chat-cleanup/chat-cleanup.hooks";
import { chatCleanupCopy, type DockTranslate } from "@/components/AssistantDock/chat-cleanup-copy";
import { DOCK_CHAT_CLEANUP_KIT } from "@/components/AssistantDock/chat-cleanup-kit";


/**
 * @file The only place the real `/api/assistant/chats` client is reached from the hook layer.
 *
 * Keeping that import in exactly one file is the point of the split — it is what makes "does this
 * hook talk to the network?" answerable by looking at one line rather than by reading the hook.
 * That includes chat cleanup: {@link defaultChatCleanupClient} (pin, preview, apply,
 * delete-selected) is bound here and nowhere else; every other cleanup hook takes a client.
 */

/**
 * The live implementation, as a module-level singleton.
 *
 * Matches `@jini-ai/ui`'s `defaultHtmlViewerDependencies`: one instance, so every wired hook in a
 * tree binds to the same object rather than each constructing its own.
 *
 * It is NOT what makes the hook safe. An earlier version of this comment claimed the singleton was
 * load-bearing because `port` sat in every `useCallback`'s dependency list — true at the time, and a
 * bad design: it made referential stability an unenforceable contract that the most natural way of
 * writing an injection (`() => useAssistantChats(createFakeAssistantChatsPort())`) violates, with an
 * infinite render loop as the penalty. `useAssistantChats` now reads its port through a ref and
 * depends on nothing, so an unstable port is merely unusual rather than fatal.
 */
export const defaultAssistantChatsPort: AssistantChatsPort = {
  listConversations,
  createConversation,
  renameConversation,
  deleteConversation,
  loadMessages,
  saveMessage,
  subscribeMessages,
};

/** Bind the dock's saved-message subscription to the current signed-in owner. */
export const useSharedConversationRefreshSignal: typeof useConversationRefreshSignal = (required, optional = {}) => {
  const { principalId } = useAdminBootScope({});
  const port = useMemo((): typeof required.port => {
    if (!principalId || required.port.subscribeMessages !== subscribeMessages) return required.port;
    return { ...required.port, subscribeMessages: args => subscribeMessages(args, { principalId }) };
  }, [principalId, required.port]);
  return useConversationRefreshSignal({ ...required, port }, optional);
};

/**
 * The real last-conversation store for one signed-in admin: `localStorage`, scoped to this
 * workspace and user (`jini.chat.last-conversation.v1.workspace-local%3A<principalId>`), so a
 * different admin signing in on the same browser never reopens this one's chat.
 * @complexity Time/space: O(1).
 */
export function createAssistantLastConversationStore({ principalId }: { principalId: string }): LastConversationStore {
  return createLastConversationStore({ scope: `${WORKSPACE_ID}:${principalId}` });
}

/**
 * Upserts `message` into `list`, preserving first-insert order — an update keeps its original
 * position rather than moving to the end, matching the real store's ordering contract (see
 * {@link createFakeAssistantChatsPort}'s `loadMessages` for why order is a correctness property
 * here, not cosmetic). Pulled out of `saveMessage` (2026-08-06, complexity pass): that method needed
 * this exact three-line "find, then splice-or-append" ternary twice — once for the durable
 * `messages` map, once for the `saved` map the fake exposes to tests — and writing it twice was
 * exactly the kind of duplication a complexity-per-branch metric penalizes once per copy.
 */
export function upsertMessage(list: readonly ChatMessage[], message: ChatMessage): ChatMessage[] {
  const at = list.findIndex((m) => m.id === message.id);
  return at >= 0 ? [...list.slice(0, at), message, ...list.slice(at + 1)] : [...list, message];
}

/**
 * Returns `conversation` with a derived fallback title applied, or `conversation` unchanged.
 *
 * Naming happens on APPEND, mirroring `apps/website/src/server/runtime/composition/modules/assistant-chats.ts` — and this fake has
 * to model it, because it is the ONLY way any conversation this hook creates ever gets a name. Both
 * `create()` and lazy adoption call `createConversation()` with no `firstMessage`, so the
 * create-time seed never fires on any path the hook actually takes. Without this, no test using the
 * fake could observe whether the switcher ever stops saying "Untitled" — a blind spot over the
 * exact mechanism a previous round had to fix a real bug in.
 *
 * Same guard as the route: first USER message only, and only while the title is still empty, so a
 * manual rename is never clobbered. `deriveContentConversationTitle` is the real thing rather than an
 * approximation, so the fake cannot disagree with production about what a title is. Pulled out of
 * `saveMessage` (2026-08-06, complexity pass, third pass) — its two nested conditions collapse into
 * one unconditional call at the site below.
 */
export function withDerivedTitle(conversation: AssistantConversation, message: ChatMessage): AssistantConversation {
  if (message.role !== "user" || conversation.title) return conversation;
  const derived = deriveContentConversationTitle({ prompt: message.content, deriveFallback: deriveConversationTitle });
  return derived ? { ...conversation, title: derived, titleSource: "fallback" } : conversation;
}

/** Seed state for {@link createFakeAssistantChatsPort}. */
interface FakeAssistantChatsPortOptions {
  conversations?: AssistantConversation[];
  messages?: Record<string, ChatMessage[]>;
  /**
   * Called for every `saveMessage`, before the fake records it. Throw to simulate a failed write —
   * an `HttpError` for a server response, anything else for a transport failure. The call count is
   * how a test asserts that a retry actually happened.
   */
  onSaveMessage?: (conversationId: string, message: ChatMessage, attempt: number) => void;
}

function fakeConversation({ created, firstMessage }: { created: number; firstMessage: string | undefined }): AssistantConversation {
  return {
    id: `fake-${created}`,
    // The real POST derives its title here, but the hook's create and lazy adoption have no seed.
    // For those calls, append-time naming in saveMessage is what matters.
    title: firstMessage ? deriveContentConversationTitle({ prompt: firstMessage, deriveFallback: deriveConversationTitle }) || null : null,
    titleSource: "fallback",
    messageCount: 0,
    createdAt: created,
    updatedAt: created,
  };
}

function requireFakeConversationIndex(
  { conversations, conversationId }: { conversations: AssistantConversation[]; conversationId: string },
): number {
  const index = conversations.findIndex((conversation) => conversation.id === conversationId);
  if (index < 0) throw new HttpError({ status: 404, statusText: "Not Found" });
  return index;
}

function persistFakeAssistantMessage(
  { conversations, conversationId, index, messages, saved, message }: {
    conversations: AssistantConversation[]; conversationId: string; index: number;
    messages: Map<string, ChatMessage[]>; saved: Map<string, ChatMessage[]>; message: ChatMessage;
  },
): void {
  // Upsert IN PLACE, preserving first-insert order — see {@link upsertMessage}.
  const existing = messages.get(conversationId) ?? [];
  const at = existing.findIndex((m) => m.id === message.id);
  messages.set(conversationId, upsertMessage(existing, message));
  const written = saved.get(conversationId) ?? [];
  saved.set(conversationId, upsertMessage(written, message));

  conversations[index] = withDerivedTitle(conversations[index], message);
  // `messageCount`/`updatedAt` are list-visible after a write on the real route too.
  const current = conversations[index];
  conversations[index] = {
    ...current,
    messageCount: at >= 0 ? current.messageCount : current.messageCount + 1,
    updatedAt: current.updatedAt + 1,
  };
}

/**
 * An in-memory {@link AssistantChatsPort} for tests and demos.
 *
 * Shipped alongside the real binding per the pattern's "every port gets a fake" rule. What it buys
 * over stubbing `fetch`: a test can describe the *failure* it wants ("the third write throws a 503")
 * instead of assembling a `Response` with the right status and hoping the client maps it the way it
 * is assumed to.
 *
 * Every conversation id is `fake-1`, `fake-2`, … in creation order, so assertions can name one
 * without first reading it back out.
 */
export function createFakeAssistantChatsPort(options: FakeAssistantChatsPortOptions = {}): AssistantChatsPort & {
  /** Every message that was successfully written, keyed by conversation — the durable state. */
  readonly saved: Map<string, ChatMessage[]>;
  /** Total `saveMessage` calls including re-attempts, so a retry is observable. */
  readonly saveAttempts: () => number;
  /**
   * Every message id `saveMessage` was called with, in order and WITH duplicates.
   *
   * A total count cannot distinguish "three messages written once" from "one message written three
   * times", which is precisely the difference between a working retry policy and a message being
   * re-queued forever on every delta.
   */
  readonly attemptedIds: () => string[];
} {
  const conversations = [...(options.conversations ?? [])];
  const messages = new Map<string, ChatMessage[]>(Object.entries(options.messages ?? {}));
  const saved = new Map<string, ChatMessage[]>();
  let created = 0;
  let attempts = 0;
  const attemptedIds: string[] = [];

  return {
    saved,
    saveAttempts: () => attempts,
    attemptedIds: () => [...attemptedIds],

    async listConversations() {
      return [...conversations];
    },

    async createConversation(_required, { firstMessage } = {}) {
      created += 1;
      const conversation = fakeConversation({ created, firstMessage });
      conversations.unshift(conversation);
      return conversation;
    },

    async renameConversation({ id, title }) {
      const index = conversations.findIndex((c) => c.id === id);
      if (index >= 0) conversations[index] = { ...conversations[index], title, titleSource: "manual" };
    },

    async deleteConversation({ id }) {
      const index = conversations.findIndex((c) => c.id === id);
      if (index >= 0) conversations.splice(index, 1);
      messages.delete(id);
      saved.delete(id);
    },

    /**
     * The transcript, in the order the real store would return it.
     *
     * `messages` is the single source of truth here — seeded entries and everything written since,
     * one ordered list. An earlier version kept writes in a separate `saved` map and concatenated
     * the two at read time, which got both halves wrong: reading only the seed made the fake
     * read-after-write incoherent (save `m1`, reselect, get an empty transcript — something the real
     * port never does), and concatenating moved an UPDATED message to the end. The server orders by
     * `position`, assigned once on first insert, so re-writing `m1` leaves it first; the fake
     * returned `[m2, m1]` and a reselected pane came back with its transcript reordered.
     */
    async loadMessages({ conversationId }) {
      return [...(messages.get(conversationId) ?? [])];
    },

    async saveMessage({ conversationId, message }) {
      attempts += 1;
      attemptedIds.push(message.id);
      /*
       * Rejects a write to a conversation that does not exist, the way the real route does — it
       * answers 404 when the store cannot find the row for this caller.
       *
       * The permissive version made this fake strictly weaker than production in the one place it
       * mattered: writing to a deleted conversation SUCCEEDED here, so a test could not distinguish
       * "landed on a live conversation" from "landed on a dead one", and an external review found a
       * real `remove()` race that this fake was actively hiding.
       */
      requireFakeConversationIndex({ conversations, conversationId });
      // Before recording, so a throwing hook leaves the fake's durable state untouched — which is
      // exactly what a real failed `PUT` does, and what makes "was it actually persisted?" a
      // meaningful question to ask this fake afterwards.
      options.onSaveMessage?.(conversationId, message, attempts);
      const index = requireFakeConversationIndex({ conversations, conversationId });
      persistFakeAssistantMessage({ conversations, conversationId, index, messages, saved, message });
    },
  };
}

/** The live cleanup client (`PATCH /:id`, `cleanup/preview`, `cleanup/apply`, `delete-selected`). */
export const defaultChatCleanupClient: ChatCleanupClient = {
  setPinned: setConversationPinned,
  preview: previewChatCleanup,
  apply: applyChatCleanup,
  deleteSelected: deleteSelectedConversations,
};

/**
 * Wires the dock's chat cleanup: the switcher's list hooks, pins, selection, and the age chooser's
 * server-counted preview. Deletes nothing on its own; see `chat-cleanup.hooks.ts` for why.
 * @param required.client - The cleanup client; {@link defaultChatCleanupClient} in the app, a fake in tests.
 * @param required.clock - Epoch-ms now, for the cut-off sent to the preview.
 * @complexity O(c) per render in the number of conversations shown.
 */
export function useWiredChatCleanup({ client, kit, copy, clock }: { client: ChatCleanupClient; kit: ChatCleanupKit; copy: ChatCleanupCopy; clock: () => number }, _optional: Record<string, never> = {}): WiredChatCleanup {
  const [open, setOpen] = useState(false);
  const [olderThanDays, setOlderThanDays] = useState(90);
  const [error, setError] = useState<string | null>(null);
  const onError = useCallback((cause: unknown) => setError(cleanupErrorText({ error: cause, copy })), [copy]);
  const clearError = useCallback(() => setError(null), []);
  const { togglePin, hide, visibleConversations } = useChatListOverlay({ client, onError });
  const useDialog = useCleanupPreview({ client, copy, clock, olderThanDays, hide, onError });
  const { selectedIds, select, deleteSelected } = useSelectedDeletion({ client, copy, hide, onError, clearError });
  // Leaving ticking mode ("Done", or the broom again) drops the ticks: otherwise the next cleanup
  // reopened with old rows already ticked and counted in "Delete selected" (Chrome check, 2026-11-29).
  const setCleanupOpen = useCallback((next: boolean) => {
    if (!next) select({ ids: [] });
    setOpen(next);
  }, [select]);
  return { listHooks: defaultConversationListHooks, kit, copy, open, setOpen: setCleanupOpen, olderThanDays, setOlderThanDays, selectedIds, select, togglePin, visibleConversations, useDialog, deleteSelected, error };
}

/** `DockHeader`'s `useChatCleanup`: the real client, the admin kit, the dock's copy and the wall clock. */
export function useDockChatCleanup({ t, locale, untitled }: { t: DockTranslate; locale: string; untitled: string }, _optional = {}): WiredChatCleanup {
  const copy = useMemo(() => chatCleanupCopy({ t, locale, untitled }), [t, locale, untitled]);
  return useWiredChatCleanup({ client: defaultChatCleanupClient, kit: DOCK_CHAT_CLEANUP_KIT, copy, clock: Date.now });
}
