import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChatMessage } from "@jini-ai/chat/core";
import { createVisitorPageControl } from "./visitor-page-control";
import { createSiteAssistantTransport } from "./site-assistant-transport";
import type { SiteAssistantTransportOptions } from "./site-assistant-transport";
import { clearSiteAssistantState, loadSiteAssistantState, saveSiteAssistantState } from "./session-store";
import { readSiteChatOpen, useSiteAssistantActivation, useSiteAssistantComparison, useSiteAssistantSurface } from "./SiteAssistantActivation.hooks";
import { useSiteToolConfirmation } from "./SiteToolConfirmation.hooks";
import { createSiteChatI18n } from "./site-chat-i18n";
/** Manage the visitor assistant's session, transport and conversation actions. */
export function useSiteAssistantWidget(_required: Record<string, never>, _options = {}) {
  // Read storage once; resetting ChatPane also clears this persisted transcript.
  const [initialState] = useState(() => loadSiteAssistantState());
  const root = document.getElementById("tovu-site-assistant-root");
  const comparisonControl = useSiteAssistantComparison({ root });
  const [open, setOpen] = useState(() => readSiteChatOpen({ persistedOpen: initialState.open, root }));
  const [paneKey, setPaneKey] = useState(0);
  const { panelRef, launcherRef, closePanel, i18n, suggestions } = useSiteAssistantSurface({ open, setOpen }, { resetKey: paneKey });
  const { t } = i18n;
  const { toggleOpen } = useSiteAssistantActivation({ root, open, setOpen });
  const liveState = useRef(initialState);
  const frontend = useMemo(() => createVisitorPageControl({ document, beforeNavigate: ({ messages }) => saveSiteAssistantState({ ...liveState.current, messages: messages ?? liveState.current.messages }) }), []);
  // Keep the live card receiver behind a ref so rerenders cannot replace an in-flight transport.
  const receiveCard = useRef<NonNullable<SiteAssistantTransportOptions["onToolConfirmation"]>>(() => {});
  useEffect(() => () => frontend.close({}), [frontend]);
  const transport = useMemo(() => createSiteAssistantTransport({}, { onToolConfirmation: (required) => receiveCard.current(required), frontend,
    translate: (key, vars) => createSiteChatI18n({ document }).t(key, vars) }), [frontend]);
  const toolConfirmation = useSiteToolConfirmation({ confirm: transport.answerApproval });
  useEffect(() => { receiveCard.current = toolConfirmation.receive; }, [toolConfirmation.receive]);
  const [hasMessages, setHasMessages] = useState(initialState.messages.length > 0);
  const [persistedMessages, setPersistedMessages] = useState<ChatMessage[]>(initialState.messages);
  useEffect(() => {
    liveState.current = { open, messages: persistedMessages };
    saveSiteAssistantState(liveState.current);
  }, [open, persistedMessages]);
  const resetConversation = useCallback(() => {
    setPaneKey((key) => key + 1);
    setHasMessages(false);
    // Clear storage synchronously so an immediate reload cannot resurrect the discarded chat.
    setPersistedMessages([]);
    clearSiteAssistantState();
    toolConfirmation.receive({ directive: null });
    liveState.current = { open, messages: [] };
  }, [toolConfirmation.receive, open]);
  const handleMessagesChange = useCallback((messages: ChatMessage[]) => {
    liveState.current = { open, messages };
    setHasMessages(messages.length > 0);
    setPersistedMessages(messages);
  }, [open]);
  return { open, paneKey, panelRef, launcherRef, closePanel, i18n, t, suggestions, toggleOpen,
    comparisonControl, transport, hasMessages, persistedMessages, resetConversation, handleMessagesChange, toolConfirmation };
}
