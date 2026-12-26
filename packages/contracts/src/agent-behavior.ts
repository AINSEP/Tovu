export const AGENT_BEHAVIOR_NAMESPACE = "core.agentBehavior";

export const AGENT_BEHAVIOR_SWITCHES = [
  { key: "askBeforeSwitchingTheme", label: "Ask before switching the site theme", defaultValue: true },
  { key: "holdUnknownScripts", label: "Hold back unknown scripts until visitors consent", defaultValue: true },
  { key: "blockSecretLookingExports", label: "Leave files that seem to hold a password or key out of exports", defaultValue: true },
] as const;

export type AgentBehaviorKey = typeof AGENT_BEHAVIOR_SWITCHES[number]["key"];

export function agentBehaviorValue({ value, defaultValue }: { value: unknown; defaultValue: boolean }, _options = {}): boolean {
  return typeof value === "boolean" ? value : defaultValue;
}
