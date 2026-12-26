import { errorMessageOf } from '@jini-ai/core/primitives';
/**
 * @file `apps/desktop` — an Electron shell around the SAME Tovu that `npm run dev` boots, now
 * multi-site: several sites can be open, each in its own window, each spawning its own `tovu serve`.
 *
 * This directory is deliberately additive: nothing outside it imports it, and it is a second
 * CONSUMER of the existing product, never a fork of it. It is no longer self-contained on disk:
 * since 2026-11-29 it is a root npm workspace and shares the root install and lockfile, so desktop
 * and website code load ONE copy of every `@jini-ai/*` package (two copies broke `instanceof`
 * across that boundary, 0d5e718915). The root `prepare` hook, `eslint.config.mjs`, `knip.json`
 * and the CI workflows reference it too.
 *
 * Three boot modes, one product:
 *
 * 0. **Sites Home** — the DEFAULT since 2026-09-06. Opens Tovu-Runner's ported renderer
 *    (`src/renderer/`, built to `dist/renderer/index.html`) instead of any site's admin — its
 *    Projects screen, now the app's actual front page. Opening a project embeds it as a TAB in this
 *    SAME window, in a `<webview>` (`renderer/app/SiteWorkspace.tsx`), rather than popping it into its
 *    own `BrowserWindow` — matching Tovu-Runner's own tabbed UI, which is the reference this was
 *    built against. `list`/`create`/`delete`/`open-external`/`start` are real (`src/project-ipc.ts`),
 *    `start` routing a tab's first open through `openSiteServer`'s `serializer`-guarded spawn-or-reuse
 *    below (the sites-home counterpart of `openSiteWindow`, spawn-only, no window); `stop` stays a
 *    throwing stub — no control in the per-project bar calls it yet. See `sitesUiRequested`'s own doc
 *    for exactly which env vars bypass this default and fall through to modes 1/2 instead.
 *
 * 1. **Attach** (`TOVU_DESKTOP_URL` set). The window loads a stack someone else already started —
 *    normally the `npm run dev` pair (API on :3000, admin Vite on :5173). Nothing is spawned, so
 *    web mode and desktop mode run side by side against the same server. Single-site only — there
 *    is exactly one URL to attach to — and unrelated to everything else below. Bypasses the sites
 *    home UI unconditionally: an automation/dev workflow that already names its one destination has no
 *    use for a project picker.
 *
 * 2. **Own server** (`TOVU_DESKTOP_SITE_DIR` or `TOVU_DESKTOP_SITE_DIRS` set). Spawns Tovu's OWN
 *    `tovu serve <dir>` CLI as a child per open site and loads the port each one reports. `tovu
 *    serve` is already the packaged single-site entry point — it boots the site dir, opens
 *    `<dir>/content.db`, wires the admin SPA and starts the agent daemon
 *    (`apps/website/src/cli/commands/serve.ts`). The shell therefore needs no Tovu-side change to
 *    open a second, third, or Nth site: `src/tovu-server.ts`'s `startTovuServer` was already a
 *    pure `{repoRoot, siteDir, port} -> handle` function with no single-instance assumption
 *    anywhere in it. Also bypasses the sites home UI unconditionally, same reasoning as attach mode —
 *    this is what keeps every `TOVU_DESKTOP_SITE_DIR`-driven E2E spec and any other automation
 *    byte-for-byte unaffected by the sites home UI becoming the default.
 *
 * **Multi-site, concretely (own-server/attach modes):**
 * - `openSites` (a `Map<siteDir, {server, window?}>`) replaces the old single `tovuServer` variable.
 *   The sites home UI (mode 0) shares this same map but never sets `window` — see `openSiteServer`.
 * - Each open site gets its own `BrowserWindow`, titled with the site's own name — Electron's native
 *   `role: "windowMenu"` (macOS) then lists every open window and switches between them for free.
 *   That IS the site switcher: no custom panel was needed, every open site is just another window.
 *   The sites home UI's own switcher is its tab strip instead (`renderer/app/TabStrip.tsx`) — one window, N tabs.
 * - "Open Site…" (File menu) runs the folder picker for a NEW site, independent of whichever sites
 *   are already open. "Open Recent" lists `site-dir-store.ts`'s existing MRU.
 * - `@jini-ai/sidecar/supervisor` serializes opens PER SITE DIR, so a fast double-click on the same recent-
 *   site menu entry cannot double-spawn a `tovu serve` for it (Tovu-Runner's `serializeByProject`
 *   pattern, generalized).
 *
 * **Crash-safety**, now in scope (`site-child-registry.ts`): every open site's `{siteDir, port,
 * workspaceId, pid}` is persisted to a small JSON registry the moment its `tovu serve` reports ready,
 * and removed the moment it is stopped deliberately (a window closed on Windows/Linux, or the app
 * quit cleanly). macOS window close retains the server and registry until an explicit stop/quit. If
 * Electron itself is hard-killed (SIGKILL, a crash, a forced logout) before that removal runs, the
 * NEXT launch's `reconcileOrphans()` finds the stale row, proves the pid is STILL that row's own
 * `tovu serve` (identity-before-kill — see that file's own header), and terminates it before any
 * window opens. This was `main.js`'s own prior comment's deferred item: "that machinery belongs
 * with the fleet supervisor... reported rather than ported." It is now built, sized to what this
 * shell actually needs (not Tovu-Runner's full fleet registry). That reconciliation runs for EVERY
 * boot mode ({@link reconcileOrphansOnBoot}, above the mode split); it lived inside own-server mode
 * alone until 2026-09-06, which left the sites home UI — the default, and the mode that actually produces
 * these rows — leaking a stranded child per open site on every hard kill.
 *
 * **The `dist/` schema-skew fix**: own-server mode now runs the CLI's own TypeScript source under
 * `--import tsx` by default (`TOVU_DESKTOP_CLI_MODE=source`), not the compiled `dist/` this
 * checkout's `bin.tovu` names. `dist/src/cli/main.js` here was last built 2026-08-28 (schema v50);
 * current source is v57 — own-server mode rejected every site created from current source with
 * `SITE_NEWER_THAN_RUNTIME`. Rebuilding `dist/` was not an option (`npm run build` is gated behind
 * `check-no-linked-jini.mjs`, and this checkout deliberately keeps 13 `@jini-ai/*` packages symlinked
 * to a local Jini checkout for active development); running the CLI from source instead — the same
 * way `development/scripts/dev.mjs` already runs `index.ts` under `npx tsx watch` — removes the skew
 * without touching the build or the Jini links. See `tovu-server.ts`'s `buildCliSpawnPlan` for the
 * mode's own default (unchanged, `"compiled"`, so every existing test keeps its exact prior
 * behavior) versus this file's production default (`"source"`, set here via the env var).
 *
 * `TOVU_DESKTOP_SELFTEST=1` makes the shell prove itself and exit instead of staying open: it
 * reports every opened window's URL and title, then quits 0 once all have loaded (1 on any failure).
 *
 * `--remote-debugging-port=<port>` overrides the loopback automation port for this launch.
 * Settings controls the default for the next launch.
 *
 * Environment:
 * - `TOVU_DESKTOP_UI`        — `"runner"` opens the ported sites home renderer explicitly (redundant
 *   with the default now, kept for anyone who has it set); any other non-empty value forces the
 *   pre-flip behavior even with no site-selecting env var set. See `sitesUiRequested`.
 * - `TOVU_DESKTOP_URL`       — attach to this origin instead of spawning any server (single-site);
 *   also bypasses the sites home UI default.
 * - `TOVU_DESKTOP_SITE_DIR`  — force a single site dir for own-server mode, skipping the picker;
 *   also bypasses the sites home UI default.
 * - `TOVU_DESKTOP_SITE_DIRS` — comma-separated site dirs to open at launch, one window each —
 *   bypasses the picker/MRU/dev-fallback precedence entirely, and the sites home UI default. Chiefly
 *   for verification/automation (proving N sites boot concurrently without driving the menu by
 *   hand); a real user reaches the
 *   same result through "Open Site…"/"Open Recent" after the first site opens.
 * - `TOVU_DESKTOP_PORT`      — pin the FIRST own-server site's port; every other open site still
 *   self-allocates (two sites must never collide).
 * - `TOVU_DESKTOP_CLI_MODE`  — `"source"` (default) or `"compiled"`; see the schema-skew note above.
 * - `TOVU_DESKTOP_SELFTEST`  — `1` to verify and exit rather than staying open.
 * - `TOVU_DESKTOP_EMBEDDED_CHAT` — `1` to wire the embedded chat IPC in sites-home mode only.
 * - `TOVU_DESKTOP_USER_DATA_DIR` — E2E-only. Overrides `app.getPath("userData")`. Unset in every
 *   real launch — see the constant's own doc for why this exists instead of scoping `HOME`.
 */
import type { CliMode } from "../tovu-server.ts";
import { migrateNestedSitesHome } from "../nested-sites-migration.ts";
import { createSitesWorkspace, rememberSharedSiteOpen, attachRunningSite } from "../shared-sites.ts";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { bindDesktopRetirement } from "../site-retirement.ts";
import { desktopJsonFile } from "../durable-json-file.ts";
import path from "node:path";
import { app, BrowserWindow, dialog, shell, Menu, ipcMain, net, session, screen, crashReporter, webContents, powerMonitor, type MenuItemConstructorOptions, type WebContents } from "electron";
import { createNativeAgentRuntime } from "@jini-ai/agent-runtime";
import electronUpdater from "electron-updater";
import { createElectronUrlCapturePool } from "@jini-ai/desktop-host/electron";

