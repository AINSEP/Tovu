import type { NativeCapabilities } from "@jini-ai/core/contracts/agents";

/** Host policy: Full CLI access defaults ON locally; only the owner's admin action may change this grant. */
export const ASSISTANT_SUBAGENTS_NAMESPACE = "core.assistant-full-cli";
export const ASSISTANT_SUBAGENTS_KEY = "enabled";
/** Per owner and site; the legacy workspace boolean remains the fallback for existing installs. */
export const ASSISTANT_CLI_PERMISSIONS_KEY = "permissions";
export const ASSISTANT_CLI_CAPABILITIES = [
  { key: "shell", label: "Bash/shell", description: "Run terminal commands such as git, npm or scripts." },
  { key: "fileWrite", label: "File edit/write", description: "Create and edit files with the CLI's file tools." },
  { key: "subagents", label: "Subagents/Task", description: "Hand parts of a task to other agents." },
  { key: "userSettings", label: "Your skills and settings", description: "Load your own CLI skills, settings, hooks and plugins." },
  { key: "web", label: "Web fetch/search", description: "Use the CLI's web fetch and web search." },
  { key: "workflows", label: "Workflows", description: "Use scheduled tasks, worktrees and remote workflows." },
  { key: "loginEnvironment", label: "Your shell environment", description: "Start runs with your login shell's PATH and environment." },
] as const;
/** Owner 2026-12-30: the site assistant never loads the MCP servers a person set up in their own CLI.
 * The key stays in every snapshot, always false, because the CLI runtime reads a missing value as on.
 * It is not an owner switch: no screen, route, chat tool or consent card can turn it on. */
export const PERSONAL_MCP_CAPABILITY = "userMcp";
/** Owner switches plus the fixed personal-MCP key, so every stored and projected snapshot is complete. */
export const CLI_CAPABILITY_KEYS: readonly AssistantCliCapability[] = [...ASSISTANT_CLI_CAPABILITIES.map(({ key }) => key), PERSONAL_MCP_CAPABILITY];
/** A capability the owner can switch on or off. */
export type AssistantCliOwnerCapability = typeof ASSISTANT_CLI_CAPABILITIES[number]["key"];
export type AssistantCliCapability = AssistantCliOwnerCapability | typeof PERSONAL_MCP_CAPABILITY;
type Assert<T extends true> = T;
export type AssistantCliCapabilityKeysMatch = Assert<[Exclude<AssistantCliCapability, keyof NativeCapabilities> | Exclude<keyof NativeCapabilities, AssistantCliCapability>] extends [never] ? true : false>;
export interface AssistantCliAgentPermissions { enabled?: boolean; capabilities?: Partial<Record<AssistantCliCapability, boolean>> }
export interface AssistantCliPermissions { enabled: boolean; capabilities: Record<AssistantCliCapability, boolean>; byAgent?: Record<string, AssistantCliAgentPermissions> }
export const ASSISTANT_SUBAGENTS_WRITE_REASON = "Only the owner can change Full CLI access through Admin AI Assistant settings.";

