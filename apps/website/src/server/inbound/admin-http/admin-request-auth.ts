import type { Response } from 'express';
import { bindAdminRequestAuth } from '@jini-ai/http-kit/admin/request-auth';
import type { AuthCredentialKind, OperatorPrincipalRecord } from './dev-auth.js';

/** Session middleware owns these local fields; Jini owns the reader's fail-closed behavior. */
export const { getAuthedPrincipal, getAuthedCredentialKind } = bindAdminRequestAuth<Response, OperatorPrincipalRecord, AuthCredentialKind>({
  principal: ({ response }) => response.locals.principal as OperatorPrincipalRecord | undefined,
  credentialKind: ({ response }) => response.locals.authCredentialKind as AuthCredentialKind | undefined,
  missingPrincipal: 'getAuthedPrincipal: no principal on res.locals — requireAdminSession must run before this route',
  missingCredentialKind: 'getAuthedCredentialKind: no credential kind on res.locals — requireAdminSession must run before this route',
});
