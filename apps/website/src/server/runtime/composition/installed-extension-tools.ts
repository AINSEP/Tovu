/**
 * @file Registers the three optional, workspace-scoped extension-tool families — installed Agent
 * Plugins, installed Agent Skills, and enabled plugin-runtime capability tools (Word Count today) —
 * onto one `ToolRegistry`. Extracted from `agent-daemon-server.ts`'s `start()` (where the three blocks
 * used to live inline, each with its own placement/ordering/fail-open rationale repeated three times)
 * so `admin-command-surface.ts` can call the IDENTICAL sequence, in the IDENTICAL order, with the
 * IDENTICAL fail-open behavior, rather than growing a second hand-written copy that could drift the
 * way `process-root-parity.test.ts` exists to catch (F4a,
 * `ADS-memory/.local-artifacts/tool-design-audit-2026-09-24.md`) — before this file, BYOK mode could
 * not see an installed Agent Plugin's tool, an installed Agent Skill's tool, or an enabled
 * plugin-capability tool at all, even though the daemon path already could.
 *
 * Lives in the composition root, not `assistant/` (moved 2026-09-26): its three registrars are
 * feature code (`agent-plugins`, `skills`, `plugin-runtime`), and `assistant/` importing them by
 * value closed the `assistant <-> features/agent-plugins` / `assistant <-> features/plugins` module
 * cycles `check:architecture` refuses. `assistant/installed-extension-tools.ts`'s
 * `attachAssistantToolExtensions` now receives this function as its injected `registerInstalled`;
 * the site's assistant composition binds it once, and the scoped daemon reads that site's tool
 * catalog. Each family records its own failure and lets the remaining families continue.
 */
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { ToolInputError, type ToolRegistration } from "@jini-ai/core";
import type { InstalledExtensionRegistrar } from "#src/assistant/installed-extension-tools";
import { registerInstalledAgentPluginTools } from "#src/features/agent-plugins/tool-registrations";
import { createRetiredPluginToolAliases } from "@jini-ai/agent-plugins/site/retired-plugin-tool-aliases";
import { RETIRED_PLUGIN_REPLACEMENTS } from "#src/features/agent-plugins/bundled-catalog";
import { toAgentPluginToolId } from "@jini-ai/agent-plugins/lifecycle/host-tools";
import { registerEnabledPluginCapabilityTools } from "#src/features/plugin-runtime/capability-tool-registrations";
import { registerInstalledSkillTools } from "@jini-ai/agentic/skills/site/tool-registrations";
import { registerAgentPluginExecutableTools } from "#src/features/agent-plugins/executable-tools/register";
import { isAgentPluginEnabled } from "#src/features/agent-plugins/lifecycle";
import { agentPluginToolApproval } from "#src/features/agent-plugins/update-approval";
import { withExtensionApprovalPolicy } from "#src/assistant/assistant-tool-approval-policy";
import { applyToolApprovalPolicy } from "#src/assistant/tool-approval-policy";

/** Registers every installed Agent Plugin, installed Agent Skill, and enabled plugin-runtime
 *  capability tool directly onto `registry`, in that fixed order. Never throws or rejects: each of
 *  the three sub-registrations degrades independently, on its own disk read failing open, to a
 *  reporter record scoped to that registration family. A workspace with nothing installed in any of the three families is the
 *  common case, and costs three fast, empty reads.
 *  @complexity O(p + s + c) in the installed-plugin, installed-skill, and enabled-capability counts
 *  for this one workspace — each family's own loader is the cost driver, not this function.
 *  @param optional.followPluginChanges Keeps the plugin tools current by subscribing to the site's plugin contributions.
 *  That subscription holds `registry` for the life of the site, so an app built for one check or export passes `false`. */
type ExtensionRegistration = Parameters<InstalledExtensionRegistrar>[0] & { reporter?: Pick<ErrorReporter, "record"> };