import { startTovuServer, DEFAULT_STOP_GRACE_MS, buildCliEnv, buildCliSpawnPlan } from "../tovu-server.ts";
import { startDesktopCaptureBridge } from "../desktop-capture.ts";
import { initializeStartupSecrets } from '../../../website/src/platform/secrets/startup-secrets.ts';
// The shared boot env schema: a side-effect-free module (it imports no website server entry).
import { readTovuBootEnv } from "../../../website/src/server/runtime/configuration/env-schema.ts";
import { SitePowerRefusal } from "../desktop-ipc-failure.ts";
import { createDesktopMcpHttpRuntime } from "../desktop-mcp-http.ts";
import { writeNodeToolchain, buildNodeToolchainEnv } from "../node-toolchain-host.ts";
import { resolveAdminDevProxyUrl } from "../admin-dev-proxy.ts";
// Launch-time env decisions (boot mode, CLI mode, pinned site dirs, the rejected-default clause)
// live in `startup-env.ts`, where they are tested; this file passes `process.env` to them.
import { isSupervisedSiteUrl } from "@jini-ai/desktop-host/shell/supervised-site-url";
import { readSiteName as readSiteNameIn } from "../site-name.ts";
import { isUnattendedSiteLaunch as isUnattendedSiteLaunchIn, resolveCliMode as resolveCliModeIn } from "../startup-env.ts";
import { resolveOrInitSiteDir, adoptSiteDir, classifySiteDirSafely, stateFilePath, existingRecentSiteDirs } from "../site-dir-store.ts";
import { registryDirPath, siteChildRegistry, readRegistry, isLiveServeRow, agentServiceRegistryPath } from "../site-child-registry.ts";
import { createExternalSiteStopper } from "../external-site-stop.ts";
import { createKeyedSerializer, createChildEntries, createChildTransitions } from "@jini-ai/sidecar/supervisor";
// Shared shutdown rules and their rationale now live in Jini's desktop-host/shutdown modules.
// Teardown rationale: Jini packages/desktop-host/src/shutdown/shutdown-tracker.ts.
// Signal rationale: Jini packages/desktop-host/src/shutdown/quit-signals.ts.
import { createShutdownTracker, routeQuitSignals, decideBeforeQuit, createLastWindowQuitPrompt, type QuitPhase } from "@jini-ai/desktop-host/shutdown";
// Repeated-quit/drain rationale: Jini/packages/desktop-host/src/shutdown/quit-drain-gate.ts.
import { isShellPageUrl, isSameOrigin } from "@jini-ai/desktop-host/electron/navigation-policy";
import { isHostedSignInLinkPath, isHostedMcpSignInLinkPath } from "@tovu/contracts/hosted-sign-in-links";
import { registerNativeSpeechIpc } from "@jini-ai/voice/desktop";
import { buildDefaultTranscriptionPort } from "@jini-ai/voice/macos";
import { speechHostFor } from "./speech-wiring.ts";
import { registerFindInPageIpc, relayFindResults } from "../find-in-page-ipc.ts";
import { registerHandoffForwarding } from "@jini-ai/desktop-host/electron/handoff";
import { IMPORT_HANDOFF_CHANNELS, IMPORT_HANDOFF_SENDER_REFUSED, importHandoffRequest } from "../contracts/import-handoff.ts";
import { registerRunnerIpcStubs } from "../runner-ipc-stubs.ts";
import { createErrorCatalog } from "@jini-ai/core/errors/catalog";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { createErrorReporter, NOOP_OPERATION_TRACKER } from "@jini-ai/core/errors/reporter";
import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import { createSystemClock } from "@jini-ai/platform/system";
import { createTracker } from "@jini-ai/observability";
import { createTovuErrorReporter } from "../../../website/src/server/runtime/composition/error-reporter.ts";
import { resolveJiniVersion } from "../../../website/src/server/runtime/composition/build-constants.ts";
import type { startDesktopChat } from "../desktop-chat-main.ts";
import { registerAppVersionIpc } from "../app-version-ipc.ts";
import { bindDesktopSiteFetch, declineBackgroundClientCertificate } from "./boot/site-session-fetch.ts";
import { createDesktopResources } from "../desktop-resources.ts";
import type { ProjectIpcDeps } from "../project-ipc.types.ts";
import { bindDesktopSiteExit, createSiteMaintenanceTick } from "../project-ipc.site-lifecycle.ts";
import { registerResourcesIpc } from "../resources-ipc.ts";
import { runOwnerStoreCli } from "../owner-store-cli.ts";
import { createOwnerStoreController, disconnectConfirmation, importConfirmation, registerOwnerStoreIpc, settleLegacyOwnerStore } from "../owner-store-ipc.ts";
import { listProcessUsage } from "@jini-ai/platform/process";
import { totalmem, hostname as osHostname } from "node:os";
import { randomBytes } from "node:crypto";
import { withFileLock } from "@jini-ai/platform/fs";
import { readBootIdentity } from "@jini-ai/platform/fs/file-lock";
import { presenceClaimSource, removeAmbiguousPartition, runPartitionPass, type PartitionMaintenance } from "@jini-ai/desktop-host/electron/partitions";
import { STORAGE_SHEET_ENABLED } from "../contracts/storage-sheet.ts";
import { registerStorageSheetIpc, type StorageSheetRequired, type StorageTarget } from "../storage/storage-sheet-ipc.ts";
import { createStorageItemIds } from "../storage/storage-item-ids.ts";
import { bindStorageSignInRemoval, mountStorageSheet, storageConfirmDialog } from "./boot/storage-sheet-binding.ts";
import { bindStorageSheetSources } from "./boot/storage-sheet-sources.ts";
import { isSitesHomeMainFrame } from "./boot/sites-home-sender.ts";
import { createDesktopSiteUi, retainSiteRestartWindow } from "./desktop-site-ui.ts";
import { nodePartitionPassFs, runDesktopPartitionPass, type DesktopPartitionPassRun } from "./boot/desktop-partition-pass.ts";
import { bindDesktopPartitions, nodePartitionFs } from "../desktop-partition-lock.ts";
import { bindDesktopCachePolicy, bindDesktopCodeCache, desktopCacheMaintenance, desktopMaintenanceMarker, evidenceForElectron, measureTreeBytes, nodeCacheFs, PACKAGED_CACHE_EVIDENCE } from "./boot/desktop-cache-policy.ts";
import { createUpdateCheckNow, type UpdateNotice as DesktopNotice } from "@jini-ai/desktop-host/electron/updates";
import { describeUpdateErrorForLog, registerHostUpdateCheckIpc, updateCheckCopy } from "../update-check-now.ts";
import { createDesktopSiteToolGateway } from "../desktop-site-tool-gateway.ts";
import { armDesktopOwnerSignIn, redeemBootSession, sitePartition, ensureSiteSession, endSiteSession } from "../desktop-auth.ts";
import { sitesFilePath, seedDevFallbackSite, retireDevFallbackSite, migrateLegacyDismissals, readTrackedSites, readProjectsFile } from "../tracked-sites.ts";
import { writeSiteName } from "../site-config.ts";
import { readPreviewVersion, readPreviewDataUrl, writePreview, deletePreview, sweepOrphanedPreviews } from "../site-preview-store.ts";
import { trimRetiredSiteCacheIn } from "../site-cache-trim.ts";
import { createSiteThemePreviewSubscriptions, openSiteThemePreviewStream } from "../site-theme-preview.ts";
import { registerSiteThemePreviewIpc } from "../site-theme-preview-ipc.ts";
import { createPreviewScheduler } from "@jini-ai/desktop-host";
import { registerSiteIpcHandlers } from "../project-ipc.ts";
import { rescanSites } from "../project-ipc.catalog.ts";
import { createSiteFolders } from "../site-folders.ts";
import { discoverDesktopSites, startDesktopSiteDiscovery } from "../site-discovery.ts";
import { addSitePointer } from "../add-site-pointer.ts";
import { importSiteArchive, stopRunningImports, tidyInterruptedImports } from "../site-archive-import.ts";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveDesktopRoots } from "../packaged-paths.ts";
import { readWindowBounds, writeWindowBounds } from "./windows/window-bounds-json-store.ts";
import { registerSpellCheckContextMenu } from "@jini-ai/desktop-host/shell/spellcheck-menu";
import { SPELLCHECK_MENU_LABELS } from "./spellcheck-labels.ts";
import { readAutomaticUpdates, writeAutomaticUpdates } from "../desktop-update-preference.ts";
import { readMaximumLiveSiteViews, writeMaximumLiveSiteViews, refreshMaximumLiveSiteViewsMenu, registerSiteViewPreferenceIpc } from "../site-view-preference.ts";
import { SITE_VIEW_PREFERENCE_CHANNELS } from "../contracts/site-view-preference.ts";
import { createLivePreviewGuests, isLivePreviewGuestAllowed } from "./boot/site-preview-guests.ts";
import { presenceDirPath } from "@jini-ai/desktop-host/shell/instance-presence";
import type { SelftestTracker } from "@jini-ai/desktop-host/electron/selftest";
// The decisions this file wires live beside it in src/main/: windows/ (window and navigation policy), boot/
// (site spawn, previews, boot steps and failures), updates/ (updater, Settings menu, notices, telemetry).
import { promptForSiteDir as promptForSiteFolder } from "./windows/site-folder-prompt.ts";
import { createAppWindow } from "./windows/app-window.ts";
import { handSitePagesToBrowser } from "./windows/admin-link-handoff.ts";
import { desktopCopy } from "../desktop-i18n.ts";
import { registerShellRecoveryIpc } from "../product-telemetry-ipc.ts";
import { openSignInInBrowser } from "./windows/sign-in-browser-handoff.ts";
import { createWindowRecovery } from "./windows/window-recovery.ts";
import { openSitesHomeWindow as openSitesHomeWindowWith } from "./windows/sites-home-window.ts";
import { openSiteWindow as openSiteWindowWith } from "./windows/site-window.ts";
import { installWebviewGuestPolicy } from "@jini-ai/desktop-host/shell/guest-navigation";
import { adoptAndOpenSite as adoptAndOpenSiteWith, promptAndOpenNewSite as promptAndOpenNewSiteWith, type SiteOpenActionPorts } from "./windows/site-open-actions.ts";
import { applyDockIcon as applyDockIconWith } from "./windows/dock-icon.ts";
import { open as openFileHandle } from "node:fs/promises";
import { ROUTINES_RELEASE_ENABLED } from "@tovu/contracts/routines";
import { armDesktopRoutines } from "./boot/routine-desktop.ts";
import { createRoutineBeaconReader, createRoutineWithdrawals } from "./boot/routine-sites.ts";
import { startRoutineSiteInBackground } from "../project-ipc.server.ts";
import { createDesktopUpdater, desktopUpdaterSkipReason } from "./updates/desktop-updater.ts";
import { explainOthersOpen, offerUpdateRetry, promptUpdateReady, showDesktopNotice as showNativeNotice } from "./updates/native-notices.ts";
import { createUpdateHistory, reportUpdateOnWindow, type UpdateRetryOffer } from "./updates/update-history.ts";
import { attachMenuTemplate } from "./windows/page-window-menu.ts";
import { bootInstalledDesktopFailureRecords } from "../desktop-failure-records.ts";
import { configureDesktopAutomation, readLocalPreference, type LocalPreference } from "../desktop-local-preferences.ts";
import { desktopPreferencesPath as preferencesPathIn, desktopSettingsMenu, ownServerMenuTemplate, refreshLocalPreference } from "./updates/settings-menu.ts";
import { armDesktopProcessReporting, armFirstProductConsent, createDesktopProductState, desktopLaunchMode, initializeDesktopProductTelemetry as initializeProductTelemetryIn } from "./updates/product-telemetry-boot.ts";
import { createSiteBackend } from "./boot/site-backend.ts";
import { createDesktopLocalAccess } from "../local-access.ts";
import { DESKTOP_MCP_URL_ENV, DESKTOP_MCP_TOKEN_ENV } from "../sites-mcp-identity.ts";
import { createDesktopAgentService } from "../desktop-agent-service.ts";
import { installDesktopLogFile } from "../desktop-log-file.ts";
import { createSitePreviewCapture, createPreviewTargetResolver, sweepSitePreviewsOnBoot as sweepSitePreviewsOnBootIn, PREVIEW_CAPTURE_DEBOUNCE_MS, type PreviewTarget } from "./boot/site-preview.ts";
import { reportBootFailure as reportBootFailureIn, buildSelftestTracker as buildSelftestTrackerIn } from "./boot/boot-failure.ts";
import { resolveStartupSiteDirs as resolveStartupSiteDirsIn, reconcileOrphansOnBoot as reconcileOrphansOnBootIn, bootOwnServerMode as bootOwnServerModeIn } from "./boot/own-server-boot.ts";
import { applyUserDataDir, chooseBootMode, prepareNodeToolchainEnv, settleDevFallbackRows, settleLegacyOwnerStoreOnStart as settleLegacyOwnerStoreOnStartIn } from "./boot/boot-steps.ts";
import { createSiteDiscoveryLanes } from "@jini-ai/desktop-host/node-toolchain";
import { appWideMenuTemplate, disposeDesktopAgentRuntime, openSingleWindow, runDesktopBoot, runSitesHomeBoot, type SingleWindowPorts } from "./boot/boot-sequence.ts";

/** `apps/desktop` (the `.asar` root when packaged). This file lives two levels below it, in
 *  `src/main/`; every bundled path below — preloads, renderer, icon, MCP bridge — is resolved from here. */
// Consume operator-supplied capabilities before runtime probes, git helpers or site children
// can inherit them. Per-site serve/render capabilities are delivered privately at each launch.
const startupSecrets = initializeStartupSecrets({}, {});
const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");


/** A resolved {@link startTovuServer} handle. `tovu-server.ts` does not export the type. */
type TovuServerHandle = Awaited<ReturnType<typeof startTovuServer>>;


/** One {@link openSites} entry. Only own-server mode's {@link openSiteWindow} sets `window`; a sites-home
 *  tab, opened through {@link openSiteServer}, has none. */
interface OpenSite {
  server: TovuServerHandle;
  window?: BrowserWindow;
  /** Identity for resource rows. Reopen a macOS window without consulting the recent-site list,
   *  which may have been cleared. */
  siteDir: string;
}

/** The per-launch inputs a site open reads: {@link bootOwnServerMode}'s `ctx`, or the sites-home
 *  branch's `sitesCtx`. */
interface SiteOpenCtx {
  cliMode: CliMode;
  statePath: string;
  registryPath: string;
  /** Own-server mode only: the pinned `TOVU_DESKTOP_PORT`, set by {@link resolveStartupSiteDirs}. */
  firstSitePort?: number;
}

/** Options for one site open. */
interface SiteOpenOptions {
  /** Pin this site's port. See {@link startSiteBackend}'s `options.port`. */
  port?: number;
}

/** Preload for every window this shell creates, regardless of boot mode — see `createWindow`. It
 *  exposes `window.tovuVoice` inside Electron, while {@link registerNativeSpeechIpc} handles the
 *  bridge's calls in the main process.
 *
 *  The COMPILED file, not `src/speech/preload-speech.cts` itself: Electron's sandboxed preload loader
 *  runs neither TypeScript nor ESM, so `npm run build:preload` (`tsconfig.preload.json`) emits it
 *  here, the same way {@link SITES_PRELOAD_PATH} is built. `npm run desktop` and `npm run package`
 *  both run that build first. */
const SPEECH_PRELOAD_PATH = path.join(DESKTOP_ROOT, "dist", "speech", "preload-speech.cjs");

/** The built sites home renderer. `npm run build:renderer` produces it; `openSitesHomeWindow` reports its
 *  absence rather than opening a blank window on a source-only checkout. */
const SITES_RENDERER_PATH = path.join(DESKTOP_ROOT, "dist", "renderer", "index.html");

/** Bundled to one CommonJS file because the sites home window is sandboxed. Only that window needs
 *  it; admin windows and guests keep the speech bundle. */
const SITES_PRELOAD_PATH = path.join(DESKTOP_ROOT, "dist", "preload", "preload.cjs");

/** The Tovu mark for the macOS dock tile — see {@link applyDockIcon}. Copied into this directory
 *  from the tovu-theme theme rather than referenced out of `sites/tovu-dev/`, which is a user's live
 *  site folder and not an asset source this app may depend on. */
const APP_ICON_PATH = path.join(DESKTOP_ROOT, "src", "renderer", "public", "brand", "tovu-app-icon.png");

const REPO_ROOT = path.resolve(DESKTOP_ROOT, "..", "..");

/**
 * Every root that differs between a checkout and a packaged `.app`, resolved once. See
 * `packaged-paths.ts` for what each one means and why the delete-guard containment boundary rides
 * along with `payloadRoot`. In dev these are byte-identical to the values this file derived from
 * {@link REPO_ROOT} directly before that module existed.
 *
 * `app.isPackaged` and `process.resourcesPath` are both readable at module load (Electron derives
 * them from the executable path, not from `whenReady`), so this stays a module constant next to the
 * paths it replaces rather than becoming boot-time state threaded through `ctx`.
 */
