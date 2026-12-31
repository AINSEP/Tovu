/**
 * @file The desktop Storage sheet's main-process ports, bound to this launch's profile storage,
 * payload CLI and open sites. Extracted from `main/index.ts`, which hands
 * {@link desktopStorageSheetDeps} to `mountStorageSheet` (dark while `STORAGE_SHEET_ENABLED` is false).
 */
import fs from "node:fs";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { app, dialog, ipcMain, shell, type WebContents } from "electron";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { removeAmbiguousPartition } from "@jini-ai/desktop-host/electron/partitions";
import type { ChildTransitions, KeyedSerializer } from "@jini-ai/sidecar/supervisor";
import { buildCliEnv, buildCliSpawnPlan, type CliMode } from "../../tovu-server.ts";
import type { StorageSheetRequired, StorageTarget } from "../../storage/storage-sheet-ipc.ts";
import { createStorageItemIds } from "../../storage/storage-item-ids.ts";
import { readProjectsFile, sitesFilePath } from "../../tracked-sites.ts";
import { bindStorageSignInRemoval, storageConfirmDialog } from "./storage-sheet-binding.ts";
import { bindStorageSheetSources } from "./storage-sheet-sources.ts";
import { isSitesHomeMainFrame } from "./sites-home-sender.ts";
import { nodePartitionPassFs } from "./desktop-partition-pass.ts";
import { newPartitionToken, type ProfileStorage } from "./profile-storage.ts";
import type { OpenSites } from "./open-site-types.ts";

/** The launch's singletons the Storage sheet reads, built once by the composition root. */
export interface StorageSheetWiring {
  runningLease: (required: { dir: string }) => object | null;
  shellUrl: string;
  payloadRoot: string;
  cliMode: () => CliMode;
  desktopReporter: ErrorReporter;
  storage: Pick<ProfileStorage, "desktopPartitions" | "desktopRetirement" | "cacheMeasure">;
  openSites: OpenSites;
  siteTransitions: ChildTransitions;
  serializer: KeyedSerializer;
}

/**
 * The Storage sheet's main-process ports. Bound for real: the exact sites-home sender, the owner
 * confirm dialog, main-held IDs, sign-in removal through the boot pass's own interlock, ledger and fs,
 * and (`storage-sheet-sources.ts`) the strict tracked/dismissed list, the J3 inventory over the boot
 * pass's claim sources, the capped CLI report, tree measuring, labels and dismissed-folder OS Trash
 * under the per-folder add/open serializer. NOT YET BOUND, failing closed: T7 tidy capabilities.
 */
export function desktopStorageSheetDeps(wiring: StorageSheetWiring, _optionalArgs = {}): StorageSheetRequired {
  const { shellUrl, payloadRoot, cliMode, desktopReporter, storage: { desktopPartitions, desktopRetirement, cacheMeasure }, openSites, siteTransitions, serializer } = wiring;
  return {
    ipcMain,
    allowedSender: ({ sender }) => isSitesHomeMainFrame({ sender: sender as unknown as WebContents, shellUrl }),
    removePartition: bindStorageSignInRemoval({ removeAmbiguousPartition, interlock: desktopPartitions, ledger: desktopRetirement.ledger,
      fs: nodePartitionPassFs({ fs }), root: { isManaged: desktopPartitions.isManaged }, newToken: newPartitionToken }),
    confirmDialog: async (input) => (await dialog.showMessageBox(storageConfirmDialog(input))).response === 1,
    itemIds: createStorageItemIds<StorageTarget>({ randomId: () => randomBytes(16).toString("hex"), now: () => Date.now() }),
    reportError: ({ where, error }) => desktopReporter.record({ error, operation: `desktop.storage.${where}`, step: "Use the Storage sheet" }),
    now: () => new Date(),
    ...bindStorageSheetSources({
      projectsPath: sitesFilePath({ userDataDir: app.getPath("userData") }), readProjects: readProjectsFile, ledger: desktopRetirement.ledger, measure: cacheMeasure,
      partitions: { sessionDataDir: app.getPath("sessionData"), fs: nodePartitionPassFs({ fs }), isManaged: desktopPartitions.isManaged, readClaims: desktopPartitions.readClaims },
      cli: { planFor: ({ cliArgs }) => buildCliSpawnPlan({ repoRoot: payloadRoot, cliMode: cliMode(), cliArgs: [...cliArgs] }),
        spawn: ({ command, args }) => spawn(command, [...args], { env: buildCliEnv({}, { warn: () => {} }), stdio: ["ignore", "pipe", "ignore"] }) },
      trash: { protectedRoots: [payloadRoot, app.getAppPath(), app.getPath("userData"), app.getPath("sessionData")],
        fs: { lstat: (target) => fs.promises.lstat(target), realpath: (target) => fs.promises.realpath(target) },
        runningLease: wiring.runningLease,
        siteActivity: ({ dir }) => (openSites.get(dir) ? "live" : siteTransitions.get({ key: dir }) ?? "idle"),
        withAddOpenFence: ({ dir, run }) => serializer.run({ key: dir, fn: run }), trashItem: (target) => shell.trashItem(target) },
    }),
    tidyActions: async () => [],
  };
}