export async function registerInstalledExtensionTools({ registry, deps, log, reporter }: ExtensionRegistration, { followPluginChanges = true }: { followPluginChanges?: boolean } = {}): Promise<void> {
  registry.refreshInstalledAgentPlugins = async () => {
    try {
      // A retired plugin's tool name (`agent_plugin_deploy`) stays a gated alias of its successor's.
      const registrations: ToolRegistration[] = [];
      const aliases = createRetiredPluginToolAliases({ registry: { register: registration => { registrations.push(registration); } }, replacements: RETIRED_PLUGIN_REPLACEMENTS, toToolId: toAgentPluginToolId });
      await registerInstalledAgentPluginTools({ registry: aliases.registry, ctx: { ...deps, withExtensionApprovalPolicy } });
      aliases.registerAliases();
      // The executor's core scope owns replacement and collision/revocation checks. Standalone
      // registrars without that host port retain their one-pass registration contract.
      if (registry.replaceAgentPluginRegistrations) registry.replaceAgentPluginRegistrations({ registrations });
      else for (const registration of registrations) registry.register(registration);
    } catch (error) {
      reporter?.record({ operation: "assistant.extensions.agent-plugins", step: "Register installed agent plugins", error });
    }
  };
  await registry.refreshInstalledAgentPlugins();

  try {
    await registerInstalledSkillTools({ registry, ctx: { ...deps, withExtensionApprovalPolicy } });
  } catch (error) {
    reporter?.record({ operation: "assistant.extensions.skills", step: "Register installed skills", error });
  }

  await registerExecutableAgentPluginTools({ deps, log, reporter });
  await registerCapabilityTools({ deps: followPluginChanges ? deps : withFixedPluginContributions({ deps }), registry, reporter });
}

/** The same plugin tools, read once: nothing of the caller stays subscribed to the site-wide contributions. */
function withFixedPluginContributions({ deps }: Pick<ExtensionRegistration, "deps">, _optional = {}): ExtensionRegistration["deps"] {
  if (!deps.pluginContributions) return deps;
  return { ...deps, pluginContributions: { ...deps.pluginContributions, subscribe: () => () => {} } };
}

async function registerCapabilityTools({ deps, registry, reporter }: Pick<ExtensionRegistration, "deps" | "registry"> & {
  reporter: ExtensionRegistration["reporter"];
}, _optional = {}): Promise<void> {

  try {
    await registerEnabledPluginCapabilityTools({ registry, deps: {
      withExtensionApprovalPolicy,
      authorize: deps.authorize,
      workspaceId: deps.workspaceId,
      postRead: { readRequired: async (input, _options = {}) => {
        const post = await deps.postRepo.findById(input);
        if (!post) throw new ToolInputError({ message: `The requested post '${input.id}' was not found. Use content_post_search to find an existing post or page ID.` });
        return post;
      } },
      discoverPlugins: deps.discoverPlugins,
      pluginActivationRepo: deps.pluginActivationRepo,
      pluginContributions: deps.pluginContributions,
      executablePluginToolRegistry: deps.executablePluginToolRegistry,
      ...(deps.surfaces ? { withApprovalCard: cardWrapper({ surfaces: deps.surfaces }) } : {}),
      // AW-7 Tier 2: a tier-2 plugin's tool computes a fresh result through this process's registry.
      ...(deps.previewPluginBeforeSave ? { previewPluginBeforeSave: deps.previewPluginBeforeSave } : {}),
    } });
  } catch (error) {
    reporter?.record({ operation: "assistant.extensions.plugin-capabilities", step: "Register plugin capabilities", error });
  }
}

function cardWrapper({ surfaces }: { surfaces: NonNullable<ExtensionRegistration["deps"]["surfaces"]> }, _optional = {}) {
  return ({ registration }: { registration: ToolRegistration }) => applyToolApprovalPolicy({ registration, surfaces });
}

/** Registers executable Agent Plugin tools when the composition bound their host ports and a
 *  confirmation transport; otherwise the family is skipped. Fails open like the other families.
 *  @complexity O(t) in the contributed tool count; see `registerAgentPluginExecutableTools`. */
async function registerExecutableAgentPluginTools({ deps, log, reporter }: Pick<ExtensionRegistration, "deps" | "log"> & {
  reporter: ExtensionRegistration["reporter"];
}, _optional = {}): Promise<void> {
  const { agentPluginTools: host, surfaces, executablePluginToolRegistry: registry } = deps;
  if (!host || !surfaces || !registry) return;
  try {
    const workspaceRoot = deps.agentPluginLayout.forWorkspace({ workspaceId: deps.workspaceId }).root;
    const { refusals } = await registerAgentPluginExecutableTools({
      registry, workspaceId: deps.workspaceId, host, authorize: deps.authorize, withExtensionApprovalPolicy,
      // Fresh per call and fail-closed: anything but a readable "active" verdict denies.
      isActive: ({ pluginId }) => isAgentPluginEnabled({ workspaceRoot, pluginId }),
      applyApproval: ({ registration }, { disclose }) => applyToolApprovalPolicy({ registration, surfaces }, { disclose,
        precondition: agentPluginToolApproval({ deps, toolId: registration.descriptor.id }) }),
    });
    for (const refusal of refusals) console.warn(`${log} ${refusal}`);
  } catch (error) {
    reporter?.record({ operation: "assistant.extensions.executable-agent-plugins", step: "Register executable agent plugins", error });
  }
}
