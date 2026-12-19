/** Moved to `@jini-ai/agent-plugins/lifecycle/host-tools`; this wrapper keeps the old names and
 * signature, and supplies this product's permission check and names. */
import { pluginNoteHandler as hostPluginNoteHandler, pluginNoteToolCatalog } from "@jini-ai/agent-plugins/lifecycle/host-tools";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import type { AgentToolDefinition, ToolHandler } from "@jini-ai/core";
import type { AgentPluginLayout, OperatorLocaleDeps } from "@jini-ai/core/contracts/headless/plugin-host";
import type { AgentPluginAccessTokenToolDeps } from "./access-token-tool.js";
import { AGENT_PLUGIN_HOST_TOOL_PERMISSIONS, agentPluginHostToolPorts } from "./host-tool-ports.js";

export const PLUGIN_NOTE_SAVE_GUIDANCE =
  "For a plugin note, call agent_plugin_write_note. Report it saved only when the write returns saved:true. Loading plugin guidance never saves a note.";

export const pluginNoteCatalog: AgentToolDefinition[] = pluginNoteToolCatalog({ permission: AGENT_PLUGIN_HOST_TOOL_PERMISSIONS.enable });
/**
 * The note-saving handler. Notes are context, never a permission grant.
 * @param required.deps Workspace, authorization and the settings ledger the operator's locale is read from.
 * @param options.layout Agent Plugins filesystem layout; required from the booted site binding.
 * @complexity O(p) for p installed plugins.
 */
export function pluginNoteHandler(
  required: { deps: Pick<AgentPluginAccessTokenToolDeps, "workspaceId" | "authorize"> & OperatorLocaleDeps },
  options: { layout: AgentPluginLayout },
): ToolHandler {
  return hostPluginNoteHandler({ workspaceId: required.deps.workspaceId, ports: agentPluginHostToolPorts({ agentPluginLayout: options.layout }),
    requirePermission: (input, entity) => requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: required.deps.authorize }), ...input }, entity) });
}
