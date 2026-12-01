import express from "express";
import type { BoundFailurePorts } from "#src/server/inbound/shared/admin-failure";
import { registerPublishContentImportRoutes } from "#src/server/runtime/composition/modules/publish-content-import";
import { registerPublishContentPeerRoutes, registerPublishContentPeerTransportRoutes } from "#src/server/runtime/composition/modules/publish-content-transport";
import { registerAgentPluginInstallRoute } from "#src/server/runtime/composition/modules/agent-plugin-install-route";
import { registerAdminSettingsListDefinitionsRoute } from "#src/server/runtime/composition/modules/settings";
import { registerAdminMediaReplaceRoute } from "#src/server/runtime/composition/modules/media";
import { createRouteIncidentReporter } from "./route-incident-reporter.js";
import { dispatchJsonRequest } from "./in-process-http.js";

type Surface = "import" | "installation" | "peers" | "settings" | "media";
const ROUTES = {
  import: { register: registerPublishContentImportRoutes, method: "GET", path: "publish-content/runs/run" },
  installation: { register: registerAgentPluginInstallRoute, method: "POST", path: "agent-plugins/install/zip" },
  peers: { register: registerPublishContentPeerTransportRoutes, method: "POST", path: "publish-content/peers/peer/push/plan" },
  settings: { register: registerAdminSettingsListDefinitionsRoute, method: "GET", path: "settings/definitions" },
  media: { register: registerAdminMediaReplaceRoute, method: "POST", path: "media/asset/replace" },
};

/** Exercise the registered host error path with a throwing port, without recreating its response mapper.
 * Import failures originate inside the status read so its typed refusal ladder also runs. */
export async function dispatchMountedAdminError(
  { surface, error, signedIn = true, method, path }: { surface: Surface; error: unknown; signedIn?: boolean; method?: string; path?: string },
  { reporter }: BoundFailurePorts,
): Promise<{ status: number; body: any }> {
  const row = ROUTES[surface];
  const app = express();
  app.use((_req, res, next) => {
    if (signedIn) res.locals.principal = { id: "owner" };
    res.locals.authCredentialKind = "session";
    res.locals.failureReporter = reporter;
    next();
  });
  const fail = async () => { throw error; };
  const deps = { workspaceId: "ws", authorize: surface === "import" ? async () => ({ allowed: true, reason: "test" }) : fail,
    publishContentRunRepo: { findById: fail }, clock: { nowIso: () => "2026-11-04T12:00:00Z" }, idGen: { newId: () => "id" },
  };
  const register = surface === "peers" && method === "GET" ? registerPublishContentPeerRoutes : row.register;
  const errors = createRouteIncidentReporter().errors;
  register({ app, errors: { ...errors, reporter: { ...errors.reporter, record: (required, optional) => reporter.record(required, optional) } }, deps: deps as never });
  return dispatchJsonRequest(app, method ?? row.method, `/api/admin/v1/workspaces/ws/${path ?? row.path}`, {});
}
