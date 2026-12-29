/**
 * @file The desktop capability (local access and the desktop MCP listener), the agent service and
 * the site backend that spawns or attaches each site's `tovu serve`. Extracted from `main/index.ts`;
 * the decisions live in `site-backend.ts`, `desktop-mcp-http.ts`, `local-access.ts` and
 * `desktop-agent-service.ts`, this module only binds them to Electron and the launch's singletons.
 */
import { app, BrowserWindow, net, shell } from "electron";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { createElectronUrlCapturePool } from "@jini-ai/desktop-host/electron";
import type { CliMode } from "../../tovu-server.ts";
import { startTovuServer } from "../../tovu-server.ts";
import { startDesktopCaptureBridge } from "../../desktop-capture.ts";
import { SitePowerRefusal } from "../../desktop-ipc-failure.ts";
import { createDesktopMcpHttpRuntime } from "../../desktop-mcp-http.ts";
import { resolveAdminDevProxyUrl } from "../../admin-dev-proxy.ts";
import { attachRunningSite, rememberSharedSiteOpen, type createSitesWorkspace } from "../../shared-sites.ts";
import { siteChildRegistry, registryDirPath, agentServiceRegistryPath } from "../../site-child-registry.ts";
import { armDesktopOwnerSignIn, redeemBootSession, sitePartition, ensureSiteSession } from "../../desktop-auth.ts";
import type { LocalPreference } from "../../desktop-local-preferences.ts";
import { createDesktopLocalAccess } from "../../local-access.ts";
import { DESKTOP_MCP_URL_ENV, DESKTOP_MCP_TOKEN_ENV } from "../../sites-mcp-identity.ts";
import { createDesktopAgentService } from "../../desktop-agent-service.ts";
import type { installDesktopLogFile } from "../../desktop-log-file.ts";
import type { registerSiteIpcHandlers } from "../../project-ipc.ts";
import type { createDesktopSiteUi } from "../desktop-site-ui.ts";
import type { DesktopProductState } from "../updates/product-telemetry-boot.ts";
import type { createSiteThemePreviewSubscriptions } from "../../site-theme-preview.ts";
import { createSiteBackend } from "./site-backend.ts";
import type { DesktopPartitions } from "./profile-storage.ts";
import type { OpenSites, TovuServerHandle } from "./open-site-types.ts";

type SiteLifecycle = ReturnType<typeof registerSiteIpcHandlers>;

/**
 * One main owns the desktop capability, regardless of its window/site count. It is never
 * republished when this instance attaches to another main's server.
 */
export function createDesktopCapability(
  { desktopReporter, desktopOperations, projectsPath, preferencePath, preferenceChanged, desktopSiteUi, siteLifecycle, desktopPartitions }: {
    desktopReporter: ErrorReporter; desktopOperations: Pick<ObservabilityPort, "trackOperation">;
    projectsPath: string; preferencePath: string; desktopSiteUi: ReturnType<typeof createDesktopSiteUi>;
    preferenceChanged: (required: { key: LocalPreference; enabled: boolean }) => void;
    siteLifecycle: () => SiteLifecycle | undefined; desktopPartitions: Pick<DesktopPartitions, "beforeAddedRows">;
  },
  _optional = {},
) {
  const localAccess = createDesktopLocalAccess({ preferencePath });
  const desktopMcpHttp = createDesktopMcpHttpRuntime({ context: {
    reporter: desktopReporter, identityOperations: desktopOperations,
    projectsPath, preferencePath, preferenceChanged,
    siteRef: desktopSiteUi.siteRef,
    readSiteState: ({ row }) => siteLifecycle()?.readSite({ id: row.siteDir }, { row }).status ?? "stopped",
    readScreen: desktopSiteUi.readScreen,
    openSiteTab: desktopSiteUi.openSiteTab,
    powerSite: async (input, options = {}) => {
      const lifecycle = siteLifecycle();
      if (!lifecycle) throw new SitePowerRefusal({ guidance: "Open Projects before managing the site's power." });
      return lifecycle.power.act(input, options);
    },
    powerReceipt: input => siteLifecycle()?.power.receipt(input),
    beforeAddedRows: desktopPartitions.beforeAddedRows,
    revealPath: async ({ target }) => { shell.showItemInFolder(target); },
  }, warn: ({ message }) => console.warn(message) }, { readLocalAccess: localAccess.read });
  return { localAccess, desktopMcpHttp };
}

