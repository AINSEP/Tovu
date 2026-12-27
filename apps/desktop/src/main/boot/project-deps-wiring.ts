/**
 * @file `project-ipc.ts`'s deps bag and the sites-home boot discovery, bound to the launch's
 * singletons. Extracted from `main/index.ts`, which hands {@link buildProjectDeps} one
 * {@link ProjectWiring} and calls it from both the sites-home and own-server boots.
 */
import { app, dialog, ipcMain, shell, type BrowserWindow, type WebContents } from "electron";
import { formatErrorForLog } from "@jini-ai/core";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { createShutdownTracker } from "@jini-ai/desktop-host/shutdown";
import type { SiteDiscoveryLanes } from "@jini-ai/desktop-host/node-toolchain";
import type { ChildTransitions, KeyedSerializer } from "@jini-ai/sidecar/supervisor";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import type { CliMode } from "../../tovu-server.ts";
import type { ProjectIpcDeps } from "../../project-ipc.types.ts";
import { rescanSites } from "../../project-ipc.catalog.ts";
import type { createSitesWorkspace } from "../../shared-sites.ts";
import { adoptSiteDir, classifySiteDirSafely, existingRecentSiteDirs } from "../../site-dir-store.ts";
import { siteChildRegistry, readRegistry, isLiveServeRow } from "../../site-child-registry.ts";
import { createExternalSiteStopper } from "../../external-site-stop.ts";
import { readTrackedSites } from "../../tracked-sites.ts";
import { readSiteName as readSiteNameIn } from "../../site-name.ts";
import { writeSiteName } from "../../site-config.ts";
import { bindPreviewStore, sweepOrphanedPreviews } from "../../site-preview-store.ts";
import { trimRetiredSiteCacheIn } from "../../site-cache-trim.ts";
import type { createSiteThemePreviewSubscriptions } from "../../site-theme-preview.ts";
import { createSiteFolders } from "../../site-folders.ts";
import { startDesktopSiteDiscovery } from "../../site-discovery.ts";
import { addSitePointer } from "../../add-site-pointer.ts";
import { importSiteArchive, stopRunningImports } from "../../site-archive-import.ts";
import type { createRoutineWithdrawals } from "./routine-sites.ts";
import { bindProjectRestart } from "../desktop-site-ui.ts";
import { isSitesHomeMainFrame } from "./sites-home-sender.ts";
import { sweepSitePreviewsOnBoot as sweepSitePreviewsOnBootIn } from "./site-preview.ts";
import type { ProfileStorage } from "./profile-storage.ts";
import type { createDesktopSiteServing } from "./site-serving-wiring.ts";
import type { createSitePreviews } from "./site-preview-wiring.ts";
import type { OpenSites } from "./open-site-types.ts";

/** The per-launch paths sites home mode reads and writes (`main/index.ts`'s `sitesHomeCtx`). */
export interface SitesHomeCtx { cliMode: CliMode; statePath: string; registryPath: string; projectsPath: string }

/** The launch's singletons the deps bag binds, built once by the composition root. */
export interface ProjectWiring {
  shellUrl: string;
  payloadRoot: string;
  siteScanRoots: string[];
  desktopReporter: ErrorReporter;
  desktopOperations: Pick<ObservabilityPort, "trackOperation">;
  openSites: OpenSites;
  recoveringSiteWindows: Map<string, BrowserWindow>;
  siteTransitions: ChildTransitions;
  pendingTeardowns: ReturnType<typeof createShutdownTracker>;
  serializer: KeyedSerializer;
  routineWithdrawals: ReturnType<typeof createRoutineWithdrawals>;
  sharedSites: ReturnType<typeof createSitesWorkspace>;
  desktopPartitions: ProfileStorage["desktopPartitions"];
  desktopRetirement: ProfileStorage["desktopRetirement"];
  cacheEvidence: ProfileStorage["cacheEvidence"];
  siteBackend: ReturnType<typeof createDesktopSiteServing>["siteBackend"];
  siteDiscovery: SiteDiscoveryLanes<Awaited<ReturnType<NonNullable<ProjectIpcDeps["discoverSites"]>>>>;
  sitePreviewScheduler: ReturnType<typeof createSitePreviews>["sitePreviewScheduler"];
  siteThemePreviews: ReturnType<typeof createSiteThemePreviewSubscriptions>;
}

