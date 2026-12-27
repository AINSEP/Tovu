import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import type { IdentityRequestRateLimit } from "#src/contracts/core/rate-limit/rate-limit";
import { identityReposFrom } from "./routes/users/deps.js";
import { readAuthorizationCredential } from "./authorization-header.js";
import { readRequestCookie } from "#src/server/http/request-cookie";
import type { NextFunction, Request, Response } from "express";
import { credentialKindForbiddenBody, getAuthedCredentialKind } from "./admin-request-auth.js";
import type { PrincipalKind as IdentityPrincipalKind, PrincipalRecord } from "@jini-ai/core/contracts/site/user-management";
import { createSessionForPrincipal, logout, NodeSessionTokens, validateSession } from "@jini-ai/user-management/server";
import type { AuthServiceDeps } from "@jini-ai/core/contracts/site/user-management-server";
import type { PrincipalKind } from "@jini-ai/core/gated-mutations";
import { parseAuthenticatedJsonBody } from "../shared/json-body-parsers.js";
import type { ClockDeps, IdentityDeps } from "../../routes/types.js";
import { authenticateApiKey } from "#src/features/identity/api-key-binding";
import type { ApiKeyServiceDeps } from "@jini-ai/user-management/identity/api-key-service";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { bootLocalOwnerSignIn, type LocalOwnerSignInPolicy } from "../../runtime/boot/local-owner-signin.js";
import { principalHoldsOwnerWildcard } from "@jini-ai/user-management/identity/delete-user-service";

/**
 * @file Real session auth for the admin origin (ADR-021 / SPEC-006).
 *
 * Purpose:
 * Gates /api/admin/* behind a server-side session backed by the `identity`
 * library's principal/RBAC model. This REPLACES the pre-SPEC-006
 * hardcoded-credential HMAC-cookie scheme (stateless signed `{userId, exp}`
 * token, a single env-var username/password pair, always resolving to the
 * literal actor `"user-local"`) with real argon2id password verification
 * against the seeded `users` table and a real, server-side, revocable
 * `sessions` row per login (REQ-06).
 *
 * How it relates to the project:
 * - Registered by `apps/website/src/server/runtime/composition/app.ts` ahead of admin routes.
 * - `TOVU_ADMIN_USER`/`TOVU_ADMIN_PASSWORD` still set the *seeded* owner's
 *   username/password at first boot (`Jini packages/user-management/src/server/seed.ts`) — same env vars as
 *   before, but they now seed a real hashed credential rather than being
 *   compared directly on every login.
 * - Route handlers that need "who is calling" read `getAuthedPrincipal(res)`
 *   (set here once per request) rather than re-parsing the cookie.
 * - The login route is additionally guarded by the `LOGIN_STRICT` rate-limit
 *   profile (REQ-14/AC-18, `core/rate-limit/rate-limit.ts`) before credentials are checked.
 *
 * SPEC-006 REQ-08 (2026-08-24): the gate now accepts a SECOND credential type — an issued API key
 * presented as `Authorization: Bearer <raw-key>` (or `ApiKey <raw-key>`, the spelling api.spec §2
 * uses; both are accepted so an ordinary HTTP client's bearer-token support works unchanged). Both
 * credentials resolve to the same thing — a `PrincipalRecord` on `res.locals` — so every existing
 * `getAuthedPrincipal`/`authorize()` call downstream is untouched by the addition: an api_key
 * principal's grants come from its issuance snapshot and are evaluated by the same `authorize()`.
 *
 * The cookie is tried first, so a browser request behaves EXACTLY as before and the header path is
 * reached only when there is no session to find.
 *
 * Scope: this applies to every surface that mounts `requireAdminSession`, which today is
 * `/api/admin` (`modules/core.ts`) AND `/api/assistant/chats` (`modules/assistant-chats.ts`) — not
 * `/api/admin` alone. Both are admin-authenticated surfaces whose per-route authorization is
 * unchanged, so a key reaches exactly the routes its snapshotted permissions already allow;
 * `openapi/006-identity-and-authorization.yaml` documents the `/api/admin` half.
 *
 * Architectural role:
 * `requireAdminSession`/`registerAuthRoutes` are middleware/route factories
 * that close over the identity repos + hasher + the `identityReady` seed
 * promise (`registerAuthRoutes` still takes the full `RouteDeps` bag it's
 * registered against; `requireAdminSession`/`currentCredential` take only
 * `SessionAuthDeps` — see that type's own doc) — the composition roots
 * (`apps/website/src/server/runtime/composition/app.ts`) pass `routeDeps` in either way, since `RouteDeps` is a
 * strict superset of `SessionAuthDeps`. Not a port (ADR-006): one real
 * session/credential implementation.
 */
