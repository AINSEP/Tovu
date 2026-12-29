import type { useI18n } from "@jini-ai/ui";
import type { useSettingsSlice } from "@jini-ai/ui/panel-kit";
import { AGENT_BEHAVIOR_NAMESPACE, AGENT_BEHAVIOR_SWITCHES, agentBehaviorValue, type AgentBehaviorKey } from "@tovu/contracts/agent-behavior";
import { loadNamespaceValues, saveChangedEntries } from "@/lib/ledger-slice";
import { settingsRefreshPort } from "@/lib/shell-collaborators";
import { t } from "./host-settings-i18n";

type Behavior = Partial<Record<AgentBehaviorKey, boolean>>;

async function loadBehavior(): Promise<Behavior> {
  const values = await loadNamespaceValues({ namespace: AGENT_BEHAVIOR_NAMESPACE });
  return Object.fromEntries(AGENT_BEHAVIOR_SWITCHES.map(({ key, defaultValue }) => [
    key, agentBehaviorValue({ value: values.get(key), defaultValue }),
  ]));
}

async function saveBehavior({ next, previous }: { next: Behavior; previous: Behavior }) {
  return saveChangedEntries({
    namespace: AGENT_BEHAVIOR_NAMESPACE, scope: "workspace",
    candidates: AGENT_BEHAVIOR_SWITCHES.map(({ key, defaultValue }) => ({
      key, valueJson: next[key] ?? defaultValue, changed: next[key] !== previous[key],
    })),
  });
}

export function AgentBehaviorPanel({ useI18nHook, useSettingsSliceHook }: {
  useI18nHook: typeof useI18n;
  useSettingsSliceHook: typeof useSettingsSlice;
}) {
  const { locale } = useI18nHook();
  const { value, onChange, loadError, saveState } = useSettingsSliceHook<Behavior>({
    load: loadBehavior, save: saveBehavior, defaultValue: {}, refreshPort: settingsRefreshPort,
    namespaces: [AGENT_BEHAVIOR_NAMESPACE],
  });
  return <section className="jini-settings-section" aria-label={t({ locale, key: "Agent behavior" })}>
    {AGENT_BEHAVIOR_SWITCHES.map(({ key, label, defaultValue }) => (
      <label key={key} className="jini-settings-subsection">
        <input type="checkbox" role="switch" checked={value?.[key] ?? defaultValue}
          disabled={value === null || Boolean(loadError)}
          onChange={event => onChange({ ...value, [key]: event.currentTarget.checked })} /> {t({ locale, key: label })}
      </label>
    ))}
    {loadError && <p role="alert">{t({ locale, key: "Could not load agent behavior settings." })}</p>}
    <BehaviorSaveStatus status={saveState.status} locale={locale} />
  </section>;
}

function BehaviorSaveStatus({ status, locale }: { status: "idle" | "saving" | "saved" | "error"; locale: string }) {
  const message = { idle: "", saving: "Saving…", saved: "Saved", error: "Could not save agent behavior settings." };
  return <p role={status === "error" ? "alert" : "status"}>{t({ locale, key: message[status] })}</p>;
}
