export const AGENT_BEHAVIOR_NAMESPACE = "core.agentBehavior";

/** `confirm`: the assistant needs a person's approval card to change the switch. */
export const AGENT_BEHAVIOR_SWITCHES = [
  { key: "askBeforeSwitchingTheme", label: "Ask before switching the site theme", defaultValue: true, confirm: true },
  { key: "holdUnknownScripts", label: "Hold back unknown scripts until visitors consent", defaultValue: true, confirm: true },
  { key: "blockSecretLookingExports", label: "Leave files that seem to hold a password or key out of exports", defaultValue: true, confirm: true },
  { key: "secureNewDatabaseConnections", label: "Use secure settings for new database connections when the server supports them", defaultValue: true, confirm: false },
] as const;

export type AgentBehaviorKey = typeof AGENT_BEHAVIOR_SWITCHES[number]["key"];

export function agentBehaviorValue({ value, defaultValue }: { value: unknown; defaultValue: boolean }, _options = {}): boolean {
  return typeof value === "boolean" ? value : defaultValue;
}