/** A site's display name from its `config.json`; only the dir crosses this edge, never a reader override. */
export function readSiteName({ siteDir }: { siteDir: string }, _optional = {}): string { return readSiteNameIn({ siteDir }); }

function projectPreviewBindings({ desktopPartitions, cacheEvidence, sitePreviewScheduler, siteThemePreviews }: ProjectWiring) {
  return {
    // The preview cache's three operations, bound to THIS launch's userData at the same call
    // site every other consumer resolves it from — an independently-resolved userData here
    // would write E2E previews into the real operator's profile (see `site-preview-store.ts`'s
    // own header, and `applyUserDataDir`'s doc on `TOVU_DESKTOP_USER_DATA_DIR`).
    ...bindPreviewStore({ userDataDir: () => app.getPath("userData") }),
    // A removed site's own partition, never `session.defaultSession`: the partition also carries
    // sign-in and site state, so only regenerable cache data is in scope (`site-cache-trim.ts`).
    trimRetiredSiteCache: ({ siteDir }: { siteDir: string }, _optional = {}) =>
      trimRetiredSiteCacheIn({ siteDir, heldSession: (partition) => desktopPartitions.heldSiteSession({ partition }), evidence: cacheEvidence }),
    warn: ({ message }: { message: string }) => console.warn(message),
    cancelPreviewCapture: ({ siteDir }: { siteDir: string }, _optional = {}) => {
      sitePreviewScheduler.cancel({ key: siteDir }, {});
      siteThemePreviews.stop({ siteDir }, {});
    },
  };
}

function trackedSiteFolders({ sitesCtx, sharedSites }: { sitesCtx: SitesHomeCtx; sharedSites: ProjectWiring["sharedSites"] }) {
  return createSiteFolders({
    statePath: sitesCtx.statePath,
    workspace: sharedSites,
    createdSiteDirs: () => readTrackedSites({ projectsPath: sitesCtx.projectsPath })
      .filter((row) => row.origin === "created").map((row) => row.siteDir),
  });
}