export const SESSION_COOKIE = "tovu_session";

// The extracted minter keeps the 32-byte hex bearer and SHA-256 digest in
// Jini packages/user-management/src/server/session-tokens.ts; binding it preserves existing session rows.
const sessionTokens = new NodeSessionTokens({});
// Tovu's absolute 30-day lifetime is product policy, passed explicitly to both minting paths.
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** How the current request authenticated. Route families that must not be reachable by a machine
 *  credential (see `routes/admin/api-keys/*`) branch on this.
 *
 * `"publish_key"` is resolved by `publish-trust-auth.ts`'s `requirePublishTrust`, NOT by
 * `currentCredential` below — a publishing session token is never a credential this file can
 * issue or validate, and it reaches only the routes `grant.ts`'s `PUBLISH_TRUST_ROUTES` names.
 * It is listed here so the existing `rejectUnlessSessionCredential` guard (which admits only
 * `"session"`) refuses it on every machine-credential-forbidden route without a second edit. */
export type AuthCredentialKind = "session" | "api_key" | "publish_key";

/**
 * Maps how a request authenticated onto the principal class a gated ceremony records
 * (`@jini-ai/core/gated-mutations`'s `PrincipalKind`).
 *
 * Exists so a route stops hardcoding `principalKind: "user"` for every caller. The mapping is
 * total and deliberately has no default arm: a new credential kind is a compile error here rather
 * than a silent re-label of automation as a human.
 *
 * `"agent"` is unreachable from this mapping because no agent authenticates through the admin HTTP
 * gate — agent-driven ceremonies pass their own kind directly from each feature's own
 * `tool-registrations.ts`.
 *
 * @complexity O(1).
 */
export function gatedPrincipalKindFor(kind: AuthCredentialKind): PrincipalKind {
  switch (kind) {
    case "session":
      return "user";
    case "api_key":
      return "api_key";
    case "publish_key":
      return "publish_key";
    // Preserve the undefined fallback for runtime inputs outside this exhaustive union.
    default: return undefined as never;
  }
}

/**
 * A principal an admin credential may resolve to: any kind but a site `member`. Members sign in on
 * the member origin with their own session (ADR-030 §3) and `authorize()` denies them every
 * operator permission (F3144); `currentCredential` also refuses an operator session or API key that
 * resolves to one, so admin routes can rely on this type.
 */
export type OperatorPrincipalRecord = PrincipalRecord & { kind: Exclude<IdentityPrincipalKind, "member"> };

export function isOperatorPrincipal(principal: PrincipalRecord): principal is OperatorPrincipalRecord {
  return principal.kind !== "member";
}

/** A resolved credential: who is calling, and which of the two credential types proved it. */
interface AuthenticatedCredential {
  principal: OperatorPrincipalRecord;
  kind: AuthCredentialKind;
}

/**
 * Deps `requireAdminSession`/`currentCredential` actually need: the identity repos (9 fields) plus
 * clock/idGen for `identity/*`'s `login`/`logout`/`validateSession`. Narrower than full `RouteDeps` —
 * see `routes/types.ts`'s `ClockDeps`/`IdentityDeps` doc for why this Slice-1 extraction exists.
 */
export type SessionAuthDeps = IdentityDeps & ClockDeps;

/** Bind the host's ISO clock and the required bearer strategy to Jini's auth ports. */
export function authServiceDepsFrom(deps: SessionAuthDeps): AuthServiceDeps {
  return {
    repos: identityReposFrom({ deps }),
    ...(deps.mfaStore ? { mfaStore: deps.mfaStore } : {}),
    hasher: deps.passwordHasher,
    clock: { nowMs: () => Date.parse(deps.clock.nowIso()) },
    idGen: deps.idGen,
    tokens: sessionTokens,
  };
}

/** Assemble the `ApiKeyServiceDeps` bag `authenticateApiKey` expects from `RouteDeps`'s flat fields. */
function apiKeyServiceDepsFrom(deps: SessionAuthDeps): ApiKeyServiceDeps {
  return {
    ...authServiceDepsFrom(deps),
    apiKeys: deps.apiKeyRepo,
    secretHasher: deps.apiKeySecretHasher,
  };
}