const DESKTOP_ROOTS = resolveDesktopRoots({
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  repoRoot: REPO_ROOT,
  documentsDir: app.getPath("documents"),
  appDataDir: app.getPath("appData"),
});

// Validate this shell's launch inputs once, before the profile, toolchain, any `tovu serve` child or
// listener: a bad value (e.g. `TOVU_DESKTOP_PORT=70000`) stops boot naming the variable, never its
// value. Listener identity, child inheritance, and allowed origins are independent policies, so the
// desktop reads only its own scope of the shared schema; each site child validates its own.
const DESKTOP_BOOT_ENV = readTovuBootEnv({ env: process.env, scope: "desktop" });

// This launch's `userData`, and the E2E-only `TOVU_DESKTOP_USER_DATA_DIR` override that wins over it.
// Must run before `app.whenReady()`; see `applyUserDataDir`'s doc (src/main/boot/boot-steps.ts) for why.
const userDataProfile = applyUserDataDir({ env: process.env, defaultUserDataDir: DESKTOP_ROOTS.userDataDir, resolvePath: ({ dir }) => path.resolve(dir),
  setUserDataDir: ({ dir }) => app.setPath("userData", dir), getUserDataDir: () => app.getPath("userData") });
const localPreferencesPath = desktopPreferencesPath();
configureDesktopAutomation({ commandLine: app.commandLine,
  enabled: readLocalPreference({ preferencePath: localPreferencesPath, key: "desktopAutomation" }) });
const localFailureRecords = readLocalPreference({ preferencePath: localPreferencesPath, key: "localFailureRecords" });
// Set the debugging switch before yielding to the main process event loop.
await startupSecrets;
// Installed once the profile folder is settled, so every later line has somewhere durable to go.
const desktopLog = installDesktopLogFile({ filePath: path.join(app.getPath("userData"), "logs", "main.log") });
desktopLog.watchWindows({ app });

// The profile partition interlock, bound to the canonical `userData`/`sessionData` just resolved
// above and registered synchronously here, before `ready` and before any window, guest or session
// exists (ALGO §24 ST-2a): an unregistered process never holds a partition, so a sibling's
// next-start pass cannot miss one. Registration failure is logged; every open is then refused.
/** Signal-zero liveness; EPERM means alive under another user, so only ESRCH reads as gone. */
function isPidAlive({ pid }: { pid: number }): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}
// One retirement ledger per profile (ST-2b): the erase arm appends to it and the interlock invalidates
// a pending record when its partition is acquired or tracked again. A second instance over the same
// file could act on a stale in-memory copy, so both sides share this binding.
const desktopRetirement = bindDesktopRetirement({ userDataDir: app.getPath("userData"), sessionDataDir: app.getPath("sessionData"),
  eraseVersion: app.getVersion(), partitionFor: sitePartition, fs, clock: Date, id: randomUUID, durableJsonFor: desktopJsonFile });
/** Ledger records carry the partition folder name, so the `persist:` scheme is dropped here. */
const retiredFolder = (partition: string) => partition.replace(/^persist:/, "");
const desktopPartitions = bindDesktopPartitions<Electron.Session>({
  app: { getPath: (name) => app.getPath(name) }, session,
  fs: nodePartitionFs({ fs }), fileLock: { withFileLock },
  clock: { mono: () => performance.now(), now: () => Date.now() },
  scheduler: { sleep: ({ ms }) => new Promise((resolve) => setTimeout(resolve, ms)), every: ({ ms, run }) => { const timer = setInterval(run, ms); timer.unref(); return { cancel: () => clearInterval(timer) }; } },
  process: { pid: process.pid, bootId: readBootIdentity({})?.id ?? "unknown-boot", hostname: osHostname(),
    isAlive: isPidAlive,
    newToken: () => randomBytes(16).toString("hex") },
  projectsPath: sitesFilePath({ userDataDir: app.getPath("userData") }),
  catalog: { listSiteDirs: () => sharedSites.registry({}).list({}).map((entry) => entry.path) },
  instances: [presenceClaimSource({ directory: presenceDirPath({ userDataDir: app.getPath("userData") }),
    fs: { readdirSync: ({ path: dir }) => fs.readdirSync(dir), readFileSync: ({ path: file, encoding }) => fs.readFileSync(file, encoding) }, liveness: isPidAlive })],
  retirement: {
    invalidate: async ({ partition, reason }) => { desktopRetirement.port.invalidate({ partition: retiredFolder(partition), reason }, {}); },
    invalidateSync: ({ partition, reason }) => { desktopRetirement.port.invalidate({ partition: retiredFolder(partition), reason }, {}); },
  },
  openMaintenance: (input) => desktopCacheHooks.open(input),
  log: ({ event, partition, detail }) => console.warn(`[partitions] ${event}${partition ? ` ${partition}` : ""}${detail ? `: ${detail}` : ""}`),
});
{ const registered = desktopPartitions.registerHolder(); if (registered.state === "failed") console.error(`[partitions] holder registration failed: ${registered.reason}`); }
// Cache-only partition maintenance (ST-1/ST-3), per profile, bound before `ready` so the cache switch
// can apply. Gated on packaged evidence for this exact Electron build; none ships, so it enables nothing.
const cacheEvidence = evidenceForElectron({ records: PACKAGED_CACHE_EVIDENCE, electronVersion: process.versions.electron, platform: process.platform });
const cacheMarker = desktopMaintenanceMarker({ userDataDir: app.getPath("userData"), fs });
const cacheInterlock = { readHoldersStrict: desktopPartitions.readHoldersStrict, newToken: desktopPartitions.newToken, isManaged: desktopPartitions.isManaged,
  clock: { sleep: ({ ms }: { ms: number }) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); }) } };
const cacheMeasure = ({ path: dir }: { path: string }) => measureTreeBytes({ fs, path: dir });
const desktopCacheHooks = desktopCacheMaintenance({
  cache: bindDesktopCachePolicy({ app, evidenceForBundledElectron: () => cacheEvidence, interlock: cacheInterlock, marker: cacheMarker, fs: nodeCacheFs({ fs }), measure: cacheMeasure }),
  codeCache: bindDesktopCodeCache({ appVersion: app.getVersion(), argv: process.argv, launchMode: desktopLaunchMode, evidence: cacheEvidence, interlock: cacheInterlock,
    marker: cacheMarker, fs: nodeCacheFs({ fs }), measure: cacheMeasure, sessionDataDir: app.getPath("sessionData") }),
});

/**
 * The boot partition pass's cache hooks (ST-2c seam): the one-time and update cache clears (ST-1.T then
 * ST-3.T) run per partition inside the pass's writer fence. Packaged evidence gates each one, and with no
 * GO record for the bundled Electron every entry is a no-op, so this list never touches login state.
 */
const bootPartitionMaintenance: readonly PartitionMaintenance[] = [desktopCacheHooks.boot];
/** This profile boot's partition pass, retained so desktop Storage (ST-18a) can read `lastReport()`. */
let desktopPartitionPass: DesktopPartitionPassRun | null = null;
/** The ST-2c next-start pass for this profile — `runDesktopBoot` calls it once. */
async function runPartitionPassOnBoot(): Promise<void> {
  desktopPartitionPass = await runDesktopPartitionPass({
    partitionPass: runPartitionPass, claims: desktopPartitions, ledger: desktopRetirement.ledger,
    fs: nodePartitionPassFs({ fs }), root: { isManaged: desktopPartitions.isManaged }, maintenance: bootPartitionMaintenance,
    log: ({ event, detail }) => console.warn(`[partitions] ${event}${detail ? `: ${detail}` : ""}`),
    mono: () => performance.now(), scheduler: { sleep: ({ ms }) => new Promise((resolve) => setTimeout(resolve, ms)) },
    newToken: () => randomBytes(16).toString("hex"),
  });
}


// The bundled node/npm/npx shims' env, or `undefined` if writing them failed. Written once, after
// `userData` is set and before any site is served; see `prepareNodeToolchainEnv`'s doc.
const NODE_TOOLCHAIN_ENV = prepareNodeToolchainEnv({ userDataDir: app.getPath("userData"), electronPath: process.execPath,
  npmRoot: DESKTOP_ROOTS.npmRoot, writeNodeToolchain, buildNodeToolchainEnv, warn: ({ message }) => console.warn(message) });

/**
 * The runnable Tovu tree: `dist/`'s CLI, `apps/admin/dist`, `apps/site-chat/dist` and the
 * `node_modules` they resolve against. The checkout itself in dev, `Resources/tovu/` when packaged.
 *
 * Replaces {@link REPO_ROOT} at every site that previously passed it downward. Note this is ALSO
 * what `project-delete-guard.ts` receives as its containment root — see `packaged-paths.ts`.
 */
const PAYLOAD_ROOT = DESKTOP_ROOTS.payloadRoot;
const SELFTEST = DESKTOP_BOOT_ENV.TOVU_DESKTOP_SELFTEST === "1";

/**
 * The site a checkout always has and a packaged app never does — `bootOwnServerMode`'s last
 * precedence tier, the sites home UI's first-launch seed, and the one directory
 * `migrateLegacyDismissals` can reason about.
 *
 * A named constant rather than three copies of the same `path.join` because those last two MUST be
 * the same directory to be correct at all: the migration records "the operator removed this" about
 * whatever it is pointed at, and the seed asks about whatever IT is pointed at. Pointed at
 * different folders they would silently stop talking about the same thing, and the symptom — a
 * deleted card coming back on one boot — would surface nowhere near the cause.
 */
const DEV_FALLBACK_SITE_DIR = DESKTOP_ROOTS.devFallbackSiteDir;

/**
 * Where a site created outside this shell is looked for at boot: the flat `sites/` directory a
 * checkout keeps, the same one {@link DEV_FALLBACK_SITE_DIR} sits in.
 *
 * A list because the shell has no single instances root to scan — unlike Tovu-Runner, whose
 * provisioner owns `<userData>/instances` and names every folder in it, this shell's
 * "+ Create website" asks the operator WHERE the site should live, so its projects are scattered
 * wherever they said. The profile's sites-folders settings also retain creation parents and
 * user-added roots; `rescanSites` reads them fresh alongside the recently-opened list.
 */
const SITE_SCAN_ROOTS = DESKTOP_ROOTS.siteScanRoots;
// Resolve from the payload, not the launcher's cwd; only source checkouts scan repo sites by default.
const sourceRoots = app.isPackaged ? [] : [path.join(REPO_ROOT, "sites")];
const sharedSites = createSitesWorkspace({}, { cwd: PAYLOAD_ROOT, sourceRoots, catalogRecovery: true,
  appDataDir: userDataProfile.overridden ? app.getPath("userData") : undefined,
});
/** The sites-home `discoverSites` lanes: picker validation and a rescan never cancel each other. */
const siteDiscovery = createSiteDiscoveryLanes({ discover: ({ scanRoots, signal }) => discoverDesktopSites({ statePath: stateFilePath({ userDataDir: app.getPath("userData") }), scanRoots,
  workspaceOptions: { cwd: PAYLOAD_ROOT, sourceRoots } }, { signal }) });

/** The product telemetry handle (a no-op until boot) and the listeners `before-quit` disposes. */
const productState = createDesktopProductState();
// The packaged shell owns these versions. Resources/website cannot resolve the shell's core package.
const desktopVersions = {
  app: app.getVersion(),
  jini: resolveJiniVersion({ coreEntry: fileURLToPath(import.meta.resolve("@jini-ai/core/errors/reporter")) }, { read: fs.readFileSync }),
};
// Keep one incident owner before readiness and across the switch to consent-aware destinations.
const desktopFailureRecords = app.isPackaged ? await bootInstalledDesktopFailureRecords({
  payloadRoot: PAYLOAD_ROOT, dataDir: app.getPath("userData"), enabled: localFailureRecords,
}) : undefined;
const localFailureTracker = createTracker({ observability: desktopFailureRecords?.port });
const desktopReporter = createTovuErrorReporter({
  logger: createConsoleLogger({ prefix: "" }), clock: createSystemClock(), versions: desktopVersions,
  tracker: { error: (required, optional) => {
    localFailureTracker.error(required, optional);
    productState.product.tracker.error(required, optional);
  } },
}, { createReporter: createErrorReporter, createCatalog: createErrorCatalog });
armDesktopProcessReporting({ state: productState, reporter: desktopReporter });

const desktopOperations: Pick<ObservabilityPort, "trackOperation"> = {
  trackOperation: (input) => productState.product.operations?.trackOperation(input) ?? NOOP_OPERATION_TRACKER,
};

// Only the payload child opens project.db or a legacy owner.db. Electron chooses the profile
// (Roaming on Windows) and the native backup picker; no path comes from the renderer.
const runOwnerStore: Parameters<typeof createOwnerStoreController>[0]["run"] = (input) =>
  runOwnerStoreCli({ ...input, repoRoot: PAYLOAD_ROOT, userDataDir: app.getPath("userData") }, { cliMode: resolveCliMode(), reporter: desktopReporter });
