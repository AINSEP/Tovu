import { pluginSetEnabledRoute } from "@jini-ai/cms/admin-http/routes/plugins/set-enabled";
import { presentationPatchRoute } from "@jini-ai/cms/admin-http/routes/presentation/patch";
import { RouteRefusalError, rejectRoute } from "@jini-ai/core/errors/route-refusal";
import { ToolInputError } from "@jini-ai/core";
import { type PluginInstallInput } from "@jini-ai/core/contracts/site/host-node";
import { localPluginInstaller } from "#src/server/inbound/admin-http/routes/plugins/local-installer";
import { findStoredTheme, writableThemeIds } from "#src/features/theme/index";
import { composeBundlePorts } from "#src/features/theme/theme-bundle-ports";
import { planBundle, runBundle, type BundlePorts } from "#src/features/theme/theme-bundle";
import { pluginActivationDeps, type PluginsRouteDeps } from "./plugins.js";
import type { ContentRouteDeps } from "./content.js";

type Patch = Parameters<typeof presentationPatchRoute.handle>[0];
type Request = { planId?: string; pluginSources?: Record<string, unknown> };

function folderPackages(deps: PluginsRouteDeps, request: Request): Pick<BundlePorts, "preview" | "install"> {
  const installer = localPluginInstaller(deps);
  const inputs = new Map<string, PluginInstallInput>();
  return {
    async preview(id) {
      const source = request.pluginSources?.[id] as { kind?: string; path?: string } | undefined;
      if (!installer || source?.kind !== "folder" || typeof source.path !== "string" || !source.path.trim()) return undefined;
      const input = { sourceDir: source.path, replace: false };
      const preview = await installer.preview(input);
      inputs.set(id, input);
      return { id: preview.id, version: preview.version, digest: preview.digest, conflict: preview.conflicts[0]?.heldByName };
    },
    async install(id, expectedDigest) {
      const input = inputs.get(id);
      if (!installer || !input) throw new ToolInputError({ message: "Plugin source unavailable." });
      await installer.install({ ...input, expectedDigest });
    },
  };
}

async function switchTheme(deps: ContentRouteDeps, args: Patch, request: Request, target: { activeThemeId: string; actorId: string }) {
  const activate = () => args.deps.setActiveTheme(target);
  const theme = findStoredTheme({ themes: deps.themes, id: target.activeThemeId });
  if (!theme?.manifest.plugins?.length) return activate();
  if (!args.authorize) throw new Error("Missing presentation authorization.");
  await args.authorize({ permission: "admin.plugins.enable" });
  if (!writableThemeIds(deps).includes(target.activeThemeId)) rejectRoute({ status: 400, error: "Theme unavailable." });
  const ports = await composeBundlePorts(deps, folderPackages(deps, request), async (pluginId, enabled) => {
    const result = await pluginSetEnabledRoute.handle({
      deps: pluginActivationDeps(deps), context: { id: target.actorId }, input: { pluginId, enabled },
    });
    if (!result.ok) throw new ToolInputError({ message: "Plugin change failed for " + pluginId });
  });
  const plan = await planBundle(theme.manifest, ports);
  if (!plan.ready || request.planId !== plan.planId) {
    throw new RouteRefusalError({ status: 409, body: { code: "THEME_PLUGIN_PLAN", error: "Review the required plugins.", plan } });
  }
  return runBundle(plan, request.planId, ports, activate);
}

// The engine still authorizes theme.set before the first plugin read.
export function bundlePatchRoute(deps: ContentRouteDeps): typeof presentationPatchRoute {
  return {
    ...presentationPatchRoute,
    parse(raw) {
      const parsed = presentationPatchRoute.parse(raw);
      if (!parsed.ok) return parsed;
      const body = raw.body as Request | undefined;
      return { ok: true, value: { ...parsed.value, planId: body?.planId, pluginSources: body?.pluginSources } };
    },
    handle(args, options) {
      const request: Request & Patch["input"] = args.input;
      return presentationPatchRoute.handle({ ...args, deps: { ...args.deps,
        setActiveTheme: target => switchTheme(deps, args, request, target),
      } }, options);
    },
  };
}