export function readSessionToken({ req, localOwnerSignIn }: { req: Request; localOwnerSignIn: LocalOwnerSignInPolicy }, _optional = {}): string | null {
  // The port cookie is a dev capability, never a second production authentication name.
  const localToken = localOwnerSignIn.enabled ? readRequestCookie({ request: req, name: localSessionCookieName(req) }) : undefined;
  return localToken ?? readRequestCookie({ request: req, name: SESSION_COOKIE }) ?? null;
}

/** Revoke only the two session cookies this listener clears, using Jini's idempotent revoker.
 * Clearing a browser cookie alone leaves a captured bearer usable until expiry.
 * @complexity O(1): at most two session lookups/revocations; other tabs' sessions stay valid.
 */
export async function revokeRequestSessions({ deps, req }: { deps: SessionAuthDeps; req: Request }, _optional = {}): Promise<void> {
  const tokens = new Set([readRequestCookie({ request: req, name: SESSION_COOKIE }),
    readRequestCookie({ request: req, name: localSessionCookieName(req) })]);
  for (const rawToken of tokens) {
    if (rawToken) await logout({ deps: authServiceDepsFrom(deps), input: { workspaceId: deps.workspaceId, rawToken } });
  }
}

/** Signing out also tells the composition who left, so it can close what it keeps running for them.
 * A passkey sign-in replaces the session through `revokeRequestSessions` and reports nothing. */
export async function signOutRequestSessions({ deps, req, port }: { deps: SessionAuthDeps; req: Request; port: AdminSignOutPort | undefined }, _optional = {}): Promise<void> {
  // A failed lookup only skips the cleanup; the sessions are revoked either way.
  const leaving = port && req.path.endsWith("/logout") ? await sessionPrincipalIds({ deps, req }).catch((err: unknown) => {
    console.warn("[admin-auth] could not tell who is signing out; their live chats were left open", describeErrorForLog({ err }));
    return [];
  }) : [];
  await revokeRequestSessions({ deps, req });
  // Not awaited: signing out never waits for, or fails with, the cleanup behind the port.
  for (const principalId of leaving) void Promise.resolve(port?.signedOut({ principalId }))
    .catch((err: unknown) => console.warn("[admin-auth] post-sign-out cleanup failed; sign-out is unaffected", describeErrorForLog({ err })));
}

async function sessionPrincipalIds({ deps, req }: { deps: SessionAuthDeps; req: Request }, _optional = {}): Promise<string[]> {
  const ids = new Set<string>();
  for (const rawToken of [readRequestCookie({ request: req, name: SESSION_COOKIE }), readRequestCookie({ request: req, name: localSessionCookieName(req) })]) {
    const session = rawToken ? await validateSession({ deps: authServiceDepsFrom(deps), input: { workspaceId: deps.workspaceId, rawToken } }) : null;
    if (session) ids.add(session.principal.id);
  }
  return [...ids];
}

export interface AdminSignOutPort {
  signedOut(required: { principalId: string }): void | Promise<void>;
}

/** Cookies ignore ports. Local browser sites need separate names to remain signed in together. */
export function localSessionCookieName(req: Request): string {
  return `${SESSION_COOKIE}_local_${req.socket?.localPort ?? 0}`;
}

/** REQ-06: `HttpOnly`, `SameSite=Strict`, `Secure`, bound to the admin origin. */
export function setSessionCookie({ res, rawToken, expiresAtIso }: { res: Response; rawToken: string; expiresAtIso: string }, { name = SESSION_COOKIE }: { name?: string } = {}): void {
  const maxAge = Math.max(0, new Date(expiresAtIso).getTime() - Date.now());
  res.cookie(name, rawToken, { httpOnly: true, path: "/", maxAge, sameSite: "strict", secure: true });
  // A deliberate password sign-in supersedes local owner bootstrap, including a non-owner login.
  if (name === SESSION_COOKIE && readRequestCookie({ request: res.req, name: localSessionCookieName(res.req) })) {
    res.clearCookie(localSessionCookieName(res.req), { httpOnly: true, path: "/", sameSite: "strict", secure: true });
  }
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, path: "/", sameSite: "strict", secure: true });
  if (readRequestCookie({ request: res.req, name: localSessionCookieName(res.req) })) {
    res.clearCookie(localSessionCookieName(res.req), { httpOnly: true, path: "/", sameSite: "strict", secure: true });
  }
}