const ownerStore = createOwnerStoreController({
  run: runOwnerStore, reporter: desktopReporter,
  pickBackup: async () => {
    const filters = [{ name: "Tovu shared keys backup", extensions: ["tovu-owner-backup"] }];
    const pick = await dialog.showOpenDialog({ title: "Import shared keys", filters, properties: ["openFile"] });
    return pick.canceled ? null : pick.filePaths[0] ?? null;
  },
  confirmImport: async ({ report }) => {
    const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const options = { type: "question" as const, buttons: ["Import", "Cancel"], defaultId: 0, cancelId: 1, ...importConfirmation({ report }) };
    const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    return response === 0;
  },
  confirmDisconnect: async ({ report }) => {
    const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const options = { type: "warning" as const, buttons: ["Disconnect everywhere", "Cancel"], defaultId: 1, cancelId: 1, ...disconnectConfirmation({ report }) };
    const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    return response === 0;
  },
});

/** Desktop start: an empty legacy owner store (and its key, -wal, -shm) is deleted; one holding
 * keys is kept and the existing native notice says an import is available.
 */
function settleLegacyOwnerStoreOnStart(): void {
  void settleLegacyOwnerStoreOnStartIn({ userDataDir: app.getPath("userData"), settle: (input) => settleLegacyOwnerStore({ ...input, run: runOwnerStore }),
    removeFile: ({ filePath }) => fs.rmSync(filePath, { force: true }), showNotice: showDesktopNotice, warn: ({ message }) => console.warn(message) });
}


let siteLifecycle: ReturnType<typeof registerSiteIpcHandlers> | undefined;
let siteMaintenanceTimer: ReturnType<typeof setInterval> | undefined;
const recoveringSiteWindows = new Map<string, BrowserWindow>();

/**
 * `siteDir -> { server, window }` for every site this process currently has open. Replaces the
 * single-site `tovuServer` variable the shell used before multi-site.
 *
 * A `@jini-ai/sidecar/supervisor` supervisor rather than a bare `Map` since D-06. The `Map` surface is
 * unchanged — every `get`/`set`/`has`/`delete`/`values`/`size` below and in `project-ipc.ts` means
 * exactly what it did — but it now also watches each entry's child and REMOVES an entry whose
 * `tovu serve` has died. Without that this map answered "was started", never "is alive": a crashed
 * site stayed `running` for the rest of the session, `openSiteServer` handed its dead handle back
 * to "Start site", and the 4 s renderer poll re-read an answer that could not change.
 */
const openSites = createChildEntries<OpenSite>({
  onUnexpectedExit: bindDesktopSiteExit<OpenSite>({
    cancelPreview: ({ siteDir }) => sitePreviewScheduler.cancel({ key: siteDir }, {}),
    stopPreview: ({ siteDir }) => siteThemePreviews.stop({ siteDir }, {}),
    removeRegistryRow: ({ siteDir, pid }) => siteChildRegistry.recordClosed({
      registryDir: registryDirPath({ userDataDir: app.getPath("userData") }), key: siteDir,
    }, { pid }),
    isQuitting: () => quitPhase !== "idle",
    onExit: ({ siteDir, exit, entry, errorId }) => {
      if (entry.window) recoveringSiteWindows.set(siteDir, entry.window);
      siteLifecycle?.onServerExit({ siteDir, exit, server: entry.server }, { errorId });
    },
    reporter: desktopReporter,
    warn: ({ errorId }) => console.warn(`Tovu could not keep a site running. Check Projects for its status. Reference ${errorId}.`),
  }),
});

const recoverDesktopWindow = createWindowRecovery<BrowserWindow>({
  reporter: desktopReporter,
  askToRetry: async ({ window, errorId }) => {
    if (SELFTEST || isUnattendedSiteLaunch()) return false;
    const { response } = await dialog.showMessageBox(window, {
      type: "error", message: "Tovu could not load this window.",
      detail: `Reload this window to try again. Reference ${errorId}.`,
      buttons: ["Reload", "Cancel"], defaultId: 0, cancelId: 1,
    });
    return response === 0;
  },
});
app.on("select-client-certificate", (event, contents, _url, _certificates, callback) => {
  declineBackgroundClientCertificate({ event, contents, callback });
});
app.on("browser-window-created", (_event, window) => {
  window.webContents.on("did-finish-load", () => recoverDesktopWindow.reset({ window }));
});
// One cache/sampler serves the chip, Resources panel and product observations in every boot mode.
const desktopResources = createDesktopResources({ desktopPid: process.pid, platform: process.platform,
  listUsage: () => listProcessUsage(), now: Date.now, totalMem: totalmem,
  listElectronMetrics: () => app.getAppMetrics(),
  // External handles belong to another launcher; the monitor covers only this desktop.
  openSites: () => [...openSites.values()].filter(entry => !entry.server.external)
    .map(entry => ({ id: entry.siteDir, pid: entry.server.pid })),
});

/** Bind the approved product ports before a window or child can send a signal. */
async function initializeDesktopProductTelemetry(): Promise<void> {
  const preferencePath = desktopPreferencesPath();
  await initializeProductTelemetryIn({ app, processInfo: process, crashReporter, ipcMain, webContents, windows: BrowserWindow,
    preferencePath, isShellPage: ({ url }) => isShellPage({ raw: url }), monitor: desktopResources, state: productState,
    reporter: desktopReporter,
    recoverRenderer: ({ contents, failure, attributes }) => {
      const window = BrowserWindow.getAllWindows().find(candidate => candidate.webContents === contents);
      if (!window || window.isDestroyed()) return false;
      recoverDesktopWindow({ ...failure, window, retry: () => window.reload() }, { attributes });
      return true;
    },
    armConsent: () => armFirstProductConsent<BrowserWindow>({ app, dialog, menu: Menu, preferencePath, state: productState }) });
}

const fetchThemePreview = bindDesktopSiteFetch({
  session: ({ partition }) => desktopPartitions.siteSession({ partition }),
  operation: "desktop.site-preview.fetch", operations: desktopOperations,
});
const fetchSiteTools = bindDesktopSiteFetch({
  session: ({ partition }) => desktopPartitions.siteSession({ partition }),
  operation: "desktop.site-tools.fetch", operations: desktopOperations,
});

/** Main owns the authenticated transport; tabs hold disposable claims, never credentials. */
const siteThemePreviews = createSiteThemePreviewSubscriptions({ reporter: desktopReporter, ports: {
  current: ({ siteDir }) => {
    const entry = openSites.get(siteDir);
    return entry ? { port: entry.server.port, workspaceId: entry.server.workspaceId,
      partition: sitePartition({ siteDir }), lifecycle: entry.server } : undefined;
  },
  open: ({ target, getRevision, onFrame }) => openSiteThemePreviewStream({
    target, getRevision, onFrame, reporter: desktopReporter,
    fetch: (url, init) => fetchThemePreview({ partition: target.partition, url: String(url), init: { ...init, credentials: "include" } }),
  }),
} });

/** Serializes site opens PER SITE DIR — see this file's own header on why. */
const serializer = createKeyedSerializer({});
/** The selected server lease is the generation identity, even when its port is reused. */
const desktopSiteTools = createDesktopSiteToolGateway({
  resolveSite: ({ siteDir }) => {
    const entry = openSites.get(siteDir);
    return entry ? { origin: new URL(entry.server.adminUrl).origin,
      workspaceId: entry.server.workspaceId, generation: entry.server } : undefined;
  },
  request: ({ target, path: route, init }) => {
    const entry = [...openSites.values()].find(row => row.server === target.generation);
    if (!entry) throw new Error("Site stopped or restarted");
    return fetchSiteTools({ partition: sitePartition({ siteDir: entry.siteDir }), url: new URL(route, target.origin).href, init });
  },
});

/** Sites the owner stopped this session: routine background starts skip them (P3-T1b.T); explicit starts do not. */
const routineWithdrawals = createRoutineWithdrawals();
/** Set once routines arm on desktop ready; `before-quit` removes the resume listener and its debounce. */
let disposeDesktopRoutines: () => void = () => {};

/** Which sites are mid-start or mid-stop right now — the fact {@link openSites} cannot express,
 *  since its answer is two-valued and both transitions take seconds of wall clock. Read by
 *  `project-ipc.ts`'s `buildSiteRecord`, written by its `handleStart`/`handleStop`; see
 *  `@jini-ai/sidecar/supervisor` for why it is not folded into the supervisor. */
const siteTransitions = createChildTransitions({});

/** Teardowns a window's `closed` handler or a card Stop has STARTED but not finished, so `before-quit` below can
 *  wait for them — see `shutdown-tracker.ts`'s own header for the leak this closes (D-09). */
// D-09: closed removes openSites before loopback logout/server.stop settles. The last window
// can therefore leave an empty map with a detached tovu serve still holding content.db open;
// if its crash-safety row was already removed, the next launch cannot discover that orphan.
const pendingTeardowns = createShutdownTracker({});

/** One app-owned Jini runtime, shared with desktop chat when its opt-in is enabled. */
const desktopAgentRuntime = createNativeAgentRuntime({ env: process.env });
let desktopChatHost: ReturnType<typeof startDesktopChat> | undefined;
// Electron partitions live for the process; every site's bridge must share their FIFO leases.
const capturePool = createElectronUrlCapturePool({});

/** Where `before-quit`'s graceful multi-site shutdown is: `"idle"`, `"draining"` (stopping every open
 *  site and waiting on in-flight teardowns), or `"drained"` (finished, its own `app.quit()` going
 *  through). `decideBeforeQuit` reads it — see `quit-drain-gate.ts` for why an attempt mid-drain is
 *  held rather than let through. */
let quitPhase: QuitPhase = "idle";

/** The local record of each update attempt (`src/main/updates/update-history.ts`). */
const updateHistory = createUpdateHistory({ filePath: () => path.join(app.getPath("userData"), "update-history.json"),
  currentVersion: () => app.getVersion() });

/** The auto-updater's lifecycle (`src/main/updates/desktop-updater.ts`). `before-quit` asks it whether
 *  the final quit installs an update. */
const desktopUpdater = createDesktopUpdater({ ports: {
  automaticUpdates: () => readAutomaticUpdates({ preferencePath: desktopPreferencesPath() }),
  saveAutomaticUpdates: ({ enabled }) => writeAutomaticUpdates({ preferencePath: desktopPreferencesPath(), enabled }),
  skipReason: currentUpdaterSkipReason,
  // A declared dependency, imported statically at the top; the port stays async so the updater's skip gate
  // (dev launches, updates off) decides whether anything reads the autoUpdater at all.
  loadNativeUpdater: async () => electronUpdater.autoUpdater,
  quitIdle: () => quitPhase === "idle",
  controllerDeps: () => ({ platform: process.platform, pid: process.pid, presenceDir: presenceDirPath({ userDataDir: app.getPath("userData") }),
    now: Date.now, explainOthersOpen: ({ count }: { count: number }) => explainOthersOpen({ dialog, count }), quit: () => app.quit(),
    log: ({ message }: { message: string }) => console.log(`[tovu-desktop] ${message}`) }),
  promptUpdateReady: ({ version }) => promptUpdateReady({ dialog, windows: BrowserWindow,
    automaticUpdates: () => readAutomaticUpdates({ preferencePath: desktopPreferencesPath() }), version }),
  log: ({ message }) => console.log(`[tovu-desktop] ${message}`),
  logError: ({ message }) => console.error(`[tovu-desktop] ${message}`),
  history: updateHistory,
} });

/**
 * How long a graceful quit gets before `app.exit(1)`. The first termination signal arms it
 * (`quit-signals.ts`), and so does `before-quit` when its drain starts. The drain stops every open
 * site in parallel, and each `server.stop()` escalates to SIGKILL after one `DEFAULT_STOP_GRACE_MS`,
 * then allows one more grace for the exit event, regardless of how many sites are open. It waits on
 * `pendingTeardowns`, whose loopback logout has no timeout of its own, and only this deadline bounds that.
 */
const QUIT_DEADLINE_MS = DEFAULT_STOP_GRACE_MS * 3;


/** Ask the user which folder holds their site; cancelling returns `null`. See `site-folder-prompt.ts`. */
function promptForSiteDir(_required: Record<string, never>, _optional = {}): Promise<string | null> {
  return promptForSiteFolder({ dialog: { showOpenDialog: (options) => dialog.showOpenDialog(options) }, selftest: SELFTEST });
}


// Wiring edge for the launch-time decisions in `startup-env.ts` / `site-name.ts`: each binds this
// process's own `process.env`, packaged CLI default or filesystem, keeping the call sites and the
// source-shape wiring tests focused on this composition edge.
function resolveCliMode(): CliMode { return resolveCliModeIn({ env: process.env, defaultCliMode: DESKTOP_ROOTS.defaultCliMode }); }
function isUnattendedSiteLaunch(): boolean { return isUnattendedSiteLaunchIn({ env: process.env }); }
function readSiteName({ siteDir }: { siteDir: string }, _optional = {}): string { return readSiteNameIn({ siteDir }); }

