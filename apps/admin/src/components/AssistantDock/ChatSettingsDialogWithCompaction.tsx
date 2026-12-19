import { useEffect, useState } from "react";
import { ConfirmDialog } from "@jini-ai/admin/react";
import { AssistantToggleRow } from "@jini-ai/admin/screens/assistant-settings/AssistantToggleRow";
import { ChatSettingsDialog } from "@jini-ai/chat/react";
import { CHAT_HISTORY_COMPACTION_KEY, CHAT_HISTORY_COMPACTION_NAMESPACE } from "@tovu/contracts/assistant-chat-history-policy";
import { adminSubagentsBindings } from "../../features/ai-assistant/owner-grant-bindings";
import { settingsApi } from "../../lib/admin-http/settings-api";

type Port = NonNullable<Parameters<typeof ChatSettingsDialog>[0]["historyCompaction"]>;

/** The "Compact chat history" switch's port, on the site's workspace ledger (a missing value reads as on,
 * like the server). Loads on first open; hidden (undefined) until then or when the read fails.
 * @complexity O(1): one read on first open, one write per change. */
function useHistoryCompactionPort({ open }: { open: boolean }, _optional = {}): Port | undefined {
  const [on, setOn] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || on !== undefined) return;
    let active = true;
    settingsApi.getSettingsEffective({ namespace: CHAT_HISTORY_COMPACTION_NAMESPACE }).then(
      ({ data }) => { if (active) setOn(data.find(row => row.key === CHAT_HISTORY_COMPACTION_KEY)?.value !== false); },
      () => {},
    );
    return () => { active = false; };
  }, [open, on]);

  if (on === undefined) return undefined;
  const onChange = async ({ on: next }: { on: boolean }) => {
    setBusy(true); setError(null);
    try {
      await settingsApi.setSetting({ namespace: CHAT_HISTORY_COMPACTION_NAMESPACE, key: CHAT_HISTORY_COMPACTION_KEY, scope: "workspace", valueJson: next });
      setOn(next);
    } catch { setError("Could not save the change. Try again."); } finally { setBusy(false); }
  };
  return { on, busy, error, onChange: (input) => { void onChange(input); } };
}

function ChatPersonalMcpSettings({ t }: { t: (key: string) => string }) {
  const { InfoTip, useAdminSubagentsHook, copy } = adminSubagentsBindings;
  const controller = useAdminSubagentsHook({ t });
  const { settings, busy, dialog, loadError, saveError } = controller;
  if (!settings?.canEdit || loadError || settings.unavailableReason || !settings.agents?.length) return null;
  return <section className="jini-assistant-tool-sources" aria-label={t("Personal MCP servers")}>
    <h3>{t("Personal MCP servers")}</h3>
    {settings.agents.map(agent => <AssistantToggleRow key={agent.id} variant="switch" t={t} InfoTip={InfoTip}
      label={t(`Also use ${agent.name}'s personal MCP servers.`)} info={t(copy.agentMcpInfo({ name: agent.name }))}
      checked={settings.byAgent?.[agent.id]?.capabilities?.userMcp ?? settings.capabilities?.userMcp ?? false}
      disabled={busy} onChange={enabled => { void controller.setAgentMcp({ agentId: agent.id, enabled }); }} />)}
    {saveError && <p role="alert">{saveError}</p>}
    <ConfirmDialog {...dialog} agentMayConfirm={false} />
  </section>;
}

/** Jini's chat settings dialog with Tovu's saved history-compaction setting wired into its switch. */
export function ChatSettingsDialogWithCompaction(props: Parameters<typeof ChatSettingsDialog>[0]) {
  const historyCompaction = useHistoryCompactionPort({ open: props.open });
  const displayExtra = <>
    {props.displayExtra}
    {props.open && props.permissions.canEdit && <ChatPersonalMcpSettings t={props.t ?? (key => key)} />}
  </>;
  return <ChatSettingsDialog {...props} displayExtra={displayExtra} {...(historyCompaction ? { historyCompaction } : {})} />;
}