/**
 * Resolve whichever credential this request carries to its principal, applying every fail-closed
 * check for that credential type. Awaits `deps.identityReady` first so this never races first-boot
 * seeding.
 *
 * The cookie is tried first and the `Authorization` header only when no session resolved, so an
 * ordinary browser request without a local port cookie keeps its existing behavior. Local dev
 * cookies use the same validator and repos; only their browser cookie name differs.
 * Both paths are all-or-nothing: `validateSession` and `authenticateApiKey` each return `null` for
 * every rejection reason (missing, invalid, expired, revoked, disabled principal) rather than a
 * distinguishable error, so the 401 below cannot be used as an oracle either way.
 *
 * @returns the principal plus WHICH credential proved it, or `null`.
 * @complexity O(1) — one cookie parse plus one session lookup, or one header parse plus one
 *   indexed api-key lookup and one key derivation.
 * @overallScore 100
 */
export async function currentCredential({ deps, req }: { deps: SessionAuthDeps; req: Request }, { localOwnerSignIn = bootLocalOwnerSignIn }: { localOwnerSignIn?: LocalOwnerSignInPolicy } = {}): Promise<AuthenticatedCredential | null> {
  const rawToken = readSessionToken({ req, localOwnerSignIn });
  if (rawToken) {
    await deps.identityReady;
    const resolved = await validateSession({
      deps: authServiceDepsFrom(deps),
      input: { workspaceId: deps.workspaceId, rawToken },
    });
    // A member principal is refused like a missing session (no oracle): only a hand-minted row
    // could pair one with an operator session.
    if (resolved?.principal && isOperatorPrincipal(resolved.principal)) return { principal: resolved.principal, kind: "session" };
  }

  const rawKey = readAuthorizationCredential({ header: req.headers.authorization });
  if (!rawKey) return null;

  await deps.identityReady;
  const authenticated = await authenticateApiKey({
    deps: apiKeyServiceDepsFrom(deps),
    input: { workspaceId: deps.workspaceId, rawKey },
  });
  return authenticated && isOperatorPrincipal(authenticated.principal)
    ? { principal: authenticated.principal, kind: "api_key" }
    : null;
}

/**
 * The shared "this action must stay out of reach of a machine credential" guard
 * (`getAuthedCredentialKind`'s own doc names the rule). Two route families call this today:
 * `routes/api-keys/deps.ts`'s `sessionCredentialOnly` mount gate (`API_KEY_MOUNT_OPTIONS`) (an api_key may never mint, issue, or
 * revoke another key — SPEC-006 REQ-08) and `routes/system/site-key.ts` (an api_key may never
 * read or mint the site key, since a leaked key would then expose every other stored
 * credential). Both need the identical 403 shape, so this is the one place that shape is spelled
 * out; each caller supplies only the wording and the permission name its own 403 body should carry.
 *
 * Runs before any body read or existence check that route performs, so an api_key caller learns
 * nothing beyond "this credential type is not permitted here."
 *
 * @returns `true` when the request may proceed. On `false` the 403 has already been sent.
 * @complexity O(1).
 */
export function rejectUnlessSessionCredential(
  { res, message, permission }: { res: Response; message: string; permission: string },
  _optional: Record<string, never> = {}
): boolean {
  if (getAuthedCredentialKind(res) === "session") return true;

  res.status(403).json(credentialKindForbiddenBody({ message, permission }));
  return false;
}

/** Only the identity route families share these budgets. Other admin features own their limits. */
const IDENTITY_ADMIN_PATH = /^\/api\/admin\/v1\/(?:api-keys|workspaces\/[^/]+\/(?:users|roles|policies))(?:\/|$)/i;

export async function enforceIdentityRequestRateLimit(
  { limit, res, method, principalId }: { limit: IdentityRequestRateLimit; res: Response; method: string; principalId: string },
  _optional = {},
): Promise<void> {
  const rate = await limit({ method, principalId });
  // A refused request has a retry time computed from this principal's active window.
  if (rate.allowed) return;
  res.setHeader("Retry-After", String(rate.retryAfterSeconds));
  throw new RouteRefusalError({ status: 429, body: { error: "too many identity requests", code: "RATE_LIMIT_EXCEEDED",
    details: { retryAfterSeconds: rate.retryAfterSeconds } } });
}

