/**
 * @file The open-site shapes `main/index.ts` and its wiring modules share: one supervised
 * `tovu serve` handle per site dir, and the per-launch inputs a site open reads.
 */
import type { BrowserWindow } from "electron";
import type { ChildEntries } from "@jini-ai/sidecar/supervisor";
import type { CliMode, startTovuServer } from "../../tovu-server.ts";

/** A resolved {@link startTovuServer} handle. `tovu-server.ts` does not export the type. */
export type TovuServerHandle = Awaited<ReturnType<typeof startTovuServer>>;

/** One {@link openSites} entry. Only own-server mode's {@link openSiteWindow} sets `window`; a sites-home
 *  tab, opened through {@link openSiteServer}, has none. (`openSites` lives in `main/index.ts`.) */
export interface OpenSite {
  server: TovuServerHandle;
  window?: BrowserWindow;
  /** Identity for resource rows. Reopen a macOS window without consulting the recent-site list,
   *  which may have been cleared. */
  siteDir: string;
}

/** `siteDir -> { server, window }` for every site this process currently has open (`main/index.ts`'s `openSites`). */
export type OpenSites = ChildEntries<OpenSite>;

/** The per-launch inputs a site open reads: {@link bootOwnServerMode}'s `ctx`, or the sites-home
 *  branch's `sitesCtx`. */
export interface SiteOpenCtx {
  cliMode: CliMode;
  statePath: string;
  registryPath: string;
  /** Own-server mode only: the pinned `TOVU_DESKTOP_PORT`, set by {@link resolveStartupSiteDirs}. */
  firstSitePort?: number;
}

/** Options for one site open. */
export interface SiteOpenOptions {
  /** Pin this site's port. See {@link startSiteBackend}'s `options.port`. */
  port?: number;
}