/** What {@link createDesktopSiteServing} binds: the launch's singletons, read when a site opens. */
interface SiteServingPorts {
  payloadRoot: string; cliMode: CliMode; desktopReporter: ErrorReporter;
  capability: ReturnType<typeof createDesktopCapability>;
  desktopLog: ReturnType<typeof installDesktopLogFile>;
  desktopPartitions: Pick<DesktopPartitions, "acquireSite" | "siteSession">;
  sharedSites: ReturnType<typeof createSitesWorkspace>;
  capturePool: ReturnType<typeof createElectronUrlCapturePool>;
  productState: DesktopProductState;
  localFailureRecords: boolean;
  baseToolchainEnv: Record<string, string> | undefined;
  openSites: OpenSites;
  siteThemePreviews: ReturnType<typeof createSiteThemePreviewSubscriptions>;
}

/** The app-owned agent service, whose daemon reaches this main through the desktop MCP listener. */
function createDesktopAgentServiceFor({ payloadRoot, cliMode, desktopReporter, capability: { localAccess, desktopMcpHttp }, desktopLog }: SiteServingPorts) {
  return createDesktopAgentService({
    repoRoot: payloadRoot, cliMode,
    registryPath: agentServiceRegistryPath({ registryDir: registryDirPath({ userDataDir: app.getPath("userData") }) }, {}),
  }, { reporter: desktopReporter, localAccess, ...desktopLog.mirror({ source: "daemon" }), getMcpConnection: async () => {
    const env = await desktopMcpHttp.environment({});
    const url = env[DESKTOP_MCP_URL_ENV];
    const token = env[DESKTOP_MCP_TOKEN_ENV];
    if (!url || !token) throw new Error("Desktop MCP is unavailable.");
    return { url, token };
  } });
}

/** Spawn-or-attach one site's `tovu serve`, seed its admin session, bind the desktop capability —
 *  see `site-backend.ts`. Shared by own-server windows and sites-home tabs. */
export function createDesktopSiteServing(ports: SiteServingPorts, _optional = {}) {
  const { payloadRoot, capability: { localAccess, desktopMcpHttp }, desktopLog, desktopPartitions, sharedSites, capturePool, productState, openSites, siteThemePreviews } = ports;
  const desktopAgentService = createDesktopAgentServiceFor(ports);
  const siteBackend = createSiteBackend<TovuServerHandle>({ ports: {
    agentService: desktopAgentService,
    partitionFor: ({ siteDir }) => sitePartition({ siteDir }),
    acquirePartition: ({ siteDir }) => desktopPartitions.acquireSite({ siteDir }),
    attachRunning: ({ siteDir }) => attachRunningSite({ workspace: sharedSites, dir: siteDir }),
    rememberOpen: ({ siteDir }) => rememberSharedSiteOpen({ workspace: sharedSites, dir: siteDir }),
    resolveAdminDevProxyUrl: () => resolveAdminDevProxyUrl({ isPackaged: app.isPackaged, env: process.env }),
    startCaptureBridge: () => startDesktopCaptureBridge({ createWindow: (options) => new BrowserWindow(options), capturePool }),
    desktopMcpEnv: () => desktopMcpHttp.environment({}),
    connectDesktopMcp: ({ server }) => desktopMcpHttp.connectSite({ adminUrl: server.adminUrl, onExit: ({ listener }) => server.onExit({ listener }) }),
    startServer: (input) => startTovuServer({ ...input, mirror: desktopLog.mirror({ source: "site" }),
      isPackaged: app.isPackaged, localFailureRecords: ports.localFailureRecords, productTelemetry: productState.product.launch, repoRoot: payloadRoot }),
    baseToolchainEnv: ports.baseToolchainEnv,
    recordSiteOpened: ({ registryPath, row }) => siteChildRegistry.recordOpened({ registryDir: registryPath, row }),
    now: Date.now,
    armOwnerSignIn: ({ partition, ...input }) => armDesktopOwnerSignIn({ session: desktopPartitions.siteSession({ partition }), ...input }),
    adoptLocalAccess: async ({ partition, server }) => {
      const control = server.localControl;
      if (!control) throw new Error("Missing owned Desktop control.");
      await localAccess.adopt({
        server: { connected: control.connected, applyLocalAccess: control.applyLocalAccess, stop: server.stop, onExit: server.onExit },
        provision: () => control.provision(desktopPartitions.siteSession({ partition })),
      });
    },
    ensureSession: ({ partition, adminUrl, redeem }) => ensureSiteSession({ net, session: desktopPartitions.siteSession({ partition }), adminUrl, redeem }),
    redeemBootSession: ({ partition, adminUrl, bootToken }) => redeemBootSession({ net, session: desktopPartitions.siteSession({ partition }), adminUrl, bootToken }),
    log: ({ message }) => console.log(message), warn: ({ message }) => console.warn(message), error: ({ message }) => console.error(message),
    openSites,
    syncThemePreview: ({ siteDir }) => siteThemePreviews.sync({ siteDir }, {}),
  } });
  return { desktopAgentService, siteBackend };
}
