import { createContext, useCallback, useContext, useEffect, useState } from "react";
import {
  ChatPane, useChatPaneRuntimeInventory, type useI18n, type ChatPaneProps, type ChatPaneReadinessReason, type ChatPaneAgent,
  type UseChatPaneRuntimeInventoryOptions,
} from "@jini-ai/chat/react";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import { t } from "../../features/ai-assistant/ai-assistant-i18n";
import { useSavedChatPane } from "./hooks/saved-chat-refresh.hooks";

const ReportInventory = createContext<(snapshot: { pending: boolean; agents: readonly ChatPaneAgent[] }) => void>(() => {});

function useReportedInventory(options: UseChatPaneRuntimeInventoryOptions) {
  const report = useContext(ReportInventory);
  const inventory = useChatPaneRuntimeInventory(options);
  const pending = inventory.scanningAgents || inventory.connectingAgents;
  useEffect(() => report({ pending, agents: inventory.agents }), [pending, inventory.agents, report]);
  return inventory;
}

export function ChatPaneWithAgentSettings({ useI18nHook, ...props }: ChatPaneProps & { useI18nHook: typeof useI18n }) {
  const { footer, onReadinessChange, scanningAgents } = props;
  const { locale } = useI18nHook();
  const [reason, setReason] = useState<ChatPaneReadinessReason | null>(null);
  const [inventory, setInventory] = useState({ pending: true, agents: props.agents ?? [] });
  const policy = dockWarningPolicy({ policy: props.nativeToolPolicy, agent: inventory.agents.find(agent => agent.id === props.selection?.agentId) });
  const readReadiness = useCallback<NonNullable<ChatPaneProps["onReadinessChange"]>>(readiness => {
    setReason(readiness.reason);
    onReadinessChange?.(readiness);
  }, [onReadinessChange, setReason]);
  const showSettings = !scanningAgents && !inventory.pending && (reason === "no-agent-selected" || reason === "agent-unavailable");
  return <ReportInventory.Provider value={setInventory}>
    <ChatPane {...props} {...(policy ? { nativeToolPolicy: policy } : {})} onReadinessChange={readReadiness} useChatPaneRuntimeInventoryHook={useReportedInventory}
      useChatPaneHook={props.useChatPaneHook ?? useSavedChatPane}
      footer={<>{footer}{showSettings && <button className="btn-secondary" type="button"
        onClick={() => navigate({ routePath: "/settings?tab=execution" })}>{t({ locale, key: "Choose an AI agent" })}</button>}</>} />
  </ReportInventory.Provider>;
}

/** The picker only explains adjustable limits. MCP access comes from the selected runtime's
 * inventory projection, so a fixed launch capability never appears as a switch to turn on. */
function dockWarningPolicy({ policy, agent }: {
  policy: ChatPaneProps["nativeToolPolicy"]; agent: ChatPaneAgent | undefined;
}, _optional = {}): ChatPaneProps["nativeToolPolicy"] {
  if (!policy?.nativeCapabilities) return policy;
  const { userMcp: _ignored, ...capabilities } = policy.nativeCapabilities;
  const loadsOwn = policy.nativeToolAccess === true && agent && "requiresPersonalMcp" in agent && agent.requiresPersonalMcp === true;
  return { ...policy, nativeCapabilities: { ...capabilities, ...(loadsOwn ? { userMcp: true } : {}) } };
}
