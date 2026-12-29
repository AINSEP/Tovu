import { useEffect, useState } from "react";
import { ChatSettingsDialog } from "@jini-ai/chat/react";
import { CHAT_HISTORY_COMPACTION_KEY, CHAT_HISTORY_COMPACTION_NAMESPACE } from "@tovu/contracts/assistant-chat-history-policy";
import { ASSISTANT_ALWAYS_ON_KEY, ASSISTANT_LIVE_CHATS_NAMESPACE, ASSISTANT_STOP_ON_EXIT_KEY } from "@tovu/contracts/assistant-live-chat-policy";
import { assistantLiveChatsApi } from "../../lib/admin-http/assistant-live-chats-api";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { ApiError } from "../../lib/admin-http/request";
import { settingsApi } from "../../lib/admin-http/settings-api";
import { useAssistantRuntimePreferencesPreference } from "./assistant-runtime-preferences.adapter";

type Port = NonNullable<Parameters<typeof ChatSettingsDialog>[0]["historyCompaction"]>;

function switchFailure({ error, fallback }: { error: unknown; fallback: string }): string {
  if (!(error instanceof ApiError)) return fallback;
  const message = error.message || fallback;
  const text = error.code ? `${message} (${error.code})` : message;
  return redactSecretShapes({ text }).text;
}

/** What the control shows for a failed write: fixed words, so the server's own text stays out of the dialog. */
const SWITCH_SAVE_FAILED = "Could not save the change. Try again.";

/** One on/off switch's port, on the site's workspace ledger (a missing value uses the setting default, like the
 * server). Loads on first open; hidden (undefined) until then or when the read fails.
 * @complexity O(1): one read on first open, one write per change. */
function useSiteSwitchPort({ open, namespace, settingKey, defaultOn }: { open: boolean; namespace: string; settingKey: string; defaultOn: boolean }, _optional = {}): Port | undefined {
  const [on, setOn] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || on !== undefined) return;
    let active = true;
    settingsApi.getSettingsEffective({ namespace }).then(
      ({ data }) => { if (active) setOn(Boolean(data.find(row => row.key === settingKey)?.value ?? defaultOn)); },
      (error: unknown) => {
        if (active) console.warn(switchFailure({ error, fallback: "Could not load the chat setting." }));
      },
    );
    return () => { active = false; };
  }, [open, on, namespace, settingKey, defaultOn]);

  if (on === undefined) return undefined;
  const onChange = async ({ on: next }: { on: boolean }) => {
    setBusy(true); setError(null);
    try {
      await settingsApi.setSetting({ namespace, key: settingKey, scope: "workspace", valueJson: next });
      setOn(next);
    } catch (error) {
      console.warn(switchFailure({ error, fallback: "Could not save the change." }));
      setError(SWITCH_SAVE_FAILED);
    } finally { setBusy(false); }
  };
  return { on, busy, error, onChange: (input) => { void onChange(input); } };
}

/** Whether the host keeps live chats off, so the saved switch cannot turn them on. Unlocked when the
 * read fails. @complexity O(1): one read per dialog open. */
function useLiveChatsHostLock({ open }: { open: boolean }, _optional = {}): boolean {
  const [locked, setLocked] = useState(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    assistantLiveChatsApi.status().then(
      (status) => { if (active) setLocked(status.locked === true); },
      (error: unknown) => {
        if (active) console.warn(switchFailure({ error, fallback: "Could not check whether the host locks live chats." }));
      },
    );
    return () => { active = false; };
  }, [open]);
  return locked;
}

/** Jini's chat settings dialog with Tovu's saved site switches wired in: history compaction, Always on and Stop on exit. */
export function ChatSettingsDialogWithCompaction({
  useSiteSwitchPortHook = useSiteSwitchPort, useLiveChatsHostLockHook = useLiveChatsHostLock, ...props
}: Parameters<typeof ChatSettingsDialog>[0] & {
  useSiteSwitchPortHook?: typeof useSiteSwitchPort; useLiveChatsHostLockHook?: typeof useLiveChatsHostLock;
}) {
  const historyCompaction = useSiteSwitchPortHook({ open: props.open, namespace: CHAT_HISTORY_COMPACTION_NAMESPACE, settingKey: CHAT_HISTORY_COMPACTION_KEY, defaultOn: true });
  const alwaysOn = useSiteSwitchPortHook({ open: props.open, namespace: ASSISTANT_LIVE_CHATS_NAMESPACE, settingKey: ASSISTANT_ALWAYS_ON_KEY, defaultOn: true });
  const stopOnExit = useSiteSwitchPortHook({ open: props.open, namespace: ASSISTANT_LIVE_CHATS_NAMESPACE, settingKey: ASSISTANT_STOP_ON_EXIT_KEY, defaultOn: false });
  const locked = useLiveChatsHostLockHook({ open: props.open });
  // Use the dock's controller so the settings dialog and the existing gear share updates and one saved value.
  const { preferences, update, saveFailed } = useAssistantRuntimePreferencesPreference({ enabled: props.open });
  const multipleAgents = {
    on: preferences.preferSubagents,
    onChange: ({ on }: { on: boolean }) => update({ preferSubagents: on }),
    error: saveFailed ? SWITCH_SAVE_FAILED : null,
  };
  return <ChatSettingsDialog {...props} multipleAgents={multipleAgents} {...(historyCompaction ? { historyCompaction } : {})} {...(alwaysOn ? { alwaysOn: { ...alwaysOn, locked } } : {})} {...(stopOnExit ? { stopOnExit } : {})} />;
}
