import { attachMenuTemplate } from "./windows/page-window-menu.ts";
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
import { createSitesWorkspace } from "../shared-sites.ts";
import path from "node:path";
import { app, BrowserWindow, dialog, shell, Menu, ipcMain, webContents, type WebContents } from "electron";
import { createNativeAgentRuntime } from "@jini-ai/agent-runtime";
import { confirmDesktopTerms } from "./boot/desktop-terms.ts";
import { createElectronUrlCapturePool } from "@jini-ai/desktop-host/electron";

import { DEFAULT_STOP_GRACE_MS } from "../tovu-server.ts";
import { initializeStartupSecrets } from '../../../website/src/platform/secrets/startup-secrets.ts';
// The shared boot env schema: a side-effect-free module (it imports no website server entry).
import { readTovuBootEnv } from "../../../website/src/server/runtime/configuration/env-schema.ts";
import { writeNodeToolchain, buildNodeToolchainEnv } from "../node-toolchain-host.ts";
// Launch-time env decisions (boot mode, CLI mode, pinned site dirs, the rejected-default clause)
// live in `startup-env.ts`, where they are tested; this file passes `process.env` to them.
import { isSupervisedSiteUrl } from "@jini-ai/desktop-host/shell/supervised-site-url";
import { isUnattendedSiteLaunch as isUnattendedSiteLaunchIn, resolveCliMode as resolveCliModeIn } from "../startup-env.ts";
import { resolveOrInitSiteDir, classifySiteDirSafely, stateFilePath } from "../site-dir-store.ts";
import { registryDirPath, siteChildRegistry } from "../site-child-registry.ts";
import { createKeyedSerializer, createChildEntries, createChildTransitions } from "@jini-ai/sidecar/supervisor";
// Shared shutdown rules and their rationale now live in Jini's desktop-host/shutdown modules.
// Teardown rationale: Jini packages/desktop-host/src/shutdown/shutdown-tracker.ts.
// Signal rationale: Jini packages/desktop-host/src/shutdown/quit-signals.ts.
import { createShutdownTracker, routeQuitSignals, decideBeforeQuit, createLastWindowQuitPrompt, type QuitPhase } from "@jini-ai/desktop-host/shutdown";
// Repeated-quit/drain rationale: Jini/packages/desktop-host/src/shutdown/quit-drain-gate.ts.
import { isShellPageUrl, isSameOrigin } from "@jini-ai/desktop-host/electron/navigation-policy";
import { isHostedSignInLinkPath, isHostedMcpSignInLinkPath } from "@tovu/contracts/hosted-sign-in-links";
import { registerRunnerIpcStubs } from "../runner-ipc-stubs.ts";
import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import type { startDesktopChat } from "../desktop-chat-main.ts";
import { registerAppVersionIpc } from "../app-version-ipc.ts";
import { startPeriodicWork } from "./boot/periodic-work.ts";
import { bindWindowSessionFetch, declineBackgroundClientCertificate } from "./boot/site-session-fetch.ts";
import { createDesktopResources } from "../desktop-resources.ts";
import { bindDesktopSiteExit, createSiteMaintenanceTick } from "../project-ipc.site-lifecycle.ts";
import { registerResourcesIpc } from "../resources-ipc.ts";
import { registerOwnerStoreIpc } from "../owner-store-ipc.ts";
import { listProcessUsage } from "@jini-ai/platform/process";
import { totalmem } from "node:os";
import { randomBytes } from "node:crypto";
import { isSitesHomeMainFrame } from "./boot/sites-home-sender.ts";
import { createDesktopSiteUi } from "./desktop-site-ui.ts";
import { registerHostUpdateCheckIpc } from "../update-check-now.ts";
import { sitePartition } from "../desktop-auth.ts";
import { sitesFilePath, seedDevFallbackSite, retireDevFallbackSite, migrateLegacyDismissals, readTrackedSites } from "../tracked-sites.ts";
import { registerSiteIpcHandlers } from "../project-ipc.ts";
import { discoverDesktopSites } from "../site-discovery.ts";
import { stopRunningImports, tidyInterruptedImports } from "../site-archive-import.ts";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveDesktopRoots } from "../packaged-paths.ts";
import type { SelftestTracker } from "@jini-ai/desktop-host/electron/selftest";
// The decisions this file wires live beside it in src/main/: windows/ (window and navigation policy), boot/
// (site spawn, previews, boot steps and failures), updates/ (updater, Settings menu, notices, telemetry).
import { createAppWindow } from "./windows/app-window.ts";
import { handSitePagesToBrowser } from "./windows/admin-link-handoff.ts";
import { desktopCopy } from "../desktop-i18n.ts";
import { openSignInInBrowser } from "./windows/sign-in-browser-handoff.ts";
import { createWindowRecovery } from "./windows/window-recovery.ts";
import { installWebviewGuestPolicy } from "@jini-ai/desktop-host/shell/guest-navigation";
import { applyDockIcon as applyDockIconWith } from "./windows/dock-icon.ts";
import { createRoutineWithdrawals } from "./boot/routine-sites.ts";
import { reportUpdateOnWindow } from "./updates/update-history.ts";
import { installDesktopLogFile } from "../desktop-log-file.ts";
import { reportBootFailure as reportBootFailureIn, buildSelftestTracker as buildSelftestTrackerIn } from "./boot/boot-failure.ts";
import { resolveStartupSiteDirs as resolveStartupSiteDirsIn, reconcileOrphansOnBoot as reconcileOrphansOnBootIn, bootOwnServerMode as bootOwnServerModeIn, describeActivation } from "./boot/own-server-boot.ts";
import { applyUserDataDir, chooseBootMode, prepareNodeToolchainEnv, settleDevFallbackRows } from "./boot/boot-steps.ts";
import { createSiteDiscoveryLanes } from "@jini-ai/desktop-host/node-toolchain";
import { appWideMenuTemplate, disposeDesktopAgentRuntime, openSingleWindow, runDesktopBoot, runSitesHomeBoot, type SingleWindowPorts } from "./boot/boot-sequence.ts";
import { bindProfileStorage } from "./boot/profile-storage.ts";
import { createDesktopOwnerStore } from "./boot/owner-store-wiring.ts";
import { createDesktopUpdates, createDesktopSettings, desktopPreferencesPath, showDesktopNotice } from "./updates/updater-wiring.ts";
import { createSiteTransports } from "./boot/site-transport-wiring.ts";
import { createDesktopCapability, createDesktopSiteServing } from "./boot/site-serving-wiring.ts";
import { createSitePreviews } from "./boot/site-preview-wiring.ts";
import { buildProjectDeps, readSiteName, startSitesHomeDiscovery, type ProjectDeps, type ProjectWiring, type SitesHomeCtx } from "./boot/project-deps-wiring.ts";
import { desktopStorageSheetDeps } from "./boot/storage-sheet-wiring.ts";
import { armRoutinesOnReady } from "./boot/routine-wiring.ts";
import { openSitesHomeWindow as openSitesHomeWindowFor, openSiteWindow as openSiteWindowFor } from "./windows/app-windows-wiring.ts";
import { bootInstalledDesktopFailureRecords } from "../desktop-failure-records.ts";
import { configureDesktopAutomation, readLocalPreference, type LocalPreference } from "../desktop-local-preferences.ts";
import { refreshLocalPreference } from "./updates/settings-menu.ts";
import { createDesktopIncidents, initializeDesktopProductTelemetry } from "./updates/product-telemetry-wiring.ts";
import { promptAndOpenNewSite, refreshAppMenu, type OwnServerMenuWiring } from "./windows/own-server-menu-wiring.ts";
import { registerAppWideIpc as registerAppWideIpcWith } from "./boot/app-wide-ipc-wiring.ts";
import type { OpenSite, SiteOpenCtx, SiteOpenOptions } from "./boot/open-site-types.ts";

