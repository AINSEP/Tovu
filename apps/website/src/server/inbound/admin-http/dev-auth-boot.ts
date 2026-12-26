import { ownerMfaDepsFrom } from "#src/server/runtime/composition/modules/owner-auth";
import type { Response } from "express";
import type { BootRedemption } from "@jini-ai/user-management/admin-http/auth";
import { beginPrincipalSignIn, createSessionForPrincipal, validateSession } from "@jini-ai/user-management/server";
import { redeemBootSessionToken } from "#src/features/identity/boot-session-token-binding";
import { SESSION_COOKIE, SESSION_TTL_MS, type OperatorPrincipalRecord, isOperatorPrincipal, type SessionAuthDeps, authServiceDepsFrom, revokeRequestSessions, setSessionCookie, setCookieValues } from "./dev-auth-session.js";

/**
 * Mint a session row for an already-identified principal and return its raw token.
 *
 * Thin wrapper over `@jini-ai/user-management/server`'s `createSessionForPrincipal` (2026-09-06) — the
 * library's own password-free session minter, factored out of `login()` so this route no longer
 * has to hand-roll session construction. This used to duplicate `auth-service.ts`'s private
 * `hashToken`/token-generation inline (with its own base64url encoding, diverging from the
 * library's hex) because `login()` was the only minter and hard-requires a password; that
 * duplication, and the encoding drift it carried, is gone now that both paths share one minter.
 * The caller still VERIFIES the result through the library's own `validateSession` before handing
 * the cookie out — that check is what would have caught the old drift, and stays as defense in
 * depth even though the shared minter removes the drift's actual cause.
 *
 * @complexity O(1) — one session write (inside the shared minter).
 */
async function mintSessionForPrincipal({ deps, principalId }: { deps: SessionAuthDeps; principalId: string }, _optional = {}): Promise<{ mfaRequired: true; pendingToken: string } | { rawToken: string; expiresAt: string }> {
  if (deps.mfaStore) {
    const result = await beginPrincipalSignIn({ deps: await ownerMfaDepsFrom({ deps }),
      input: { workspaceId: deps.workspaceId, principalId } }, { sessionTtlMs: SESSION_TTL_MS });
    if ("mfaRequired" in result) return result;
    return { rawToken: result.rawToken, expiresAt: result.session.expiresAt };
  }
  const { session, rawToken } = await createSessionForPrincipal({
    deps: authServiceDepsFrom(deps),
    input: { workspaceId: deps.workspaceId, principalId },
  }, { sessionTtlMs: SESSION_TTL_MS });
  return { rawToken, expiresAt: session.expiresAt };
}

/** Resolve the seeded boot owner only after identity initialization, refusing non-operators. */
async function resolveBootOwner(
  { deps }: { deps: SessionAuthDeps },
  _optional = {},
): Promise<{ principalId: string; principal: OperatorPrincipalRecord } | null> {
  await deps.identityReady;
  const principalId = await deps.ownerPrincipalId;
  const principal = await deps.principalRepo.findById({ workspaceId: deps.workspaceId, id: principalId });
  if (!principal || principal.status !== "active" || !isOperatorPrincipal(principal)) return null;
  return { principalId, principal };
}

type BootRedeemOptions = { redeem?: (required: { rawToken: unknown }) => boolean; cookieName?: string };
/** A redemption whose session arm carries the host's principal record (still a `BootRedemption`). */
export type OwnerBootRedemption = Exclude<BootRedemption, { kind: "session" }> | { kind: "session"; principal: OperatorPrincipalRecord; setCookies: readonly string[] };

/** Shared desktop/browser exchange: consume once, verify the real session, then set its cookie.
 * Rejections come back as a `BootRedemption` for the K1 boot routes to answer. Repository failures propagate.
 * @complexity O(1): a bounded number of principal/session lookups and one session write.
 */
export async function ownerBootRedemption(
  { deps, res, token }: { deps: SessionAuthDeps; res: Response; token: unknown },
  { redeem = redeemBootSessionToken, cookieName = SESSION_COOKIE }: BootRedeemOptions = {},
): Promise<OwnerBootRedemption> {
  if (!redeem({ rawToken: token })) return { kind: "refused" };
  const owner = await resolveBootOwner({ deps });
  if (!owner) return { kind: "failure", error: new Error("Boot owner is unavailable") };
  const { principalId, principal } = owner;
  const minted = await mintSessionForPrincipal({ deps, principalId });
  if ("mfaRequired" in minted) return { kind: "mfa", body: minted };
  const { rawToken, expiresAt } = minted;
  // The fork guard promised in `mintSessionForPrincipal`'s doc: prove the row this route just
  // wrote is one the library itself will accept, BEFORE setting a cookie on it. Without this, a
  // future change to the library's private token hashing would leave every desktop launch
  // silently unauthenticated with nothing pointing at the cause.
  const confirmed = await validateSession({
    deps: authServiceDepsFrom(deps), input: { workspaceId: deps.workspaceId, rawToken },
  });
  if (!confirmed?.principal) return { kind: "failure", error: new Error("Boot session confirmation failed") };
  // The ordinary desktop cookie also replaces/clears local bootstrap; revoke what it supersedes.
  if (cookieName === SESSION_COOKIE) await revokeRequestSessions({ deps, req: res.req });
  setSessionCookie({ res, rawToken, expiresAtIso: expiresAt }, { name: cookieName });
  return { kind: "session", principal, setCookies: setCookieValues(res) };
}
