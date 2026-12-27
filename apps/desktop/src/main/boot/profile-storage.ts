/**
 * @file The profile's partition interlock, sign-in retirement ledger, cache-only maintenance and boot
 * partition pass, bound to this launch's canonical `userData`/`sessionData`. Extracted from
 * `main/index.ts`, which calls {@link bindProfileStorage} at module load: after the profile folder is
 * settled and before `app.whenReady()`, so the holder registration below still precedes every window,
 * guest and session.
 */
import fs from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { hostname as osHostname } from "node:os";
import { app, session } from "electron";
import { withFileLock } from "@jini-ai/platform/fs";
import { readBootIdentity } from "@jini-ai/platform/fs/file-lock";
import { presenceClaimSource, runPartitionPass, type PartitionMaintenance } from "@jini-ai/desktop-host/electron/partitions";
import { presenceDirPath } from "@jini-ai/desktop-host/shell/instance-presence";
import { bindDesktopRetirement } from "../../site-retirement.ts";
import { desktopJsonFile } from "../../durable-json-file.ts";
import { sitePartition } from "../../desktop-auth.ts";
import { sitesFilePath } from "../../tracked-sites.ts";
import { bindDesktopPartitions, nodePartitionFs } from "../../desktop-partition-lock.ts";
import { nodePartitionPassFs, runDesktopPartitionPass, type DesktopPartitionPassRun } from "./desktop-partition-pass.ts";
import { bindDesktopCachePolicy, bindDesktopCodeCache, desktopCacheMaintenance, desktopMaintenanceMarker, evidenceForElectron, measureTreeBytes, nodeCacheFs, PACKAGED_CACHE_EVIDENCE } from "./desktop-cache-policy.ts";
import { startPeriodicWork } from "./periodic-work.ts";
import { desktopLaunchMode } from "../updates/product-telemetry-boot.ts";

/** Signal-zero liveness; EPERM means alive under another user, so only ESRCH reads as gone. */
function isPidAlive({ pid }: { pid: number }): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/** Ledger records carry the partition folder name, so the `persist:` scheme is dropped here. */
const retiredFolder = (partition: string) => partition.replace(/^persist:/, "");

/** Hex tokens: Jini recognises an aside folder by `<partition>.<hex>`. */
export const newPartitionToken = () => randomBytes(16).toString("hex");

type DesktopRetirement = ReturnType<typeof bindDesktopRetirement>;
export type DesktopPartitions = ReturnType<typeof bindDesktopPartitions<Electron.Session>>;
type OpenMaintenance = Parameters<typeof bindDesktopPartitions<Electron.Session>>[0]["openMaintenance"];

/** The profile partition interlock, bound to the canonical `userData`/`sessionData`. */
function bindProfilePartitions(
  { desktopRetirement, listSiteDirs, openMaintenance }: { desktopRetirement: DesktopRetirement; listSiteDirs: () => string[]; openMaintenance: OpenMaintenance },
  _optional = {},
): DesktopPartitions {
  return bindDesktopPartitions<Electron.Session>({
    app: { getPath: (name) => app.getPath(name) }, session,
    fs: nodePartitionFs({ fs }), fileLock: { withFileLock },
    clock: { mono: () => performance.now(), now: () => Date.now() },
    // The registered holder must stay live even when no window is visible.
    scheduler: { sleep: ({ ms }) => new Promise((resolve) => setTimeout(resolve, ms)), every: startPeriodicWork },
    process: { pid: process.pid, bootId: readBootIdentity({})?.id ?? "unknown-boot", hostname: osHostname(),
      isAlive: isPidAlive,
      newToken: newPartitionToken },
    projectsPath: sitesFilePath({ userDataDir: app.getPath("userData") }),
    catalog: { listSiteDirs },
    instances: [presenceClaimSource({ directory: presenceDirPath({ userDataDir: app.getPath("userData") }),
      fs: { readdirSync: ({ path: dir }) => fs.readdirSync(dir), readFileSync: ({ path: file, encoding }) => fs.readFileSync(file, encoding) }, liveness: isPidAlive })],
    retirement: {
      invalidate: async ({ partition, reason }) => { desktopRetirement.port.invalidate({ partition: retiredFolder(partition), reason }, {}); },
      invalidateSync: ({ partition, reason }) => { desktopRetirement.port.invalidate({ partition: retiredFolder(partition), reason }, {}); },
    },
    openMaintenance,
    log: ({ event, partition, detail }) => console.warn(`[partitions] ${event}${partition ? ` ${partition}` : ""}${detail ? `: ${detail}` : ""}`),
  });
}

/**
 * Cache-only partition maintenance (ST-1/ST-3), per profile, bound before `ready` so the cache switch
 * can apply. Gated on packaged evidence for this exact Electron build; none ships, so it enables nothing.
 */
