import { failureReporterOf, sendAdminFailure } from "#src/server/inbound/shared/admin-failure";
/** Admin-only chart metadata and immutable bytes; installed/custom browser providers never enter this port. */
import type { Express } from "express";
import { chartProviderAsset, chartProviderMetadata } from "@jini-ai/cms/admin-http/routes/plugins/chart-providers";
import { CHART_TABLE_PROVIDER } from "@jini-ai/ui/charts";
import { ADMIN_ASSISTANT_PERMISSION } from "#src/assistant/index";
import { authorizeOrRespond } from "#src/server/inbound/admin-http/authorize-guard";
import { getAuthedPrincipal } from "#src/server/inbound/admin-http/admin-request-auth";
import type { RouteDeps } from "#src/server/routes/types";
import { rejectForeignWorkspace } from "#src/server/inbound/shared/route-guards";
type ChartRouteDeps = Pick<RouteDeps, "workspaceId" | "authorize" | "pluginRuntimeReady" | "siteTitleReady" | "browserProviders" | "chartProviderSnapshot">;

/** Register the authenticated chart bootstrap and exact admitted-asset lookup.
 * No route reads files, accepts an asset URL, or grants browser admission itself. The replies are the
 * Jini cms `chartProviderMetadata` / `chartProviderAsset` functions; this host adapter keeps the
 * `app.use(base, guard)` (pinned in the route table; unmatched sub-paths answer the guard's 401/403)
 * and the Express transport, and answers the fixed admin failure envelope.
 * @returns Void. Readiness/ledger failures produce the fixed admin 500 envelope.
 * @complexity O(p + a) per request for the admitted, compiled-in provider/asset list.
 * @example registerChartProviderRoutes({ app, deps });
 */
export function registerChartProviderRoutes(
  { app, deps }: { app: Express; deps: ChartRouteDeps }, _options: Record<string, never> = {},
): void {
  const base = "/api/admin/v1/workspaces/:workspaceId/chart-providers";
  // One guard covers metadata and assets, before either can disclose a provider or execute bytes.
  app.use(base, async (req, res, next) => {
    if (rejectForeignWorkspace({ req, res, workspaceId: deps.workspaceId })) return;
    try {
      const principal = getAuthedPrincipal(res);
      if (!(await authorizeOrRespond({ res, authorize: deps.authorize, params: { principalId: principal.id, permission: ADMIN_ASSISTANT_PERMISSION, workspaceId: deps.workspaceId } }))) return;
      await Promise.all([deps.pluginRuntimeReady, deps.siteTitleReady]);
      next();
    } catch (error) {
      sendAdminFailure({ res, error, reporter: failureReporterOf({ res }) }, { operation: "routes/plugins/chart-providers", code: "INTERNAL_ERROR" });
    }
  });
  app.get(base, async (_req, res) => {
    try {
      const reply = await chartProviderMetadata({ deps: { ...deps, coreSnapshot: { generation: "core", siteProvider: CHART_TABLE_PROVIDER, providers: [] } } });
      res.set(reply.headers).json(reply.body);
    } catch (error) {
      sendAdminFailure({ res, error, reporter: failureReporterOf({ res }) }, { operation: "routes/plugins/chart-providers", code: "INTERNAL_ERROR" });
    }
  });
  app.get(`${base}/assets/:pluginId/:version/:digest/:asset`, (req, res) => {
    const { pluginId, version, digest, asset: filename } = req.params;
    const reply = chartProviderAsset({ deps, params: { pluginId, version, digest, filename } });
    res.status(reply.status).set(reply.headers);
    if (reply.body instanceof Uint8Array) res.send(Buffer.from(reply.body));
    else res.json(reply.body);
  });
}