/** The ask before the last app window closes with sites running — see Jini desktop-host/shutdown. */
const lastWindowQuit = createLastWindowQuitPrompt<BrowserWindow>({ ports: {
  openChildren: () => [...openSites.values()].map((entry) => entry.server),
  platform: process.platform,
  dialogCopy: () => ({ title: "Tovu", labels: desktopCopy({ locale: app.getLocale() }).lastWindowQuit }),
  showMessageBox: ({ window, options }) => dialog.showMessageBox(window, options),
  quit: () => app.quit(),
  keepChildrenRunning: () => siteLifecycle?.keepAwake(),
  reportError: ({ error }) => console.error(`[tovu-desktop] could not ask before quitting: ${(error as Error).message}`),
} });

/** Every app window, as it is created. Capture windows do not come through here. */
function trackAppWindow({ window }: { window: BrowserWindow }, _optional = {}): void {
  selftestTracker?.add(window);
  if (!SELFTEST) lastWindowQuit.watch({ window });
  if (!SELFTEST) reportUpdateOnWindow({ window, history: updateHistory, offerRetry: offerFailedUpdateAgain });
}

/** "Try again" runs the same check as Settings › Check for updates…. */
function offerFailedUpdateAgain(offer: UpdateRetryOffer): void {
  offerUpdateRetry({ dialog, windows: BrowserWindow, ...offer })
    .then(async (retry) => { if (retry) await updateCheck.checkNow(); })
    .catch((error: unknown) => console.error(`[tovu-desktop] could not retry the update: ${errorMessageOf({ error })}`));
}

/** App windows for the Dock-click check. `getAllWindows()` also lists hidden capture windows, which would stop a click reopening the app. The self-test does not watch windows, so it keeps the plain count. */
function appWindowCount(): number { return SELFTEST ? BrowserWindow.getAllWindows().length : lastWindowQuit.openCount(); }

/** One sandboxed admin window (own-server site or attach mode) — see `app-window.ts`. */
function createWindow({ url }: { url: string }, { title, partition }: { title?: string; partition?: string } = {}): BrowserWindow {
  return createAppWindow(
    { url, createBrowserWindow: (options) => new BrowserWindow(options), preloadPath: SPEECH_PRELOAD_PATH, openExternal: ({ url: target }) => void shell.openExternal(target),
      openExternalSignIn: ({ url: target, contents }) => void openSignInInBrowser({ url: target,
        fetch: (input, init) => contents.session.fetch(input, init), openExternal: ({ url: handoff }) => shell.openExternal(handoff),
        reporter: desktopReporter, offerRecovery: async ({ errorId }) => {
          if (SELFTEST || contents.isDestroyed()) return;
          const parent = BrowserWindow.fromWebContents(contents);
          if (!parent || parent.isDestroyed()) return;
          await dialog.showMessageBox(parent, {
            type: "error", message: "Could not open the sign-in page in your browser.",
            detail: `Open the sign-in link again from the site. Reference ${errorId}.`, buttons: ["Back to site"],
          });
        } }),
      assertPartitionHeld: ({ partition: held }) => desktopPartitions.assertPartitionHeld({ partition: held }) },
    { title, partition, selftest: SELFTEST, trackWindow: (window) => trackAppWindow({ window }) },
  );
}

/** Open the sites home UI (boot mode 0); `null` when the renderer is not built. See `sites-home-window.ts`. */
function openSitesHomeWindow(): BrowserWindow | null {
  return openSitesHomeWindowWith<BrowserWindow>({ ports: {
    recoverLoadFailure: recoverDesktopWindow,
    rendererPath: SITES_RENDERER_PATH, sitesPreloadPath: SITES_PRELOAD_PATH, guestPreloadPath: SPEECH_PRELOAD_PATH,
    userDataDir: app.getPath("userData"), fileExists: ({ filePath }) => fs.existsSync(filePath),
    createBrowserWindow: (options) => new BrowserWindow(options), getAllDisplays: () => screen.getAllDisplays(),
    admitGuestPartition: ({ partition }) => desktopPartitions.admitGuestPartition({ partition }),
    readWindowBounds, writeWindowBounds, isSupervisedGuestUrl: ({ url }) => isSupervisedGuestUrl({ raw: url }),
    registerPreviewGuest: ({ window, webContents: contents }) => livePreviewGuests.register({ owner: window, guest: contents as WebContents }),
    openExternal: ({ url }) => void shell.openExternal(url),
    relayFindResults, registerSpellCheck: ({ webContents }) => registerSpellCheckContextMenu({ labels: SPELLCHECK_MENU_LABELS, webContents, menuBuilder: Menu }),
    showErrorBox: ({ title, message }) => dialog.showErrorBox(title, message), logError: ({ message }) => console.error(message),
    setExitCode: ({ code }) => { process.exitCode = code; }, quit: () => app.quit(),
  } }, { selftest: SELFTEST, trackWindow: (window) => trackAppWindow({ window }) });
}

const desktopProjectsPath = () => sitesFilePath({ userDataDir: app.getPath("userData") });
const desktopSiteUi = createDesktopSiteUi({
  shellUrl: pathToFileURL(SITES_RENDERER_PATH).href,
  siteRefKey: randomBytes(32),
  getFocusedWindow: () => BrowserWindow.getFocusedWindow(),
  getFocusedContents: () => webContents.getFocusedWebContents(),
  listShellWindows: openSitesHomeWindows,
  readTrackedSites: () => readTrackedSites({ projectsPath: desktopProjectsPath() }),
  readOpenSite: ({ siteDir }) => openSites.get(siteDir),
  readPartitionSession: ({ siteDir }) => desktopPartitions.heldSiteSession({ partition: sitePartition({ siteDir }) }),
  readSiteState: ({ row }) => siteLifecycle?.readSite({ id: row.siteDir }, { row }).status,
});

/** One main owns the desktop capability, regardless of its window/site count. It is never
 * republished when this instance attaches to another main's server. */
const localAccess = createDesktopLocalAccess({ preferencePath: desktopPreferencesPath() }, { reporter: desktopReporter });
const desktopMcpHttp = createDesktopMcpHttpRuntime({ context: {
  reporter: desktopReporter, identityOperations: desktopOperations,
  projectsPath: desktopProjectsPath(),
  preferencePath: localPreferencesPath,
  preferenceChanged: refreshLocalPreferenceMenu,
  siteRef: desktopSiteUi.siteRef,
  readSiteState: ({ row }) => siteLifecycle?.readSite({ id: row.siteDir }, { row }).status ?? "stopped",
  readScreen: desktopSiteUi.readScreen,
  openSiteTab: desktopSiteUi.openSiteTab,
  powerSite: async (input, options = {}) => {
    if (!siteLifecycle) throw new SitePowerRefusal({ guidance: "Open Projects before managing the site's power." });
    return siteLifecycle.power.act(input, options);
  },
  powerReceipt: input => siteLifecycle?.power.receipt(input),
  beforeAddedRows: desktopPartitions.beforeAddedRows,
  revealPath: async ({ target }) => { shell.showItemInFolder(target); },
}, warn: ({ message }) => console.warn(message) }, { readLocalAccess: localAccess.read });

/** Spawn-or-attach one site's `tovu serve`, seed its admin session, bind the desktop capability —
 *  see `site-backend.ts`. Shared by own-server windows and sites-home tabs. */
const desktopAgentService = createDesktopAgentService({
  repoRoot: PAYLOAD_ROOT, cliMode: resolveCliMode(),
  registryPath: agentServiceRegistryPath({ registryDir: registryDirPath({ userDataDir: app.getPath("userData") }) }, {}),
}, { reporter: desktopReporter, localAccess, ...desktopLog.mirror({ source: "daemon" }), getMcpConnection: async () => {
  const env = await desktopMcpHttp.environment({});
  const url = env[DESKTOP_MCP_URL_ENV];
  const token = env[DESKTOP_MCP_TOKEN_ENV];
  if (!url || !token) throw new Error("Desktop MCP is unavailable.");
  return { url, token };
} });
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
    isPackaged: app.isPackaged, localFailureRecords, productTelemetry: productState.product.launch, repoRoot: PAYLOAD_ROOT }),
  baseToolchainEnv: NODE_TOOLCHAIN_ENV,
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

/** Resolve through the existing canonical site/server owner, never through a renderer claim. */
const currentPreviewTarget = createPreviewTargetResolver({ ports: { openSite: ({ siteDir }) => openSites.get(siteDir),
  partitionFor: ({ siteDir }) => sitePartition({ siteDir }) } });
const livePreviewGuests = createLivePreviewGuests<BrowserWindow, WebContents>({
  resolve: ({ url }) => {
    let origin: string;
    try { origin = new URL(url).origin; } catch { return undefined; }
    for (const entry of openSites.values()) {
      const { siteDir } = entry;
      if (new URL(entry.server.origin).origin !== origin) continue;
      const target = currentPreviewTarget({ siteDir });
      if (target) return { siteDir, ...target };
    }
    return undefined;
  },
  allowed: ({ owner, guest, target }) => isLivePreviewGuestAllowed({ owner, guest,
    shellUrl: pathToFileURL(SITES_RENDERER_PATH).href, partitionSession: desktopPartitions.siteSession({ partition: target.partition }) }),
  schedule: ({ siteDir }) => sitePreviewScheduler.schedule({ key: siteDir }, {}),
  cancel: ({ siteDir }) => sitePreviewScheduler.cancel({ key: siteDir }, {}),
});
const captureSitePreview = createSitePreviewCapture({ ports: {
  liveGuest: input => livePreviewGuests.liveGuest(input),
  writePreview: ({ siteDir, png }) => writePreview({ userDataDir: app.getPath("userData"), siteDir, bytes: png }, { reporter: desktopReporter }),
  warn: ({ message }) => console.warn(message),
} });
const sitePreviewScheduler = createPreviewScheduler<ReturnType<typeof setTimeout>, PreviewTarget & { siteDir: string }>({ ports: {
  current: ({ key }) => { const target = currentPreviewTarget({ siteDir: key }); return target ? { siteDir: key, ...target } : undefined; }, capture: captureSitePreview,
  schedule: ({ work, delayMs }) => setTimeout(work, delayMs), cancel: ({ timer }) => clearTimeout(timer),
} }, { debounceMs: PREVIEW_CAPTURE_DEBOUNCE_MS });


/** Open (or focus) one own-server site's window — see `site-window.ts`. Run through `serializer.run({ key: siteDir, fn: ... })`. */
async function openSiteWindow({ siteDir, ctx }: { siteDir: string; ctx: SiteOpenCtx }, options: SiteOpenOptions = {}): Promise<BrowserWindow> {
  siteLifecycle?.manualStart({ siteDir }, {});
  return openSiteWindowWith({ siteDir, ctx, ports: {
    openSites,
    startSiteBackend: siteBackend.startSiteBackend,
    sitePartition, readSiteName, acquirePartition: ({ siteDir: dir }) => desktopPartitions.acquireSiteWindow({ siteDir: dir }),
    createWindow: ({ url, title, partition }) => createWindow({ url }, { title, partition }),
    recordSiteClosed: ({ registryPath, siteDir: dir, pid }) => siteChildRegistry.recordClosed({ registryDir: registryPath, key: dir }, { pid }),
    siteThemePreviews, sitePreviewScheduler: { cancel: ({ siteDir }) => sitePreviewScheduler.cancel({ key: siteDir }, {}) },
    endSiteSession: ({ partition, adminUrl }) => endSiteSession({ net, session: desktopPartitions.siteSession({ partition }), adminUrl }),
    trackTeardown: ({ promise }) => pendingTeardowns.track({ promise }),
    cancelRestart: ({ siteDir: dir }) => { siteLifecycle?.cancel({ siteDir: dir }); recoveringSiteWindows.delete(dir); },
    platform: process.platform, quitPhase: () => quitPhase, logError: ({ message }) => console.error(message),
  } }, options).catch(error => {
    // A failed first window boot has no window to repoint. Keep it stopped for an explicit retry;
    // background retries are safe only when an existing window can adopt their replacement.
    if (recoveringSiteWindows.has(siteDir)) siteLifecycle?.onBootFailure({ siteDir, error });
    throw error;
  });
}

/**
 * Whether `raw` points at a site this launch is currently supervising through the sites home UI's
 * embedded tabs — the boundary {@link registerGuestNavigationPolicy} enforces before ever handing a
 * guest-requested url to the operator's own browser, and the allowlist for where a guest may start
 * (`will-attach-webview`) or be redirected (`will-redirect`). Scoped to `openSites`' own live ports rather
 * than a separate registry, since `openSites` already IS this shell's registry of what is running.
 *
 * @complexity O(n) in currently open sites.
 */
function isSupervisedGuestUrl({ raw }: { raw: string }, _optional = {}): boolean {
  return isSupervisedSiteUrl({ raw, sites: openSites.values() });
}

/**
 * Whether `raw` is a page this shell serves — the speech channels' sender check. A supervised site
 * (own-server windows and sites-home tabs are both `http://127.0.0.1:<port>`), attach mode's one
 * origin, or the sites home renderer, whose own preload exposes `tovuVoice` too (`preload.mts`).
 * Read at call time, so a site opened after boot is admitted from its first call.
 *
 * @complexity O(n) in currently open sites.
 */
function isShellPage({ raw }: { raw: string }, _optional = {}): boolean {
  return isShellPageUrl({ raw, pages: {
    isSupervisedSite: ({ url }) => isSupervisedGuestUrl({ raw: url }),
    rendererFileUrl: pathToFileURL(SITES_RENDERER_PATH).href,
  } }, { attachUrl: process.env.TOVU_DESKTOP_URL?.trim() });
}

