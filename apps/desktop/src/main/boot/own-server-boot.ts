/**
 * @file Boot mode 2 — own server — and the crash-orphan reap that runs above every mode, extracted
 * from `main.ts`: which site dirs a launch opens and which one honours a pinned port, the order the
 * startup sites open in, and what a Dock click restores. Electron, the site-dir store, the
 * crash-safety registry and the serializer arrive as ports; `startup-env.ts`'s pure env reads are
 * imported directly.
 */
import type { CliMode } from "../../tovu-server.ts";
import type { QuitPhase } from "@jini-ai/desktop-host/shutdown";
import { explicitStartupSiteDirs, type StartupEnv } from "../../startup-env.ts";

/** The per-launch inputs a site open reads — `main.ts`'s `SiteOpenCtx`. */
export interface OwnServerCtx {
  cliMode: CliMode;
  statePath: string;
  registryPath: string;
  /** Own-server mode only: the pinned `TOVU_DESKTOP_PORT`, set by {@link resolveStartupSiteDirs}. */
  firstSitePort?: number;
}

/** A pinned folder must already contain a valid site; a typo must never create one. */
export const ENV_SITE_DIR_ON_MISSING = "fail";

/** `site-dir-store.ts`'s pinned-folder validator. */
export interface StartupSiteDirPorts {
  env: StartupEnv;
  repoRoot: string;
  resolveOrInitSiteDir: (input: { dir: string; onMissingSite: typeof ENV_SITE_DIR_ON_MISSING; repoRoot: string; cliMode: CliMode }) => Promise<string>;
}

/** Resolve pinned folders with plural precedence, including an explicitly empty plural list.
 * Only the singular arm honors the pinned port. No startup picker is reachable from boot mode selection.
 * @complexity O(n) validation calls for n pinned folders.
 */
export async function resolveStartupSiteDirs({ ctx, ports }: { ctx: OwnServerCtx; ports: StartupSiteDirPorts }, _optional = {}): Promise<string[]> {
  const explicit = explicitStartupSiteDirs({ env: ports.env });
  if (explicit) {
    return await Promise.all(
      explicit.map((dir) => ports.resolveOrInitSiteDir({ dir, onMissingSite: ENV_SITE_DIR_ON_MISSING, repoRoot: ports.repoRoot, cliMode: ctx.cliMode })),
    );
  }

  const pinnedPort = ports.env.TOVU_DESKTOP_PORT?.trim();
  const dir = ports.env.TOVU_DESKTOP_SITE_DIR?.trim();
  if (!dir) throw new Error("Own-server boot requires a pinned site directory.");
  const siteDir = await ports.resolveOrInitSiteDir({
    dir, onMissingSite: ENV_SITE_DIR_ON_MISSING, repoRoot: ports.repoRoot, cliMode: ctx.cliMode,
  });
  // Only the FIRST/only site honors a pinned port; every other open site still self-allocates so two
  // sites opened in the same launch never collide.
  ctx.firstSitePort = pinnedPort ? Number(pinnedPort) : undefined;
  return [siteDir];
}

/**
 * Reap every `tovu serve` a PREVIOUS launch left running, and say so. Called once per launch, ABOVE
 * the boot-mode split, before any window exists.
 *
 * It used to live inside {@link bootOwnServerMode}, which meant the sites home UI — the DEFAULT since
 * a53c80df — never reconciled anything at all. That is the mode where it matters most: opening a
 * project card calls `openSiteWindow`, which writes a crash-safety row, so the sites-home path has always
 * PRODUCED rows and never consumed them. A hard kill of Electron therefore stranded every open
 * site's child, the next launch reaped none of them, and clicking the same card allocated a fresh
 * port and started a SECOND `tovu serve` over the same `content.db`. Two writers on one sqlite file
 * is the part that mattered; the leaked port and memory were the visible symptom.
 *
 * Safe above the split for all three modes. Every mode resolves the same `registryPath` from the
 * same `userData`, so there is one registry to reconcile whichever way this launch goes, and attach
 * mode — which spawns nothing and records nothing — can only ever find rows a previous own-server or
 * sites-home launch left behind, exactly the rows that should be reaped. It cannot touch a CONCURRENT
 * instance's children: `reconcileOrphans` proves a row's process has actually been reparented to
 * launchd before terminating it (see `site-child-registry.ts`'s `isOrphanedProcess`), and never
 * rewrites a live sibling's registry file — each instance writes only its own.
 *
 * @complexity O(n) in persisted row count; each row's own cost is `terminateOrphan`'s bounded poll,
 *   so a launch can be delayed by up to that grace window per genuine orphan.
 */
export async function reconcileOrphansOnBoot({ registryPath, reconcileOrphans, log }: {
  registryPath: string;
  reconcileOrphans: (required: { registryPath: string }) => Promise<readonly { siteDir: string }[]>;
  log: (required: { message: string }) => void;
}, _optional = {}): Promise<void> {
  const reconciled = await reconcileOrphans({ registryPath });
  if (reconciled.length === 0) return;
  log({ message: `tovu desktop: reconciled ${reconciled.length} orphaned site process(es) left running by a previous crash: ${reconciled.map((row) => row.siteDir).join(", ")}` });
}

