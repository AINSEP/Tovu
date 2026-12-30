import type { AdminExportRunSnapshot } from "@jini-ai/admin/core";
import { importExportApi } from "@/features/import-export/api/import-export-api";
import { trackAdminAction } from "@/lib/browser-telemetry";
import type { StaticExportPort } from "@jini-ai/core/contracts/site/deployment-admin";

/** The live implementation, as a module-level singleton — matches
 *  `deployment-overview-dependencies.hooks.ts`'s `defaultDeploymentOverviewPort`. */
export const defaultStaticExportPort: StaticExportPort = {
  async triggerSiteExport(_required, { options } = {}) {
    const run = await importExportApi.triggerSiteExport(options);
    trackAdminAction({ action: "static_export_requested" });
    return run;
  },
  getSiteExportStatus: () => importExportApi.getSiteExportStatus(),
};

/** An in-memory {@link StaticExportPort} for tests. `status` seeds the poll's answer; both calls
 *  default to resolving it (or calling it as a function, for a caller that wants a fresh value per
 *  call — e.g. simulating a run that finishes on its second poll) and can be overridden
 *  independently for a test that needs the trigger and the poll to diverge (e.g. a trigger that
 *  starts a run whose FIRST poll already reports it finished). */
export function createFakeStaticExportPort(
  { status }: { status: AdminExportRunSnapshot | (() => Promise<AdminExportRunSnapshot>) },
  options: Partial<StaticExportPort> = {},
): StaticExportPort {
  const resolve = () => (typeof status === "function" ? status() : Promise.resolve(status));
  return {
    triggerSiteExport: options.triggerSiteExport ?? resolve,
    getSiteExportStatus: options.getSiteExportStatus ?? resolve,
  };
}
