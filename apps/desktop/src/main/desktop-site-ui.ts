import { createHmac } from "node:crypto";
import { DESKTOP_SITE_CHANNELS, type DesktopSiteOpen, type DesktopSiteScreen, type SiteLifecycleStatus } from "../contracts/project.ts";
import { SitePowerRefusal } from "../desktop-ipc-failure.ts";
import type { SiteRow } from "../project-ipc.types.ts";
import { isSitesHomeMainFrame, type SitesHomeSender } from "./boot/sites-home-sender.ts";

interface SiteContents extends SitesHomeSender {
  readonly hostWebContents?: SiteContents | null;
  readonly session: object;
  isCrashed(): boolean;
  send(channel: string, input: DesktopSiteOpen): void;
}

interface SiteWindow {
  readonly id: number;
  readonly webContents: SiteContents;
  isFocused(): boolean;
  show(): void;
  focus(): void;
}

type OpenSite = { server: { origin: string }; window?: SiteWindow };
type ScreenEvent = { sender: SiteContents; senderFrame?: { parent: object | null; url: string } | null };
type ScreenIpc = { handle(channel: string, handler: (event: ScreenEvent, input: DesktopSiteScreen) => void): void };

interface DesktopSiteUiPorts {
  shellUrl: string;
  siteRefKey: Uint8Array;
  getFocusedWindow(): SiteWindow | null;
  getFocusedContents(): SiteContents | null;
  listShellWindows(): readonly SiteWindow[];
  readTrackedSites(): readonly SiteRow[];
  readOpenSite(required: { siteDir: string }): OpenSite | undefined;
  readPartitionSession(required: { siteDir: string }): object | undefined;
  readSiteState(required: { row: SiteRow }): SiteLifecycleStatus | undefined;
}

/** Connect Projects screen reports and open requests to this desktop launch's tracked sites. */
export function createDesktopSiteUi(ports: DesktopSiteUiPorts, _optional = {}) {
  const screens = new WeakMap<SiteContents, DesktopSiteScreen>();
  function siteRef({ siteDir, createdAt, siteId }: Pick<SiteRow, "siteDir" | "createdAt" | "siteId">, _options = {}): string {
    // Include the row incarnation so removing and re-adding a path revokes its old address.
    return createHmac("sha256", ports.siteRefKey).update(JSON.stringify([siteDir, createdAt, siteId])).digest("base64url");
  }
  return {
    siteRef,
    openSiteTab(input: DesktopSiteOpen, _options = {}): Promise<void> {
      const windows = ports.listShellWindows().filter(window => screens.has(window.webContents) && !window.webContents.isCrashed());
      const window = windows.find(candidate => candidate.isFocused()) ?? windows[0];
      if (!window) throw new SitePowerRefusal({ guidance: "Open Projects in Tovu Desktop, then ask to open the site tab again." });
      window.show();
      window.focus();
      window.webContents.send(DESKTOP_SITE_CHANNELS.open, input);
      return Promise.resolve();
    },
    readScreen(_required: Record<string, never>, _options = {}): object {
      const window = ports.getFocusedWindow();
      if (!window || window.webContents.isCrashed()) return { surface: "unavailable" };
      const shell = ports.listShellWindows().includes(window) ? screens.get(window.webContents) : undefined;
      const row = ports.readTrackedSites().find(entry =>
        shell ? entry.siteDir === shell.id : ports.readOpenSite({ siteDir: entry.siteDir })?.window === window);
      if (!row) return shell ? { windowId: window.id, surface: shell.surface } : { surface: "unavailable" };
      const route = admittedDesktopRoute({ window, siteDir: row.siteDir, ports });
      return { windowId: window.id, surface: screenSurface({ route, shell }), id: siteRef(row),
        lifecycle: ports.readSiteState({ row }), route };
    },
    registerScreenIpc({ ipcMain }: { ipcMain: ScreenIpc }, _options = {}): void {
      const { shellUrl } = ports;
      ipcMain.handle(DESKTOP_SITE_CHANNELS.context, ({ sender, senderFrame }, input) => {
        if (senderFrame?.parent !== null || senderFrame.url !== shellUrl || !isSitesHomeMainFrame({ sender, shellUrl })) return;
        const screen = readReportedDesktopSiteScreen({ input });
        if (screen) screens.set(sender, screen);
      });
    },
  };
}

