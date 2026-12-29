/**
 * @file The sites home window (boot mode 0) and own-server site windows, bound to Electron and the
 * launch's singletons. Extracted from `main/index.ts`; the window decisions live in
 * `sites-home-window.ts` and `site-window.ts`, this module only binds them.
 */
import fs from "node:fs";
import { app, BrowserWindow, dialog, Menu, net, screen, shell, type WebContents } from "electron";
import type { QuitPhase, createShutdownTracker } from "@jini-ai/desktop-host/shutdown";
import { registerSpellCheckContextMenu } from "@jini-ai/desktop-host/shell/spellcheck-menu";
import { relayFindResults } from "../../find-in-page-ipc.ts";
import { endSiteSession, sitePartition } from "../../desktop-auth.ts";
import { siteChildRegistry } from "../../site-child-registry.ts";
import type { registerSiteIpcHandlers } from "../../project-ipc.ts";
import type { createSiteThemePreviewSubscriptions } from "../../site-theme-preview.ts";
import { SPELLCHECK_MENU_LABELS } from "../spellcheck-labels.ts";
import { readSiteName } from "../boot/project-deps-wiring.ts";
import type { DesktopPartitions } from "../boot/profile-storage.ts";
import type { createDesktopSiteServing } from "../boot/site-serving-wiring.ts";
import type { createSitePreviews } from "../boot/site-preview-wiring.ts";
import type { OpenSites, SiteOpenCtx, SiteOpenOptions } from "../boot/open-site-types.ts";
import { readWindowBounds, writeWindowBounds } from "./window-bounds-json-store.ts";
import type { createWindowRecovery } from "./window-recovery.ts";
import { openSitesHomeWindow as openSitesHomeWindowWith } from "./sites-home-window.ts";
import { openSiteWindow as openSiteWindowWith } from "./site-window.ts";

type TrackAppWindow = (window: BrowserWindow) => void;

/** What the sites home window reads: its bundled files and the launch's guest and preview owners. */
export interface SitesHomeWindowWiring {
  rendererPath: string; sitesPreloadPath: string; guestPreloadPath: string; selftest: boolean;
  recoverDesktopWindow: ReturnType<typeof createWindowRecovery<BrowserWindow>>;
  desktopPartitions: Pick<DesktopPartitions, "admitGuestPartition">;
  /** `main/index.ts`'s supervised-site check, the boundary every guest url is held to. */
  isSupervisedGuestUrl: (required: { raw: string }) => boolean;
  livePreviewGuests: ReturnType<typeof createSitePreviews>["livePreviewGuests"];
  /** Every app window, as it is created (`main/index.ts`'s `trackAppWindow`). */
  trackWindow: TrackAppWindow;
}

/** Open the sites home UI (boot mode 0); `null` when the renderer is not built. See `sites-home-window.ts`. */
export function openSitesHomeWindow(wiring: SitesHomeWindowWiring, _optional = {}): BrowserWindow | null {
  const { recoverDesktopWindow, desktopPartitions, isSupervisedGuestUrl, livePreviewGuests } = wiring;
  return openSitesHomeWindowWith<BrowserWindow>({ ports: {
    recoverLoadFailure: recoverDesktopWindow,
    rendererPath: wiring.rendererPath, sitesPreloadPath: wiring.sitesPreloadPath, guestPreloadPath: wiring.guestPreloadPath,
    userDataDir: app.getPath("userData"), fileExists: ({ filePath }) => fs.existsSync(filePath),
    createBrowserWindow: (options) => new BrowserWindow(options), getAllDisplays: () => screen.getAllDisplays(),
    admitGuestPartition: ({ partition }) => desktopPartitions.admitGuestPartition({ partition }),
    readWindowBounds, writeWindowBounds, isSupervisedGuestUrl: ({ url }) => isSupervisedGuestUrl({ raw: url }),
    registerPreviewGuest: ({ window, webContents: contents }) => livePreviewGuests.register({ owner: window, guest: contents as WebContents }),
    // The OS may refuse to open a link; that is logged (without the URL, which can carry a token), never thrown.
    openExternal: ({ url }) => { shell.openExternal(url).catch((failure: unknown) => console.error(`tovu desktop: could not open a link in the browser: ${failure instanceof Error ? failure.message : String(failure)}`)); },
    relayFindResults, registerSpellCheck: ({ webContents }) => registerSpellCheckContextMenu({ labels: SPELLCHECK_MENU_LABELS, webContents, menuBuilder: Menu }),
    showErrorBox: ({ title, message }) => dialog.showErrorBox(title, message), logError: ({ message }) => console.error(message),
    setExitCode: ({ code }) => { process.exitCode = code; }, quit: () => app.quit(),
  } }, { selftest: wiring.selftest, trackWindow: wiring.trackWindow });
}