/** `apps/desktop` (the `.asar` root when packaged). This file lives two levels below it, in
 *  `src/main/`; every bundled path below — preloads, renderer, icon, MCP bridge — is resolved from here. */
// Consume operator-supplied capabilities before runtime probes, git helpers or site children
// can inherit them. Per-site serve/render capabilities are delivered privately at each launch.
const startupSecrets = initializeStartupSecrets({}, {});
const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");


/** Preload for every window this shell creates, regardless of boot mode — see `createWindow`. It
 *  exposes `window.tovuVoice` inside Electron, while `registerNativeSpeechIpc` (`app-wide-ipc-wiring.ts`) handles the
 *  bridge's calls in the main process.
 *
 *  The COMPILED file, not `src/speech/preload-speech.cts` itself: Electron's sandboxed preload loader
 *  runs neither TypeScript nor ESM, so `npm run build:preload` typechecks the source and bundles it
 *  here, the same way {@link SITES_PRELOAD_PATH} is built. `npm run desktop` and `npm run package`
 *  both run that build first. */
const SPEECH_PRELOAD_PATH = path.join(DESKTOP_ROOT, "dist", "speech", "preload-speech.cjs");

/** The built sites home renderer. `npm run build:renderer` produces it; `openSitesHomeWindow` reports its
 *  absence rather than opening a blank window on a source-only checkout. */