/**
 * Whether a Dock click (`app` `activate`) should reopen something: only when no window is left and
 * no quit is draining. Shared by all three boot modes' `activate` handlers.
 * @complexity O(1).
 */
export function shouldReopenOnActivate({ windowCount, quitPhase }: { windowCount: number; quitPhase: QuitPhase }, _optional = {}): boolean {
  return windowCount === 0 && quitPhase === "idle";
}

/** The local-log line for each `activate`. A line with no window and a quit past `idle` means a quit
 *  that never exited; with `idle`, a launch that has no window to give back. @complexity O(1). */
export function describeActivation({ windowCount, quitPhase }: { windowCount: number; quitPhase: QuitPhase }, _optional = {}): string {
  return `[tovu-desktop] activate: ${windowCount} window(s), quit ${quitPhase}`;
}

/** The Electron, serializer and `openSites` effects own-server mode drives. */
export interface OwnServerBootPorts {
  /** `sharedSites.config({}).warning`. */
  sitesConfigWarning: () => { message: string; localHome: string } | null | undefined;
  warn: (required: { message: string }) => void;
  refreshAppMenu: (ctx: OwnServerCtx) => void;
  /** {@link resolveStartupSiteDirs} with its ports bound. */
  resolveStartupSiteDirs: (ctx: OwnServerCtx) => Promise<string[]>;
  selftest: boolean;
  /** Build the self-test tracker for `expectedCount` windows and install it for `createWindow`. */
  installSelftestTracker: (required: { expectedCount: number }) => void;
  /** `serializer.run({ key: siteDir, fn: work })`. */
  runSerialized: <T>(required: { siteDir: string; work: () => Promise<T> }) => Promise<T>;
  /** `main.ts`'s `openSiteWindow({ siteDir, ctx }, { port })`. */
  openSiteWindow: (required: { siteDir: string; ctx: OwnServerCtx }, optional?: { port?: number }) => Promise<unknown>;
  /** `app.on("activate", listener)`. */
  onActivate: (required: { listener: () => void }) => void;
  windowCount: () => number;
  quitPhase: () => QuitPhase;
  /** The site dir of every `openSites` entry. */
  openSiteDirs: () => string[];
  promptAndOpenNewSite: (ctx: OwnServerCtx) => Promise<void>;
  /** Recoverable restore failure: show the open error without quitting the running app. */
  reportOpenFailure: (required: { error: Error }) => void;
}

/**
 * The own-server `activate` handler: with no window left, reopen every site this process still
 * supervises (a macOS close keeps the server), or ask for one when none is open.
 * @complexity O(n) in open sites.
 */
export function createOwnServerActivate({ ctx, ports }: { ctx: OwnServerCtx; ports: OwnServerBootPorts }, _optional = {}): () => void {
  return () => {
    if (!shouldReopenOnActivate({ windowCount: ports.windowCount(), quitPhase: ports.quitPhase() })) return;
    const siteDirs = ports.openSiteDirs();
    if (siteDirs.length === 0) {
      void ports.promptAndOpenNewSite(ctx);
      return;
    }
    for (const siteDir of siteDirs) {
      if (siteDir) void ports.runSerialized({ siteDir, work: () => ports.openSiteWindow({ siteDir, ctx }, {}) }).catch((error: Error) => ports.reportOpenFailure({ error }));
    }
  };
}

/**
 * Boot mode 2 — own server. Build the menu, then open every startup site.
 *
 * Extracted from the `whenReady` handler rather than left inline: with a third boot mode added,
 * that one arrow carried every branch of all three and measured cyclomatic complexity 10 against
 * this repo's ceiling of 9. Splitting on the mode boundary is the natural cut — the three modes are
 * now three symmetric named things — and it is a pure move: no statement, order, or condition
 * below differs from what was inline.
 *
 * @param required.ctx built by the caller from this launch's `userData` and CLI mode.
 * @complexity O(n) in the number of startup site dirs, beyond each site's own boot cost.
 */
export async function bootOwnServerMode({ ctx, ports }: { ctx: OwnServerCtx; ports: OwnServerBootPorts }, _optional = {}): Promise<void> {
  const warning = ports.sitesConfigWarning();
  if (warning) ports.warn({ message: `[tovu-desktop] ${warning.message} Choose appData in Sites settings or use ${warning.localHome}.` });

  ports.refreshAppMenu(ctx);

  const siteDirs = await ports.resolveStartupSiteDirs(ctx);
  // Seeded with the FULL count before any window opens — see `selftest-tracker.ts`'s own header,
  // hazard 2, for why an incrementally-built count would settle early on a multi-site launch.
  if (ports.selftest) ports.installSelftestTracker({ expectedCount: siteDirs.length });
  for (const [index, siteDir] of siteDirs.entries()) {
    // Only the FIRST site in this launch's list ever honors a pinned port — see
    // `resolveStartupSiteDirs` and `openSiteWindow`'s own doc on why.
    const port = index === 0 ? ctx.firstSitePort : undefined;
    await ports.runSerialized({ siteDir, work: () => ports.openSiteWindow({ siteDir, ctx }, { port }) });
  }
  ports.refreshAppMenu(ctx);

  ports.onActivate({ listener: createOwnServerActivate({ ctx, ports }) });
}
