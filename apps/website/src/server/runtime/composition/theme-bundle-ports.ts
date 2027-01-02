import { ToolInputError, type ToolExecutionContext, type ToolHandler } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { PluginActivationRecord } from "@jini-ai/core/contracts/site/plugins-host";
import type { PluginInstallInput } from "@jini-ai/core/contracts/site/host-node";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { pluginManagementToolIds as ids } from "@jini-ai/plugins/runtime/plugin-tool-ids";
import { PluginInstallError } from "@jini-ai/plugins/host/node";
import { bindPluginInstallTools } from "#src/features/plugin-runtime/install-tool-binding";
import type { PluginsInstallToolDeps } from "#src/features/plugin-runtime/install-tool";
import { buildPluginsRegistrations, type PluginsToolDeps } from "#src/features/plugin-runtime/tool-registrations";
import type { BundlePorts } from "#src/features/theme/theme-bundle";
import type { BundlePortsFor } from "#src/features/theme/set-active-theme-tool";

/** @file The theme feature's bundle port over the plugin runtime: how the assistant checks, installs,
 * turns on and restores the plugins a theme needs. */

export interface BundleHost {
  deps: PluginsToolDeps & PluginsInstallToolDeps;
  surfaces: AssistantSurfaceDeps;
}

function pluginActions(host: BundleHost, ctx: ToolExecutionContext, options: Parameters<ToolHandler>[1]) {
  const registrations = buildPluginsRegistrations(host.deps, host.surfaces);
  return async (id: string, pluginId: string, enabled?: boolean) => {
    const tool = registrations.find(item => item.descriptor.id === id);
    if (!tool) throw new ToolInputError({ message: "The plugin action is unavailable." });
    const input = { family: "site-runtime", pluginId, ...(enabled === undefined ? {} : { enabled }) };
    const result = await tool.handler({ ...ctx, input }, options);
    const key = id === ids.uninstall ? "trashed" : "changed";
    if (!result || typeof result !== "object" || Reflect.get(result, key) !== true) {
      throw new ToolInputError({ message: "The plugin change was not completed for " + pluginId + "." });
    }
  };
}

function packageSource(sources: unknown, id: string) {
  if (!sources || typeof sources !== "object" || !Object.hasOwn(sources, id)) return undefined;
  return Reflect.get(sources, id);
}

function packagePorts(deps: BundleHost["deps"], ctx: ToolExecutionContext, sources: unknown): Pick<BundlePorts, "preview" | "install"> {
  const binding = bindPluginInstallTools(deps);
  const inputs = new Map<string, PluginInstallInput>();
  return {
    async preview(id) {
      const source = packageSource(sources, id);
      if (!source || !binding.localInstallEnabled() || !binding.installer) return undefined;
      const request = binding.parseRequest({ input: { source, replace: false } });
      try {
        const input = await binding.installInput({ request, ownerId: ctx.principal.id, runId: ctx.run.id });
        const preview = await binding.installer.preview(input, { signal: ctx.signal });
        inputs.set(id, input);
        return { id: preview.id, digest: preview.digest, version: preview.version,
          conflict: preview.conflicts[0]?.heldByName, warning: binding.riskSentence({ preview }) };
      } catch (error) {
        if (error instanceof PluginInstallError || error instanceof ToolInputError) return undefined;
        throw error;
      }
    },
    async install(id, digest) {
      const input = inputs.get(id);
      if (!input || !binding.installer || !binding.localInstallEnabled()) throw new ToolInputError({ message: "Plugin installation is unavailable." });
      ctx.signal.throwIfAborted();
      await binding.installer.install({ ...input, replace: false, expectedDigest: digest }, { signal: ctx.signal });
    },
  };
}

/** Binds the plugin runtime for `theme_plan_bundle` and `theme_set_active`. @complexity O(1) until called. */
export function createBundlePorts(host: BundleHost): BundlePortsFor {
  return (ctx, options, sources) => bundlePorts(host, ctx, options, sources);
}

async function bundlePorts(host: BundleHost, ctx: ToolExecutionContext, options: Parameters<ToolHandler>[1], sources: unknown): Promise<BundlePorts> {
  const { deps } = host;
  const { workspaceId, pluginActivationRepo: repo } = deps;
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId,
    principalId: ctx.principal.id, permission: "admin.plugins.enable" }, { entityType: "plugin" });
  const records = await deps.discoverPlugins();
  const conflicts = await deps.listPluginConflicts?.();
  const previous = new Map<string, PluginActivationRecord | null>();
  const action = pluginActions(host, ctx, options);
  const key = (pluginId: string) => ({ workspaceId, pluginId });
  return {
    ...packagePorts(deps, ctx, sources),
    async installed(id) {
      const record = records.find(row => row.id === id);
      const activation = await repo.getActivation(key(id));
      previous.set(id, activation);
      if (!record) return undefined;
      const conflict = record.status === "valid" ? conflicts?.get(id)?.[0]?.heldByName : "This plugin is not usable.";
      return { version: record.version, enabled: activation?.enabled === true, conflict };
    },
    async enable(id) {
      if (!(await repo.getActivation(key(id)))?.enabled) await action(ids.setEnabled, id, true);
    },
    async restore(id, version, added) {
      const record = (await deps.discoverPlugins()).find(row => row.id === id);
      if (record?.version !== version) throw new Error("The plugin changed during installation.");
      const prior = previous.get(id);
      if ((await repo.getActivation(key(id)))?.enabled && !prior?.enabled) await action(ids.setEnabled, id, false);
      if (added) await action(ids.uninstall, id);
      if (prior) await repo.save(prior);
      else await repo.deleteActivation(key(id));
    },
  };
}