const SITES_RENDERER_PATH = path.join(DESKTOP_ROOT, "dist", "renderer", "index.html");

/**
 * Previous preload arrangement:
 * Electron's ESM loader requires an unsandboxed renderer and a .mjs preload.
 *  Only Projects needs it. Admin windows and guests keep the sandboxed speech bundle.
 * The sandboxed sites home window now loads one CommonJS bundle.
 */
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

// The profile's partition interlock, retirement ledger, cache maintenance and boot partition pass,
// bound to the canonical `userData`/`sessionData` just resolved above and registered before `ready`.
const { desktopRetirement, desktopPartitions, cacheEvidence, cacheMeasure, runPartitionPassOnBoot } = bindProfileStorage({
  listSiteDirs: () => sharedSites.registry({}).list({}).map((entry) => entry.path) });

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

/** The product telemetry handle (a no-op until boot), the versions, and the one incident owner kept before
 *  readiness and across the switch to consent-aware destinations — see `product-telemetry-wiring.ts`. */
const desktopFailureRecords = app.isPackaged ? await bootInstalledDesktopFailureRecords({
  payloadRoot: PAYLOAD_ROOT, dataDir: app.getPath("userData"), enabled: localFailureRecords,
}) : undefined;
const { productState, desktopVersions, desktopReporter, desktopOperations } = createDesktopIncidents({ localFailurePort: desktopFailureRecords?.port });

/** The shared-keys controller and the start-up settle of a legacy owner store — see `owner-store-wiring.ts`. */
const { ownerStore, settleLegacyOwnerStoreOnStart } = createDesktopOwnerStore({ repoRoot: PAYLOAD_ROOT, cliMode: resolveCliMode,
  reporter: desktopReporter, showNotice: (notice) => showDesktopNotice(notice) });

let siteLifecycle: ReturnType<typeof registerSiteIpcHandlers> | undefined;
let siteMaintenanceTimer: ReturnType<typeof startPeriodicWork> | undefined;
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
function initializeProductTelemetry(): Promise<void> {
  return initializeDesktopProductTelemetry({ state: productState, reporter: desktopReporter, monitor: desktopResources,
    isShellPage: ({ url }) => isShellPage({ raw: url }), recoverDesktopWindow });
}

/** The main-owned theme-preview streams and desktop site-tool gateway — see `site-transport-wiring.ts`. */
const { siteThemePreviews, desktopSiteTools } = createSiteTransports({ openSites, desktopReporter, desktopOperations,
  siteSession: ({ partition }) => desktopPartitions.siteSession({ partition }) });

/** Serializes site opens PER SITE DIR — see this file's own header on why. */
const serializer = createKeyedSerializer({});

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

/** One app-owned Jini runtime, shared with desktop chat when its opt-in is enabled. Its data root is the profile folder
 *  (already settled above), so Jini keeps Codex's chat state in `<profile>/codex-state`: without that store a Codex
 *  follow-up turn cannot resume. It is app-private, outside every site folder, so no publish, export or backup of a site
 *  carries those transcripts. */
const desktopAgentRuntime = createNativeAgentRuntime({ env: process.env }, { appDataDir: app.getPath("userData") });
let desktopChatHost: ReturnType<typeof startDesktopChat> | undefined;
// Electron partitions live for the process; every site's bridge must share their FIFO leases.
const capturePool = createElectronUrlCapturePool({});

