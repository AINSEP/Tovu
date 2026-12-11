import { useLayoutEffect, useRef, useState } from "react";
import { adminHref } from "@jini-ai/admin/shell/lib/router";
import type { AssistantChatsPort, AssistantConversation } from "@jini-ai/admin/shell/hooks/assistant-chats-port.hooks";
import type { UseAssistantChats } from "@jini-ai/admin/shell/hooks/use-assistant-chats.hooks";
import { contextContinueLevel, latestInputTokens, toolTurnCapMessageId, type ChatMessage } from "@jini-ai/chat/core";
import { useConversationLinkBuilder } from "@/features/routines/use-conversation-deep-link";
import { buildForkSeed, FORK_SUMMARY_LIMITS, FORK_UNAVAILABLE, summarizeUpToMessage } from "../fork-from-message";

// Jini offers a fork for large contexts, but only a same-chat retry at the tool limit.
function cappedTurn(messages: ChatMessage[]): string | null {
  const id = toolTurnCapMessageId({ messages });
  if (!id) return null;
  const inputTokens = latestInputTokens({ messages: messages.slice(-FORK_SUMMARY_LIMITS.maxMessages) });
  return contextContinueLevel({ inputTokens }) ? null : id;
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
  const [cap, setCap] = useState(() => cappedTurn(initialMessages));
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<symbol | "selecting" | null>(null);
  const [created, setCreated] = useState<AssistantConversation[]>([]);
  const [source, setSource] = useState({ paneKey, principalId });
  if (source.paneKey !== paneKey || source.principalId !== principalId) {
    setSource({ paneKey, principalId });
    setCap(cappedTurn(initialMessages));
    setError(null);
    if (source.principalId !== principalId) setCreated([]);
  }
  useLayoutEffect(() => () => { live.current = null; }, [principalId, paneKey]);
  useLayoutEffect(() => () => { pending.current = null; }, [principalId, paneKey, activeId]);

  // Lazy adoption changes activeId without remounting the pane. Keep its live turns.
  function onMessagesChange({ messages }: { messages: ChatMessage[] }) {
    live.current = { paneKey, messages };
    setCap(cappedTurn(messages));
    chats.onMessagesChange({ messages });
  }

  async function onForkFromMessage({ sessionId, messageId }: { sessionId: string; messageId: string }) {
    if (pending.current) return;
    if (!sessionId.trim() || sessionId !== activeId || !messageId.trim()) return setError(FORK_UNAVAILABLE);
    const request = Symbol();
    pending.current = request;
    setError(null);
    try {
      const messages = live.current?.paneKey === paneKey ? live.current.messages : initialMessages;
      const plan = summarizeUpToMessage({ messages, messageId });
      if ("error" in plan) return setError(plan.error);
      const owned = await lookup({ id: sessionId });
      if (pending.current !== request) return;
      if (!owned) return setError(FORK_UNAVAILABLE);

      const sourceHref = adminHref({ routePath: hrefFor({ conversationId: sessionId }) });
      // POST seeds the title only. Persist the context before select loads the new pane.
      const conversation = await port.createConversation({}, { firstMessage: plan.title });
      if (pending.current !== request) {
        await port.deleteConversation({ id: conversation.id });
        return;
      }
      try {
        const message = buildForkSeed({ summary: plan.summary, sourceHref, conversationId: conversation.id });
        await port.saveMessage({ conversationId: conversation.id, message });
      } catch (cause) {
        await port.deleteConversation({ id: conversation.id }).catch(() => undefined);
        throw cause;
      }
      if (pending.current !== request) return;
      setCreated(previous => [{ ...conversation, messageCount: 1 }, ...previous]);
      chats.select({ id: conversation.id });
      // select returns void. Keep the lock until the new pane commits.
      pending.current = "selecting";
    } catch (cause) {
      if (pending.current !== request) return;
      console.error("[AssistantDock] Could not continue in a new chat", cause);
      setError("Couldn't open the new chat. Please try again.");
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }

  // select loads messages but doesn't refresh the picker. Retire local entries on the next list read.
  const missing = created.filter(chat => !conversations.some(row => row.id === chat.id));
  if (source.principalId === principalId && missing.length !== created.length) setCreated(missing);
  return {
    useChats: () => ({ ...chats, conversations: missing.length ? [...missing, ...conversations] : conversations, onMessagesChange }),
    onForkFromMessage, error,
    continueAtCap: cap && activeId ? () => void onForkFromMessage({ messageId: cap, sessionId: activeId }) : undefined,
  };
}
