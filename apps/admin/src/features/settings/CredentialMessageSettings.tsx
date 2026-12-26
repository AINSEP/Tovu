import { useSettingsSlice } from "@jini-ai/ui/panel-kit";
import { CREDENTIAL_MESSAGE_POLICY } from "@tovu/contracts/credential-message-policy";
import { loadNamespaceValues, saveChangedEntries } from "../../lib/ledger-slice";
import { settingsRefreshPort } from "../../lib/shell-collaborators";

const { namespace, key } = CREDENTIAL_MESSAGE_POLICY;

export function CredentialMessageSettings() {
  const setting = useSettingsSlice<boolean>({
    refreshPort: settingsRefreshPort,
    defaultValue: false,
    namespaces: [namespace],
    load: async () => (await loadNamespaceValues({ namespace })).get(key) === true,
    save: ({ next, previous }) =>
      saveChangedEntries({ namespace, scope: "workspace", candidates: [{ key, valueJson: next, changed: next !== previous }] }),
  });
  return (
    <section className="jini-settings-section">
      <label>
        <input
          type="checkbox"
          checked={setting.value === true}
          disabled={setting.value === null}
          onChange={event => setting.onChange(event.currentTarget.checked)}
        />
        Block chat messages that contain credentials
      </label>
      <p className="jini-hint">When off, the chat removes detected credentials and shows a warning.</p>
      {setting.loadError && <p role="alert">{setting.loadError}</p>}
      {setting.saveState.status === "error" && <p role="alert">{setting.saveState.message}</p>}
    </section>
  );
}
