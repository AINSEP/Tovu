import { useEffect, useState } from "react";
import { ChatSettingsDialog } from "@jini-ai/chat/react";
import { CHAT_HISTORY_COMPACTION_KEY, CHAT_HISTORY_COMPACTION_NAMESPACE } from "@tovu/contracts/assistant-chat-history-policy";
import { ASSISTANT_ALWAYS_ON_KEY, ASSISTANT_LIVE_CHATS_NAMESPACE } from "@tovu/contracts/assistant-live-chat-policy";
import { assistantLiveChatsApi } from "../../lib/admin-http/assistant-live-chats-api";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { ApiError } from "../../lib/admin-http/request";
import { settingsApi } from "../../lib/admin-http/settings-api";

type Port = NonNullable<Parameters<typeof ChatSettingsDialog>[0]["historyCompaction"]>;

function switchFailure({ error, fallback }: { error: unknown; fallback: string }): string {
  if (!(error instanceof ApiError)) return fallback;
  const message = error.message || fallback;
  const text = error.code ? `${message} (${error.code})` : message;
  return redactSecretShapes({ text }).text;
}

/** What the control shows for a failed write: fixed words, so the server's own text stays out of the dialog. */
const SWITCH_SAVE_FAILED = "Could not save the change. Try again.";

/** One on/off switch's port, on the site's workspace ledger (a missing value reads as on, like the
 * server). Loads on first open; hidden (undefined) until then or when the read fails.
 * @complexity O(1): one read on first open, one write per change. */
function useSiteSwitchPort({ open, namespace, settingKey }: { open: boolean; namespace: string; settingKey: string }, _optional = {}): Port | undefined {
  const [on, setOn] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || on !== undefined) return;
    let active = true;
    settingsApi.getSettingsEffective({ namespace }).then(
      ({ data }) => { if (active) setOn(data.find(row => row.key === settingKey)?.value !== false); },
      (error: unknown) => {
        if (active) console.warn(switchFailure({ error, fallback: "Could not load the chat setting." }));
      },
    );
    return () => { active = false; };
  }, [open, on, namespace, settingKey]);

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

/** Jini's chat settings dialog with Tovu's saved site switches wired in: history compaction and Always on. */
export function ChatSettingsDialogWithCompaction({ useLiveChatsHostLockHook = useLiveChatsHostLock, useSiteSwitchPortHook = useSiteSwitchPort, ...props }: Parameters<typeof ChatSettingsDialog>[0] & { useLiveChatsHostLockHook?: typeof useLiveChatsHostLock; useSiteSwitchPortHook?: typeof useSiteSwitchPort }) {
  const historyCompaction = useSiteSwitchPortHook({ open: props.open, namespace: CHAT_HISTORY_COMPACTION_NAMESPACE, settingKey: CHAT_HISTORY_COMPACTION_KEY });
  const alwaysOn = useSiteSwitchPortHook({ open: props.open, namespace: ASSISTANT_LIVE_CHATS_NAMESPACE, settingKey: ASSISTANT_ALWAYS_ON_KEY });
  const locked = useLiveChatsHostLockHook({ open: props.open });
  return <ChatSettingsDialog {...props} {...(historyCompaction ? { historyCompaction } : {})} {...(alwaysOn ? { alwaysOn: { ...alwaysOn, locked } } : {})} />;
}
