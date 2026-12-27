/**
 * @file The shared-keys (owner store) controller and its start-up settle, bound to this launch's
 * profile, payload CLI and native dialogs. Extracted from `main/index.ts`; every decision lives in
 * `owner-store-ipc.ts` and `boot-steps.ts`, this module only binds them.
 */
import fs from "node:fs";
import { app, BrowserWindow, dialog, type MessageBoxOptions } from "electron";
import type { UpdateNotice } from "@jini-ai/desktop-host/electron/updates";
import type { CliMode } from "../../tovu-server.ts";
import { runOwnerStoreCli } from "../../owner-store-cli.ts";
import { createOwnerStoreController, disconnectConfirmation, importConfirmation, settleLegacyOwnerStore } from "../../owner-store-ipc.ts";
import { settleLegacyOwnerStoreOnStart as settleLegacyOwnerStoreOnStartIn } from "./boot-steps.ts";

type OwnerStorePorts = Parameters<typeof createOwnerStoreController>[0];

/** A native question parented to the focused app window when there is one; true for the first button. */
async function confirmOnAppWindow(options: MessageBoxOptions): Promise<boolean> {
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return response === 0;
}

/** Native open dialog for a legacy backup; never a renderer-supplied path. */
async function pickOwnerStoreBackup(): Promise<string | null> {
  const filters = [{ name: "Tovu shared keys backup", extensions: ["tovu-owner-backup"] }];
  const pick = await dialog.showOpenDialog({ title: "Import shared keys", filters, properties: ["openFile"] });
  return pick.canceled ? null : pick.filePaths[0] ?? null;
}

/** The owner-store controller and its start-up settle, bound once by the composition root. */
export function createDesktopOwnerStore(
  { repoRoot, cliMode, reporter, showNotice }: {
    repoRoot: string; cliMode: () => CliMode; reporter: NonNullable<OwnerStorePorts["reporter"]>; showNotice: (notice: UpdateNotice) => void;
  },
  _optional = {},
) {
  // Only the payload child opens project.db or a legacy owner.db. Electron chooses the profile
  // (Roaming on Windows) and the native backup picker; no path comes from the renderer.
  const runOwnerStore: OwnerStorePorts["run"] = (input) =>
    runOwnerStoreCli({ ...input, repoRoot, userDataDir: app.getPath("userData") }, { cliMode: cliMode() });
  const ownerStore = createOwnerStoreController({
    run: runOwnerStore, reporter,
    pickBackup: pickOwnerStoreBackup,
    confirmImport: ({ report }) => confirmOnAppWindow({ type: "question", buttons: ["Import", "Cancel"], defaultId: 0, cancelId: 1, ...importConfirmation({ report }) }),
    confirmDisconnect: ({ report }) => confirmOnAppWindow({ type: "warning", buttons: ["Disconnect everywhere", "Cancel"], defaultId: 1, cancelId: 1, ...disconnectConfirmation({ report }) }),
  });
  /** Desktop start: an empty legacy owner store (and its key, -wal, -shm) is deleted; one holding
   * keys is kept and the existing native notice says an import is available.
   */
  const settleLegacyOwnerStoreOnStart = (): void => {
    settleLegacyOwnerStoreOnStartIn({ userDataDir: app.getPath("userData"), settle: (input) => settleLegacyOwnerStore({ ...input, run: runOwnerStore }),
      removeFile: ({ filePath }) => fs.rmSync(filePath, { force: true }), showNotice, warn: ({ message }) => console.warn(message) })
      // Start-up cleanup only: a failure is logged, never fatal, and the next start settles again.
      .catch((failure: unknown) => console.warn(`tovu desktop: legacy owner store settle failed: ${failure instanceof Error ? failure.message : String(failure)}`));
  };
  return { ownerStore, settleLegacyOwnerStoreOnStart };
}
