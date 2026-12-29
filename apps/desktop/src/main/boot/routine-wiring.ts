/**
 * @file Desktop routines on ready, bound to the launch's shared-sites inventory, open sites and
 * withdrawals. Extracted from `main/index.ts`; the decisions live in `routine-desktop.ts` and
 * `routine-sites.ts`.
 */
import { open as openFileHandle } from "node:fs/promises";
import { powerMonitor } from "electron";
import type { KeyedSerializer } from "@jini-ai/sidecar/supervisor";
import { ROUTINES_RELEASE_ENABLED } from "@tovu/contracts/routines";
import { startRoutineSiteInBackground } from "../../project-ipc.server.ts";
import type { createSitesWorkspace } from "../../shared-sites.ts";
import { armDesktopRoutines } from "./routine-desktop.ts";
import { createRoutineBeaconReader, type createRoutineWithdrawals } from "./routine-sites.ts";
import type { createDesktopSiteServing } from "./site-serving-wiring.ts";
import type { SitesHomeCtx } from "./project-deps-wiring.ts";
import type { OpenSites } from "./open-site-types.ts";

/** The launch's singletons routines read on ready. */
export interface RoutineWiring {
  sharedSites: ReturnType<typeof createSitesWorkspace>;
  openSites: OpenSites;
  serializer: KeyedSerializer;
  routineWithdrawals: ReturnType<typeof createRoutineWithdrawals>;
  siteBackend: ReturnType<typeof createDesktopSiteServing>["siteBackend"];
  sitesHomeCtx: () => SitesHomeCtx;
}

/** The registered inventory, read through the same workspace metadata the child uses for its content path. */
function registeredSiteRow({ siteDir, sharedSites }: { siteDir: string; sharedSites: RoutineWiring["sharedSites"] }, _optionalArgs = {}) {
  const row = sharedSites.registry({}).list({}).find((entry) => entry.path === siteDir);
  if (row === undefined) throw new Error(`site is no longer registered: ${siteDir}`);
  return row;
}

/** Desktop ready: start registered sites with enabled routines and relay `resume` to owned children (P3-T1b.T).
 *  Answers the disposer `before-quit` calls to remove the resume listener and its debounce. */
export function armRoutinesOnReady(wiring: RoutineWiring, _optionalArgs = {}): () => void {
  const { sharedSites, openSites, serializer, routineWithdrawals, siteBackend, sitesHomeCtx } = wiring;
  const armed = armDesktopRoutines({
    releaseEnabled: ROUTINES_RELEASE_ENABLED,
    registeredSites: async () => sharedSites.registry({}).list({}).map((entry) => ({ siteDir: entry.path })),
    readBeacon: createRoutineBeaconReader({ fs: { open: (filePath, flags) => openFileHandle(filePath, flags) },
      resolveContentDbPath: async ({ siteDir }) => sharedSites.databasePath({ dir: siteDir, id: registeredSiteRow({ siteDir, sharedSites }).id, filename: "content.db" }) }),
    backgroundStart: ({ siteDir }) => startRoutineSiteInBackground({ siteDir, deps: { serializer, openSites, routineWithdrawals, ctx: sitesHomeCtx(),
      openSiteServer: siteBackend.openSiteServer } }),
    isRunning: ({ siteDir }) => openSites.get(siteDir) !== undefined || Boolean(sharedSites.running({ path: siteDir }).read({})),
    isWithdrawn: routineWithdrawals.isWithdrawn,
    powerMonitor,
    ownedRunningSites: () => [...openSites.values()].map((entry) => ({ siteDir: entry.siteDir, owned: entry.server.external !== true,
      ...(entry.server.sendRoutineReconcile ? { sendRoutineReconcile: entry.server.sendRoutineReconcile.bind(entry.server) } : {}) })),
    timers: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout) },
    log: (entry) => console.warn("[tovu-desktop] routines:", entry),
  });
  void armed.booted.catch((error: unknown) => console.warn("[tovu-desktop] routines: background start failed", error));
  return armed.dispose;
}
