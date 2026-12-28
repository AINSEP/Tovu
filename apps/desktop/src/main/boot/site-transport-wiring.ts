/**
 * @file The main-owned authenticated transports into open sites: the theme-preview streams the
 * sites home tabs subscribe to, and the desktop site-tool gateway embedded chat calls through. Both
 * fetch through the site's own partition session. Extracted from `main/index.ts`.
 */
import type { Dialog, Shell, WebContents } from "electron";
import type { DesktopChatMainDeps, DesktopChatMainOptions, startDesktopChat } from "../../desktop-chat-main.ts";
import { isSitesHomeMainFrame } from "./sites-home-sender.ts";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { sitePartition } from "../../desktop-auth.ts";
import { createDesktopSiteToolGateway } from "../../desktop-site-tool-gateway.ts";
import { createSiteThemePreviewSubscriptions, openSiteThemePreviewStream } from "../../site-theme-preview.ts";
import { bindDesktopSiteFetch } from "./site-session-fetch.ts";
import type { OpenSites } from "./open-site-types.ts";

type SiteSession = Parameters<typeof bindDesktopSiteFetch>[0]["session"];

/** Bind both transports to the launch's open sites, partition sessions and incident owner. */
export function createSiteTransports(
  { openSites, siteSession, desktopReporter, desktopOperations }: {
    openSites: OpenSites; siteSession: SiteSession;
    desktopReporter: ErrorReporter; desktopOperations: Pick<ObservabilityPort, "trackOperation">;
  },
  _optional = {},
) {
  const fetchThemePreview = bindDesktopSiteFetch({
    session: siteSession,
    operation: "desktop.site-preview.fetch", operations: desktopOperations,
  });
  const fetchSiteTools = bindDesktopSiteFetch({
    session: siteSession,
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
  return { siteThemePreviews, desktopSiteTools };
}

/** Bind embedded chat to this launch's actual shell window and the application-owned runtime. */
export function startSitesHomeChat(
  { start, projectsPath, readSender, shellUrl, isQuitting, agentRuntime, beforeAddedRows, readSiteName, ipcMain, userDataDir, dialog, shell }:
    Pick<DesktopChatMainDeps, "agentRuntime" | "beforeAddedRows" | "projectsPath" | "readSiteName" | "ipcMain" | "userDataDir"> & {
      start: typeof startDesktopChat; readSender: () => WebContents | undefined;
      shellUrl: string; isQuitting: () => boolean;
      dialog: Pick<Dialog, "showOpenDialog">;
      shell: Pick<Shell, "showItemInFolder">;
    },
  options: DesktopChatMainOptions = {},
): ReturnType<typeof startDesktopChat> {
  return start({
    agentRuntime, ipcMain, projectsPath, userDataDir, beforeAddedRows, readSiteName,
    allowedSender: ({ sender, frameUrl }) => {
      const current = readSender();
      if (isQuitting() || !current || current !== sender) return false;
      return frameUrl === shellUrl && isSitesHomeMainFrame({ sender: current, shellUrl });
    },
    broadcast: ({ channel, payload }) => {
      const sender = readSender();
      if (!isQuitting() && sender && isSitesHomeMainFrame({ sender, shellUrl })) sender.send(channel, payload);
    },
    revealPath: async ({ target }) => { shell.showItemInFolder(target); },
    pickDirectory: async (_required, { currentDirectory } = {}) => {
      const selection = await dialog.showOpenDialog({ properties: ["openDirectory"],
        ...(typeof currentDirectory === "string" ? { defaultPath: currentDirectory } : {}) });
      return selection.canceled ? null : selection.filePaths[0] ?? null;
    },
  }, options);
}
