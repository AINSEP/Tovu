/**
 * @file The sites home tab's embedded chat binding. It lives apart from `site-transport-wiring.ts`
 * because it needs Electron's main-process objects, which the site transports do not.
 */
import { app, dialog, ipcMain, shell, type WebContents } from "electron";
import type { DesktopChatMainDeps, DesktopChatMainOptions, startDesktopChat } from "../../desktop-chat-main.ts";
import { isSitesHomeMainFrame } from "./sites-home-sender.ts";

// The composition root takes both embedded-chat bindings from here.
export { createSiteTransports } from "./site-transport-wiring.ts";

/** Bind embedded chat to this launch's actual shell window and the application-owned runtime. */
export function startSitesHomeChat(
  { start, projectsPath, readSender, shellUrl, isQuitting, agentRuntime, beforeAddedRows, readSiteName, readFullCliAccess }:
    Pick<DesktopChatMainDeps, "agentRuntime" | "beforeAddedRows" | "projectsPath" | "readSiteName"> & Required<Pick<DesktopChatMainDeps, "readFullCliAccess">> & {
      start: typeof startDesktopChat; readSender: () => WebContents | undefined;
      shellUrl: string; isQuitting: () => boolean;
    },
  options: DesktopChatMainOptions = {},
): ReturnType<typeof startDesktopChat> {
  return start({
    agentRuntime, ipcMain, projectsPath, userDataDir: app.getPath("userData"), beforeAddedRows, readSiteName, readFullCliAccess,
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