function bindProfileCacheMaintenance({ desktopPartitions }: { desktopPartitions: DesktopPartitions }, _optional = {}) {
  const cacheEvidence = evidenceForElectron({ records: PACKAGED_CACHE_EVIDENCE, electronVersion: process.versions.electron, platform: process.platform });
  const cacheMarker = desktopMaintenanceMarker({ userDataDir: app.getPath("userData"), fs });
  const cacheInterlock = { readHoldersStrict: desktopPartitions.readHoldersStrict, newToken: desktopPartitions.newToken, isManaged: desktopPartitions.isManaged,
    clock: { sleep: ({ ms }: { ms: number }) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); }) } };
  const cacheMeasure = ({ path: dir }: { path: string }) => measureTreeBytes({ fs, path: dir });
  const desktopCacheHooks = desktopCacheMaintenance({
    cache: bindDesktopCachePolicy({ app, evidenceForBundledElectron: () => cacheEvidence, interlock: cacheInterlock, marker: cacheMarker, fs: nodeCacheFs({ fs }), measure: cacheMeasure }),
    codeCache: bindDesktopCodeCache({ appVersion: app.getVersion(), argv: process.argv, launchMode: desktopLaunchMode, evidence: cacheEvidence, interlock: cacheInterlock,
      marker: cacheMarker, fs: nodeCacheFs({ fs }), measure: cacheMeasure, sessionDataDir: app.getPath("sessionData") }),
  });
  return { cacheEvidence, cacheMeasure, desktopCacheHooks };
}

/**
 * Bind the profile's storage, in the order the shell relies on: the retirement ledger, then the
 * partition interlock (registered synchronously here, before `ready` and before any window, guest or
 * session exists), then the cache maintenance the interlock opens. `listSiteDirs` is read lazily: the
 * shared-sites catalog is constructed after this runs.
 */
export function bindProfileStorage({ listSiteDirs }: { listSiteDirs: () => string[] }, _optional = {}) {
  // One retirement ledger per profile (ST-2b): the erase arm appends to it and the interlock invalidates
  // a pending record when its partition is acquired or tracked again. A second instance over the same
  // file could act on a stale in-memory copy, so both sides share this binding.
  const desktopRetirement = bindDesktopRetirement({ userDataDir: app.getPath("userData"), sessionDataDir: app.getPath("sessionData"),
    eraseVersion: app.getVersion(), partitionFor: sitePartition, fs, clock: Date, id: randomUUID, durableJsonFor: desktopJsonFile });
  // The profile partition interlock, bound to the canonical `userData`/`sessionData` just resolved
  // above, and registered synchronously here, before `ready` and before any window, guest or session
  // exists (ALGO §24 ST-2a): an unregistered process never holds a partition, so a sibling's
  // next-start pass cannot miss one. Registration failure is logged; every open is then refused.
  const desktopPartitions = bindProfilePartitions({ desktopRetirement, listSiteDirs, openMaintenance: (input) => desktopCacheHooks.open(input) });
  { const registered = desktopPartitions.registerHolder(); if (registered.state === "failed") console.error(`[partitions] holder registration failed: ${registered.reason}`); }
  const { cacheEvidence, cacheMeasure, desktopCacheHooks } = bindProfileCacheMaintenance({ desktopPartitions });
  /**
   * The boot partition pass's cache hooks (ST-2c seam): the one-time and update cache clears (ST-1.T then
   * ST-3.T) run per partition inside the pass's writer fence. Packaged evidence gates each one, and with no
   * GO record for the bundled Electron every entry is a no-op, so this list never touches login state.
   */
  const bootPartitionMaintenance: readonly PartitionMaintenance[] = [desktopCacheHooks.boot];
  /** This profile boot's partition pass, retained so desktop Storage (ST-18a) can read `lastReport()`. */
  let desktopPartitionPass: DesktopPartitionPassRun | null = null;
  /** The ST-2c next-start pass for this profile — `runDesktopBoot` calls it once. */
  async function runPartitionPassOnBoot(): Promise<void> {
    desktopPartitionPass = await runDesktopPartitionPass({
      partitionPass: runPartitionPass, claims: desktopPartitions, ledger: desktopRetirement.ledger,
      fs: nodePartitionPassFs({ fs }), root: { isManaged: desktopPartitions.isManaged }, maintenance: bootPartitionMaintenance,
      log: ({ event, detail }) => console.warn(`[partitions] ${event}${detail ? `: ${detail}` : ""}`),
      mono: () => performance.now(), scheduler: { sleep: ({ ms }) => new Promise((resolve) => setTimeout(resolve, ms)) },
      newToken: newPartitionToken,
    });
  }
  return { desktopRetirement, desktopPartitions, cacheEvidence, cacheMeasure, runPartitionPassOnBoot, lastPartitionPass: () => desktopPartitionPass };
}
export type ProfileStorage = ReturnType<typeof bindProfileStorage>;
