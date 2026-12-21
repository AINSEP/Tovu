import type { ApprovalPreconditionPort } from "@jini-ai/core";
import type { AgentPluginLayout } from "@jini-ai/core/contracts/headless/plugin-host";
import { pluginToolIdFor } from "@jini-ai/plugins/host";
import { approvalInputString, digestApprovalPrecondition } from "#src/contracts/core/approval-revision";
import { isAgentPluginEnabled } from "./activation-effects.js";
import { listInstalledPlugins } from "./lifecycle.js";

type AgentPluginApprovalDeps = { workspaceId: string; agentPluginLayout: AgentPluginLayout };

/** Installed code (archive digests) and on/off state of the plugins `keep` selects. */
async function installedRevision({ deps, keep }: { deps: AgentPluginApprovalDeps; keep: (pluginId: string) => boolean }, _optional: Record<string, never> = {}) {
  const workspaceRoot = deps.agentPluginLayout.forWorkspace({ workspaceId: deps.workspaceId }).root;
  const installed = (await listInstalledPlugins({ workspaceRoot })).filter(plugin => keep(plugin.pluginId));
  const pluginIds = [...new Set(installed.map(plugin => plugin.pluginId))].sort();
  return {
    digests: installed.map(plugin => `${plugin.pluginId}@${plugin.archiveDigest}`).sort(),
    enabled: await Promise.all(pluginIds.map(async pluginId => [pluginId, await isAgentPluginEnabled({ workspaceRoot, pluginId })])),
  };
}

/**
 * The revision an `agent_plugins_update` card stands for: the installed code of that plugin and
 * whether it is on. Another update, an uninstall or a switch on or off while the card is open
 * makes the approval stale. The update's own `expectedOldDigest` check still runs inside its
 * transaction; this binds the card to the same installed state.
 * @complexity One installed-root walk and one activation read per capture.
 */
export function agentPluginUpdateApproval(deps: AgentPluginApprovalDeps, _optional: Record<string, never> = {}): ApprovalPreconditionPort {
  const pluginIdOf = ({ input }: { input: unknown }) => approvalInputString({ input, key: "pluginId" });
  return digestApprovalPrecondition({
    resourceKey: "agent-plugins.installed",
    targetOf: pluginIdOf,
    read: ({ input }) => installedRevision({ deps, keep: pluginId => pluginId === pluginIdOf({ input }) }),
  });
}

/**
 * The revision an executable Agent Plugin tool's card stands for: the code and on/off state of the
 * plugin that owns the tool, so the call never runs under code the person did not approve. The host
 * approval port is not told the owner; it is read from the namespaced tool id. A change to another
 * plugin leaves the approval valid.
 * @complexity One installed-root walk plus one activation read per capture.
 */
export function agentPluginToolApproval({ deps, toolId }: { deps: AgentPluginApprovalDeps; toolId: string }, _optional: Record<string, never> = {}): ApprovalPreconditionPort {
  return digestApprovalPrecondition({
    resourceKey: "agent-plugins.tool",
    targetOf: () => toolId,
    read: () => installedRevision({ deps, keep: pluginId => toolId.startsWith(pluginToolIdFor({ pluginId, name: "" })) }),
  });
}
