import type { AdminPublishRunSnapshot, AdminPublishTargetDescriptor, AdminStaticPublishConfig, AdminStaticPublishPreview } from "@jini-ai/admin/deployment/api/deployment-api.types";
import { trackAdminAction } from "@/lib/browser-telemetry";
import { deploymentApi } from "@/features/deployment/deployment-host-ports";
import type { StaticPublishPort } from "@jini-ai/core/contracts/site/deployment-admin";

type DeploymentStaticPublishPort = StaticPublishPort<
  AdminPublishTargetDescriptor,
  AdminStaticPublishConfig,
  AdminStaticPublishPreview,
  AdminPublishRunSnapshot
>;

/** The live implementation, as a module-level singleton — matches
 *  `static-export-dependencies.hooks.ts`'s `defaultStaticExportPort`. */
export const defaultStaticPublishPort: DeploymentStaticPublishPort = {
  listPublishTargets: () => deploymentApi.getPublishTargets(),
  async getPublishPreview(config, _options = {}) {
    const preview = await deploymentApi.getPublishPreview(config);
    trackAdminAction({ action: "publish_preview_requested" });
    return preview;
  },
  async triggerPublish(input, _options = {}) {
    const run = await deploymentApi.triggerPublish(input);
    trackAdminAction({ action: "static_publish_requested" });
    return run;
  },
  getPublishStatus: () => deploymentApi.getPublishStatus(),
};

/** An in-memory {@link StaticPublishPort} for tests. Each of the four calls defaults to a neutral,
 *  overridable stub — unlike `createFakeStaticExportPort`'s single shared seed, this port has no one
 *  value that naturally serves all three (a preview and a run snapshot are unrelated shapes), so a
 *  test supplies exactly the ones it exercises. */
export function createFakeStaticPublishPort(
  overrides: Partial<DeploymentStaticPublishPort> = {},
): DeploymentStaticPublishPort {
  const idlePreview: AdminStaticPublishPreview = {
    target: "example-host",
    valid: false,
    validationError: null,
    basePath: null,
    credentialsConfigured: false,
    credentialGuidance: null,
    willInjectNojekyll: false,
  };
  const idleRun: AdminPublishRunSnapshot = { status: "idle", startedAtIso: null, finishedAtIso: null, target: null };
  return {
    listPublishTargets: overrides.listPublishTargets ?? (() => Promise.resolve([])),
    getPublishPreview: overrides.getPublishPreview ?? (() => Promise.resolve(idlePreview)),
    triggerPublish: overrides.triggerPublish ?? (() => Promise.resolve({ ...idleRun, status: "running" })),
    getPublishStatus: overrides.getPublishStatus ?? (() => Promise.resolve(idleRun)),
  };
}
