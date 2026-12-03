/** Tovu's session, publish-grant and incident bindings for Jini's framework-neutral admin policy. */
import type { Request, RequestHandler, Response } from 'express';
import { RouteRefusalError } from '@jini-ai/core/errors/route-refusal';
import type { RouteMountOptions } from '@jini-ai/http-kit';
import { bindAdminRequestPorts, type AdminJsonRouteMountOptions as MountOptions, type AdminJsonRoutePortDeps, type AdminRouteAuthorization } from '@jini-ai/http-kit/admin/request-ports';
import { markTerminalResponse, wasAdmittedInRequest } from '#src/server/inbound/shared/request-admissions';
import { failureReporterOf, adminFailureResponse, sendAdminFailure, type FailureOptions } from '#src/server/inbound/shared/admin-failure';
import { getAuthedPrincipal, MISSING_ADMIN_PRINCIPAL, permissionForbiddenBody } from './admin-request-auth.js';
import type { OperatorPrincipalRecord } from './dev-auth.js';
import { recordAdminRequestFacts, refuseUnlessSessionCredential } from './admin-request-facts.js';
import { routeRequestFactsFor, writeRefusal, writeReturnedFailure } from '../shared/route-mount-support.js';
import { getPublishTrustContext, publishTrustAuthorizeFor } from './publish-trust-auth.js';

export type TovuAdminHostTypes = { response: Response; request: Request; principal: OperatorPrincipalRecord; failure: FailureOptions; bodyParser: RequestHandler };
export type AdminJsonRouteMountOptions = MountOptions<TovuAdminHostTypes>;
/** Express request deps stay at the host's mount boundary. */
export interface RequestDepsMountOption<Deps> { requestDeps?: RouteMountOptions<Deps>['requestDeps'] }

/** Capture workspace at mount time, but invoke the current authorizer on its original receiver. */
export function adminRoutePortDeps({ deps }: { deps: AdminJsonRoutePortDeps }, _optional: Record<string, never> = {}): AdminJsonRoutePortDeps {
  return { workspaceId: deps.workspaceId, authorize: (params) => deps.authorize(params) };
}

/** These CMS routes historically omitted entity type; forwarding it could admit scoped grants. */
export function adminRoutePortsWithoutEntityType({ deps }: { deps: AdminJsonRoutePortDeps }, _optional: Record<string, never> = {}): AdminJsonRoutePortDeps {
  return { workspaceId: deps.workspaceId, authorize: ({ entityType: _entityType, ...params }) => deps.authorize(params) };
}

/** Plugin and peer-transport checks historically authorized only principal, permission and workspace. */
export function adminRoutePortsWithoutEntity({ deps }: { deps: AdminJsonRoutePortDeps }, _optional: Record<string, never> = {}): AdminJsonRoutePortDeps {
  return { workspaceId: deps.workspaceId, authorize: ({ entityType: _entityType, entityId: _entityId, ...params }) => deps.authorize(params) };
}

/** Database mounts read both fields at request time, including workspace swaps after registration. */
export function withRequestTimePorts<T extends object>(
  required: { deps: AdminJsonRoutePortDeps; own: T },
  _optional: Record<string, never> = {},
): T & AdminJsonRoutePortDeps {
  return Object.defineProperties(required.own, {
    workspaceId: { enumerable: true, get: () => required.deps.workspaceId },
    authorize: { enumerable: true, get: () => required.deps.authorize },
  }) as T & AdminJsonRoutePortDeps;
}

/** Bind the host failure contract while each route chooses its authorization mode explicitly. */
export function adminRouteMountOptions(
  { operation, authorization }: { operation: string; authorization: AdminRouteAuthorization },
  { message, ...options }: Pick<FailureOptions, "message"> & Omit<AdminJsonRouteMountOptions, "authorization" | "failure"> = {},
): AdminJsonRouteMountOptions {
  return { authorization, failure: { operation, code: "INTERNAL_ERROR", ...(message === undefined ? {} : { message }) }, ...options };
}

export const { createAdminJsonRoutePorts, adminJsonRoutePorts, adminPortsFor } = bindAdminRequestPorts<TovuAdminHostTypes>({ host: {
  // Paths without :workspaceId are deployment-level and never ran rejectForeignWorkspace.
  isWorkspaceScoped: ({ path }, _optional = {}) => path.includes(':workspaceId'),
  requestedWorkspaceId: ({ raw }, _optional = {}) => raw.params.workspaceId,
  defaultWorkspaceRefusal: (_required, _optional = {}) => ({ status: 404, body: { error: 'workspace was not found' } }),
  refusal: ({ reply }) => new RouteRefusalError(reply),
  refusalFor: ({ error }) => error instanceof RouteRefusalError ? error : undefined,
  hasPrincipal: ({ res }) => Boolean(res.locals.principal),
  getPrincipal: ({ res }) => getAuthedPrincipal(res),
  recordFacts: recordAdminRequestFacts,
  requireSession: refuseUnlessSessionCredential,
  grantAuthorize: ({ res }) => { const trust = getPublishTrustContext(res); return trust ? publishTrustAuthorizeFor(trust) : undefined; },
  writeWorkspaceRefusal: ({ res, reply }) => { if (reply.body === undefined) { res.sendStatus(reply.status); return; } res.status(reply.status).json(reply.body); },
  writeRefusal,
  sendFailure: ({ res, error, reporter }, options) => sendAdminFailure({ res, error, reporter: reporter ?? failureReporterOf({ res }) }, options),
  operationFailure: ({ res, error, reporter }, options) => {
    const { status, body } = adminFailureResponse({ error, reporter: reporter ?? failureReporterOf({ res }), trackerAlreadyReported: wasAdmittedInRequest({ scope: res.locals?.adminFailureReportScope, error }) }, options);
    markTerminalResponse({ res }, { errorId: body.errorId });
    res.status(status).json(body);
  },
  writeReturnedFailure,
  requestFacts: routeRequestFactsFor,
  missingPrincipal: () => new Error(MISSING_ADMIN_PRINCIPAL),
  forbidden: ({ principalId, permission, reason }) => ({ status: 403, body: permissionForbiddenBody({ principalId, permission, reason }) }),
} });