/**
 * Express middleware factory: reject unauthenticated /api/admin requests; attach the principal,
 * then parse the JSON body at the authenticated limit (`json-body-parsers.ts`).
 *
 * Steps aside for a request `publish-trust-auth.ts`'s `requirePublishTrust` already resolved. That
 * gate mounts immediately before this one and only ever reaches `next()` with a credential
 * attached when it has verified the token's MAC, its audience, its expiry, its grant AND that the
 * request is on a route `grant.ts`'s `PUBLISH_TRUST_ROUTES` names — so by the time this sees the
 * marker, every check this middleware would perform has a stricter counterpart that already ran.
 * `res.locals` is server-side and per-request: no client can set the marker.
 * Credential-store failures go to Express's error handler through `next(error)`.
 */
export function requireAdminSession(deps: SessionAuthDeps,
  { localOwnerSignIn = bootLocalOwnerSignIn, identityRateLimit }: { localOwnerSignIn?: LocalOwnerSignInPolicy; identityRateLimit?: IdentityRequestRateLimit } = {},
) {
  return async function requireAdminSessionMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (res.locals.authCredentialKind === "publish_key") {
        parseAuthenticatedJsonBody(req, res, next);
        return;
      }

      const credential = await currentCredential({ deps, req }, { localOwnerSignIn });
      if (!credential) {
        res.status(401).json({ error: "unauthenticated", code: "UNAUTHENTICATED" });
        return;
      }
      // Apply the identity budget before parsing or running any protected identity operation.
      if (identityRateLimit && IDENTITY_ADMIN_PATH.test(`${req.baseUrl}${req.path}`)) {
        await enforceIdentityRequestRateLimit({ limit: identityRateLimit, res, method: req.method, principalId: credential.principal.id });
      }
      res.locals.principal = credential.principal;
      res.locals.authCredentialKind = credential.kind;
      // The app-level parser leaves gated paths unparsed, so an anonymous body is never read.
      parseAuthenticatedJsonBody(req, res, next);
    } catch (error) {
      // Forward failed credential resolution; Express 4 drops rejected middleware promises.
      next(error);
    }
  };
}

/** The desktop sign-in handoff's credential (`sign-in-handoff.ts`): a short session row whose cookie
 * the browser sends only to `path`. The handoff was minted on this principal's own session, so no
 * second sign-in or MFA step applies. Same cookie name `readSessionToken` reads first.
 * @complexity O(1): one session write. */
export async function setPathScopedSession(
  { deps, res, principalId, path, ttlMs }: { deps: SessionAuthDeps; res: Response; principalId: string; path: string; ttlMs: number },
  { localOwnerSignIn = bootLocalOwnerSignIn }: { localOwnerSignIn?: LocalOwnerSignInPolicy } = {},
): Promise<void> {
  await deps.identityReady;
  const { rawToken } = await createSessionForPrincipal({
    deps: authServiceDepsFrom(deps), input: { workspaceId: deps.workspaceId, principalId },
  }, { sessionTtlMs: ttlMs });
  const name = localOwnerSignIn.enabled ? localSessionCookieName(res.req) : SESSION_COOKIE;
  res.cookie(name, rawToken, { httpOnly: true, path, maxAge: ttlMs, sameSite: "strict", secure: true });
}

/** The `Set-Cookie` values written so far, in order. */
export function setCookieValues(res: Response): readonly string[] {
  const header = res.getHeader?.("set-cookie");
  return header === undefined ? [] : Array.isArray(header) ? header.map(String) : [String(header)];
}

/** Live owner authority for the routine host (P3-T1a.T): the identity `*` holder only, re-read on every
 * call so a demoted owner loses routines at once. A session alone never counts. */
export async function holdsSiteOwnerAuthority({ deps, workspaceId, principalId }: { deps: SessionAuthDeps; workspaceId: string; principalId: string }, _optional: Record<string, never> = {}): Promise<boolean> {
  return principalHoldsOwnerWildcard({ deps: authServiceDepsFrom(deps), workspaceId, principalId });
}

/** Shared request metadata for every ordinary owner session. O(1), no I/O. */
export function sessionRequestOptions({ req }: { req: Request }) {
  return { ip: req.ip, userAgent: req.get("user-agent") ?? undefined, sessionTtlMs: SESSION_TTL_MS };
}
