/**
 * @file The IPC every boot mode's windows may call, registered before the mode split. Extracted from
 * `main/index.ts`, which calls {@link registerAppWideIpc} once from `runDesktopBoot`; each channel's
 * decisions live in its own tested module, this one only registers them with their sender checks.
 */
import { notifyRun } from "../../run-notification.ts";
import { app, BrowserWindow, Notification, ipcMain, type WebContents } from "electron";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { registerHandoffForwarding } from "@jini-ai/desktop-host/electron/handoff";
import { registerNativeSpeechIpc } from "@jini-ai/voice/desktop";
import { buildDefaultTranscriptionPort } from "@jini-ai/voice/macos";
import { registerFindInPageIpc } from "../../find-in-page-ipc.ts";
import { IMPORT_HANDOFF_CHANNELS, IMPORT_HANDOFF_SENDER_REFUSED, importHandoffRequest } from "../../contracts/import-handoff.ts";
import { registerShellRecoveryIpc } from "../../product-telemetry-ipc.ts";
import { readMaximumLiveSiteViews, registerSiteViewPreferenceIpc } from "../../site-view-preference.ts";
import { registerSiteThemePreviewIpc } from "../../site-theme-preview-ipc.ts";
import type { createSiteThemePreviewSubscriptions } from "../../site-theme-preview.ts";
import { STORAGE_SHEET_ENABLED } from "../../contracts/storage-sheet.ts";
import { registerStorageSheetIpc, type StorageSheetRequired } from "../../storage/storage-sheet-ipc.ts";
import { speechHostFor } from "../speech-wiring.ts";
import type { createDesktopSiteUi } from "../desktop-site-ui.ts";
import type { createWindowRecovery } from "../windows/window-recovery.ts";
import { desktopPreferencesPath } from "../updates/updater-wiring.ts";
import { mountStorageSheet } from "./storage-sheet-binding.ts";

/** What the app-wide channels read: the sites home page, the sender checks and their targets. */
export interface AppWideIpcWiring {
  /** The sites home renderer's own file URL; only its exact page reaches the sites-home-only channels. */
  shellUrl: string;
  desktopReporter: ErrorReporter;
  desktopSiteUi: ReturnType<typeof createDesktopSiteUi>;
  recoverDesktopWindow: ReturnType<typeof createWindowRecovery<BrowserWindow>>;
  /** `main/index.ts`'s speech-channel sender check: a supervised site, attach mode's origin or the sites home page. */
  isShellPage: (required: { raw: string }) => boolean;
  openSitesHomeWindows: () => BrowserWindow[];
  saveMaximumLiveSiteViews: (required: { maximumLiveSiteViews: number }) => number;
  siteThemePreviews: ReturnType<typeof createSiteThemePreviewSubscriptions>;
  storageSheetDeps: () => StorageSheetRequired;
}

/** The IPC every boot mode's windows may call, registered before the mode split. */
export function registerAppWideIpc(wiring: AppWideIpcWiring, _optional = {}): void {
  const { shellUrl, desktopReporter, desktopSiteUi, recoverDesktopWindow, isShellPage, openSitesHomeWindows, saveMaximumLiveSiteViews, siteThemePreviews } = wiring;
  ipcMain.handle("assistant:run-finished", ({ sender }, failed: unknown) => {
    if (!isShellPage({ raw: sender.getURL() })) return false;
    return notifyRun({
      window: BrowserWindow.fromWebContents(sender.hostWebContents ?? sender),
      sender,
      supported: Notification.isSupported(),
      create: () => new Notification({ title: failed === true ? "Assistant could not finish" : "Assistant finished", silent: true }),
    });
  });
  desktopSiteUi.registerScreenIpc({ ipcMain });
  registerShellRecoveryIpc({ ipcMain, reporter: desktopReporter,
    isShellPage: ({ url }) => url === shellUrl,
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
    allowed: ({ sender }: { sender: WebContents }) => !sender.isDestroyed() && sender.getURL() === shellUrl,
    read: () => readMaximumLiveSiteViews({ preferencePath: desktopPreferencesPath() }),
    write: saveMaximumLiveSiteViews,
  });
  registerSiteThemePreviewIpc({ ipcMain, subscriptions: siteThemePreviews, reporter: desktopReporter,
    allowed: ({ sender }) => !sender.isDestroyed() && sender.getURL() === shellUrl,
  });
  // P11 ST-18a.T desktop Storage sheet — DARK: STORAGE_SHEET_ENABLED is false, so nothing is built or registered.
  mountStorageSheet({ enabled: STORAGE_SHEET_ENABLED, buildDeps: wiring.storageSheetDeps, register: registerStorageSheetIpc });
}