/** `project-ipc.ts`'s deps bag — built once, see `runSitesHomeBoot`. */
export function buildProjectDeps(sitesCtx: SitesHomeCtx, wiring: ProjectWiring) {
  const { shellUrl, desktopReporter, openSites, routineWithdrawals, recoveringSiteWindows, siteTransitions, pendingTeardowns, serializer,
    desktopPartitions, desktopRetirement, sharedSites, desktopOperations, siteBackend, siteDiscovery, siteScanRoots } = wiring;
  return {
    projectReporter: desktopReporter,
    allowProjectIpc: ({ sender, senderFrame }: Parameters<NonNullable<ProjectIpcDeps["allowProjectIpc"]>>[0]) =>
      senderFrame?.parent === null && senderFrame.url === shellUrl && isSitesHomeMainFrame({ sender: sender as WebContents, shellUrl }),

    ipcMain,
    dialog,
    shell,
    openSites,
    routineWithdrawals,
    ...bindProjectRestart({
      shellUrl, recoveringWindows: recoveringSiteWindows,
      readOpenSite: ({ siteDir }) => openSites.get(siteDir),
      showError: (title, detail) => dialog.showErrorBox(title, detail),
      warn: (message, error) => console.warn(message, formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)),
    }),
    // The other half of what a card reads as a site's status: `openSites` says whether its
    // server is alive, this says whether a start or a stop is in flight on it. Without it here
    // the Stop button the card just showed would report `running` for the whole drain.
    transitions: siteTransitions,
    pendingTeardowns,
    serializer,
    projectsPath: sitesCtx.projectsPath,
    // The tracked-list writer's required effect: every added path invalidates its stale retirement record.
    beforeAddedRows: desktopPartitions.beforeAddedRows,
    registryPath: sitesCtx.registryPath,
    repoRoot: wiring.payloadRoot,
    statePath: sitesCtx.statePath,
    cliMode: sitesCtx.cliMode,
    readSiteName,
    // The write counterpart of `readSiteName` right above: validating and atomic, because a
    // torn or empty `config.json.name` does not break the running site — it stops the NEXT
    // boot, with an error naming a file the operator never edited. See `site-config.ts`.
    writeSiteName,
    ...projectPreviewBindings(wiring),
    sharedSites, identityOperations: desktopOperations,
    // The erase arm's sign-in removal proof (ST-2b): the profile's one ledger, shared with the interlock.
    retirement: desktopRetirement.port,
    // The card's Stop for a site `npm run dev` (or another instance) serves — owner 2026-10-13.
    // Signals dev.mjs, never the lease pid's watcher-held server; see `external-site-stop.ts`.
    externalSites: createExternalSiteStopper({}),
    adoptSiteDir: (input: Parameters<typeof adoptSiteDir>[0]) => adoptSiteDir({ ...input, sharedSites }),
    // `handleCreate` classifies the picked folder BEFORE adopting it, so a project's row records
    // whether this app CREATED the directory or merely adopted one that already existed — the
    // fact `project-delete-guard.ts` needs before any delete may erase anything.
    //
    // The SAFE form, because `rescanSites` scans with this same value (D-01). `handleCreate`
    // is unaffected: an unreadable pick classifies `"unreadable"` rather than `"empty"`, so the
    // row would be `adopted` — and it never gets written, because `adoptSiteDir` re-classifies
    // with the throwing form one line later and refuses the folder with its own message.
    classifySiteDir: classifySiteDirSafely,
    // "Add Tovu Website" — pointer-only, and deliberately NOT `adoptSiteDir`, which inits an
    // empty folder. See `add-site-pointer.ts`'s header and `handleAddSite`.
    addSitePointer,
    importSiteArchive,
    stopRunningImports,
    openSiteServer: siteBackend.openSiteServer,
    recordSiteClosed: ({ registryDir, siteDir }: { registryDir: string; siteDir: string }, options: { pid?: number } = {}) => siteChildRegistry.recordClosed({ registryDir, key: siteDir }, options),
    // How `handleDelete` sees a SIBLING app instance's open sites before erasing a directory —
    // `openSites` above is this process's own memory and cannot (D-08). See
    // `project-ipc.ts`'s `liveForeignServers`.
    readRegistry,
    isLiveServeRow,
    siteScanRoots,
    discoverSites: siteDiscovery.discoverSites,
    siteFolders: trackedSiteFolders({ sitesCtx, sharedSites }),
    // A thunk, not the list: read fresh on every scan, so a site opened during this session is
    // found by a later rescan instead of being frozen out by a snapshot taken at boot.
    recentSiteDirs: () => existingRecentSiteDirs({ statePath: sitesCtx.statePath }, { workspace: sharedSites }),
    ctx: sitesCtx,
  };
}

/** The deps bag {@link buildProjectDeps} builds. */
export type ProjectDeps = ReturnType<typeof buildProjectDeps>;

/** Rescan, then sweep stale previews — see `site-discovery.ts`'s `startDesktopSiteDiscovery`. */
export function startSitesHomeDiscovery(projectDeps: ProjectDeps): void {
  const report = ({ failure }: { failure: unknown }): void => console.warn(`tovu desktop: ${failure instanceof Error ? failure.message : String(failure)}`);
  startDesktopSiteDiscovery({
    scan: () => rescanSites(projectDeps),
    report,
    // Hygiene runs after discovery settles, so it sees the fullest tracked list; cleanup,
    // never correctness. See sweepSitePreviewsOnBoot's own doc.
    sweep: () => sweepSitePreviewsOnBootIn({ projectsPath: projectDeps.ctx.projectsPath, readTrackedSites,
      sweepOrphanedPreviews: ({ trackedDirs }) => sweepOrphanedPreviews({ userDataDir: app.getPath("userData"), trackedSiteDirs: trackedDirs }), warn: ({ message }) => console.warn(message) }),
  // A scan failure is reported above; this catches the sweep, which is hygiene and must never crash boot.
  }).catch((failure: unknown) => report({ failure }));
}
