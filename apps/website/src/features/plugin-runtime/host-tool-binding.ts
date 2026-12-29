import { toolMetadataFor } from "@jini-ai/core";
import { ToolAccessLoweringError } from "@jini-ai/core/tool-access-change";
import { pluginManagementToolIds, pluginSourceToolIds } from "@jini-ai/plugins/runtime/plugin-tool-ids";
import { PluginEnabledError, PluginNotFoundError } from "@jini-ai/plugins/host";
/** Host catalogs, canonical command/fingerprint owners, approval transport and telemetry. */
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { approvalToolHandler } from "../../contracts/core/human-confirm.js";
import { notConfirmedResult } from "@jini-ai/daemon/surface-exchanges/human-confirm";
import type { HumanConfirmSpec } from "@jini-ai/core/contracts/site/human-confirm";
import { federatedToolApprovalFingerprint } from "@jini-ai/mcp/federation";
import { executeCommand } from "@jini-ai/cms/core/commands";

import { pluginRuntimeToolMetadata as toolMetadata } from "../../contracts/core/tool-metadata/index.js";
import { PLUGINS_SET_ENABLED_TOOL_ID } from "@jini-ai/plugins/runtime/agent-tools";
import { pluginAgentToolCatalog, pluginSourceAgentToolCatalog, pluginToolMessages } from "./plugin-host-copy.js";
import { describeUninstallApproval } from "@jini-ai/plugins/runtime/uninstall-confirmation-ui";
import { describeEnableApproval } from "@jini-ai/plugins/runtime/enable-confirmation-ui";
import { lowerPluginToolAccess } from "@jini-ai/plugins/runtime/lower-tool-access";
import { bindAgentPluginIdentity, bindAgentPluginTools } from "./agent-plugin-tool-binding.js";
import type { PluginsToolDeps } from "./tool-registrations.js";
import type { PluginApprovalPort, PluginManagementToolsRequired, PluginSourceToolsRequired } from "@jini-ai/plugins/host/tools";
function approvals(surfaces: AssistantSurfaceDeps): PluginApprovalPort<HumanConfirmSpec> {
  return { handler: (steps, options) => approvalToolHandler({ surfaces, ...steps }, options), notConfirmed: notConfirmedResult };
}
// Jini's catalog supplies discovery metadata. Keep the approval fields from the host projection
// because registration uses catalog metadata as a replacement for the domain metadata.
const pluginManagementCatalog = pluginAgentToolCatalog.map(entry => ({
  ...entry,
  metadata: {
    ...toolMetadataFor({ toolId: entry.name, metadata: toolMetadata }),
    ...entry.metadata,
  },
}));

