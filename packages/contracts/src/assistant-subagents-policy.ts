import type { NativeCapabilities } from "@jini-ai/core/contracts/agents";

/** Host policy: Full CLI access defaults ON locally; only the owner's admin action may change this grant. */
export const ASSISTANT_SUBAGENTS_NAMESPACE = "core.assistant-full-cli";
export const ASSISTANT_SUBAGENTS_KEY = "enabled";
/** Per owner and site; the legacy workspace boolean remains the fallback for existing installs. */
export const ASSISTANT_CLI_PERMISSIONS_KEY = "permissions";
export const ASSISTANT_CLI_CAPABILITIES = [
  { key: "shell", label: "Bash/shell", description: "Run terminal commands such as git, npm or scripts." },
  { key: "fileWrite", label: "File edit/write", description: "Create and edit files with the CLI's file tools." },
  { key: "userMcp", label: "Your MCP servers", description: "Use the MCP servers set up in your own CLI. Off may not block servers added by your organization's policy." },
  { key: "subagents", label: "Subagents/Task", description: "Hand parts of a task to other agents." },
  { key: "userSettings", label: "Your skills and settings", description: "Load your own CLI skills, settings, hooks and plugins." },
  { key: "web", label: "Web fetch/search", description: "Use the CLI's web fetch and web search." },
  { key: "workflows", label: "Workflows", description: "Use scheduled tasks, worktrees and remote workflows." },
  { key: "loginEnvironment", label: "Your shell environment", description: "Start runs with your login shell's PATH and environment." },
] as const;
export const CLI_CAPABILITY_KEYS = ASSISTANT_CLI_CAPABILITIES.map(({ key }) => key);
export type AssistantCliCapability = typeof ASSISTANT_CLI_CAPABILITIES[number]["key"];
type Assert<T extends true> = T;
export type AssistantCliCapabilityKeysMatch = Assert<[Exclude<AssistantCliCapability, keyof NativeCapabilities> | Exclude<keyof NativeCapabilities, AssistantCliCapability>] extends [never] ? true : false>;
export interface AssistantCliAgentPermissions { enabled?: boolean; capabilities?: Partial<Record<AssistantCliCapability, boolean>> }
export interface AssistantCliPermissions { enabled: boolean; capabilities: Record<AssistantCliCapability, boolean>; byAgent?: Record<string, AssistantCliAgentPermissions> }
export const ASSISTANT_SUBAGENTS_WRITE_REASON = "Only the owner can change Full CLI access through Admin AI Assistant settings.";

/** The attached admin tab handles the request with its existing owner grant controller. */
export const AGENT_PERSONAL_MCP_CAPABILITY = {
  id: "admin.set_agent_personal_mcp",
  description: "Turn one Local CLI agent's own personal MCP servers on or off. Use the agentId from assistant_detect_execution_agents. Turning access on opens the owner's existing Allow dialog in the attached admin tab. Report confirmation-required as pending. Turning access off uses the same owner-only setting and can stop affected chats.",
  inputSchema: { type: "object", additionalProperties: false, required: ["agentId", "enabled"],
    properties: { agentId: { type: "string" }, enabled: { type: "boolean" } } },
  inputExample: { agentId: "codex", enabled: false },
  risk: "write", surface: "session",
} as const satisfies import("@jini-ai/core/contracts/capabilities").CapabilityDef;
