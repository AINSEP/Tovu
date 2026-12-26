import { useState } from "react";
import { DEFAULT_DISPOSABLE_RETENTION_DAYS, DISPOSABLE_RETENTION, parseDisposableRetentionDays } from "@tovu/contracts/disposable-retention";
import { useSettingsSlice, type SettingsSlice } from "@jini-ai/ui/panel-kit";
import { loadNamespaceValues, saveChangedEntries } from "@/lib/ledger-slice";
import { settingsRefreshPort } from "@/lib/shell-collaborators";

const { namespace, key } = DISPOSABLE_RETENTION;

async function loadDays() {
  const value = parseDisposableRetentionDays({ value: (await loadNamespaceValues({ namespace })).get(key) });
  if (value === undefined) throw new Error("The automatic cleanup setting is unavailable.");
  return value;
}

export function DisposableRetentionPanel() {
  const retention = useSettingsSlice<number>({
    load: loadDays,
    save: ({ next, previous }) => saveChangedEntries({ namespace, scope: "workspace", candidates: [{ key, valueJson: next, changed: next !== previous }] }),
    defaultValue: DEFAULT_DISPOSABLE_RETENTION_DAYS,
    namespaces: [namespace],
    refreshPort: settingsRefreshPort,
  });
  return (
    <section className="jini-settings-section" aria-label="Automatic cleanup">
      <div className="jini-settings-subsection">
        <h4>Automatic cleanup</h4>
        <p className="jini-hint">Clear old archived server logs and abandoned temporary export files. Enter 0 to turn off automatic cleanup.</p>
        {retention.value !== null && !retention.loadError && <RetentionForm retention={retention} value={retention.value} />}
        <RetentionStatus loadError={retention.loadError} status={retention.saveState.status} />
      </div>
    </section>
  );
}

function RetentionForm({ retention, value }: { retention: SettingsSlice<number>; value: number }, _optional = {}) {
  const [draft, setDraft] = useState<string>();
  const days = parseDisposableRetentionDays({ value: draft === undefined ? value : Number.parseFloat(draft) });
  const saving = retention.saveState.status === "saving";
  const changed = days !== value || retention.saveState.status === "error";
  return (
    <form onSubmit={event => {
      event.preventDefault();
      if (days === undefined || saving) return;
      retention.onChange(days);
      setDraft(undefined);
    }}>
      <label>
        Keep for (days){" "}
        <input className="jini-input" type="number" min={0} step={1}
          value={draft ?? value} disabled={saving}
          onChange={event => setDraft(event.currentTarget.value)} />
      </label>{" "}
      <button type="submit" className="jini-button jini-button-primary"
        disabled={days === undefined || saving || !changed}>Save</button>
    </form>
  );
}

function RetentionStatus({ loadError, status }: { loadError: string | null; status: string }, _optional = {}) {
  if (loadError) return <p role="alert">Could not load automatic cleanup settings.</p>;
  if (status === "error") return <p role="alert">Could not save automatic cleanup settings.</p>;
  if (status === "saving") return <p role="status">Saving…</p>;
  if (status === "saved") return <p role="status">Saved</p>;
  return null;
}
