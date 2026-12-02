/** Tovu's session, publish-grant and incident bindings for Jini's framework-neutral admin policy. */
import type { Request, RequestHandler, Response } from 'express';
import { RouteRefusalError } from '@jini-ai/core/errors/route-refusal';
import type { RouteMountOptions } from '@jini-ai/http-kit';
import { bindAdminRequestPorts, type AdminJsonRouteMountOptions as MountOptions } from '@jini-ai/http-kit/admin/request-ports';
import { wasAdmittedInRequest } from '#src/server/inbound/shared/request-admissions';
import { failureReporterOf, adminFailureResponse, sendAdminFailure, type FailureOptions } from '#src/server/inbound/shared/admin-failure';
import { getAuthedPrincipal } from './admin-request-auth.js';
import type { OperatorPrincipalRecord } from './dev-auth.js';
import { recordAdminRequestFacts, refuseUnlessSessionCredential } from './admin-request-facts.js';
import { routeRequestFactsFor, writeRefusal, writeReturnedFailure } from '../shared/route-mount-support.js';
import { getPublishTrustContext, publishTrustAuthorizeFor } from './publish-trust-auth.js';

export type TovuAdminHostTypes = { response: Response; request: Request; principal: OperatorPrincipalRecord; failure: FailureOptions; bodyParser: RequestHandler };
export type AdminJsonRouteMountOptions = MountOptions<TovuAdminHostTypes>;
/** Express request deps stay at the host's mount boundary. */
export interface RequestDepsMountOption<Deps> { requestDeps?: RouteMountOptions<Deps>['requestDeps'] }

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
    res.status(status).json(body);
  },
  writeReturnedFailure,
  requestFacts: routeRequestFactsFor,
  missingPrincipal: () => new Error('getAuthedPrincipal: no principal on res.locals — requireAdminSession must run before this route'),
  forbidden: ({ principalId, permission, reason }) => ({ status: 403, body: {
    error: `principal '${principalId}' is not authorized for '${permission}' (${reason})`, code: 'FORBIDDEN', details: { permission, reason },
  } }),
} });
