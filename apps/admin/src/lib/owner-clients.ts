import { createLocalOwnerSignIn } from '@jini-ai/user-management/react/auth/local-owner-signin';
import { createOwnerMfaPort } from '@jini-ai/user-management/react/auth/owner-mfa-api';
import { createOwnerPasskeyPorts } from '@jini-ai/user-management/react/auth/owner-passkey-api';
import { createOwnerRecoveryClient } from '@jini-ai/user-management/react/auth/owner-recovery-api';
import { readInitialSession } from '@jini-ai/user-management/session-bootstrap';
import { adminFailureNow, TOVU_ADMIN_ERROR_OPTIONS } from "./admin-error-options";

import { ApiError, describeApiError, requestOnce } from './admin-http/request';

/**
 * @file The host binding of Jini's owner clients: the one place they meet this site's transport.
 *
 * Each client is built once over the admin's single-send `requestOnce` (a lost response never
 * replays an MFA/passkey proof or a recovery rotation), the site's `ApiError` class (only its session and
 * launch-cookie refusals start a local-owner bootstrap) and the product error options (K3: they
 * stay here). Screens import the bound ports from this module; types come from Jini.
 */
export const ownerMfaPort = createOwnerMfaPort({ requestOnce });
export const { settings: ownerPasskeySettingsPort, signIn: ownerPasskeySignInPort } = createOwnerPasskeyPorts({ requestOnce });
export const { port: ownerRecoveryPort, failure: ownerRecoveryFailure } = createOwnerRecoveryClient({
  requestOnce, describeApiError, redactionOptions: TOVU_ADMIN_ERROR_OPTIONS,
}, { now: adminFailureNow });
export function isLocalAccessLocked({ error }: { error: unknown }, _optional = {}): boolean {
  return error instanceof ApiError && error.status === 403 && error.code === 'LOCAL_ACCESS_LOCKED';
}

// Keep the installed host check, single attempt, settings refresh and original error on refusal.
export const { readInitialAdminSession } = createLocalOwnerSignIn({
  apiErrorClass: ApiError,
  readInitialSession: (ports, options) => readInitialSession({
    ...ports,
    isUnauthenticated: (input) => ports.isUnauthenticated(input) || isLocalAccessLocked(input),
  }, options),
});
