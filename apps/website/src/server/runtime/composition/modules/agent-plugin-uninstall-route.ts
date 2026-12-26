import { AgentPluginActivationsBusyError, AgentPluginActivationsUnreadableError, AgentPluginUpdateError } from "@jini-ai/agent-plugins/lifecycle";
import { FileLockTimeoutError } from "@jini-ai/core/contracts/runtime";
import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";

import {
  AgentPluginChangedSincePreviewError, AgentPluginNotFoundError, AgentPluginNotUninstallableError,
  previewAgentPluginUninstall, uninstallAgentPlugin,
} from "#src/features/agent-plugins/lifecycle";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import type { OperatorPrincipalRecord } from "#src/server/inbound/admin-http/dev-auth";
import { adminRouteMountOptions, adminRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import type { AgentPluginsRouteDeps, AgentPluginsRouteRegistrar } from "#src/server/inbound/admin-http/routes/agent-plugins/deps";

/**
 * @file The Agent Plugins screen's uninstall: the HTTP counterpart of the assistant's
 * `plugins_uninstall` (family `agent-plugin`), over the same lifecycle owner, so both refuse a
 * built-in plugin and remove the same things. The screen confirms before it calls this.
 *
 * Removed: the plugin's package files and its activation record. Kept: saved keys and external MCP
 * server connections, and the plugin's memory unless the body says `deleteMemory: true`.
 */

/** Fixed text for faults whose own message may name a host path (that one goes to the log). */
const NOTHING_REMOVED = {
  AGENT_PLUGIN_ACTIVATIONS_UNREADABLE:
    "This workspace's Agent Plugin activation record (activations.json) could not be read, so nothing was removed. " +
    "The server log names the file and the fault.",
  AGENT_PLUGIN_BUSY:
    "Another Tovu process was working on this Agent Plugin at the same moment, so nothing was removed. Try again.",
} as const;

function lockOrRecordFault(error: unknown): keyof typeof NOTHING_REMOVED | undefined {
  if (error instanceof AgentPluginActivationsUnreadableError) return "AGENT_PLUGIN_ACTIVATIONS_UNREADABLE";
  if (error instanceof AgentPluginActivationsBusyError || error instanceof FileLockTimeoutError) return "AGENT_PLUGIN_BUSY";
  return undefined;
}

/** The lifecycle owner's refusals whose own message is safe to show, with the status each answers. */
function describedRefusal(error: unknown): { status: number; code: string; message: string } | undefined {
  if (error instanceof AgentPluginNotFoundError) return { status: 404, code: "AGENT_PLUGIN_NOT_FOUND", message: error.message };
  if (error instanceof AgentPluginNotUninstallableError) return { status: 409, code: "AGENT_PLUGIN_NOT_UNINSTALLABLE", message: error.message };
  if (error instanceof AgentPluginChangedSincePreviewError) return { status: 409, code: "AGENT_PLUGIN_CHANGED", message: error.message };
  if (error instanceof AgentPluginUpdateError) return { status: 409, code: error.code, message: error.message };
  return undefined;
}

function refuseUninstall({ error, pluginId }: { error: unknown; pluginId: string }): never {
  const described = describedRefusal(error);
  if (described) throw new RouteRefusalError({ status: described.status, body: { error: described.message, code: described.code } });
  const code = lockOrRecordFault(error);
  if (code === undefined) throw error;
  console.warn(`[agent-plugins] '${pluginId}': uninstall refused — ${(error as Error).message}`);
  throw new RouteRefusalError({ status: 409, body: { error: NOTHING_REMOVED[code], code } });
}

/** Running agents drop the plugin's tools now, as they do on switch-off. The files are already
 *  gone, so a failure here is logged rather than reported as a failed uninstall. */
async function withdrawFromRunningAgents({ deps, pluginId }: { deps: AgentPluginsRouteDeps; pluginId: string }): Promise<void> {
  try {
    await deps.mcp.notifyRosterChanged({ lowered: { pluginIds: [pluginId] } }, {});
  } catch (error) {
    console.warn(`[agent-plugins] '${pluginId}': uninstalled, but running agents keep its tools listed until restart — ${(error as Error).message}`);
  }
}

async function removeAgentPlugin({ deps, pluginId, deleteMemory }: { deps: AgentPluginsRouteDeps; pluginId: string; deleteMemory: boolean }) {
  const request = { layout: deps.agentPluginLayout, workspaceId: deps.workspaceId, pluginId };
  try {
    const confirmedPreview = await previewAgentPluginUninstall(request);
    return await uninstallAgentPlugin(request, { confirmedPreview, deleteMemory });
  } catch (error) {
    return refuseUninstall({ error, pluginId });
  }
}

interface UninstallInput { pluginId: string; deleteMemory: boolean }
interface UninstallAnswer { uninstalled: true; pluginId: string; removedDigests: readonly string[]; memoryDeleted: boolean; restartRequired: true }

export function agentPluginUninstallSpec({ deps }: { deps: AgentPluginsRouteDeps }, _optional = {}) {
  return defineJsonRoute<UninstallInput, UninstallAnswer, unknown, OperatorPrincipalRecord>({
    method: "delete",
    path: "/api/admin/v1/workspaces/:workspaceId/agent-plugins/:pluginId",
    parse: (raw) => ok({ value: {
      pluginId: String(raw.params.pluginId ?? ""),
      deleteMemory: (raw.body as { deleteMemory?: unknown } | undefined)?.deleteMemory === true,
    } }),
    handle: async ({ input: { pluginId, deleteMemory }, authorize }) => {
      if (!authorize) throw new Error("agent-plugin uninstall route has no authorizer");
      // The same permission and entity the assistant's uninstall asks for.
      await authorize({ permission: "admin.plugins.enable", entityType: "agent-plugin" }, { entityId: pluginId });
      const removed = await removeAgentPlugin({ deps, pluginId, deleteMemory });
      await withdrawFromRunningAgents({ deps, pluginId });
      return ok({ value: {
        uninstalled: true, pluginId: removed.pluginId, removedDigests: removed.removedDigests,
        memoryDeleted: deleteMemory, restartRequired: true,
      } });
    },
  });
}

export const registerAgentPluginUninstallRoute: AgentPluginsRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: agentPluginUninstallSpec({ deps }), deps: adminRoutePortDeps({ deps }) },
    adminRouteMountOptions({ operation: "routes/agent-plugins/uninstall", authorization: "guarded" }));
};
