import { useEffect, useState } from "react";
import { CHAT_HISTORY_COMPACTION_INFO, CHAT_HISTORY_COMPACTION_KEY, CHAT_HISTORY_COMPACTION_LABEL, CHAT_HISTORY_COMPACTION_NAMESPACE } from "@tovu/contracts/assistant-chat-history-policy";
import { settingsApi } from "../../lib/admin-http/settings-api";

/** One switch for the boot-time shrink of old chats; a missing value reads as on, matching the server default.
 * @complexity O(1): one read on mount, one write per change. */
export function ChatHistoryCompactionPanel() {
  const [enabled, setEnabled] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    settingsApi.getSettingsEffective({ namespace: CHAT_HISTORY_COMPACTION_NAMESPACE }).then(
      ({ data }) => { if (active) setEnabled(data.find(row => row.key === CHAT_HISTORY_COMPACTION_KEY)?.value !== false); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, []);

  async function change(next: boolean) {
    setBusy(true); setFailed(false);
    try {
      await settingsApi.setSetting({ namespace: CHAT_HISTORY_COMPACTION_NAMESPACE, key: CHAT_HISTORY_COMPACTION_KEY, scope: "workspace", valueJson: next });
      setEnabled(next);
    } catch { setFailed(true); } finally { setBusy(false); }
  }

  if (enabled === undefined) return null;
  return (
    <section className="jini-settings-section" aria-label={CHAT_HISTORY_COMPACTION_LABEL}>
      <div className="jini-settings-subsection">
        <div className="jini-section-head"><div>
          <h4>{CHAT_HISTORY_COMPACTION_LABEL}</h4>
          <p className="jini-hint">{CHAT_HISTORY_COMPACTION_INFO}</p>
        </div></div>
        <label>
          <input type="checkbox" checked={enabled} disabled={busy} onChange={event => { void change(event.target.checked); }} /> {CHAT_HISTORY_COMPACTION_LABEL}
        </label>
        {failed && <p className="jini-hint" role="alert">Could not save the change. Try again.</p>}
      </div>
    </section>
  );
}