/** Where `before-quit`'s graceful multi-site shutdown is: `"idle"`, `"draining"` (stopping every open
 *  site and waiting on in-flight teardowns), or `"drained"` (finished, its own `app.quit()` going
 *  through). `decideBeforeQuit` reads it — see `quit-drain-gate.ts` for why an attempt mid-drain is
 *  held rather than let through. */
let quitPhase: QuitPhase = "idle";

/** The updater, its local history and Settings › Check for updates… — see `updater-wiring.ts`.
 *  `before-quit` asks `desktopUpdater` whether the final quit installs an update. */
const { updateHistory, desktopUpdater, updateCheck, offerFailedUpdateAgain } = createDesktopUpdates({ selftest: SELFTEST, quitIdle: () => quitPhase === "idle" });
/** Settings, and the loaded-sites preference it shares with every sites home window. */
const { saveMaximumLiveSiteViews, desktopUpdateSettingsMenu } = createDesktopSettings({ productState,
  setAutomaticUpdates: desktopUpdater.setAutomaticUpdates, openSitesHomeWindows });

/**
 * How long a graceful quit gets before `app.exit(1)`. The first termination signal arms it
 * (`quit-signals.ts`), and so does `before-quit` when its drain starts. The drain stops every open
 * site in parallel, and each `server.stop()` escalates to SIGKILL after one `DEFAULT_STOP_GRACE_MS`,
 * then allows one more grace for the exit event, regardless of how many sites are open. It waits on
 * `pendingTeardowns`, whose loopback logout has no timeout of its own, and only this deadline bounds that.
 */
const QUIT_DEADLINE_MS = DEFAULT_STOP_GRACE_MS * 3;


// Wiring edge for the launch-time decisions in `startup-env.ts` (and `site-name.ts`, bound in
// `project-deps-wiring.ts`): each binds this process's own `process.env`, packaged CLI default or
// filesystem, keeping the call sites and the source-shape wiring tests focused on this composition edge.
function resolveCliMode(): CliMode { return resolveCliModeIn({ env: process.env, defaultCliMode: DESKTOP_ROOTS.defaultCliMode }); }
function isUnattendedSiteLaunch(): boolean { return isUnattendedSiteLaunchIn({ env: process.env }); }

/** The ask before the last app window closes with sites running — see Jini desktop-host/shutdown. */
const lastWindowQuit = createLastWindowQuitPrompt<BrowserWindow>({ ports: {
  openChildren: () => [...openSites.values()].map((entry) => entry.server),
  platform: process.platform,
  dialogCopy: () => ({ title: "Tovu", labels: desktopCopy({ locale: app.getLocale() }).lastWindowQuit }),
  showMessageBox: ({ window, options }) => dialog.showMessageBox(window, options),
  quit: () => app.quit(),
  keepChildrenRunning: () => siteLifecycle?.keepAwake(),
  reportError: ({ error }) => console.error("Could not show the quit prompt.", formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)),
} });

/** Every app window, as it is created. Capture windows do not come through here. */
function trackAppWindow({ window }: { window: BrowserWindow }, _optional = {}): void {
  selftestTracker?.add(window);
  if (!SELFTEST) lastWindowQuit.watch({ window });
  if (!SELFTEST) reportUpdateOnWindow({ window, history: updateHistory, offerRetry: offerFailedUpdateAgain });
}

/** App windows for the Dock-click check. `getAllWindows()` also lists hidden capture windows, which would stop a click reopening the app. The self-test does not watch windows, so it keeps the plain count. */
function appWindowCount(): number { return SELFTEST ? BrowserWindow.getAllWindows().length : lastWindowQuit.openCount(); }

