import type { Express } from "express";
import { mountJsonRoute, type JsonRouteSpec, type RouteDepsSource } from "@jini-ai/http-kit";
import type { OriginContext, RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { OperatorPrincipalRecord } from "./dev-auth.js";
import { adminBrowserWriteOrigin, registeringThroughAsyncRoute } from "../shared/admin-route-mount-support.js";
import { adminPortsFor, type AdminJsonRouteMountOptions, type AdminJsonRoutePortDeps, type RequestDepsMountOption } from "./admin-request-ports.js";
import { createPublicJsonRoutePorts, preflightReadHeaders, requireRouteErrors, routeAdapterFor, routeMountOptionsFor, type PublicRouteFailure } from "../shared/route-mount-support.js";

export { adminBrowserWriteOrigin, adminSameOriginWrites } from "../shared/admin-route-mount-support.js";
export { createPublicJsonRoutePorts, preflightReadHeaders, requireRouteErrors, routeAdapterFor, routeMountOptionsFor, type PublicRouteFailure } from "../shared/route-mount-support.js";
export {
  adminJsonRoutePorts, adminPortsFor, createAdminJsonRoutePorts,
  type AdminForbiddenArgs, type AdminJsonRouteMountOptions, type AdminJsonRoutePortDeps, type AdminMountPreflight,
  type AdminPreflightArgs, type AdminRouteAuthorization, type AdminWorkspaceRefusalArgs, type AdminWorkspaceRefusalReply, type RequestDepsMountOption,
} from "./admin-request-ports.js";

/** Mount a Jini admin route spec behind the admin ports. `deps` is the route's own small deps type
 * plus the two port fields — built from `RouteDeps` at registration, never passed whole.
 * `origin` replaces {@link adminBrowserWriteOrigin} as the policy for a `requireSameOrigin` spec; a spec
 * without that flag never consults it.
 * @returns Void; registers one endpoint.
 * @complexity O(1) setup; per request as `createAdminJsonRoutePorts`.
 */
export function mountAdminJsonRoute<Input, Output, Deps>(
  required: { app: Express; spec: Omit<JsonRouteSpec<Input, Output, Deps, OperatorPrincipalRecord>, "ports">; origin?: OriginContext; errors: RouteErrorPorts } & RouteDepsSource<Deps & AdminJsonRoutePortDeps>,
  optional: AdminJsonRouteMountOptions & RequestDepsMountOption<Deps & AdminJsonRoutePortDeps> = {},
): void {
  const { forwardRejection, bodyParsers, requestDeps, ...portOptions } = optional;
  const errors = requireRouteErrors({ path: required.spec.path, errors: required.errors });
  const adapter = routeAdapterFor({ origin: required.spec.requireSameOrigin ? required.origin ?? adminBrowserWriteOrigin : undefined, errors });
  const ports = adminPortsFor({ path: required.spec.path, options: portOptions, requireSameOrigin: required.spec.requireSameOrigin }, { reporter: errors.reporter });
  const app = forwardRejection || portOptions.forwardUncaughtErrors ? registeringThroughAsyncRoute({ app: required.app, method: required.spec.method }) : required.app;
  const readHeaders = preflightReadHeaders({ spec: required.spec, preflight: portOptions.preflight });
  mountJsonRoute<Input, Output, Deps & AdminJsonRoutePortDeps, OperatorPrincipalRecord>({ ...required, app, spec: { ...required.spec, ...readHeaders, ports }, ...adapter }, { ...routeMountOptionsFor({ bodyParsers, requestDeps }), preserveHostErrorRouting: true });
}

/** The public mounts' options: per-request host deps, and body parsers registered on THAT route only (http-kit's
 *  `bodyParsers`) — a webhook keeps its own `express.raw` (any content type, inflated, an empty body as an empty buffer). */
export type PublicRouteMountOptions<Deps> = RequestDepsMountOption<Deps> & Pick<AdminJsonRouteMountOptions, "bodyParsers">;

/** Mount a Jini public route spec behind the visitor ports (see `createPublicJsonRoutePorts`).
 * @returns Void; registers one endpoint.
 * @complexity O(1) setup.
 */
export function mountPublicJsonRoute<Input, Output, Deps extends object>(
  required: { app: Express; spec: Omit<JsonRouteSpec<Input, Output, Deps>, "ports">; deps: Deps; errors: RouteErrorPorts; failure: PublicRouteFailure; workspaceId?: string },
  optional: PublicRouteMountOptions<Deps> = {},
): void {
  // Only a `:workspaceId` path can name a foreign workspace; elsewhere the option is inert.
  const errors = requireRouteErrors({ path: required.spec.path, errors: required.errors });
  const workspaceId = required.spec.path.includes(":workspaceId") ? required.workspaceId : undefined;
  if (required.spec.requireSameOrigin) throw new Error(`public JSON route ${required.spec.path}: requireSameOrigin needs the host's origin context`);
  const adapter = routeAdapterFor({ origin: undefined, errors });
  mountJsonRoute<Input, Output, Deps>({ app: required.app, spec: { ...required.spec, ports: createPublicJsonRoutePorts({ ...required.failure, workspaceId }, { reporter: errors.reporter }) }, deps: required.deps, ...adapter }, { ...routeMountOptionsFor(optional), preserveHostErrorRouting: true });
}