/** What an own-server site window reads: the site owners, its admin window factory and the quit phase. */
export interface SiteWindowWiring {
  siteLifecycle: () => ReturnType<typeof registerSiteIpcHandlers> | undefined;
  openSites: OpenSites;
  siteBackend: ReturnType<typeof createDesktopSiteServing>["siteBackend"];
  desktopPartitions: Pick<DesktopPartitions, "acquireSiteWindow" | "siteSession">;
  /** `main/index.ts`'s sandboxed admin window — see `app-window.ts`. */
  createWindow: (required: { url: string; title?: string; partition?: string }) => BrowserWindow;
  siteThemePreviews: ReturnType<typeof createSiteThemePreviewSubscriptions>;
  sitePreviewScheduler: ReturnType<typeof createSitePreviews>["sitePreviewScheduler"];
  pendingTeardowns: ReturnType<typeof createShutdownTracker>;
  recoveringSiteWindows: Map<string, BrowserWindow>;
  quitPhase: () => QuitPhase;
}

/** Open (or focus) one own-server site's window — see `site-window.ts`. Run through `serializer.run({ key: siteDir, fn: ... })`. */
export async function openSiteWindow(
  { siteDir, ctx, wiring }: { siteDir: string; ctx: SiteOpenCtx; wiring: SiteWindowWiring }, options: SiteOpenOptions = {},
): Promise<BrowserWindow> {
  const { siteLifecycle, openSites, siteBackend, desktopPartitions, createWindow, siteThemePreviews, sitePreviewScheduler, pendingTeardowns, recoveringSiteWindows } = wiring;
  siteLifecycle()?.manualStart({ siteDir }, {});
  return openSiteWindowWith({ siteDir, ctx, ports: {
    openSites,
    startSiteBackend: siteBackend.startSiteBackend,
    sitePartition, readSiteName, acquirePartition: ({ siteDir: dir }) => desktopPartitions.acquireSiteWindow({ siteDir: dir }),
    createWindow,
    recordSiteClosed: ({ registryPath, siteDir: dir, pid }) => siteChildRegistry.recordClosed({ registryDir: registryPath, key: dir }, { pid }),
    siteThemePreviews, sitePreviewScheduler: { cancel: ({ siteDir: dir }) => sitePreviewScheduler.cancel({ key: dir }, {}) },
    endSiteSession: ({ partition, adminUrl }) => endSiteSession({ net, session: desktopPartitions.siteSession({ partition }), adminUrl }),
    trackTeardown: ({ promise }) => pendingTeardowns.track({ promise }),
    cancelRestart: ({ siteDir: dir }) => { siteLifecycle()?.cancel({ siteDir: dir }); recoveringSiteWindows.delete(dir); },
    platform: process.platform, quitPhase: wiring.quitPhase, logError: ({ message }) => console.error(message),
  } }, options).catch(error => {
    // A failed first window boot has no window to repoint. Keep it stopped for an explicit retry;
    // background retries are safe only when an existing window can adopt their replacement.
    if (recoveringSiteWindows.has(siteDir)) siteLifecycle()?.onBootFailure({ siteDir, error });
    throw error;
  });
}