/** Every project tab's `<webview>` guest: same-origin navigation stays, the rest is denied or handed to
 *  the OS browser — see `guest-navigation.ts`. A same-site sign-in link goes to the default browser
 *  too, through a one-use handoff (`sign-in-browser-handoff.ts`): never an app window on the site's
 *  session (owner rule 2026-12-07). A link from the admin to one of the site's own pages goes to the
 *  default browser as well (`admin-link-handoff.ts`). Registered once, globally, from the sites-home branch. */
function registerGuestNavigationPolicy(): void {
  app.on("web-contents-created", (_event, contents) => {
    if (contents.getType() === "webview") handSitePagesToBrowser({ contents, openExternal: ({ url }) => void shell.openExternal(url) });
    installWebviewGuestPolicy({ contents, isSupervisedGuestUrl: ({ url }) => isSupervisedGuestUrl({ raw: url }), openExternal: ({ url }) => {
      const target = new URL(url);
      if (!isSupervisedGuestUrl({ raw: url }) || !isSameOrigin({ candidate: url, reference: contents.getURL() }) ||
          !(isHostedMcpSignInLinkPath({ pathname: target.pathname }) || isHostedSignInLinkPath({ pathname: target.pathname }))) return void shell.openExternal(url);
      void openSignInInBrowser({ url, fetch: (input, init) => contents.session.fetch(input, init), openExternal: ({ url: handoff }) => shell.openExternal(handoff),
        reporter: desktopReporter, offerRecovery: async ({ errorId }) => {
          if (SELFTEST || contents.isDestroyed()) return;
          const parent = BrowserWindow.fromWebContents(contents.hostWebContents ?? contents);
          if (!parent || parent.isDestroyed()) return;
          await dialog.showMessageBox(parent, {
            type: "error", message: "Could not open the sign-in page in your browser.",
            detail: `Open the sign-in link again from the site. Reference ${errorId}.`, buttons: ["Back to site"],
          });
        } });
    } });
  });
}

/** "Open Site…" / "Open Recent" effects, bound to one launch's `ctx` — see `site-open-actions.ts`. */
function siteOpenPorts(ctx: SiteOpenCtx): SiteOpenActionPorts {
  return {
    adoptSiteDir: ({ dir }) => adoptSiteDir({ dir, sharedSites, repoRoot: PAYLOAD_ROOT, statePath: ctx.statePath, cliMode: ctx.cliMode }),
    openSiteWindow: ({ siteDir }) => openSiteWindow({ siteDir, ctx }),
    refreshAppMenu: () => refreshAppMenu(ctx),
    promptForSiteDir: () => promptForSiteDir({}),
    showErrorBox: ({ title, message }) => dialog.showErrorBox(title, message),
  };
}
async function adoptAndOpenSite({ dir, ctx }: { dir: string; ctx: SiteOpenCtx }, _optional = {}): Promise<void> { await adoptAndOpenSiteWith({ dir, ports: siteOpenPorts(ctx) }); }
async function promptAndOpenNewSite(ctx: SiteOpenCtx): Promise<void> { await promptAndOpenNewSiteWith({ ports: siteOpenPorts(ctx) }); }

/**
 * The app's menu. The "Window" menu's native `role: "windowMenu"` (macOS) is the site switcher
 * itself — every open site is a distinctly-titled window, and macOS lists and switches between them
 * for free; nothing custom was built for this. "Open Recent" is rebuilt on every call (see
 * `refreshAppMenu`) so a just-opened site appears there next time.
 * @complexity O(n) in the MRU length (bounded, see `site-dir-store.ts`'s `MAX_RECENT_SITE_DIRS`).
 */
function buildAppMenu(ctx: SiteOpenCtx): Menu {
  return Menu.buildFromTemplate(ownServerMenuTemplate({ platform: process.platform,
    recents: existingRecentSiteDirs({ statePath: ctx.statePath }, { workspace: sharedSites }), settings: desktopUpdateSettingsMenu(),
    openNewSite: () => void serializer.run({ key: "__open_new__", fn: () => promptAndOpenNewSite(ctx) }),
    openRecent: ({ dir }) => void serializer.run({ key: dir, fn: () => adoptAndOpenSite({ dir, ctx }) }) }));
}

function refreshAppMenu(ctx: SiteOpenCtx): void {
  Menu.setApplicationMenu(buildAppMenu(ctx));
}

/** Report a boot failure where the user can actually see it — see `boot-failure.ts`. */
function reportBootFailure({ error }: { error: unknown }, _optional = {}): Promise<void> {
  return reportBootFailureIn({ error, ports: { selftest: SELFTEST,
    isUnattended: isUnattendedSiteLaunch,
    showError: ({ title, content }) => dialog.showErrorBox(title, content), reporter: desktopReporter,
    setExitCode: ({ code }) => { process.exitCode = code; }, openSiteCount: () => openSites.size, quit: () => app.quit(), exit: ({ code }) => app.exit(code) } });
}

/** `selftest-tracker.ts`'s completion tracking, bound to this process's logging and exit. */
function buildSelftestTracker({ expectedCount }: { expectedCount: number }, _optional = {}): SelftestTracker {
  return buildSelftestTrackerIn({ expectedCount, log: ({ message }) => console.log(message), logError: ({ message }) => console.error(message),
    setExitCode: ({ code }) => { process.exitCode = code; }, quit: () => app.quit() });
}

/** `null` outside SELFTEST mode; otherwise created once, before any window opens, and consulted by
 *  `createWindow` for every window this launch creates — see `selftest-tracker.ts`'s `createSelftestTracker`'s own
 *  doc for why registration must happen per-window, at creation time. */
let selftestTracker: SelftestTracker | null = null;

/** The site dir(s) own-server mode opens at launch — see `own-server-boot.ts`'s `resolveStartupSiteDirs`. */
function resolveStartupSiteDirs(ctx: SiteOpenCtx): Promise<string[]> {
  return resolveStartupSiteDirsIn({ ctx, ports: { env: process.env, repoRoot: PAYLOAD_ROOT,
    resolveOrInitSiteDir } });
}

/** The Tovu mark on the macOS dock tile — see `dock-icon.ts`. */
function applyDockIcon(): void { applyDockIconWith({ dock: app.dock, iconPath: APP_ICON_PATH, log: ({ message }) => console.log(message) }); }

/** Reap every `tovu serve` a PREVIOUS launch left running, above the boot-mode split — see
 *  `own-server-boot.ts`'s `reconcileOrphansOnBoot` for why every mode runs it. */
function reconcileOrphansOnBoot(): Promise<void> {
  // Not awaited: a killed import's leftovers are no reason to hold up the launch.
  void Promise.resolve().then(() => tidyInterruptedImports({ appData: sharedSites.config({}).appData, repoRoot: PAYLOAD_ROOT, cliMode: resolveCliMode() }))
    .catch((error: unknown) => console.warn("tovu desktop: could not check for interrupted imports:", error));
  return reconcileOrphansOnBootIn({ registryPath: registryDirPath({ userDataDir: app.getPath("userData") }), reconcileOrphans: ({ registryPath }) => siteChildRegistry.reconcileOrphans({ registryDir: registryPath }), log: ({ message }) => console.log(message) });
}

/** Boot mode 2 — own server — see `own-server-boot.ts`. */
async function bootOwnServerMode(): Promise<void> {
  registerProjectLifecycle(buildProjectDeps(sitesHomeCtx()));
  const { cliMode, statePath, registryPath } = sitesHomeCtx();
  const ctx: SiteOpenCtx = { cliMode, statePath, registryPath };
  await bootOwnServerModeIn({ ctx, ports: { sitesConfigWarning: () => sharedSites.config({}).warning, warn: ({ message }) => console.warn(message),
    refreshAppMenu, resolveStartupSiteDirs, selftest: SELFTEST,
    installSelftestTracker: ({ expectedCount }) => { selftestTracker = buildSelftestTracker({ expectedCount }); },
    runSerialized: ({ siteDir, work }) => serializer.run({ key: siteDir, fn: work }),
    openSiteWindow: ({ siteDir, ctx: openCtx }, options = {}) => openSiteWindow({ siteDir, ctx: openCtx }, options),
    onActivate: ({ listener }) => { app.on("activate", listener); },
    windowCount: appWindowCount, quitPhase: () => quitPhase,
    openSiteDirs: () => [...openSites.values()].map((entry) => entry.siteDir), promptAndOpenNewSite,
    reportOpenFailure: ({ error }) => dialog.showErrorBox("Tovu could not open that site", error.message) } });
}

function currentUpdaterSkipReason(): string | null {
  return desktopUpdaterSkipReason({ isPackaged: app.isPackaged, windowsStore: process.windowsStore, platform: process.platform, env: process.env, selftest: SELFTEST });
}

/**
 * Settings › Check for updates…, from any open copy: the check runs in this process, through the
 * native updater the controller listens to — Jini's `createUpdateCheckNow`, with copy from `update-check-now.ts`.
 */
const updateCheck = createUpdateCheckNow({
  isPackaged: app.isPackaged,
  currentVersion: () => app.getVersion(),
  skipReason: currentUpdaterSkipReason,
  automaticUpdates: () => readAutomaticUpdates({ preferencePath: desktopPreferencesPath() }),
  readyVersion: desktopUpdater.readyVersion,
  loadUpdater: desktopUpdater.loadUpdaterForCheck,
  showReadyPrompt: desktopUpdater.showReadyPrompt,
  notify: showDesktopNotice,
  log: ({ message }) => console.log(`[tovu-desktop] ${message}`),
  copy: updateCheckCopy, describeErrorForLog: describeUpdateErrorForLog, describeErrorMessage: errorMessageOf,
});

/** One native message box: the update check's notices and the legacy shared-key import notice. */
function showDesktopNotice(notice: DesktopNotice): void { showNativeNotice({ dialog, windows: BrowserWindow, notice }); }

function desktopPreferencesPath(): string {
  return preferencesPathIn({ userData: app.getPath("userData") });
}

/** Loaded sites, from the native menu or the shell's stepper: persist (clamped 1–5), push the saved
 *  value to every shell, and check the matching native radio. Answers with the saved value. */
function saveMaximumLiveSiteViews({ maximumLiveSiteViews }: { maximumLiveSiteViews: number }): number {
  const saved = writeMaximumLiveSiteViews({ preferencePath: desktopPreferencesPath(), maximumLiveSiteViews });
  for (const window of openSitesHomeWindows()) {
    window.webContents.send(SITE_VIEW_PREFERENCE_CHANNELS.changed, saved);
  }
  refreshMaximumLiveSiteViewsMenu({ menu: Menu, maximumLiveSiteViews: saved });
  return saved;
}

function refreshLocalPreferenceMenu({ key, enabled }: { key: LocalPreference; enabled: boolean }): void {
  refreshLocalPreference({ menu: Menu, locale: app.getLocale(), key, enabled });
}

/** Settings: Automatic updates, plus the sharing checkboxes once product telemetry booted. */
function desktopUpdateSettingsMenu(): MenuItemConstructorOptions {
  return desktopSettingsMenu({ locale: app.getLocale(), preferencePath: desktopPreferencesPath(), product: productState.product,
    setAutomaticUpdates: desktopUpdater.setAutomaticUpdates,
    setMaximumLiveSiteViews: saveMaximumLiveSiteViews,
    showErrorBox: ({ title, content }) => dialog.showErrorBox(title, content) });
}

/**
 * Route termination signals into `app.quit()`'s graceful drain — see `boot-sequence.ts`'s
 * `runDesktopBoot` for why this runs first and not at module load.
 * The Electron 43/macOS probe reproduced duplicate SIGTERM delivery from npm/electron launchers.
 * SIG_DFL on the second copy killed the drain while detached children survived. Persistent
 * listeners absorb duplicates; the deadline leaves remaining registry rows for orphan recovery.
 */
function armQuitSignals(): void {
  routeQuitSignals({
    processLike: { on: ({ signal, listener }) => process.on(signal, listener) },
    quit: () => app.quit(),
    forceExit: () => app.exit(1),
    deadlineMs: QUIT_DEADLINE_MS,
  });
}

