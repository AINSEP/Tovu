import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import type { AgentPluginsPort } from "@jini-ai/admin/screens/integrations/agent-plugin-ports";
import { requestOnce } from "@/lib/admin-http/request";
import { createAdminToolInvoke, type AdminToolInvoke } from "@/lib/admin-http/tool-invoke";
import { defaultAgentPluginsPort } from "./hooks/agent-plugins-dependencies.hooks";

/**
 * @file The Agent Plugins screen's uninstall, over the single-use admin tool transport.
 * Without this port the screen offers no way to remove a plugin the owner uploaded.
 */

/**
 * The port's `uninstallAgentPlugin`: removes the package and, when the owner ticked it, the plugin's
 * saved memory. The server refuses a built-in plugin, and that refusal reaches the screen as-is.
 *
 * @param required.invoke the authenticated admin tool transport.
 */
export function createAgentPluginUninstall(
  { invoke }: { invoke: AdminToolInvoke },
  _optional: Record<string, never> = {},
): NonNullable<AgentPluginsPort["uninstallAgentPlugin"]> {
  return ({ pluginId, input }, _unused = {}) => invoke({
    toolId: "plugins_uninstall",
    input: { family: "agent-plugin", pluginId, deleteMemory: input.deleteMemory === true },
  });
}

/** What the screen reads: the list the live port already answers, plus the uninstall. */
export const agentPluginsScreenPort: Pick<AgentPluginsPort, "listAgentPlugins" | "uninstallAgentPlugin"> = {
  listAgentPlugins: () => defaultAgentPluginsPort.listAgentPlugins(),
  uninstallAgentPlugin: createAgentPluginUninstall({
    invoke: createAdminToolInvoke({ request: requestOnce, workspaceId: WORKSPACE_ID }),
  }),
};
