import { createContext, useCallback, useContext, useEffect, useState } from "react";
import {
  ChatPane, useChatPaneRuntimeInventory, type ChatPaneProps, type ChatPaneReadinessReason,
  type UseChatPaneRuntimeInventoryOptions,
} from "@jini-ai/chat/react";
import { navigate } from "@jini-ai/admin/shell/lib/router";

const InventoryPending = createContext<(pending: boolean) => void>(() => {});

function useReportedInventory(options: UseChatPaneRuntimeInventoryOptions) {
  const reportPending = useContext(InventoryPending);
  const inventory = useChatPaneRuntimeInventory(options);
  const pending = inventory.scanningAgents || inventory.connectingAgents;
  useEffect(() => reportPending(pending), [pending, reportPending]);
  return inventory;
}

export function ChatPaneWithAgentSettings(props: ChatPaneProps) {
  const { footer, onReadinessChange, scanningAgents } = props;
  const [reason, setReason] = useState<ChatPaneReadinessReason | null>(null);
  const [inventoryPending, setInventoryPending] = useState(true);
  const readReadiness = useCallback<NonNullable<ChatPaneProps["onReadinessChange"]>>(readiness => {
    setReason(readiness.reason);
    onReadinessChange?.(readiness);
  }, [onReadinessChange]);
  const showSettings = !scanningAgents && !inventoryPending && (reason === "no-agent-selected" || reason === "agent-unavailable");
  return <InventoryPending.Provider value={setInventoryPending}>
    <ChatPane {...props} onReadinessChange={readReadiness} useChatPaneRuntimeInventoryHook={useReportedInventory}
      footer={<>{footer}{showSettings && <button className="jini-button" type="button"
        onClick={() => navigate({ routePath: "/settings?tab=execution" })}>Choose an AI agent</button>}</>} />
  </InventoryPending.Provider>;
}
