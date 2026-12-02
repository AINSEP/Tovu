import type { Response } from 'express';
import { bindAdminRequestAuth } from '@jini-ai/http-kit/admin/request-auth';
import type { AuthCredentialKind, OperatorPrincipalRecord } from './dev-auth.js';

export const MISSING_ADMIN_PRINCIPAL = "getAuthedPrincipal: no principal on res.locals — requireAdminSession must run before this route";

/**
 * Read the principal requireAdminSession attached to this request. Route handlers under
 * /api/admin use it instead of re-parsing the cookie. Calling either reader before
 * requireAdminSession is a wiring bug, not a runtime auth outcome.
 *
 * The credential reader reads HOW the request authenticated (SPEC-006 REQ-08). Route
 * families that must stay out of reach of machine credentials refuse anything but "session":
 * an API key can never mint, issue, or revoke another API key. This keeps key issuance
 * from becoming a privilege-escalation primitive.
 * Session middleware owns these local fields; Jini owns the reader's fail-closed behavior.
 */
export const { getAuthedPrincipal, getAuthedCredentialKind } = bindAdminRequestAuth<Pick<Response, "locals">, OperatorPrincipalRecord, AuthCredentialKind>({
  principal: ({ response }) => response.locals.principal as OperatorPrincipalRecord | undefined,
  credentialKind: ({ response }) => response.locals.authCredentialKind as AuthCredentialKind | undefined,
  missingPrincipal: MISSING_ADMIN_PRINCIPAL,
  missingCredentialKind: 'getAuthedCredentialKind: no credential kind on res.locals — requireAdminSession must run before this route',
});

/** Flat machine-credential refusal shared by direct routes and mounted specs. */
export function credentialKindForbiddenBody(
  { message, permission }: { message: string; permission: string },
  _optional: Record<string, never> = {},
) {
  return { error: message, code: "FORBIDDEN" as const, details: { permission, reason: "credential_kind_not_permitted" as const } };
}

/** Permission denial copy; callers retain their own decision source and response/throw policy. */
export function permissionForbiddenBody(
  { principalId, permission, reason }: { principalId: string; permission: string; reason: string },
  _optional: Record<string, never> = {},
) {
  return { error: `principal '${principalId}' is not authorized for '${permission}' (${reason})`, code: "FORBIDDEN" as const, details: { permission, reason } };
}
