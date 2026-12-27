import { defineJsonRoute, ok, type RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";

import { readPublishHistory, type PublishHistoryRow } from "#src/features/deployments/publish-history-read";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import type { OperatorPrincipalRecord } from "#src/server/inbound/admin-http/dev-auth";
import type { RouteDeps } from "#src/server/routes/types";

type AdminDeployHistoryDeps = Pick<RouteDeps, "workspaceId" | "authorize" | "publishHistoryStore">;
type HandlerDeps = Pick<RouteDeps, "workspaceId" | "publishHistoryStore">;

/** `GET .../system/deploy-history`: the app deploys this site has asked a host for, newest first. */
export const deployHistoryRoute = defineJsonRoute<object, { deploys: PublishHistoryRow[] }, HandlerDeps, OperatorPrincipalRecord>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/system/deploy-history",
  parse: () => ok({ value: {} }),
  handle: async ({ authorize, deps }) => {
    if (!authorize) throw new Error("deploy-history route has no authorizer");
    await authorize({ permission: "system.read", entityType: "deployments" });
    return ok({ value: { deploys: await readPublishHistory({ store: deps.publishHistoryStore, workspaceId: deps.workspaceId }, { kind: "deploy" }) } });
  },
});

export function registerAdminDeployHistoryRoute({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: AdminDeployHistoryDeps }, _optional: Record<string, never> = {}): void {
  mountAdminJsonRoute({ errors, app, spec: deployHistoryRoute, deps: { workspaceId: deps.workspaceId, authorize: deps.authorize, publishHistoryStore: deps.publishHistoryStore } },
    { authorization: "direct", failure: { operation: "routes/system/deploy-history", code: "INTERNAL_ERROR" } });
}
