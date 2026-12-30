import { defineJsonRoute, ok, type RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";

import { readPublishHistory, type PublishHistoryRow } from "#src/features/deployments/index";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import type { OperatorPrincipalRecord } from "#src/server/inbound/admin-http/dev-auth";
import type { BootedBuild } from "#src/platform/db/repos/publish-history-repo";
import type { RouteDeps } from "#src/server/routes/types";

type AdminDeployHistoryDeps = Pick<RouteDeps, "workspaceId" | "authorize" | "publishHistoryStore">;
type HandlerDeps = Pick<RouteDeps, "workspaceId" | "publishHistoryStore"> & { commitSha?: string };

interface DeployHistory {
  deploys: PublishHistoryRow[];
  bootedBuilds: BootedBuild[];
  runningBuild?: { commitSha: string };
}

/** `GET .../system/deploy-history`: the app deploys this site has asked a host for, newest first,
 * and the builds that started serving. */
export const deployHistoryRoute = defineJsonRoute<object, DeployHistory, HandlerDeps, OperatorPrincipalRecord>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/system/deploy-history",
  parse: () => ok({ value: {} }),
  handle: async ({ authorize, deps }) => {
    if (!authorize) throw new Error("deploy-history route has no authorizer");
    await authorize({ permission: "system.read", entityType: "deployments" });
    const { publishHistoryStore: store, workspaceId, commitSha } = deps;
    const [deploys, bootedBuilds] = await Promise.all([
      readPublishHistory({ store, workspaceId }, { kind: "deploy" }),
      store.listBootedBuilds?.({ workspaceId }) ?? [],
    ]);
    return ok({ value: { deploys, bootedBuilds, ...(commitSha ? { runningBuild: { commitSha } } : {}) } });
  },
});

export function registerAdminDeployHistoryRoute({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: AdminDeployHistoryDeps }, { commitSha }: { commitSha?: string } = {}): void {
  mountAdminJsonRoute({ errors, app, spec: deployHistoryRoute, deps: { workspaceId: deps.workspaceId, authorize: deps.authorize, publishHistoryStore: deps.publishHistoryStore, commitSha } },
    { authorization: "direct", failure: { operation: "routes/system/deploy-history", code: "INTERNAL_ERROR" } });
}
