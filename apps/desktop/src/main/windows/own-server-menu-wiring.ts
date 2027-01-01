/**
 * @file Own-server mode's application menu and its "Open Site…" / "Open Recent" effects, bound to
 * one launch's `ctx`. Extracted from `main/index.ts`; the decisions live in `site-open-actions.ts`,
 * `site-folder-prompt.ts` and `settings-menu.ts`'s `ownServerMenuTemplate`.
 */
import { dialog, Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { KeyedSerializer } from "@jini-ai/sidecar/supervisor";
import type { createSitesWorkspace } from "../../shared-sites.ts";
import { adoptSiteDir, existingRecentSiteDirs } from "../../site-dir-store.ts";
import { ownServerMenuTemplate } from "../updates/settings-menu.ts";
import type { SiteOpenCtx } from "../boot/open-site-types.ts";
import { promptForSiteDir as promptForSiteFolder } from "./site-folder-prompt.ts";
import { adoptAndOpenSite as adoptAndOpenSiteWith, promptAndOpenNewSite as promptAndOpenNewSiteWith, type SiteOpenActionPorts } from "./site-open-actions.ts";

/** The launch's singletons the own-server menu reads. */
export interface OwnServerMenuWiring {
  selftest: boolean;
  payloadRoot: string;
  desktopReporter: ErrorReporter;
  sharedSites: ReturnType<typeof createSitesWorkspace>;
  serializer: KeyedSerializer;
  settingsMenu: () => MenuItemConstructorOptions;
  openSiteWindow: (required: { siteDir: string; ctx: SiteOpenCtx }) => Promise<BrowserWindow>;
}

/** Ask the user which folder holds their site; cancelling returns `null`. See `site-folder-prompt.ts`. */
function promptForSiteDir({ selftest }: { selftest: boolean }, _optional = {}): Promise<string | null> {
  return promptForSiteFolder({ dialog: { showOpenDialog: (options) => dialog.showOpenDialog(options) }, selftest });
}

/** "Open Site…" / "Open Recent" effects, bound to one launch's `ctx` — see `site-open-actions.ts`. */
function siteOpenPorts(ctx: SiteOpenCtx, wiring: OwnServerMenuWiring): SiteOpenActionPorts {
  const { sharedSites, payloadRoot, openSiteWindow, selftest } = wiring;
  return {
    withFolderFence: ({ dir, run }) => wiring.serializer.run({ key: dir, fn: run }),
    adoptSiteDir: ({ dir }) => adoptSiteDir({ dir, sharedSites, repoRoot: payloadRoot, statePath: ctx.statePath, cliMode: ctx.cliMode }),
    openSiteWindow: ({ siteDir }) => openSiteWindow({ siteDir, ctx }),
    refreshAppMenu: () => refreshAppMenu(ctx, wiring),
    promptForSiteDir: () => promptForSiteDir({ selftest }),
    showErrorBox: ({ title, message }) => dialog.showErrorBox(title, message),
  };
}

/** The "Open Site…" picker flow for a NEW site, independent of whichever sites are already open. */
export async function promptAndOpenNewSite(ctx: SiteOpenCtx, wiring: OwnServerMenuWiring): Promise<void> {
  await promptAndOpenNewSiteWith({ ports: siteOpenPorts(ctx, wiring) });
}

/**
 * The app's menu. The "Window" menu's native `role: "windowMenu"` (macOS) is the site switcher
 * itself — every open site is a distinctly-titled window, and macOS lists and switches between them
 * for free; nothing custom was built for this. "Open Recent" is rebuilt on every call (see
 * `refreshAppMenu`) so a just-opened site appears there next time.
 * @complexity O(n) in the MRU length (bounded, see `site-dir-store.ts`'s `MAX_RECENT_SITE_DIRS`).
 */
function buildAppMenu(ctx: SiteOpenCtx, wiring: OwnServerMenuWiring): Menu {
  const { desktopReporter, sharedSites, serializer, settingsMenu } = wiring;
  const reportOpenFailure = (error: unknown): void => {
    desktopReporter.record({ error, operation: "desktop.site.open-menu", step: "Open a site from the application menu" });
  };
  return Menu.buildFromTemplate(ownServerMenuTemplate({ platform: process.platform,
    recents: existingRecentSiteDirs({ statePath: ctx.statePath }, { workspace: sharedSites }), settings: settingsMenu(),
    openNewSite: () => void serializer.run({ key: "__open_new__", fn: () => promptAndOpenNewSite(ctx, wiring) }).catch(reportOpenFailure),
    openRecent: ({ dir }) => void serializer.run({ key: dir, fn: () => adoptAndOpenSiteWith({ dir, ports: siteOpenPorts(ctx, wiring) }) }).catch(reportOpenFailure) }));
}

/** Rebuild and install the application menu, so a just-opened site is in "Open Recent". */
export function refreshAppMenu(ctx: SiteOpenCtx, wiring: OwnServerMenuWiring): void {
  Menu.setApplicationMenu(buildAppMenu(ctx, wiring));
}
