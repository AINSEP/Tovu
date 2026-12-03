import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { sendAdminFailure } from "#src/server/inbound/shared/admin-failure";
import { PluginInstallError } from "@jini-ai/plugins/host/node";
import { MAX_PLUGIN_ARCHIVE_BYTES } from "@jini-ai/plugins/host/node";
import { raw, type Express } from "express";
import { registerPluginInstallRoutes as registerInstall } from "@jini-ai/cms/admin-http/routes/plugins/install";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { mountAdminRawRoute } from "#src/server/inbound/admin-http/admin-raw-route-ports";
import { getAuthedPrincipal } from "#src/server/inbound/admin-http/admin-request-auth";
import type { PluginsRouteDeps } from "#src/server/runtime/composition/modules/plugins";
import { localPluginInstaller, type LocalInstallerDeps } from "#src/server/inbound/admin-http/routes/plugins/local-installer";

/** The deps the install routes read. */
export type PluginInstallRouteDeps = Pick<PluginsRouteDeps, "workspaceId" | "authorize" | "tracker"> & LocalInstallerDeps;

/** Both transports preserve the route's refusal ladder and the composed reporter. */
function installFailureOptions({ route, errors }: { route: Pick<Parameters<Parameters<typeof registerInstall>[0]["mountJson"]>[0], "failure">; errors: RouteErrorPorts }, _optional = {}) {
  return { failureWriter: ({ res, error }: { res: import("express").Response; error: unknown }) => route.failure({ error,
    principalId: () => getAuthedPrincipal(res).id,
    json: (body, status) => { res.status(status).json(body); },
    incident: (error, options) => { sendAdminFailure({ res, error, reporter: errors.reporter }, options); },
  }) };
}

/** Local sources are explicitly opt-in, even for admins. ZIP parsing follows authorization. */
export const registerPluginInstallRoutes = ({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: PluginInstallRouteDeps }, _optional: Record<string, never> = {}): void => registerInstall({
  mountJson: route => mountAdminJsonRoute({ errors, app, spec: route.spec,
    deps: { ...route.deps, workspaceId: deps.workspaceId, authorize: deps.authorize },
  }, installFailureOptions({ route, errors })),
  mountRaw: route => mountAdminRawRoute({ errors, app, spec: route.spec,
    depsForRequest: ({ req, res }) => ({ workspaceId: deps.workspaceId, authorize: deps.authorize,
      ...route.requestDeps({
        isZip: () => Boolean(req.is("application/zip")),
        parseZip: parser => new Promise<unknown>(resolve => parser(req, res, (error?: unknown) => resolve(error))),
        body: () => req.body,
        isBuffer: Buffer.isBuffer,
      }),
    }),
  }, installFailureOptions({ route, errors })),
  parserFactory: raw,
  // Both HTTP specs await this installer through its publication and compensation. The route
  // operation owns that whole await, so a nested tracker would count the same failure twice.
  installer: () => localPluginInstaller(deps),
  onInstalled: ({ actorId, pluginId }) => {
    void deps.tracker.capture({ name: "plugin_installed", userId: actorId }, { properties: { pluginId, pluginKind: "cms", source: "admin" } });
  },
  onFailure: ({ actorId, reasonClass }) => {
    void deps.tracker.capture({ name: "operation_failed", userId: actorId }, { properties: { operationKind: "plugin_install", reasonClass, surface: "admin", retryable: false } });
  },
  installError: PluginInstallError,
  operation: "routes/plugins/install",
  maxArchiveBytes: MAX_PLUGIN_ARCHIVE_BYTES,
  uploadLimitText: "ZIP exceeds the 32 MiB upload limit.",
});
