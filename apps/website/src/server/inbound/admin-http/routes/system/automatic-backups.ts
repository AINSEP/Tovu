import { defineJsonRoute, ok, err, type RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { PUSH_PERMISSION } from "@jini-ai/devops/backup/site/backup-service";
import type { Express } from "express";
import { policy } from "#src/features/site-backup/automatic/schedule";
import { backupService } from "#src/features/site-backup/automatic/storage";
import type { RouteDeps } from "#src/server/routes/types";
import { mountAdminJsonRoute } from "../../admin-json-route-ports.js";
import type { OperatorPrincipalRecord } from "../../dev-auth.js";

const base = "/api/admin/v1/workspaces/:workspaceId/site-backups/automatic";
const endpoints = [["get", ""], ["put", ""], ["post", "/verify"], ["post", "/acknowledge"]] as const;

export function registerAutomaticBackups({ app, deps, errors }: { app: Express; deps: RouteDeps; errors: RouteErrorPorts }) {
  for (const [method, suffix] of endpoints) {
    const spec = defineJsonRoute<unknown, object, RouteDeps, OperatorPrincipalRecord>({
      method, path: base + suffix,
      parse: raw => ok({ value: raw.body }),
      async handle({ authorize, deps: current, input }) {
        if (!authorize) throw new Error("Missing backup authorizer.");
        await authorize({ permission: method === "get" ? "backup.read" : PUSH_PERMISSION, entityType: "site-backup" });
        const service = backupService(current, error => errors.reporter.record({ error, operation: "site.backup.verify", step: "Verify automatic backup" }));
        if (!service) return ok({ value: { state: "unavailable" } });
        return perform(service, method, suffix, input);
      },
    });
    mountAdminJsonRoute({ app, deps, errors, spec }, { authorization: "direct",
      failure: { operation: "routes/system/automatic-backups", code: "INTERNAL_ERROR" } });
  }
}

async function perform(service: NonNullable<ReturnType<typeof backupService>>, method: string, suffix: string, input: unknown) {
  if (method === "get") return ok({ value: service.status() });
  if (suffix === "/verify") return ok({ value: await service.verify() });
  if (suffix === "/acknowledge") {
    const id = (input as { id?: unknown } | null)?.id;
    if (typeof id === "string") return ok({ value: service.acknowledge(id) });
    return err({ error: { code: "BAD_REQUEST", message: "Include the notice ID." } });
  }
  const next = policy(input);
  if (!next) return err({ error: { code: "BAD_REQUEST", message: "Choose off, daily or hourly and at least one retention period." } });
  return ok({ value: service.configure(next) });
}
