import { EXECUTION_PROVIDER_KEYS_KEY, EXECUTION_PROVIDER_KEYS_NAMESPACE } from "@tovu/contracts/execution-provider-keys";
import { useSettingsSlice } from "@jini-ai/ui/panel-kit";
import { loadNamespaceValues, saveChangedEntries } from "../../lib/ledger-slice";
import { settingsRefreshPort } from "../../lib/shell-collaborators";

const namespace = EXECUTION_PROVIDER_KEYS_NAMESPACE;
const key = EXECUTION_PROVIDER_KEYS_KEY;

async function loadPreference(): Promise<boolean> {
  return (await loadNamespaceValues({ namespace })).get(key) !== false;
}

function savePreference({ next, previous }: { next: boolean; previous: boolean }, _optional = {}) {
  return saveChangedEntries({ namespace, scope: "user", candidates: [{ key, valueJson: next, changed: next !== previous }] });
}

export function ProviderKeysSetting({ useSettingsSliceHook = useSettingsSlice, t = (key: string) => key }: { t?: (key: string) => string } & { useSettingsSliceHook?: typeof useSettingsSlice }) {
  const preference = useSettingsSliceHook({
    refreshPort: settingsRefreshPort, load: loadPreference, save: savePreference,
    namespaces: [namespace], defaultValue: true,
  });
  const error = preference.loadError ?? (preference.saveState.status === "error" ? preference.saveState.message : null);
  return (
    <div>
      <label>
        <input type="checkbox" checked={preference.value ?? true} disabled={preference.value === null}
          onChange={event => preference.onChange(event.currentTarget.checked)} />
        {t("Select saved keys by provider")}
      </label>
      <p className="muted-cell">{t("When off, only the active key is used. Your other saved keys are kept.")}</p>
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
