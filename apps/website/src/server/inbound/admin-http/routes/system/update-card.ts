import { deferred } from "#src/contracts/core/deferred";
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import type { ToolExecutor } from "@jini-ai/daemon";
import { defineJsonRoute, err, ok, type RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { manualSteps } from "#src/features/site-update/hosted-runtime";
import type { RouteDeps } from "#src/server/routes/types";
import { mountAdminJsonRoute } from "../../admin-json-route-ports.js";
import type { OperatorPrincipalRecord } from "../../dev-auth.js";

type CardDeps = Pick<RouteDeps, "workspaceId" | "authorize" | "adminAssistantEnabled" | "siteUpdateRuntime">;
type Execute = ToolExecutor["execute"];

// The HTTP response carries the existing card. The executor stays parked until the normal
// principal-bound MCP UI callback answers it. Returning the card must not cancel that exchange.
export async function requestUpdateCard(execute: Execute, principalId: string, toVersion: string, reportError: (error: unknown) => void) {
  const emitted = deferred<object>();
  const finished = execute({
    principal: { id: principalId }, run: { id: "operator-session:" + randomUUID() },
    toolId: "site_update_apply", input: { toVersion },
  }, { emitSurface: async surface => { emitted.resolve({ state: "approval", surface }); } })
    .then(result => ({ state: result.status === "completed" ? "unchanged" : "unavailable" }))
    .catch(error => {
      reportError(error);
      return { state: "unavailable", steps: manualSteps };
    });
  return Promise.race([emitted.promise, finished]);
}

export function registerUpdateCard({ app, deps, errors, execute }: {
  app: Express; deps: CardDeps; errors: RouteErrorPorts; execute: Execute;
}) {
  const spec = defineJsonRoute<unknown, object, CardDeps, OperatorPrincipalRecord>({
    method: "post", path: "/api/admin/v1/workspaces/:workspaceId/system/site-update/request",
    parse: raw => ok({ value: raw.body }),
    async handle({ input, context, authorize }) {
      if (!context || !authorize) return err({ error: { code: "UNAUTHORIZED", message: "Sign in to request an update." } });
      await authorize({ permission: "system.write", entityType: "site-update" });
      const version = (input as { toVersion?: unknown } | null)?.toVersion;
      if (typeof version !== "string" || !version || Object.keys(input as object).length !== 1) {
        return err({ error: { code: "BAD_REQUEST", message: "Send only the version on offer." } });
      }
      if (!deps.adminAssistantEnabled || !deps.siteUpdateRuntime?.tick) return ok({ value: { state: "unavailable", steps: manualSteps } });
      return ok({ value: await requestUpdateCard(execute, context.id, version, error =>
        errors.reporter.record({ error, operation: "site.update.request", step: "Request update approval" })) });
    },
  });
  mountAdminJsonRoute({ app, deps, errors, spec }, { authorization: "direct",
    failure: { operation: "routes/system/site-update/request", code: "INTERNAL_ERROR" } });
}
