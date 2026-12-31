import { satisfies } from "semver";
import { ToolInputError } from "@jini-ai/core";
import { ok, type JsonRouteAuthorize, type JsonRouteSpec } from "@jini-ai/core/contracts/server";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import type { PluginActivationRecord } from "@jini-ai/core/contracts/site/plugins-host";
import { pluginSetEnabledRoute } from "@jini-ai/cms/admin-http/routes/plugins/set-enabled";
import { syncThemeRoster } from "@jini-ai/cms/themes/preview/roster";
import type { AdminJsonRoutePortDeps } from "@jini-ai/http-kit/admin/request-ports";
import { findStoredTheme, themeRosterPorts, writableThemeIds } from "#src/features/theme/index";
import { applyActiveTheme, type SetActiveThemeToolDeps } from "#src/features/theme/set-active-theme-tool";
import { planBundle, runBundle, type BundlePorts } from "#src/features/theme/theme-bundle";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { adminRouteMountOptions, adminRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import type { OperatorPrincipalRecord } from "#src/server/inbound/admin-http/dev-auth";
import { adminSameOriginWrites } from "#src/server/inbound/shared/admin-route-mount-support";
import { pluginSetEnabledDeps, type PluginsRouteDeps } from "./plugins.js";
import type { RouteRegistration, ServerModuleHandle } from "./types.js";

/**
 * @file The Themes screen's half of a theme that needs plugins: check what it needs, then turn those
 * plugins on and switch to it as one step. The assistant's `theme_plan_bundle`/`theme_set_active` run
 * the same planner and runner (`features/theme/theme-bundle.ts`).
 *
 * A person supplies a missing plugin through the Plugins screen's own ZIP install, which shows its own
 * preview and consent, so these routes never install or remove one. Their path is not under `themes/`,
 * where `themes/:themeId` would swallow it.
 */

export type ThemeBundlesDeps = PluginsRouteDeps & SetActiveThemeToolDeps;

type Plan = Awaited<ReturnType<typeof planBundle>>;
type Spec<Input> = Omit<JsonRouteSpec<Input, unknown, AdminJsonRoutePortDeps, OperatorPrincipalRecord>, "ports">;

const UNUSABLE = "unusable";
const PATHS = {
  plan: "/api/admin/v1/workspaces/:workspaceId/theme-bundles/plan",
  activate: "/api/admin/v1/workspaces/:workspaceId/theme-bundles/activate",
} as const;

/** The bundle runner's writes as a person's own plugin switches: each goes through the audited
 *  on/off command the Plugins screen uses. @complexity O(p) in discovered plugins per write. */
async function personPorts({ deps, context }: { deps: ThemeBundlesDeps; context: OperatorPrincipalRecord }): Promise<BundlePorts> {
  const { workspaceId, pluginActivationRepo: repo } = deps;
  const [records, conflicts] = await Promise.all([deps.discoverPlugins(), deps.listPluginConflicts?.()]);
  const previous = new Map<string, PluginActivationRecord | null>();
  const key = (pluginId: string) => ({ workspaceId, pluginId });
  const isOn = async (id: string) => (await repo.getActivation(key(id)))?.enabled === true;
  const setEnabled = async (pluginId: string, enabled: boolean) => {
    await pluginSetEnabledRoute.handle({ input: { pluginId, enabled }, deps: pluginSetEnabledDeps({ deps }), context });
  };
  return {
    async installed(id) {
      const activation = await repo.getActivation(key(id));
      previous.set(id, activation);
      const record = records.find((row) => row.id === id);
      if (!record) return undefined;
      const conflict = record.status === "valid" ? conflicts?.get(id)?.[0]?.heldByName : UNUSABLE;
      return { version: record.version, enabled: activation?.enabled === true, conflict };
    },
    preview: async () => undefined,
    install: async () => { throw new Error("A person installs a theme's plugins on the Plugins install panel."); },
    enable: async (id) => { if (!(await isOn(id))) await setEnabled(id, true); },
    async restore(id) {
      if (await isOn(id)) await setEnabled(id, false);
      const prior = previous.get(id);
      if (prior) await repo.save(prior);
      else await repo.deleteActivation(key(id));
    },
  };
}

/** Why a plugin is in the way, as a code the screen can translate. */
function conflictOf({ step }: { step: Plan["steps"][number] }) {
  if (step.action !== "conflict") return {};
  if (step.reason === UNUSABLE) return { conflict: "unusable" };
  if (!satisfies(step.version ?? "", step.range)) return { conflict: "version" };
  return { conflict: "taken", heldBy: step.reason };
}

/** Read the theme and what it needs now; both routes plan, so a confirm is checked against live state.
 *  @complexity O(t + p) in themes and discovered plugins, plus one roster sync. */
async function planFor({ deps, themeId, context }: { deps: ThemeBundlesDeps; themeId: string; context: OperatorPrincipalRecord | undefined }) {
  if (!context) throw new Error("theme bundle route has no authenticated principal");
  if (deps.themesDir) syncThemeRoster({ ...themeRosterPorts, themes: deps.themes, themesDir: deps.themesDir });
  const theme = findStoredTheme({ themes: deps.themes, id: themeId });
  if (!theme) return rejectRoute({ status: 404, code: "THEME_NOT_FOUND", error: "The theme could not be found." });
  const ports = await personPorts({ deps, context });
  return { theme, ports, context, plan: await planBundle(theme.manifest, ports) };
}

/** The switch refuses with an actionable message; keep it as the person's answer. */
async function activateTheme({ deps, themeId, actorId }: { deps: ThemeBundlesDeps; themeId: string; actorId: string }) {
  try {
    return await applyActiveTheme({ routeDeps: deps, themeId, actorId }, { source: "admin" });
  } catch (error) {
    if (error instanceof ToolInputError) rejectRoute({ status: 400, code: "THEME_NOT_ACTIVATED", error: error.message });
    throw error;
  }
}

/** Fails closed: a mount without an authorizer is a fault, never an open route. */
async function requireThemeSet({ authorize }: { authorize: JsonRouteAuthorize | undefined }) {
  if (!authorize) throw new Error("theme bundle route has no authorizer");
  await authorize({ permission: "theme.set", entityType: "presentation" });
}

const text = ({ body, key }: { body: unknown; key: string }): string => {
  const value: unknown = body && typeof body === "object" ? Reflect.get(body, key) : undefined;
  return typeof value === "string" && value ? value : rejectRoute({ status: 400, code: "INVALID_INPUT", error: `${key} is required.` });
};

function planSpec({ deps }: { deps: ThemeBundlesDeps }): Spec<{ themeId: string }> {
  return {
    method: "post", path: PATHS.plan, requireSameOrigin: true,
    parse: (raw) => ok({ value: { themeId: text({ body: raw.body, key: "themeId" }) } }),
    handle: async ({ input, context, authorize }) => {
      await requireThemeSet({ authorize });
      const { plan } = await planFor({ deps, themeId: input.themeId, context });
      const records = plan.steps.length ? await deps.discoverPlugins() : [];
      return ok({ value: { themeId: plan.themeId, planId: plan.planId, ready: plan.ready,
        plugins: plan.steps.map((step) => ({ id: step.id, name: records.find((row) => row.id === step.id)?.name ?? step.id,
          range: step.range, action: step.action, version: step.version, ...conflictOf({ step }) })) } });
    },
  };
}

function activateSpec({ deps }: { deps: ThemeBundlesDeps }): Spec<{ themeId: string; planId: string }> {
  return {
    method: "post", path: PATHS.activate, requireSameOrigin: true,
    parse: ({ body }) => ok({ value: { themeId: text({ body, key: "themeId" }), planId: text({ body, key: "planId" }) } }),
    handle: async ({ input, context: principal, authorize }) => {
      await requireThemeSet({ authorize });
      const { theme, plan, ports, context } = await planFor({ deps, themeId: input.themeId, context: principal });
      if (plan.planId !== input.planId || !plan.ready) {
        rejectRoute({ status: 409, code: "THEME_BUNDLE_CHANGED", error: "The theme or its plugins changed. Check what it needs again." });
      }
      const themeId = theme.manifest.id;
      // Checked before any plugin is switched on, so a theme that cannot be used changes nothing.
      if (!writableThemeIds(deps, { requestedThemeId: themeId }).includes(themeId)) {
        rejectRoute({ status: 400, code: "THEME_NOT_ACTIVATED", error: "This theme cannot be used on this site." });
      }
      return ok({ value: await runBundle(plan, input.planId, ports, () => activateTheme({ deps, themeId, actorId: context.id })) });
    },
  };
}

/** @param deps the plugin and theme-switch deps; a full `RouteDeps` satisfies it structurally. @complexity O(1). */
export function createThemeBundlesModule(deps: ThemeBundlesDeps): ServerModuleHandle<RouteRegistration> {
  return {
    name: "theme-bundles",
    registerRoutes: ({ errors, app }, _options = {}) => {
      const mount = { errors, app, deps: adminRoutePortDeps({ deps }), origin: adminSameOriginWrites };
      const options = adminRouteMountOptions({ operation: "routes/theme-bundles", authorization: "direct" });
      mountAdminJsonRoute({ ...mount, spec: planSpec({ deps }) }, options);
      mountAdminJsonRoute({ ...mount, spec: activateSpec({ deps }) }, options);
    },
  };
}
