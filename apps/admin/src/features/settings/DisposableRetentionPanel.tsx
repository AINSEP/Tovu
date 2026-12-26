import type { useI18n } from "@jini-ai/ui";
import { useState } from "react";
import { DEFAULT_DISPOSABLE_RETENTION_DAYS, DISPOSABLE_RETENTION, parseDisposableRetentionDays } from "@tovu/contracts/disposable-retention";
import type { useSettingsSlice, SettingsSlice } from "@jini-ai/ui/panel-kit";
import { loadNamespaceValues, saveChangedEntries } from "@/lib/ledger-slice";
import { settingsRefreshPort } from "@/lib/shell-collaborators";
import { t } from "./host-settings-i18n";

const { namespace, key } = DISPOSABLE_RETENTION;

async function loadDays() {
  const value = parseDisposableRetentionDays({ value: (await loadNamespaceValues({ namespace })).get(key) });
  if (value === undefined) throw new Error("The automatic cleanup setting is unavailable.");
  return value;
}

export function DisposableRetentionPanel({ useI18nHook, useSettingsSliceHook }: {
  useI18nHook: typeof useI18n;
  useSettingsSliceHook: typeof useSettingsSlice;
}) {
  const { locale } = useI18nHook();
  const retention = useSettingsSliceHook<number>({
    load: loadDays,
    save: ({ next, previous }) => saveChangedEntries({ namespace, scope: "workspace", candidates: [{ key, valueJson: next, changed: next !== previous }] }),
    defaultValue: DEFAULT_DISPOSABLE_RETENTION_DAYS,
    namespaces: [namespace],
    refreshPort: settingsRefreshPort,
  });
  return (
    <section className="jini-settings-section" aria-label={t({ locale, key: "Automatic cleanup" })}>
      <div className="jini-settings-subsection">
        <h4>{t({ locale, key: "Automatic cleanup" })}</h4>
        <p className="jini-hint">{t({ locale, key: "Clear old archived server logs and abandoned temporary export files. Enter 0 to turn off automatic cleanup." })}</p>
        {retention.value !== null && !retention.loadError && <RetentionForm retention={retention} value={retention.value} locale={locale} />}
        <RetentionStatus loadError={retention.loadError} status={retention.saveState.status} locale={locale} />
      </div>
    </section>
  );
}

function RetentionForm({ retention, value, locale }: { retention: SettingsSlice<number>; value: number; locale: string }, _optional = {}) {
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
        {t({ locale, key: "Keep for (days)" })}{" "}
        <input className="jini-input" type="number" min={0} step={1}
          value={draft ?? value} disabled={saving}
          onChange={event => setDraft(event.currentTarget.value)} />
      </label>{" "}
      <button type="submit" className="jini-button jini-button-primary"
        disabled={days === undefined || saving || !changed}>{t({ locale, key: "Save" })}</button>
    </form>
  );
}

function RetentionStatus({ loadError, status, locale }: { loadError: string | null; status: string; locale: string }, _optional = {}) {
  if (loadError) return <p role="alert">{t({ locale, key: "Could not load automatic cleanup settings." })}</p>;
  if (status === "error") return <p role="alert">{t({ locale, key: "Could not save automatic cleanup settings." })}</p>;
  if (status === "saving") return <p role="status">{t({ locale, key: "Saving…" })}</p>;
  if (status === "saved") return <p role="status">{t({ locale, key: "Saved" })}</p>;
  return null;
}
