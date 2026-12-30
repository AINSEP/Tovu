import { orFallback } from "@jini-ai/core/errors/idioms";
import type { RouteDeps } from "#src/server/routes/types";
import { processBuildCommit } from "../composition/build-release.js";

/** Both serving entry points record the build once the site's listener is ready. */
export async function recordSiteDeployment({ deps }: { deps: Pick<RouteDeps, "workspaceId" | "publishHistoryStore" | "clock"> },
  { commitSha = processBuildCommit({}) }: { commitSha?: string } = {}): Promise<void> {
  if (!commitSha || !deps.publishHistoryStore.recordBootedBuild) return;
  await orFallback({
    work: async () => deps.publishHistoryStore.recordBootedBuild?.({
      workspaceId: deps.workspaceId, commitSha, publishedAt: new Date(deps.clock.nowMs()).toISOString(),
    }),
    fallback: undefined,
    step: "Record the running site deployment",
  }, { observe: () => console.warn("[boot] Could not record the running site deployment.") });
}
