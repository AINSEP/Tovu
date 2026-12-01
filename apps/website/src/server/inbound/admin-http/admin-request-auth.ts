import type { Response } from "express";
import type { AuthCredentialKind, OperatorPrincipalRecord } from "./dev-auth.js";

export const MISSING_ADMIN_PRINCIPAL = "getAuthedPrincipal: no principal on res.locals — requireAdminSession must run before this route";

/**
 * Read the principal `requireAdminSession` attached to this request. Route
 * handlers under `/api/admin` call this instead of re-parsing the cookie.
 * Throws if called on a request that didn't pass through
 * `requireAdminSession` first — a wiring bug, not a runtime auth outcome.
 */
export function getAuthedPrincipal(res: Pick<Response, "locals">): OperatorPrincipalRecord {
  const principal = res.locals.principal as OperatorPrincipalRecord | undefined;
  if (!principal) {
    throw new Error(
      MISSING_ADMIN_PRINCIPAL
    );
  }
  return principal;
}

/**
 * Read HOW the current request authenticated (SPEC-006 REQ-08). Route families that must stay
 * out of reach of a machine credential call this and refuse anything but `"session"` — the
 * spec-level rule that an API key can never mint, issue, or revoke another API key, which is what
 * keeps key issuance from being a privilege-escalation primitive.
 *
 * Throws if called on a request that didn't pass through `requireAdminSession` first — a wiring
 * bug, not a runtime auth outcome (same contract as `getAuthedPrincipal`).
 */
export function getAuthedCredentialKind(res: Pick<Response, "locals">): AuthCredentialKind {
  const kind = res.locals.authCredentialKind as AuthCredentialKind | undefined;
  if (!kind) {
    throw new Error(
      "getAuthedCredentialKind: no credential kind on res.locals — requireAdminSession must run before this route"
    );
  }
  return kind;
}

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
