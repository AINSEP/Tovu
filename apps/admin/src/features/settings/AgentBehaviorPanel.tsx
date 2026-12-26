import { useSettingsSlice } from "@jini-ai/ui/panel-kit";
import { AGENT_BEHAVIOR_NAMESPACE, AGENT_BEHAVIOR_SWITCHES, agentBehaviorValue, type AgentBehaviorKey } from "@tovu/contracts/agent-behavior";
import { loadNamespaceValues, saveChangedEntries } from "@/lib/ledger-slice";
import { settingsRefreshPort } from "@/lib/shell-collaborators";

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

export function AgentBehaviorPanel() {
  const { value, onChange, loadError, saveState } = useSettingsSlice<Behavior>({
    load: loadBehavior, save: saveBehavior, defaultValue: {}, refreshPort: settingsRefreshPort,
    namespaces: [AGENT_BEHAVIOR_NAMESPACE],
  });
  return <section className="jini-settings-section" aria-label="Agent behavior">
    {AGENT_BEHAVIOR_SWITCHES.map(({ key, label, defaultValue }) => (
      <label key={key} className="jini-settings-subsection">
        <input type="checkbox" role="switch" checked={value?.[key] ?? defaultValue}
          disabled={value === null || Boolean(loadError)}
          onChange={event => onChange({ ...value, [key]: event.currentTarget.checked })} /> {label}
      </label>
    ))}
    {loadError && <p role="alert">Could not load agent behavior settings.</p>}
    <BehaviorSaveStatus status={saveState.status} />
  </section>;
}

function BehaviorSaveStatus({ status }: { status: "idle" | "saving" | "saved" | "error" }) {
  const message = { idle: "", saving: "Saving…", saved: "Saved", error: "Could not save agent behavior settings." };
  return <p role={status === "error" ? "alert" : "status"}>{message[status]}</p>;
}