export function bindPluginManagementTools({ deps, surfaces }: { deps: PluginsToolDeps; surfaces: AssistantSurfaceDeps }): PluginManagementToolsRequired<HumanConfirmSpec> {
  return {
    ...bindPluginApprovalIdentity({ deps }),
    registration: { domain: 'plugins', catalogModule: 'features/plugin-runtime/agent-tools.ts', catalog: pluginManagementCatalog, metadata: toolMetadata },
    workspaceId: deps.workspaceId, get authorize() { return deps.authorize; }, clock: deps.clock,
    permissions: { read: 'admin.plugins.read', enable: 'admin.plugins.enable' }, toolIds: pluginManagementToolIds,
    entityTypes: { plugin: 'plugin', agentPlugin: 'agent-plugin', activation: 'plugin-activation' }, actorPluginId: 'assistant',
    pluginActivationRepo: deps.pluginActivationRepo, listPluginConflicts: deps.listPluginConflicts,
    removePlugin: deps.removePlugin, pluginSource: deps.pluginSource, onPluginEnabled: deps.onPluginEnabled, onPluginDisabled: deps.onPluginDisabled,
    agentPlugins: bindAgentPluginTools({ deps, surfaces }), pluginExports: deps.pluginExports, providerFaces: deps.providerFaces,
    lowerToolAccess: input => lowerPluginToolAccess({ ...input, providerFaces: deps.providerFaces, notifyRosterChanged: deps.notifyRosterChanged }, {}),
    extraModelFacingErrors: [
      { error: ToolAccessLoweringError, code: 'TOOL_ACCESS_STOP_FAILED', guidance: 'The OFF decision was saved. Report that stopping affected answers failed; do not claim cleanup succeeded.' },
      // A plugin enabled after preview still reaches the same removal guard.
      { error: PluginEnabledError, code: 'PLUGIN_ENABLED', message: 'This plugin is enabled and must be disabled in every workspace before it can be removed.' },
      // A plugin id discovery does not list is a wrong id from the caller. Only the enable path classifies its own
      // not-found, so turning a plugin off or uninstalling it reached the model as an internal fault.
      { error: PluginNotFoundError, code: 'PLUGINS_NOT_FOUND' },
    ],
    executeCommand: input => executeCommand({ ...input, deps: { clock: deps.clock, idGen: deps.idGen, changeSets: deps.changeSets, outbox: deps.outbox, authorize: deps.authorize } }),
    approvals: approvals(surfaces),
    // No `scope` on the enable description: Jini turns a scoped one into an approval card, and turning a plugin on never asks (owner).
    descriptions: { enable: describeEnableApproval, uninstall: describeUninstallApproval }, messages: pluginToolMessages,
    telemetry: { toggled: ({ principalId, pluginId, enabled }) => deps.tracker?.capture({ name: 'plugin_toggled', userId: principalId }, { properties: { pluginId, pluginKind: 'cms', enabled, source: 'assistant' } }) },
  };
}
export function bindPluginSourceTools({ deps, surfaces }: { deps: Pick<PluginsToolDeps, 'workspaceId' | 'authorize' | 'pluginSource'>; surfaces: AssistantSurfaceDeps }): PluginSourceToolsRequired<HumanConfirmSpec> {
  return { registration: { domain: 'plugin-source', catalogModule: 'features/plugin-runtime/source-tools.ts', catalog: pluginSourceAgentToolCatalog, metadata: toolMetadata },
    workspaceId: deps.workspaceId, get authorize() { return deps.authorize; }, toolIds: pluginSourceToolIds, enablePermission: 'admin.plugins.enable', entityType: 'plugin', pluginSource: deps.pluginSource,
    approvals: approvals(surfaces), describeDelete: ({ target }) => ({ toolId: 'plugin_source_delete', errorCode: 'PLUGIN_SOURCE_DELETE_CONFIRM', title: 'Permanently delete this draft file?', danger: true,
      details: [{ label: 'Plugin', value: target.id }, { label: 'Draft file', value: target.path }], confirmLabel: 'Delete', cancelLabel: 'Cancel' }) };
}

/** Bind the identity reads and fingerprint used by plugin management approvals. */
export function bindPluginApprovalIdentity({ deps }: { deps: PluginsToolDeps }, _optional: Record<string, never> = {}): Pick<PluginManagementToolsRequired<HumanConfirmSpec>, 'discoverPlugins' | 'approvalFingerprint'> & { agentPlugins: ReturnType<typeof bindAgentPluginIdentity> } {
  return {
    discoverPlugins: deps.discoverPlugins,
    agentPlugins: bindAgentPluginIdentity({ deps }),
    approvalFingerprint: ({ family, pluginId, revision, schema }) => federatedToolApprovalFingerprint({ fingerprintDomain: 'tovu.native-escalation.v1',
      identity: { connectionId: JSON.stringify([deps.workspaceId, family, pluginId]), remoteName: PLUGINS_SET_ENABLED_TOOL_ID,
        origin: { kind: 'roster', admissionRevision: revision }, declaredAnnotations: undefined, description: 'Enable this plugin identity', inputSchema: schema } }),
  };
}
