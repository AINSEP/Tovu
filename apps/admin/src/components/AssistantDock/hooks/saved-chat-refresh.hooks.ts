import { useEffect, useMemo } from "react";
import { useChatPane, useConversation, type UseConversationOptions } from "@jini-ai/chat/react";

const disablePeerPolling = () => () => {};

type RefreshSignal = NonNullable<UseConversationOptions["refreshSignal"]>;

function createSavedChatRefresh(source: RefreshSignal) {
  const focus = new EventTarget();
  let reading = false;
  let invalidated = false;
  const notify = () => {
    if (reading) invalidated = true;
    else focus.dispatchEvent(new Event("focus"));
  };
  const loadMessages = async () => {
    reading = true;
    try {
      return await source.loadMessages();
    } finally {
      reading = false;
      // A reconnect during a pending read can carry a change newer than that read.
      if (invalidated) {
        invalidated = false;
        notify();
      }
    }
  };
  return { notify, signal: { ...source, focus, loadMessages, subscribe: disablePeerPolling } };
}

function useSavedChatConversation(options: UseConversationOptions) {
  const source = options.refreshSignal;
  const refresh = useMemo(() => source?.subscribe ? createSavedChatRefresh(source) : undefined, [source]);
  const conversation = useConversation({ ...options, refreshSignal: refresh?.signal ?? source });

  useEffect(() => {
    if (!source?.subscribe || !refresh || conversation.isStreaming) return;
    // The engine's subscription refreshes peer messages only. Its pane-local focus port
    // reconciles the full saved transcript without waking other admin focus listeners.
    const unsubscribe = source.subscribe({ onChange: refresh.notify });
    source.focus.addEventListener("focus", refresh.notify);
    return () => {
      unsubscribe();
      source.focus.removeEventListener("focus", refresh.notify);
    };
  }, [conversation.isStreaming, refresh, source]);

  return conversation;
}

/** Route durable history notifications through the pane's existing full reconciliation. */
export function useSavedChatPane(required: Parameters<typeof useChatPane>[0], _optional = {}) {
  return useChatPane(required, { useConversationHook: useSavedChatConversation });
}
