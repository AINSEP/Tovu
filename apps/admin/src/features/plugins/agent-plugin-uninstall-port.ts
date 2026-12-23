import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import type { AgentPluginsPort } from "@jini-ai/admin/screens/integrations/agent-plugin-ports";
import { authenticatedAdminRequest } from "@/lib/admin-http/request";
import { defaultAgentPluginsPort } from "./hooks/agent-plugins-dependencies.hooks";

/**
 * @file The Agent Plugins screen's uninstall, over the server's existing
 * `DELETE /workspaces/:workspaceId/agent-plugins/:pluginId` route. Without this port the Jini screen
 * offers no way to remove a plugin the owner uploaded, so the only route was to ask the assistant.
 */

type Send = (required: { path: string; method: string; body?: unknown }) => Promise<unknown>;

/**
 * The port's `uninstallAgentPlugin`: removes the package and, when the owner ticked it, the plugin's
 * saved memory. The server refuses a built-in plugin, and that refusal reaches the screen as-is.
 *
 * @param required.send the authenticated admin request, injected so a test can see the request.
 * @param required.workspaceId the workspace the plugin is installed in.
 */
export function createAgentPluginUninstall(
  { send, workspaceId }: { send: Send; workspaceId: string },
  _optional: Record<string, never> = {},
): NonNullable<AgentPluginsPort["uninstallAgentPlugin"]> {
  return ({ pluginId, input }, _unused = {}) => send({
    path: `/workspaces/${workspaceId}/agent-plugins/${encodeURIComponent(pluginId)}`,
    method: "DELETE",
    body: { deleteMemory: input.deleteMemory === true },
  });
}

/** What the screen reads: the list the live port already answers, plus the uninstall. */
export const agentPluginsScreenPort: Pick<AgentPluginsPort, "listAgentPlugins" | "uninstallAgentPlugin"> = {
  listAgentPlugins: () => defaultAgentPluginsPort.listAgentPlugins(),
  uninstallAgentPlugin: createAgentPluginUninstall({
    send: (required) => authenticatedAdminRequest<unknown>(required),
    workspaceId: WORKSPACE_ID,
  }),
};
