import { useLayoutEffect, useRef, useState } from "react";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { ApiError, describeApiError } from "@/lib/admin-http/request";
import { adminHref } from "@jini-ai/admin/shell/lib/router";
import type { AssistantChatsPort, AssistantConversation } from "@jini-ai/admin/shell/hooks/assistant-chats-port.hooks";
import type { UseAssistantChats } from "@jini-ai/admin/shell/hooks/use-assistant-chats.hooks";
import type { ChatMessage } from "@jini-ai/chat/core";
import { useConversationLinkBuilder } from "@/features/routines/use-conversation-deep-link";
import { buildForkSeed, FORK_UNAVAILABLE, summarizeUpToMessage } from "../fork-from-message";

function isForkTarget({ activeId, sessionId, messageId }: { activeId: string | null; sessionId: string; messageId: string }): boolean {
  return sessionId === activeId && Boolean(sessionId.trim()) && Boolean(messageId.trim());
}

const FORK_RECOVERY_COPY = {
  conflict: "The transcript changed. Reload the conversation. (CONFLICT)",
  unavailable: "Couldn't open the new chat. Please try again.",
};

function forkFailureKind({ error }: { error: unknown }): keyof typeof FORK_RECOVERY_COPY {
  if (error instanceof ApiError && error.status === 409 && error.code === "CONFLICT") return "conflict";
  return "unavailable";
}

async function discardIncompleteFork({ port, id }: { port: AssistantChatsPort; id: string }): Promise<void> {
  try {
    await port.deleteConversation({ id });
  } catch (error) {
    // Report cleanup independently so the original seed failure still reaches the user.
    console.error("Could not remove the incomplete conversation.",
      describeApiError({ e: error, fallback: describeErrorForLog({ err: error }) }, { includeCode: true }));
  }
}

async function createSeededFork({ port, plan, sourceHref, verifyOwnership, isCurrent }: {
  port: AssistantChatsPort;
  plan: ReturnType<typeof summarizeUpToMessage>;
  sourceHref: string;
  verifyOwnership: () => Promise<boolean>;
  isCurrent: () => boolean;
}): Promise<AssistantConversation | { error: string }> {
  if ("error" in plan) return plan;
  const unavailable = { error: FORK_UNAVAILABLE };
  if (!await verifyOwnership() || !isCurrent()) return unavailable;
  // The new chat needs its context before the picker loads it.
  const conversation = await port.createConversation({}, { firstMessage: plan.title });
  if (!isCurrent()) {
    await discardIncompleteFork({ port, id: conversation.id });
    return unavailable;
  }
  try {
    // POST seeds the title only. Persist the context before select loads the new pane.
    const message = buildForkSeed({ summary: plan.summary, sourceHref, conversationId: conversation.id });
    await port.saveMessage({ conversationId: conversation.id, message });
  } catch (error) {
    await discardIncompleteFork({ port, id: conversation.id });
    throw error;
  }
  return conversation;
}

export function useForkFromMessage({ chats, principalId, port, lookup }: {
  chats: UseAssistantChats;
  principalId?: string;
  port: AssistantChatsPort;
  lookup: (input: { id: string }) => Promise<boolean>;
}) {
  const { activeId, paneKey, initialMessages, conversations } = chats;
  const { hrefFor } = useConversationLinkBuilder();
  const live = useRef<{ paneKey: string; messages: ChatMessage[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<symbol | "selecting" | null>(null);
  const [created, setCreated] = useState<AssistantConversation[]>([]);
  const [source, setSource] = useState({ paneKey, principalId });
  if (source.paneKey !== paneKey || source.principalId !== principalId) {
    setSource({ paneKey, principalId });
    setError(null);
    if (source.principalId !== principalId) setCreated([]);
  }
  useLayoutEffect(() => () => { live.current = null; }, [principalId, paneKey]);
  useLayoutEffect(() => () => { pending.current = null; }, [principalId, paneKey, activeId]);

  // Lazy adoption changes activeId without remounting the pane. Keep its live turns.
  function onMessagesChange({ messages }: { messages: ChatMessage[] }) {
    live.current = { paneKey, messages };
    chats.onMessagesChange({ messages });
  }

  /** The pane's live turns when they belong to this pane, else the turns it opened with. */
  function currentMessages(): ChatMessage[] {
    return live.current?.paneKey === paneKey ? live.current.messages : initialMessages;
  }

  async function onForkFromMessage({ sessionId, messageId }: { sessionId: string; messageId: string }) {
    if (pending.current) return;
    if (!isForkTarget({ sessionId, activeId, messageId })) return setError(FORK_UNAVAILABLE);
    const request = Symbol();
    pending.current = request;
    const isCurrent = () => pending.current === request;
    setError(null);
    try {
      const plan = summarizeUpToMessage({ messages: currentMessages(), messageId });
      const sourceHref = adminHref({ routePath: hrefFor({ conversationId: sessionId }) });
      const conversation = await createSeededFork({
        port, plan, sourceHref, verifyOwnership: () => lookup({ id: sessionId }), isCurrent,
      });
      if (!isCurrent()) return;
      if ("error" in conversation) return setError(conversation.error);
      setCreated(previous => [{ ...conversation, messageCount: 1 }, ...previous]);
      chats.select({ id: conversation.id });
      // select returns void. Keep the lock until the new pane commits.
      pending.current = "selecting";
    } catch (error) {
      if (!isCurrent()) return;
      // The cleanup has its own report. Only the known conflict needs distinct recovery copy.
      setError(FORK_RECOVERY_COPY[forkFailureKind({ error })]);
    } finally {
      if (isCurrent()) pending.current = null;
    }
  }

  // select loads messages but doesn't refresh the picker. Retire local entries on the next list read.
  const missing = created.filter(chat => !conversations.some(row => row.id === chat.id));
  if (source.principalId === principalId && missing.length !== created.length) setCreated(missing);
  return {
    useChats: () => ({ ...chats, conversations: missing.length ? [...missing, ...conversations] : conversations, onMessagesChange }),
    onForkFromMessage, error,
  };
}