function isAdmittedDesktopContents({ focused, window, siteDir, standalone, ports }: {
  focused: SiteContents; window: SiteWindow; siteDir: string; standalone: boolean; ports: DesktopSiteUiPorts;
}, _optional = {}): boolean {
  if (standalone && focused === window.webContents) return true;
  return focused.hostWebContents === window.webContents
    && focused.getType() === "webview"
    && focused.session === ports.readPartitionSession({ siteDir });
}

function admittedDesktopRoute({ window, siteDir, ports }: {
  window: SiteWindow; siteDir: string; ports: DesktopSiteUiPorts;
}, _optional = {}): string | undefined {
  const entry = ports.readOpenSite({ siteDir });
  const focused = ports.getFocusedContents();
  if (!entry || !focused || focused.isDestroyed()) return undefined;
  if (!isAdmittedDesktopContents({ focused, window, siteDir, standalone: entry.window === window, ports })) return undefined;
  const rawUrl = focused.getURL();
  if (!URL.canParse(rawUrl)) return undefined;
  const url = new URL(rawUrl);
  return url.origin === entry.server.origin ? url.pathname.slice(0, 300) : undefined;
}

function screenSurface({ route, shell }: { route: string | undefined; shell: DesktopSiteScreen | undefined }, _optional = {}): string {
  const onAdminRoute = route === "/admin" || route?.startsWith("/admin/");
  return route ? (onAdminRoute ? "admin" : "site") : shell?.surface ?? "site-window";
}

function readReportedDesktopSiteScreen({ input }: { input: DesktopSiteScreen }, _optional = {}): DesktopSiteScreen | undefined {
  if (typeof input?.surface !== "string" || input.surface.length > 50) return undefined;
  if (input.id !== null && typeof input.id !== "string") return undefined;
  return input;
}

/** Reuse the desktop's crash-recovery window handoff for an explicit site Restart. */
export function retainSiteRestartWindow<Window extends SiteWindow>({ id, window, recoveringWindows }: {
  id: string; window: Window | undefined; recoveringWindows: Map<string, Window>;
}, _optional = {}): (() => void) | undefined {
  if (!window) return undefined;
  recoveringWindows.set(id, window);
  return () => { if (recoveringWindows.get(id) === window) recoveringWindows.delete(id); };
}

export function bindProjectRestart<Window extends SiteWindow & {
  isDestroyed(): boolean;
  loadURL(url: string): Promise<void>;
}>({ shellUrl, recoveringWindows, readOpenSite, showError, warn }: {
  shellUrl: string;
  recoveringWindows: Map<string, Window>;
  readOpenSite: (required: { siteDir: string }) => { server: { adminUrl: string }; window?: Window } | undefined;
  showError: (title: string, detail: string) => void;
  warn: (message: string, error: unknown) => void;
}, _optional = {}) {
  return {
    // Use the same canonical shell page as preview and settings authorization.
    isPresenceShell: (sender: { isDestroyed(): boolean; getURL(): string }) =>
      !sender.isDestroyed() && sender.getURL() === shellUrl,
    onRestartStopped: ({ siteDir, detail }: { siteDir: string; detail: string }) => {
      if (recoveringWindows.has(siteDir)) showError("This site couldn’t stay running", detail);
    },
    retainRestartWindow: ({ id }: { id: string }) => retainSiteRestartWindow({ id, window: readOpenSite({ siteDir: id })?.window, recoveringWindows }),
    onServerRestarted: async ({ siteDir }: { siteDir: string }) => {
      const window = recoveringWindows.get(siteDir);
      recoveringWindows.delete(siteDir);
      const entry = readOpenSite({ siteDir });
      if (!window || window.isDestroyed() || !entry) return;
      entry.window = window;
      await window.loadURL(entry.server.adminUrl).catch((error: unknown) => {
        warn("The site restarted, but its window could not load. Reopen the site.", error);
      });
    },
  };
}