/** One sandboxed admin window (own-server site or attach mode) — see `app-window.ts`. */
function createWindow({ url }: { url: string }, { title, partition }: { title?: string; partition?: string } = {}): BrowserWindow {
  return createAppWindow(
    { url, createBrowserWindow: (options) => new BrowserWindow(options), preloadPath: SPEECH_PRELOAD_PATH, openExternal: ({ url: target }) => void shell.openExternal(target),
      openExternalSignIn: ({ url: target, contents }) => void openSignInInBrowser({ url: target,
        fetch: bindWindowSessionFetch({ contents, operations: desktopOperations }), openExternal: ({ url: handoff }) => shell.openExternal(handoff),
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

/** Open the sites home UI (boot mode 0); `null` when the renderer is not built. See `app-windows-wiring.ts`. */
function openSitesHomeWindow(): BrowserWindow | null {
  return openSitesHomeWindowFor({ rendererPath: SITES_RENDERER_PATH, sitesPreloadPath: SITES_PRELOAD_PATH, guestPreloadPath: SPEECH_PRELOAD_PATH,
    selftest: SELFTEST, recoverDesktopWindow, desktopPartitions, isSupervisedGuestUrl, livePreviewGuests, trackWindow: (window) => trackAppWindow({ window }) });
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

/** Local access and the desktop MCP listener — one per main, never republished — see `site-serving-wiring.ts`. */
const desktopCapability = createDesktopCapability({ desktopReporter, desktopOperations, projectsPath: desktopProjectsPath(),
  preferencePath: localPreferencesPath, preferenceChanged: refreshLocalPreferenceMenu, desktopSiteUi,
  siteLifecycle: () => siteLifecycle, desktopPartitions });
const { desktopMcpHttp } = desktopCapability;
/** The agent service and the site backend that spawns or attaches each site's `tovu serve`. */
const { desktopAgentService, siteBackend } = createDesktopSiteServing({ payloadRoot: PAYLOAD_ROOT, cliMode: resolveCliMode(),
  desktopReporter, capability: desktopCapability, desktopLog, desktopPartitions, sharedSites, capturePool, productState, localFailureRecords,
  baseToolchainEnv: NODE_TOOLCHAIN_ENV,
  openSites, siteThemePreviews });

/** Card-preview capture from the live sites-home guests — see `site-preview-wiring.ts`. */
const { livePreviewGuests, sitePreviewScheduler } = createSitePreviews({ openSites, desktopPartitions,
  shellUrl: pathToFileURL(SITES_RENDERER_PATH).href });

/** The launch's singletons `project-ipc.ts`'s deps bag binds — see `project-deps-wiring.ts`. */
const projectWiring: ProjectWiring = { shellUrl: pathToFileURL(SITES_RENDERER_PATH).href, payloadRoot: PAYLOAD_ROOT, siteScanRoots: SITE_SCAN_ROOTS,
  desktopReporter, desktopOperations, openSites, recoveringSiteWindows, siteTransitions, pendingTeardowns, serializer, routineWithdrawals,
  sharedSites, desktopPartitions, desktopRetirement, cacheEvidence, siteBackend, siteDiscovery, sitePreviewScheduler, siteThemePreviews };

/** Open (or focus) one own-server site's window — see `app-windows-wiring.ts`. Run through `serializer.run({ key: siteDir, fn: ... })`. */
function openSiteWindow({ siteDir, ctx }: { siteDir: string; ctx: SiteOpenCtx }, options: SiteOpenOptions = {}): Promise<BrowserWindow> {
  return openSiteWindowFor({ siteDir, ctx, wiring: { siteLifecycle: () => siteLifecycle, openSites, siteBackend, desktopPartitions, siteThemePreviews,
    createWindow: ({ url, title, partition }) => createWindow({ url }, { title, partition }), sitePreviewScheduler, pendingTeardowns,
    recoveringSiteWindows, quitPhase: () => quitPhase } }, options);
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
      void openSignInInBrowser({ url, fetch: bindWindowSessionFetch({ contents, operations: desktopOperations }), openExternal: ({ url: handoff }) => shell.openExternal(handoff),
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

/** Own-server mode's application menu and its "Open Site…" / "Open Recent" effects — see `own-server-menu-wiring.ts`. */
const ownServerMenu: OwnServerMenuWiring = { selftest: SELFTEST, payloadRoot: PAYLOAD_ROOT, desktopReporter, sharedSites, serializer,
  settingsMenu: desktopUpdateSettingsMenu, openSiteWindow: ({ siteDir, ctx }) => openSiteWindow({ siteDir, ctx }) };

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
  registerProjectLifecycle(buildProjectDeps(sitesHomeCtx(), projectWiring));
  const { cliMode, statePath, registryPath } = sitesHomeCtx();
  const ctx: SiteOpenCtx = { cliMode, statePath, registryPath };
  await bootOwnServerModeIn({ ctx, ports: { sitesConfigWarning: () => sharedSites.config({}).warning, warn: ({ message }) => console.warn(message),
    refreshAppMenu: (openCtx) => refreshAppMenu(openCtx, ownServerMenu), resolveStartupSiteDirs, selftest: SELFTEST,
    installSelftestTracker: ({ expectedCount }) => { selftestTracker = buildSelftestTracker({ expectedCount }); },
    runSerialized: ({ siteDir, work }) => serializer.run({ key: siteDir, fn: work }),
    openSiteWindow: ({ siteDir, ctx: openCtx }, options = {}) => openSiteWindow({ siteDir, ctx: openCtx }, options),
    onActivate: ({ listener }) => { app.on("activate", listener); },
    windowCount: appWindowCount, quitPhase: () => quitPhase,
    openSiteDirs: () => [...openSites.values()].map((entry) => entry.siteDir), promptAndOpenNewSite: (openCtx) => promptAndOpenNewSite(openCtx, ownServerMenu),
    reportOpenFailure: ({ error }) => dialog.showErrorBox("Tovu could not open that site", error.message) } });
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

/** The IPC every boot mode's windows may call, registered before the mode split — see `app-wide-ipc-wiring.ts`. */
function registerAppWideIpc(): void {
  const shellUrl = pathToFileURL(SITES_RENDERER_PATH).href;
  registerAppWideIpcWith({ shellUrl, desktopReporter, desktopSiteUi, recoverDesktopWindow, isShellPage, openSitesHomeWindows, saveMaximumLiveSiteViews, siteThemePreviews,
    storageSheetDeps: () => desktopStorageSheetDeps({ shellUrl, payloadRoot: PAYLOAD_ROOT, cliMode: resolveCliMode, desktopReporter,
      storage: { desktopPartitions, desktopRetirement, cacheMeasure }, openSites, siteTransitions, serializer }) });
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
function sitesHomeCtx(): SitesHomeCtx {
  return {
    cliMode: resolveCliMode(),
    statePath: stateFilePath({ userDataDir: app.getPath("userData") }),
    registryPath: registryDirPath({ userDataDir: app.getPath("userData") }),
    projectsPath: sitesFilePath({ userDataDir: app.getPath("userData") }),
  };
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
function registerProjectLifecycle(projectDeps: ProjectDeps): void {
  siteLifecycle ??= registerSiteIpcHandlers(projectDeps);
  if (siteMaintenanceTimer) return;
  const tick = createSiteMaintenanceTick({
    sample: () => desktopResources.get({ panelOpen: true }, {}),
    maintain: ({ snapshot }) => siteLifecycle?.maintain({ snapshot }, {}),
    reporter: desktopReporter,
  });
  siteMaintenanceTimer = startPeriodicWork({ ms: 30_000, run: () => {
    // Only owned servers can be maintained. An empty fleet needs no process or catalog sample.
    if ([...openSites.values()].some(entry => !entry.server.external)) return tick();
  } });
}

/** Revoke automatic work synchronously before Quit snapshots live children and pending boots. */
function stopSiteLifecycle(): void {
  siteMaintenanceTimer?.cancel();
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
function refreshLocalPreferenceMenu({ key, enabled }: { key: LocalPreference; enabled: boolean }): void {
  refreshLocalPreference({ menu: Menu, locale: app.getLocale(), key, enabled });
}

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
    buildProjectDeps: () => buildProjectDeps(sitesCtx, projectWiring),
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
  // Native terms must settle before starting background services or showing project windows.
  if (!await confirmDesktopTerms({ app, dialog, shell })) return;
  await runDesktopBoot({ ports: {
    armQuitSignals,
    initializeProductTelemetry,
    registerAppWideIpc,
    // The app mark on the macOS dock tile is applied during boot.
    applyDockIcon: () => applyDockIconWith({ dock: app.dock, iconPath: APP_ICON_PATH, log: ({ message }) => console.log(message) }),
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
  if (chooseBootMode({ env: process.env }).kind !== "attach") {
    disposeDesktopRoutines = armRoutinesOnReady({ sharedSites, openSites, serializer, routineWithdrawals, siteBackend, sitesHomeCtx });
  }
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

// Registered at load, ahead of every boot mode's own `activate`, so it also reports a boot that
// never got as far as registering one, and reads the windows before a reopen adds one.
app.on("activate", () => console.log(describeActivation({ windowCount: appWindowCount(), quitPhase })));

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
