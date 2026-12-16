import { ToolInputError } from "@jini-ai/core";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { DirectoryUserConfigRefusal, validateDirectoryUserConfig } from "@jini-ai/platform/fs";
import type { SitesAdminToolDeps, SitesLifecycleAction, SitesSettingsAction } from "#src/features/sites/deps";
import { readSiteTrashTarget } from "#src/platform/site-dir/site-trash";
import type { JsonRouteAuthorize, RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";

import { localSiteLifecycleRoutes, localSiteStartRoute, localSiteStopRoute, localSiteTrashRoute, localSiteTrashRestoreRoute, localSiteTrashDeleteRoute, type LocalSiteLifecycleRouteDeps } from "@jini-ai/cms/admin-http/routes/sites/local-sites";
import { parseSitesSettingsDirectory, sitesConfigReadRoute, sitesConfigSaveRoute, sitesHomeSetRoute, validateSitesSettingsDirectories } from "@jini-ai/cms/admin-http/routes/sites/sites-home";
import { siteActivateRoute, siteCreateRoute, siteTokenSignInPluginsRoute, type SiteCreateRouteDeps } from "@jini-ai/cms/admin-http/routes/system/sites";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { adminRouteMountOptions, adminRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import { nodeSitesDirectoryProbe, registerSitesConfigSaveRoute, type SitesSettingsDeps } from "#src/server/inbound/admin-http/routes/sites/sites-home";
import { registerWarmSiteControl } from "#src/server/inbound/admin-http/routes/sites/warm-site-control";
import { registerSitePreviewRoutes } from "#src/server/runtime/composition/modules/site-previews-route";
import { handleListSites, registerDevWarmSiteRoute, type SitesPorts } from "#src/server/inbound/admin-http/routes/system/sites";
import { bundledAgentPluginsDir } from "#src/server/runtime/composition/site-paths";
import { composePluginCredentials } from "#src/server/runtime/composition/agent-plugin-service-ports";
import { sealPendingAgentPluginTokensForNewSite as sealPendingAgentPluginTokensReal } from "#src/server/runtime/composition/pending-agent-plugin-tokens";
import { isLoopbackHostname } from "@jini-ai/core/net";
import { localSiteSupervisorForHost, warmSiteServerForHost } from "#src/server/runtime/lifecycle/local-site-host";
import { sitePreviewServiceForHost } from "#src/server/runtime/lifecycle/site-preview-host";
import { activateSiteWithWarmServer, createSiteForOwner, resolveSiteSwitchBase, type SitePreviewService } from "#src/features/sites/index";
import { listNewSiteAgentPluginTokenSignInPlugins } from "#src/features/agent-plugins/new-site-agent-plugin-tokens";
import type { checkAgentPluginAccessToken as checkAgentPluginAccessTokenReal } from "#src/features/agent-plugins/token-sign-in";
import {
  createSitesWorkspace, type SitesWorkspace, listSiteTrash, listSites as listSitesReal, persistActiveSite as persistActiveSiteReal,
  readPersistedActiveSite as readPersistedActiveSiteReal, type readSiteRunning, type SiteListEntry,
  isSiteSwitcherEnabled as isSiteSwitcherEnabledReal, LocalSiteError, type LocalSiteSupervisorPort,
  trashSite, restoreSite, permanentlyDeleteTrashedSite, siteTrashName,
} from "#src/platform/site-dir/index";
import { devRestartPortFromEnv } from "#src/platform/dev-supervisor/dev-restart";
import type { DevRestartPort } from "@jini-ai/core/contracts/site/dev-supervisor-dev-restart";
import type { RouteDeps } from "#src/server/routes/types";

/**
 * @file The `sites` server module: the admin Sites screen's registrars (`registerAdminSitesRoutes`,
 * `registerSitesHomeRoutes`, `registerLocalSitesRoutes`).
 *
 * K1 (RT-K1-adm-sites-1/-2, RT-K1-adm-system-14): the settings read, the home choice, the local-site
 * lifecycle, Create, Activate and the token-sign-in-plugin list are Jini route specs
 * (`@jini-ai/cms/admin-http/routes/{sites,system}/*`). The host's own collaborators — the site-dir
 * layer, the site-admin feature functions, the dev supervisor, the Node directory probe — are bound
 * here, at registration, so a spec never sees `RouteDeps`. Still hand-written (see each file):
 * `PUT .../sites/config` (two failure copies by phase), List and `/internal/dev-warm-site`
 * (`routes/system/sites.ts`), card previews (binary image) and the warm-child relay.
 *
 * Registration order is unchanged: settings (GET config, PUT config, PUT home), then the warm relay
 * (which replaces everything below on a warm child), dev warm-start, preview, lifecycle, List,
 * token plugins, Create, Activate.
 */

/** Sites settings (read, save, home), authorized at the same boundary as Sites mutations. All three are Jini
 *  specs over this host's workspace and Node directory probe; the save is mounted by
 *  `registerSitesConfigSaveRoute` with its gate and phase-aware failure copy. @complexity O(1). */
export function registerSitesHomeRoutes(
  { errors, app, deps, workspace }: { errors: RouteErrorPorts; app: Express; deps: Omit<SitesSettingsDeps, "isSiteSwitcherEnabled"> & { isSiteSwitcherEnabled?: () => boolean }; workspace: SitesWorkspace },
  _options = {},
): void {
  // A closed deployment gate answers before a missing session on these two specs.
  const switcherEnabled = () => (deps.isSiteSwitcherEnabled ?? isSiteSwitcherEnabledReal)();
  mountAdminJsonRoute({ errors, app, spec: sitesConfigReadRoute, deps: { ...adminRoutePortDeps({ deps }), switcherEnabled, workspace } },
    adminRouteMountOptions({ operation: "routes/sites/sites-home", authorization: "guarded" }, { message: "Could not read sites settings.", deferMissingPrincipal: true }));
  registerSitesConfigSaveRoute({ errors, app, deps: { ...deps, isSiteSwitcherEnabled: switcherEnabled }, workspace });
  mountAdminJsonRoute({ errors, app, spec: sitesHomeSetRoute, deps: { ...adminRoutePortDeps({ deps }), switcherEnabled, workspace, directories: nodeSitesDirectoryProbe } },
    adminRouteMountOptions({ operation: "routes/sites/sites-home", authorization: "guarded" }, { message: "Could not save sites home.", deferMissingPrincipal: true }));
}

export type AdminSitesDeps = Pick<RouteDeps, "workspaceId" | "authorize" | "siteBinding" | "createSite"> & {
  tracker?: RouteDeps["tracker"];
  sitesWorkspace?: SitesWorkspace;
  localSiteSupervisor?: LocalSitesRouteDeps["localSiteSupervisor"];
  siteTrash?: LocalSitesRouteDeps["siteTrash"];
  listSiteTrash?: typeof listSiteTrash;
  /** Card preview captures (`site-preview-host.ts`); a test injects a fake, `null` turns them off. */
  sitePreviews?: SitePreviewService | null;
  /** The guarded outbound client a token check probes through. Absent, a given token is refused as
   *  not checkable rather than saved unchecked. */
  customCredentialsHttpClient?: RouteDeps["customCredentialsHttpClient"];
  checkAgentPluginAccessToken?: typeof checkAgentPluginAccessTokenReal;
  sealPendingAgentPluginTokens?: typeof sealPendingAgentPluginTokensReal;
  listTokenSignInPlugins?: (required: { workspaceId: string }) => ReturnType<typeof listNewSiteAgentPluginTokenSignInPlugins>;
  /** Injectable so a route test proves both branches without touching the real filesystem or
   *  `sites/`. Each defaults to the real `site-dir`/`site-switcher-enabled` implementation. */
  listSites?: (optional?: Parameters<typeof listSitesReal>[0]) => readonly SiteListEntry[];
  persistActiveSite?: typeof persistActiveSiteReal;
  readSiteRunning?: typeof readSiteRunning;
  isSiteSwitcherEnabled?: typeof isSiteSwitcherEnabledReal;
  readPersistedActiveSite?: typeof readPersistedActiveSiteReal;
  /** The `npm run dev` restart channel for Activate's `restartNow`. Defaults to
   *  `devRestartPortFromEnv({ delayMs: 0 })` (`null` outside `dev.mjs`); a test passes a fake or `null`. */
  devRestart?: DevRestartPort | null;
};

/** Resolves every port the routes below share, falling back to the real implementation. */
function resolveSitesPorts({ deps, sitesWorkspace }: { deps: AdminSitesDeps; sitesWorkspace: SitesWorkspace }): SitesPorts {
  return {
    deps,
    listSites: deps.listSites ?? listSitesReal,
    isSiteSwitcherEnabled: deps.isSiteSwitcherEnabled ?? isSiteSwitcherEnabledReal,
    readPersistedActiveSite: deps.readPersistedActiveSite ?? readPersistedActiveSiteReal,
    localSiteSupervisor: deps.localSiteSupervisor ?? localSiteSupervisorForHost({ binding: deps.siteBinding, workspaceId: deps.workspaceId }),
    warmServer: warmSiteServerForHost({ binding: deps.siteBinding, workspaceId: deps.workspaceId }),
    // HTTP sends its JSON response before the timer fires; only chat needs a reply grace period.
    devRestart: deps.devRestart === undefined ? devRestartPortFromEnv({ delayMs: 0 }) : deps.devRestart,
    sitePreviews: deps.sitePreviews === undefined ? sitePreviewServiceForHost({ binding: deps.siteBinding }) : deps.sitePreviews ?? undefined,
    sitesWorkspace,
  };
}

export interface LocalSitesRouteDeps extends Pick<RouteDeps, "workspaceId" | "authorize" | "siteBinding"> {
  localSiteSupervisor?: LocalSiteSupervisorPort;
  afterTrash?: (required: { base: string; name: string }) => void;
  isSiteSwitcherEnabled: () => boolean;
  siteTrash?: { trash: typeof trashSite; restore: typeof restoreSite; remove: typeof permanentlyDeleteTrashedSite };
}

/** Mount the Jini local-site lifecycle specs (start/stop/trash/restore/delete) over this host's
 * site-dir layer. Register only handlers; host lifetime belongs to the serving composition.
 * @complexity O(1).
 */
export function registerLocalSitesRoutes({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: LocalSitesRouteDeps }, _options = {}): void {
  const routeDeps = localSiteLifecycleDeps({ deps });
  // No mount options: the hand-written lifecycle handler called `authorizeOrRespond` (the `"guarded"`
  // default) and answered an unexpected failure with `sendAdminFailure`'s route-derived copy (no options).
  for (const spec of localSiteLifecycleRoutes) mountAdminJsonRoute({ errors, app, spec, deps: routeDeps });
}

/** The HTTP and assistant lifecycle calls share the same supervisor, binding and Trash operations. */
function localSiteLifecycleDeps({ deps }: { deps: LocalSitesRouteDeps }, _optional = {}): LocalSiteLifecycleRouteDeps & Pick<LocalSitesRouteDeps, "workspaceId" | "authorize"> {
  const siteTrash = deps.siteTrash ?? { trash: trashSite, restore: restoreSite, remove: permanentlyDeleteTrashedSite };
  return {
    workspaceId: deps.workspaceId, authorize: deps.authorize, siteTrash, siteTrashName,
    get localSiteSupervisor() { return deps.localSiteSupervisor; },
    afterTrash: deps.afterTrash,
    siteSwitchBase: () => resolveSiteSwitchBase({ binding: deps.siteBinding, switchingEnabled: deps.isSiteSwitcherEnabled() }),
    localSiteErrorCode: (error: unknown) => error instanceof LocalSiteError && error.code !== "SITE_TRASH_TARGET_CHANGED" ? error.code : undefined,
  };
}

function repairDefaultAfterTrash({ deps }: { deps: Pick<AdminSitesDeps, "siteBinding" | "readPersistedActiveSite" | "persistActiveSite"> }, _optional = {}): NonNullable<LocalSitesRouteDeps["afterTrash"]> {
  return ({ base, name }) => {
    // A next-launch default must not silently recreate the folder just moved to Trash.
    if ((deps.readPersistedActiveSite ?? readPersistedActiveSiteReal)({ cwd: base }) === name) {
      (deps.persistActiveSite ?? persistActiveSiteReal)({ name: deps.siteBinding.name }, { cwd: base });
    }
  };
}

function registerSitesSupportRoutes({ errors, app, ports }: { errors: RouteErrorPorts; app: Express; ports: SitesPorts }): void {
  const { deps, warmServer, sitePreviews, localSiteSupervisor, isSiteSwitcherEnabled, readPersistedActiveSite } = ports;
  registerDevWarmSiteRoute({ app, warmServer });
  registerSitePreviewRoutes({ errors, app, deps: { workspaceId: deps.workspaceId, authorize: deps.authorize, sitePreviews } });
  registerLocalSitesRoutes({ errors, app, deps: { ...deps, localSiteSupervisor, isSiteSwitcherEnabled,
    afterTrash: repairDefaultAfterTrash({ deps: { ...deps, readPersistedActiveSite } }),
  } });
}

/** Forward the create fields to their feature owner; validation and errors stay there.
 * @complexity O(1) adapter overhead; creation/token costs belong to createSiteForOwner. */
function createSiteCollaborator({ deps }: { deps: AdminSitesDeps }, _options = {}): SiteCreateRouteDeps["createSite"] {
  return ({ switcherBase, name, actorId, adminPassword, agentPluginTokens }) => createSiteForOwner(
    { workspaceId: deps.workspaceId, actorId, source: "admin", switcherBase, name, adminPassword, agentPluginTokens },
    {
      bundledSourceRoot: bundledAgentPluginsDir(),
      credentials: deps.customCredentialsHttpClient && composePluginCredentials({ httpClient: deps.customCredentialsHttpClient }),
      tracker: deps.tracker,
      createSite: deps.createSite,
      customCredentialsHttpClient: deps.customCredentialsHttpClient,
      checkAgentPluginAccessToken: deps.checkAgentPluginAccessToken,
      sealPendingAgentPluginTokens: deps.sealPendingAgentPluginTokens ?? sealPendingAgentPluginTokensReal,
    },
  );
}

/** Mount the token-plugin list, Create and Activate specs with this host's site-admin functions.
 * @complexity O(1). */
function registerSiteAdminSpecs({ errors, app, ports }: { errors: RouteErrorPorts; app: Express; ports: SitesPorts }, _options = {}): void {
  const { deps, isSiteSwitcherEnabled, listSites, devRestart, sitesWorkspace, warmServer } = ports;
  // The served tree's base, never `process.cwd()`: the flag, then the binding (see `resolveSiteSwitchBase`).
  const siteSwitchBase = () => resolveSiteSwitchBase({ binding: deps.siteBinding, switchingEnabled: isSiteSwitcherEnabled() });
  const listTokenSignInPlugins = deps.listTokenSignInPlugins
    ?? (() => listNewSiteAgentPluginTokenSignInPlugins({ bundledSourceRoot: bundledAgentPluginsDir() }));
  mountAdminJsonRoute({ errors, app, spec: siteTokenSignInPluginsRoute, deps: { ...adminRoutePortDeps({ deps }), listTokenSignInPlugins } }, adminRouteMountOptions({ operation: "routes/system/sites", authorization: "guarded" }));
  // Create and Activate check deployment availability before requiring a principal.
  mountAdminJsonRoute({ errors, app, spec: siteCreateRoute, deps: { ...adminRoutePortDeps({ deps }), siteSwitchBase, createSite: createSiteCollaborator({ deps }) } }, adminRouteMountOptions({ operation: "routes/system/sites", authorization: "guarded" }, { deferMissingPrincipal: true }));
  mountAdminJsonRoute({ errors, app, spec: siteActivateRoute, deps: { ...adminRoutePortDeps({ deps }), siteSwitchBase,
    // `restartNow: true` (2026-10-05, OD-S1) asks the `npm run dev` supervisor to restart onto the
    // new site; without it, Activate behaves exactly as before (persist + instructions).
    activateSite: ({ switcherBase, name, restartNow }) => activateSiteWithWarmServer(
      { switcherBase, name, currentSiteName: deps.siteBinding.name, restartNow, dirOverridden: deps.siteBinding.dirOverridden },
      { listSites, persistActiveSite: deps.persistActiveSite, devRestart, readSiteRunning: deps.readSiteRunning, workspace: sitesWorkspace, warmServer },
    ) } }, adminRouteMountOptions({ operation: "routes/system/sites", authorization: "guarded" }, { deferMissingPrincipal: true }));
}

export function registerAdminSitesRoutes({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: AdminSitesDeps }, _optional: Record<string, never> = {}): void {
  const sitesWorkspace = deps.sitesWorkspace ?? createSitesWorkspace({});
  registerSitesHomeRoutes({ errors, app, deps, workspace: sitesWorkspace });
  if (registerWarmSiteControl({ app, binding: deps.siteBinding, workspaceId: deps.workspaceId })) return;
  const ports = resolveSitesPorts({ deps, sitesWorkspace });
  const base = "/api/admin/v1/workspaces/:workspaceId/system/sites";
  registerSitesSupportRoutes({ errors, app, ports });
  app.get(base, (req, res) => handleListSites({ ports, req, res }));
  registerSiteAdminSpecs({ errors, app, ports });
}

type SitesToolHost = Pick<AdminSitesDeps, "workspaceId" | "authorize" | "siteBinding" | "sitesWorkspace" |
  "isSiteSwitcherEnabled" | "localSiteSupervisor" | "siteTrash" | "readPersistedActiveSite" | "persistActiveSite">;

const SITE_LIFECYCLE = { start: localSiteStartRoute, stop: localSiteStopRoute, trash: localSiteTrashRoute,
  restore: localSiteTrashRestoreRoute, delete: localSiteTrashDeleteRoute } satisfies Record<SitesLifecycleAction, typeof localSiteStartRoute>;

// These specs share the HTTP guards. The tool handler has already authorized the bound principal.
const alreadyAuthorized: JsonRouteAuthorize = async () => {};

function refuseSiteTool({ error }: { error: unknown }, _optional = {}): never {
  if (error instanceof LocalSiteError && error.code === "SITE_TRASH_TARGET_CHANGED") {
    throw new ToolInputError({ message: "The Trash entry or its database location changed. Request a new approval; nothing was deleted." });
  }
  if (error instanceof RouteRefusalError) {
    const body = error.response.body;
    if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") {
      const code = "code" in body && typeof body.code === "string" ? body.code : undefined;
      throw new ToolInputError({ message: code && code !== body.error ? `${code}: ${body.error}` : body.error });
    }
  }
  throw error;
}

function unwrapSiteReply<T>({ result }: { result: { ok: true; value: T } | { ok: false } }, _optional = {}): T {
  if (!result.ok) throw new ToolInputError({ message: "The Sites operation refused the supplied input. Check the site name and paths in Admin." });
  return result.value;
}

function validateSettingsForTool({ action, input }: { action: SitesSettingsAction; input: Record<string, unknown> }, _optional = {}): Record<string, unknown> {
  const directories = nodeSitesDirectoryProbe;
  try {
    if (action === "home") {
      const path = parseSitesSettingsDirectory({ directory: input.path, directories });
      validateSitesSettingsDirectories({ patch: { sitesHome: path }, directories });
      return { path };
    }
    const patch = validateDirectoryUserConfig({ value: input });
    validateSitesSettingsDirectories({ patch, directories });
    return { ...patch };
  } catch (error) {
    if (error instanceof DirectoryUserConfigRefusal) {
      throw new ToolInputError({ message: "Provide a sites home, a list of discovery roots or a database placement of inSite or appData." });
    }
    return refuseSiteTool({ error });
  }
}

async function saveToolSettings(
  { workspace, settingsEnabled, action, input }: { workspace: SitesWorkspace; settingsEnabled: () => boolean; action: SitesSettingsAction; input: Record<string, unknown> },
  optional: { signal?: AbortSignal } = {},
): Promise<unknown> {
  const directories = nodeSitesDirectoryProbe;
  const authorize = alreadyAuthorized;
  optional.signal?.throwIfAborted();
  try {
    if (action === "home") return unwrapSiteReply({ result: await sitesHomeSetRoute.handle({
      input: { path: input.path }, deps: { workspace, switcherEnabled: settingsEnabled, directories }, authorize,
    }, optional) });
    return unwrapSiteReply({ result: await sitesConfigSaveRoute.handle({ input: { body: input }, authorize, deps: {
      directories, validatePatch: validateDirectoryUserConfig,
      workspace: { updateConfig: ({ patch }) => workspace.updateConfig({ patch: validateDirectoryUserConfig({ value: patch }) }) },
    } }, optional) });
  } catch (error) {
    return refuseSiteTool({ error });
  }
}

async function executeSiteLifecycle(
  { deps, args }: { deps: LocalSitesRouteDeps; args: Parameters<SitesAdminToolDeps["lifecycle"]>[0] },
  optional: { signal?: AbortSignal } = {},
): Promise<unknown> {
  const bound = localSiteLifecycleDeps({ deps });
  const { action, name = "", id = "", expected } = args;
  // Flags are generated only for this already-admitted tool call; the model's schema has no flags.
  const input = { name, id, checked: action === "delete", confirmed: action === "delete" || action === "trash" };
  if (action === "delete") {
    if (!expected || expected.id !== id) throw new ToolInputError({ message: "Approve this exact Trash entry before deleting it." });
    bound.siteTrash = { ...bound.siteTrash, remove: (required) => {
      // The stopped-site lane can outlive the tab that opened it.
      optional.signal?.throwIfAborted();
      permanentlyDeleteTrashedSite(required, { expectedFingerprint: expected.fingerprint });
    } };
  }
  optional.signal?.throwIfAborted();
  try {
    return unwrapSiteReply({ result: await SITE_LIFECYCLE[action].handle({ input, deps: bound, authorize: alreadyAuthorized }, optional) });
  } catch (error) {
    return refuseSiteTool({ error });
  }
}

/** The web supervisor owns only its running children. Each admin URL supplies the exact scheme and host. */
export function runningSiteOrigins({ deps }: {
  deps: Pick<SitesToolHost, "siteBinding" | "workspaceId" | "localSiteSupervisor" | "isSiteSwitcherEnabled">;
}, _options = {}): string[] {
  if (!(deps.isSiteSwitcherEnabled ?? isSiteSwitcherEnabledReal)()) return [];
  const supervisor = deps.localSiteSupervisor ?? localSiteSupervisorForHost({ binding: deps.siteBinding, workspaceId: deps.workspaceId });
  return (supervisor?.list() ?? []).flatMap(site => {
    if (site.status !== "running" || site.external || site.name === deps.siteBinding.name || !site.port || !site.adminUrl) return [];
    if (!URL.canParse(site.adminUrl)) return [];
    const url = new URL(site.adminUrl);
    if (!isLoopbackHostname(url) || url.port !== String(site.port) || url.username || url.password) return [];
    return url.protocol === "http:" || url.protocol === "https:" ? [url.origin] : [];
  });
}

export function bindSitesAdminTools(
  { deps }: { deps: SitesToolHost },
  { supervisorForHost = localSiteSupervisorForHost }: { supervisorForHost?: typeof localSiteSupervisorForHost } = {},
): SitesAdminToolDeps {
  const settingsEnabled = () => (deps.isSiteSwitcherEnabled ?? isSiteSwitcherEnabledReal)();
  const workspace = () => deps.sitesWorkspace ?? createSitesWorkspace({});
  const local = (): LocalSitesRouteDeps => ({
    ...deps, isSiteSwitcherEnabled: settingsEnabled, afterTrash: repairDefaultAfterTrash({ deps }),
    // Jini checks the serving binding before accessing this potentially process-owning port.
    get localSiteSupervisor() { return deps.localSiteSupervisor ?? supervisorForHost({ binding: deps.siteBinding, workspaceId: deps.workspaceId }); },
  });
  return {
    workspaceId: deps.workspaceId, authorize: input => deps.authorize(input), settingsEnabled,
    getConfig: async () => workspace().config({}),
    validateSettings: validateSettingsForTool,
    saveSettings: (args, options) => saveToolSettings({ ...args, workspace: workspace(), settingsEnabled }, options),
    lifecycle: (args, options) => executeSiteLifecycle({ deps: local(), args }, options),
    readTrashTarget: ({ id }) => {
      const host = local();
      const gate = localSiteLifecycleDeps({ deps: host }).siteSwitchBase();
      if (!gate.ok) throw new ToolInputError({ message: "This installation cannot manage local site Trash." });
      if (!host.localSiteSupervisor) throw new ToolInputError({ message: "This installation has no local site supervisor." });
      return readSiteTrashTarget({ base: gate.switcherBase, id });
    },
  };
}

export function listToolSiteTrash({ deps }: { deps: SitesToolHost }, _optional = {}): ReturnType<typeof listSiteTrash> | undefined {
  const gate = resolveSiteSwitchBase({ binding: deps.siteBinding, switchingEnabled: (deps.isSiteSwitcherEnabled ?? isSiteSwitcherEnabledReal)() });
  if (!gate.ok) return undefined;
  return listSiteTrash({ base: gate.switcherBase }, { limit: 50 });
}