/** The IPC every boot mode's windows may call, registered before the mode split. */
function registerAppWideIpc(): void {
  desktopSiteUi.registerScreenIpc({ ipcMain });
  registerShellRecoveryIpc({ ipcMain, reporter: desktopReporter,
    isShellPage: ({ url }) => url === pathToFileURL(SITES_RENDERER_PATH).href,
    recoverMount: ({ sender, failure }) => {
      const window = BrowserWindow.getAllWindows().find(candidate => candidate.webContents === sender);
      return window ? recoverDesktopWindow({ ...failure, window, retry: () => window.reload() }) : undefined;
    },
  });
  // Registered before either boot-mode branch so a window's very first `isAvailable()`
  // call (fired from the preload the instant the page mounts) never races an unregistered
  // channel — see `SPEECH_PRELOAD_PATH`'s own doc for why this and the preload path are both
  // needed for `window.tovuVoice` to exist at all.
  const host = speechHostFor({ isPackaged: app.isPackaged, userDataDir: app.getPath("userData") });
  const speechPort = buildDefaultTranscriptionPort({ platform: process.platform, host });
  registerNativeSpeechIpc(
    { ipcMain, isTrustedSender: ({ senderUrl }) => isShellPage({ raw: senderUrl }), host, port: speechPort },
    { reporter: desktopReporter },
  );
  // General, not sites-home-only: registered here for the same reason the speech channels are —
  // resolves its target from `event.sender` at call time, so it needs no per-window setup and is
  // harmless to register even for a boot mode whose window never calls it (no preload exposes
  // these channels outside the sites home window today). See `find-in-page-ipc.ts`.
  registerFindInPageIpc({ ipcMain, browserWindow: BrowserWindow });
  // The web admin's "Open Import in Tovu" (owner, 2026-11-10): admin pages only reach it through
  // their preload's `tovuImport`, behind the speech channels' sender check. App-wide for the same
  // reason as speech; with no sites home window open it answers `opened: false`.
  registerHandoffForwarding({ ipcMain, isTrustedSender: ({ senderUrl }) => isShellPage({ raw: senderUrl }), windows: openSitesHomeWindows,
    channels: IMPORT_HANDOFF_CHANNELS, parse: importHandoffRequest, senderRefused: IMPORT_HANDOFF_SENDER_REFUSED });
  registerSiteViewPreferenceIpc({ ipcMain,
    allowed: ({ sender }: { sender: WebContents }) => !sender.isDestroyed() && sender.getURL() === pathToFileURL(SITES_RENDERER_PATH).href,
    read: () => readMaximumLiveSiteViews({ preferencePath: desktopPreferencesPath() }),
    write: saveMaximumLiveSiteViews,
  });
  registerSiteThemePreviewIpc({ ipcMain, subscriptions: siteThemePreviews, reporter: desktopReporter,
    allowed: ({ sender }) => !sender.isDestroyed() && sender.getURL() === pathToFileURL(SITES_RENDERER_PATH).href,
  });
  // P11 ST-18a.T desktop Storage sheet — DARK: STORAGE_SHEET_ENABLED is false, so nothing is built or registered.
  mountStorageSheet({ enabled: STORAGE_SHEET_ENABLED, buildDeps: desktopStorageSheetDeps, register: registerStorageSheetIpc });
}

/**
 * The Storage sheet's main-process ports. Bound for real: the exact sites-home sender, the owner
 * confirm dialog, main-held IDs, sign-in removal through the boot pass's own interlock, ledger and fs,
 * and (`storage-sheet-sources.ts`) the strict tracked/dismissed list, the J3 inventory over the boot
 * pass's claim sources, the capped CLI report, tree measuring, labels and dismissed-folder OS Trash
 * under the per-folder add/open serializer. NOT YET BOUND, failing closed: T7 tidy capabilities.
 */
function desktopStorageSheetDeps(_requiredArgs: Record<string, never> = {}, _optionalArgs = {}): StorageSheetRequired {
  const shellUrl = pathToFileURL(SITES_RENDERER_PATH).href;
  return {
    ipcMain,
    allowedSender: ({ sender }) => isSitesHomeMainFrame({ sender: sender as unknown as WebContents, shellUrl }),
    removePartition: bindStorageSignInRemoval({ removeAmbiguousPartition, interlock: desktopPartitions, ledger: desktopRetirement.ledger,
      fs: nodePartitionPassFs({ fs }), root: { isManaged: desktopPartitions.isManaged }, newToken: () => randomBytes(16).toString("hex") }),
    confirmDialog: async (input) => (await dialog.showMessageBox(storageConfirmDialog(input))).response === 1,
    itemIds: createStorageItemIds<StorageTarget>({ randomId: () => randomBytes(16).toString("hex"), now: () => Date.now() }),
    reportError: ({ where, error }) => desktopReporter.record({ error, operation: `desktop.storage.${where}`, step: "Use the Storage sheet" }),
    now: () => new Date(),
    ...bindStorageSheetSources({
      projectsPath: sitesFilePath({ userDataDir: app.getPath("userData") }), readProjects: readProjectsFile, ledger: desktopRetirement.ledger, measure: cacheMeasure,
      partitions: { sessionDataDir: app.getPath("sessionData"), fs: nodePartitionPassFs({ fs }), isManaged: desktopPartitions.isManaged, readClaims: desktopPartitions.readClaims },
      cli: { planFor: ({ cliArgs }) => buildCliSpawnPlan({ repoRoot: PAYLOAD_ROOT, cliMode: resolveCliMode(), cliArgs: [...cliArgs] }),
        spawn: ({ command, args }) => spawn(command, [...args], { env: buildCliEnv({}, { warn: () => {} }), stdio: ["ignore", "pipe", "ignore"] }) },
      trash: { protectedRoots: [PAYLOAD_ROOT, app.getAppPath(), app.getPath("userData"), app.getPath("sessionData")],
        fs: { lstat: (target) => fs.promises.lstat(target), realpath: (target) => fs.promises.realpath(target) },
        siteActivity: ({ dir }) => (openSites.get(dir) ? "live" : siteTransitions.get({ key: dir }) ?? "idle"),
        withAddOpenFence: ({ dir, run }) => serializer.run({ key: dir, fn: run }), trashItem: (target) => shell.trashItem(target) },
    }),
    tidyActions: async () => [],
  };
}

/** The open sites home windows, matched by page the way the other sites-home-only channels are. */
function openSitesHomeWindows(): BrowserWindow[] {
  const shellUrl = pathToFileURL(SITES_RENDERER_PATH).href;
  return BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed() && window.webContents.getURL() === shellUrl);
}

/** The sites-home menus plus Settings — see `boot-sequence.ts`'s `appWideMenuTemplate`. */
function installAppWideMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(appWideMenuTemplate({ platform: process.platform, settings: desktopUpdateSettingsMenu })));
}

/** `nested-sites-migration.ts`'s move, bound to this launch's workspace and userData. */
async function migrateSitesHomeOnBoot(): Promise<void> {
  await migrateNestedSitesHome({ workspace: sharedSites, repoRoot: PAYLOAD_ROOT, cliMode: resolveCliMode(),
    projectsPath: sitesFilePath({ userDataDir: app.getPath("userData") }),
  });
}

/** The per-launch paths sites home mode reads and writes. */
function sitesHomeCtx() {
  return {
    cliMode: resolveCliMode(),
    statePath: stateFilePath({ userDataDir: app.getPath("userData") }),
    registryPath: registryDirPath({ userDataDir: app.getPath("userData") }),
    projectsPath: sitesFilePath({ userDataDir: app.getPath("userData") }),
  };
}
type SitesHomeCtx = ReturnType<typeof sitesHomeCtx>;

/** `project-ipc.ts`'s deps bag — built once, see `runSitesHomeBoot`. */
function buildProjectDeps(sitesCtx: SitesHomeCtx) {
  const shellUrl = pathToFileURL(SITES_RENDERER_PATH).href;
  return {
    projectReporter: desktopReporter,
    allowProjectIpc: ({ sender, senderFrame }: Parameters<NonNullable<ProjectIpcDeps["allowProjectIpc"]>>[0]) =>
      senderFrame?.parent === null && senderFrame.url === shellUrl && isSitesHomeMainFrame({ sender: sender as WebContents, shellUrl }),

    // Use the same canonical shell page as preview and settings authorization.
    isPresenceShell: (sender: { isDestroyed(): boolean; getURL(): string }) =>
      !sender.isDestroyed() && sender.getURL() === pathToFileURL(SITES_RENDERER_PATH).href,
    ipcMain,
    dialog,
    shell,
    openSites,
    routineWithdrawals,
    onRestartStopped: ({ siteDir, detail }: { siteDir: string; detail: string }) => {
      if (recoveringSiteWindows.has(siteDir)) dialog.showErrorBox("This site couldn’t stay running", detail);
    },
    retainRestartWindow: ({ id }: { id: string }) => retainSiteRestartWindow({ id, window: openSites.get(id)?.window, recoveringWindows: recoveringSiteWindows }),
    onServerRestarted: async ({ siteDir }: { siteDir: string }) => {
      const window = recoveringSiteWindows.get(siteDir);
      recoveringSiteWindows.delete(siteDir);
      const entry = openSites.get(siteDir);
      if (!window || window.isDestroyed() || !entry) return;
      entry.window = window;
      await window.loadURL(entry.server.adminUrl).catch((error: unknown) => {
        console.warn(`tovu desktop: the site restarted, but its window could not load. Reopen the site. (${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)})`);
      });
    },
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
    repoRoot: PAYLOAD_ROOT,
    statePath: sitesCtx.statePath,
    cliMode: sitesCtx.cliMode,
    readSiteName,
    // The write counterpart of `readSiteName` right above: validating and atomic, because a
    // torn or empty `config.json.name` does not break the running site — it stops the NEXT
    // boot, with an error naming a file the operator never edited. See `site-config.ts`.
    writeSiteName,
    // The preview cache's three operations, bound to THIS launch's userData at the same call
    // site every other consumer resolves it from — an independently-resolved userData here
    // would write E2E previews into the real operator's profile (see `site-preview-store.ts`'s
    // own header, and `applyUserDataDir`'s doc on `TOVU_DESKTOP_USER_DATA_DIR`).
    readPreviewVersion: ({ siteDir }: { siteDir: string }) => readPreviewVersion({ userDataDir: app.getPath("userData"), siteDir }),
    readPreviewDataUrl: ({ id }: { id: string }) => readPreviewDataUrl({ userDataDir: app.getPath("userData"), siteDir: id }),
    deletePreview: ({ id }: { id: string }) => deletePreview({ userDataDir: app.getPath("userData"), siteDir: id }),
    // A removed site's own partition, never `session.defaultSession`: the partition also carries
    // sign-in and site state, so only regenerable cache data is in scope (`site-cache-trim.ts`).
    trimRetiredSiteCache: ({ siteDir }: { siteDir: string }, _optional = {}) =>
      trimRetiredSiteCacheIn({ siteDir, heldSession: (partition) => desktopPartitions.heldSiteSession({ partition }), evidence: cacheEvidence }),
    warn: ({ message }: { message: string }) => console.warn(message),
    cancelPreviewCapture: ({ siteDir }: { siteDir: string }, _optional = {}) => {
      sitePreviewScheduler.cancel({ key: siteDir }, {});
      siteThemePreviews.stop({ siteDir }, {});
    },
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
    siteScanRoots: SITE_SCAN_ROOTS,
    discoverSites: siteDiscovery.discoverSites,
    siteFolders: createSiteFolders({
      statePath: sitesCtx.statePath,
      workspace: sharedSites,
      createdSiteDirs: () => readTrackedSites({ projectsPath: sitesCtx.projectsPath })
        .filter((row) => row.origin === "created").map((row) => row.siteDir),
    }),
    // A thunk, not the list: read fresh on every scan, so a site opened during this session is
    // found by a later rescan instead of being frozen out by a snapshot taken at boot.
    recentSiteDirs: () => existingRecentSiteDirs({ statePath: sitesCtx.statePath }, { workspace: sharedSites }),
    ctx: sitesCtx,
  };
}
/** Rescan, then sweep stale previews — see `site-discovery.ts`'s `startDesktopSiteDiscovery`. */
function startSitesHomeDiscovery(projectDeps: ReturnType<typeof buildProjectDeps>): void {
  void startDesktopSiteDiscovery({
    scan: () => rescanSites(projectDeps),
    report: ({ failure }) => console.warn(`tovu desktop: ${failure instanceof Error ? failure.message : String(failure)}`),
    // Hygiene runs after discovery settles, so it sees the fullest tracked list; cleanup,
    // never correctness. See sweepSitePreviewsOnBoot's own doc.
    sweep: () => sweepSitePreviewsOnBootIn({ projectsPath: projectDeps.ctx.projectsPath, readTrackedSites,
      sweepOrphanedPreviews: ({ trackedDirs }) => sweepOrphanedPreviews({ userDataDir: app.getPath("userData"), trackedSiteDirs: trackedDirs }), warn: ({ message }) => console.warn(message) }),
  });
}

/** A Dock-reopenable single window opened by `openSingleWindow` — see `boot-sequence.ts`. */
function singleWindowPorts({ openWindow }: { openWindow: () => void }, _optional = {}): SingleWindowPorts {
  return { selftest: SELFTEST, installSelftestTracker: ({ expectedCount }) => { selftestTracker = buildSelftestTracker({ expectedCount }); },
    openWindow, onActivate: ({ listener }) => { app.on("activate", listener); },
    windowCount: appWindowCount, quitPhase: () => quitPhase };
}

/** A single fleet tick shares Resources' cache and in-flight read with the UI. Child authority,
 * never RSS or tab presence alone, decides whether an eligible site may stop.
 */
function registerProjectLifecycle(projectDeps: ReturnType<typeof buildProjectDeps>): void {
  siteLifecycle ??= registerSiteIpcHandlers(projectDeps);
  if (siteMaintenanceTimer) return;
  const tick = createSiteMaintenanceTick({
    sample: () => desktopResources.get({ panelOpen: true }, {}),
    maintain: ({ snapshot }) => siteLifecycle?.maintain({ snapshot }, {}),
    reporter: desktopReporter,
  });
  siteMaintenanceTimer = setInterval(() => { void tick(); }, 30_000);
  siteMaintenanceTimer.unref();
}

/** Revoke automatic work synchronously before Quit snapshots live children and pending boots. */
function stopSiteLifecycle(): void {
  clearInterval(siteMaintenanceTimer);
  siteMaintenanceTimer = undefined;
  siteLifecycle?.dispose();
  recoveringSiteWindows.clear();
}

/** Bind embedded chat to this launch's actual shell window and the application-owned runtime. */
function startSitesHomeChat(
  { start, projectsPath, readSender }: { start: typeof startDesktopChat; projectsPath: string; readSender: () => WebContents | undefined },
  options: Parameters<typeof startDesktopChat>[1] = {},
): ReturnType<typeof startDesktopChat> {
  const shellUrl = pathToFileURL(SITES_RENDERER_PATH).href;
  return start({
    agentRuntime: desktopAgentRuntime, ipcMain, projectsPath, userDataDir: app.getPath("userData"),
    beforeAddedRows: desktopPartitions.beforeAddedRows, readSiteName,
    allowedSender: ({ sender, frameUrl }) => {
      const current = readSender();
      if (quitPhase !== "idle" || !current || current !== sender) return false;
      return frameUrl === shellUrl && isSitesHomeMainFrame({ sender: current, shellUrl });
    },
    broadcast: ({ channel, payload }) => {
      const sender = readSender();
      if (quitPhase === "idle" && sender && isSitesHomeMainFrame({ sender, shellUrl })) sender.send(channel, payload);
    },
    revealPath: async ({ target }) => { shell.showItemInFolder(target); },
    pickDirectory: async (_required, { currentDirectory } = {}) => {
      const selection = await dialog.showOpenDialog({ properties: ["openDirectory"],
        ...(typeof currentDirectory === "string" ? { defaultPath: currentDirectory } : {}) });
      return selection.canceled ? null : selection.filePaths[0] ?? null;
    },
  }, { ...options, reporter: desktopReporter, versions: desktopVersions, identityOperations: desktopOperations });
}

/** Boot mode 1 — sites home — see `boot-sequence.ts`'s `runSitesHomeBoot` for the step order. */
async function bootSitesHomeMode(): Promise<void> {
  let chat: typeof import("../desktop-chat-main.ts") | undefined;
  if (DESKTOP_BOOT_ENV.TOVU_DESKTOP_EMBEDDED_CHAT === "1") chat = await import("../desktop-chat-main.ts");
  if (quitPhase !== "idle") return;
  const sitesCtx = sitesHomeCtx();
  let chatSender: WebContents | undefined;
  const startChat = chat?.startDesktopChat;
  const registerWorkspaceChat = startChat && (() => {
    desktopChatHost = startSitesHomeChat({ start: startChat, projectsPath: sitesCtx.projectsPath, readSender: () => chatSender }, { siteTools: desktopSiteTools, preferenceChanged: refreshLocalPreferenceMenu });
  });
  runSitesHomeBoot({ ports: {
    settleDevFallbackRows: () => settleDevFallbackRows({ projectsPath: sitesCtx.projectsPath, beforeAddedRows: desktopPartitions.beforeAddedRows, devFallbackDir: DEV_FALLBACK_SITE_DIR,
      classifySiteDir: classifySiteDirSafely, migrateLegacyDismissals, seedDevFallbackSite, retireDevFallbackSite }),
    buildProjectDeps: () => buildProjectDeps(sitesCtx),
    registerSiteIpcHandlers: ({ deps }) => registerProjectLifecycle(deps),
    startSiteDiscovery: ({ deps }) => startSitesHomeDiscovery(deps),
    registerAppVersionIpc: () => registerAppVersionIpc({ ipcMain, app }, { repoRoot: REPO_ROOT }),
    registerResourcesIpc: () => registerResourcesIpc({ ipcMain,
      allowed: ({ url }) => url === pathToFileURL(SITES_RENDERER_PATH).href,
      monitor: desktopResources,
    }),
    registerOwnerStoreIpc: () => registerOwnerStoreIpc({ ipcMain,
      allowed: ({ url }) => url === pathToFileURL(SITES_RENDERER_PATH).href,
      controller: ownerStore,
    }),
    settleLegacyOwnerStore: settleLegacyOwnerStoreOnStart,
    registerUpdateCheckIpc: () => registerHostUpdateCheckIpc({ ipcMain, checkNow: updateCheck.checkNow }),
    registerRunnerIpcStubs: ({ workspaceChat }) => registerRunnerIpcStubs({ ipcMain }, { workspaceChat }),
    registerGuestNavigationPolicy,
    installMenu: installAppWideMenu,
    ...singleWindowPorts({ openWindow: () => { chatSender = openSitesHomeWindow()?.webContents; } }),
  } }, registerWorkspaceChat ? { registerWorkspaceChat } : {});
}

/** Boot mode 3 — attach to an already-running site at `TOVU_DESKTOP_URL`. Always exactly one window. */
function bootAttachMode({ url }: { url: string }): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(attachMenuTemplate({ platform: process.platform, settings: desktopUpdateSettingsMenu() })));
  openSingleWindow({ ports: singleWindowPorts({ openWindow: () => { createWindow({ url }, { title: "Tovu" }); } }) });
}

/** The launch, in order — see `boot-sequence.ts`'s `runDesktopBoot` for why each step sits where it does. */
async function bootDesktop(): Promise<void> {
  await runDesktopBoot({ ports: {
    armQuitSignals,
    initializeProductTelemetry: initializeDesktopProductTelemetry,
    registerAppWideIpc,
    applyDockIcon,
    installAppWideMenu,
    startUpdaterInBackground: () => { updateHistory.launched(); desktopUpdater.startInBackground(); },
    reconcileOrphansOnBoot,
    migrateNestedSitesHome: migrateSitesHomeOnBoot,
    runPartitionPass: runPartitionPassOnBoot,
    chooseBootMode: () => chooseBootMode({ env: process.env }),
    bootSitesHomeMode,
    bootAttachMode,
    bootOwnServerMode,
  } });
  // Attach mode serves another app's site: it owns no children, so it starts and wakes nothing.
  if (chooseBootMode({ env: process.env }).kind !== "attach") armRoutinesOnReady();
}

/** The registered inventory, read through the same workspace metadata the child uses for its content path. */
function registeredSiteRow({ siteDir }: { siteDir: string }, _optionalArgs = {}) {
  const row = sharedSites.registry({}).list({}).find((entry) => entry.path === siteDir);
  if (row === undefined) throw new Error(`site is no longer registered: ${siteDir}`);
  return row;
}

/** Desktop ready: start registered sites with enabled routines and relay `resume` to owned children (P3-T1b.T). */
function armRoutinesOnReady(_requiredArgs: Record<string, never> = {}, _optionalArgs = {}): void {
  const armed = armDesktopRoutines({
    releaseEnabled: ROUTINES_RELEASE_ENABLED,
    registeredSites: async () => sharedSites.registry({}).list({}).map((entry) => ({ siteDir: entry.path })),
    readBeacon: createRoutineBeaconReader({ fs: { open: (filePath, flags) => openFileHandle(filePath, flags) },
      resolveContentDbPath: async ({ siteDir }) => sharedSites.databasePath({ dir: siteDir, id: registeredSiteRow({ siteDir }).id, filename: "content.db" }) }),
    backgroundStart: ({ siteDir }) => startRoutineSiteInBackground({ siteDir, deps: { serializer, openSites, routineWithdrawals, ctx: sitesHomeCtx(),
      openSiteServer: siteBackend.openSiteServer } }),
    isRunning: ({ siteDir }) => openSites.get(siteDir) !== undefined || Boolean(sharedSites.running({ path: siteDir }).read({})),
    isWithdrawn: routineWithdrawals.isWithdrawn,
    powerMonitor,
    ownedRunningSites: () => [...openSites.values()].map((entry) => ({ siteDir: entry.siteDir, owned: entry.server.external !== true,
      ...(entry.server.sendRoutineReconcile ? { sendRoutineReconcile: entry.server.sendRoutineReconcile.bind(entry.server) } : {}) })),
    timers: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout) },
    log: (entry) => console.warn("[tovu-desktop] routines:", entry),
  });
  disposeDesktopRoutines = armed.dispose;
  void armed.booted.catch((error: unknown) => console.warn("[tovu-desktop] routines: background start failed", error));
}

app.whenReady().then(bootDesktop).catch((error: unknown) => reportBootFailure({ error }));

/** Hide the UI before teardown without closing windows and firing their stop handlers. */
function hideAppWhileQuitting(): void {
  // Electron keeps the main GUI process (and its Dock tile) alive while quit is prevented.
  if (quitPhase === "idle" && app.dock) {
    app.dock.hide();
    for (const window of BrowserWindow.getAllWindows()) window.hide();
  }
}

function forceExitAfterQuitDeadline(): void {
  console.error(`[tovu-desktop] Quit cleanup did not finish within ${QUIT_DEADLINE_MS / 1000} seconds. Tovu is closing without waiting for the remaining shutdown tasks.`);
  app.exit(1);
}

/**
 * Every spawned `tovu serve` must not outlive the app, and each must be given the chance to shut
 * down properly rather than being cut off.
 *
 * `will-quit` cannot be used for this: it is synchronous, so it can send a signal but cannot wait
 * for the child to act on it, and Electron would exit while `serve.ts`'s BR-07 drain — close the
 * listener, finish in-flight requests, stop the agent daemon, close the sqlite handle — was still
 * running. Deferring the quit here is what makes every open site's database close cleanly on an
 * ordinary exit.
 *
 * A hard kill of Electron itself (SIGKILL, a crash, a logout) bypasses this. Owned CLI children
 * exit when they lose their launcher. Reconciliation on the next boot is a backstop for older
 * children or one that was too wedged to notice (see this file's own header).
 */
app.on("before-quit", (event) => {
  hideAppWhileQuitting();
  lastWindowQuit.onQuitStarted();
  stopSiteLifecycle();
  disposeDesktopRoutines();
  siteDiscovery.abortAll();
  // Discovery can still be in flight even with no open sites; include its disposal in the same
  // awaited drain. Repeated quit attempts must not start another disposal while that drain runs.
  if (quitPhase === "idle") {
    for (const dispose of productState.disposers) dispose();
    pendingTeardowns.track({ promise: productState.product.dispose() });
    if (desktopFailureRecords) pendingTeardowns.track({ promise: desktopFailureRecords.close() });
    pendingTeardowns.track({ promise: disposeDesktopAgentRuntime({ host: desktopChatHost, runtime: desktopAgentRuntime }) });
    pendingTeardowns.track({ promise: desktopMcpHttp.close({}) });
    // An import in progress would otherwise finish creating its site after the app is gone.
    pendingTeardowns.track({ promise: stopRunningImports() });
  }
  // `pendingTeardowns` as well as `openSites` (D-09). A window's `closed` handler removes its entry
  // from `openSites` synchronously and only THEN starts stopping the child, so closing the last
  // window left this reading "nothing open" while a `tovu serve` was still alive — and it is spawned
  // `detached`, so it outlives the app. See `shutdown-tracker.ts`'s own header.
  const action = decideBeforeQuit({ phase: quitPhase, nothingToDrain: openSites.size === 0 && pendingTeardowns.size === 0 });
  // Only the final quit may be held while the updater stages and takes over app shutdown.
  if (action === "proceed") {
    if (desktopUpdater.finalQuitHeldForUpdate()) event.preventDefault();
    return;
  }
  event.preventDefault();
  // A second Cmd+Q, menu Quit, signal or `app.quit()` during the drain: prevented and dropped, so
  // only the drain's own closing `app.quit()` below ends the app. See `quit-drain-gate.ts`.
  if (action === "hold") return;
  quitPhase = "draining";
  // Holding removed a repeat quit's escape from a hung drain, so every route gets the deadline here,
  // not only a termination signal. See `QUIT_DEADLINE_MS`. Cleared once the drain is done: it bounds
  // the DRAIN, and must not cut off a macOS update being handed to Squirrel after it (the updater
  // bounds that step itself, Jini desktop-host's `defaultUpdateTiming.stageTimeoutMs`).
  const drainDeadline = setTimeout(forceExitAfterQuitDeadline, QUIT_DEADLINE_MS);
  siteThemePreviews.dispose({}, {});
  const stops = [...openSites.values()].map((entry) => entry.server.stop()
    .catch((error: unknown) => console.error(`[tovu-desktop] Could not stop a site during Quit: ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}`)));
  Promise.all(stops)
    .then(() => desktopAgentService.shutdown({}, {}))
    // A failed agent-service shutdown must not skip the drain below: quit would stop waiting for
    // logouts and site stops, and the rejection would go unhandled in the main process.
    .catch((error: unknown) => console.error(`[tovu-desktop] Could not stop the agent service during Quit: ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}`))
    .then(() => pendingTeardowns.drain())
    .catch((error: unknown) => console.error(`[tovu-desktop] Could not finish cleanup during Quit: ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}`))
    .finally(() => {
      clearTimeout(drainDeadline);
      quitPhase = "drained";
      app.quit();
    });
});

app.on("will-quit", () => {
  desktopUpdater.willQuit();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
