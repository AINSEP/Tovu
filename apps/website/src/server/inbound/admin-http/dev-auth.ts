import { identityReposFrom } from "./routes/users/deps.js";
import { registerOwnerPasskeyRoutes } from '#src/server/runtime/composition/admin-http/owner-passkeys';
import { ownerMfaDepsFrom } from "#src/server/runtime/composition/modules/owner-auth";
import { registerOwnerMfaRoutes } from "./owner-mfa-routes.js";
import { registerOwnerRecoveryRoutes } from "./owner-recovery-routes.js";
import type { Express, NextFunction, Request, Response } from "express";
import { getAuthedCredentialKind, getAuthedPrincipal } from "./admin-request-auth.js";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { mountJsonRoute } from "@jini-ai/http-kit";
import { orFallback } from "@jini-ai/core/errors/idioms";
import { AuthInvalidCredentialsError } from "@jini-ai/user-management";
import { isServerSite } from "#src/features/identity/first-owner-password";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { createPasswordStatusRoute, currentUserRoute, bootSessionRoute, localBootSessionRoute, logoutRoute, mfaLoginRoute, OwnerAuthFailure, passwordLoginRoute, type AuthRequest, type AuthSessionOptions } from "@jini-ai/user-management/admin-http/auth";
import { beginOwnerLogin, completeOwnerLogin, getEffectivePermissions, login } from "@jini-ai/user-management/server";
import { parsePublicJsonBody } from "../shared/json-body-parsers.js";
import type { RouteDeps } from "../../routes/types.js";
import { createRateLimiter, LOGIN_STRICT, resolveClientIp, type IdentityRequestRateLimit } from "#src/contracts/core/rate-limit/rate-limit";
import { createBootSessionTokenStore } from "@jini-ai/user-management/identity/boot-session-token";
import { failureReporterOf, sendAdminFailure } from "#src/server/inbound/shared/admin-failure";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { isLoopbackAddress } from "@tovu/contracts/local-access";
import { siteLocalAccess } from "../../runtime/boot/local-access.js";
import { isSignInFromAgentRun } from "../../runtime/lifecycle/agent-run-caller.js";
import { acceptsDesktopOwnerCapability, allowsLocalOwnerSignInRequest, bootLocalOwnerSignIn, hasProxyMarkerHeaders, type LocalOwnerSignInPolicy } from "../../runtime/boot/local-owner-signin.js";
import { DEFAULT_OWNER_PASSWORD } from "#src/platform/site-dir/index";
import { callerMayManageUserTrash, principalHoldsBuiltinAdminRole, principalHoldsOwnerWildcard } from "@jini-ai/user-management/identity/delete-user-service";
import { canPublishToLive } from "@jini-ai/cms/publish/content/live-site-policy";
import { resolveRuntimeMode } from "#src/contracts/core/runtime-mode";
import { ownerBootRedemption, type OwnerBootRedemption } from "./dev-auth-boot.js";
import {
  authServiceDepsFrom, clearSessionCookie, currentCredential, enforceIdentityRequestRateLimit, holdsSiteOwnerAuthority,
  localSessionCookieName, readSessionToken, revokeRequestSessions, SESSION_COOKIE,
  sessionRequestOptions, setCookieValues, setSessionCookie, signOutRequestSessions,
  type AdminSignOutPort, type SessionAuthDeps,
} from "./dev-auth-session.js";

export { ownerBootRedemption } from "./dev-auth-boot.js";
export {
  currentCredential, gatedPrincipalKindFor, holdsSiteOwnerAuthority, rejectUnlessSessionCredential,
  requireAdminSession, setPathScopedSession, type AdminSignOutPort, type AuthCredentialKind,
  type OperatorPrincipalRecord,
} from "./dev-auth-session.js";

/** Anonymous auth replies disclose only the operation, recovery action and incident ID.
 * Wrap the cause so the shared helper's domain-specific refusals cannot disclose backend facts.
 * Diagnostics retain the cause through the shared redactor; no credentials enter the reply.
 * @complexity O(diagnostic length) redaction, one log and at most one configured tracker event.
 */
function sendAuthFailure(
  { res, error, operation }: { res: Response; error: unknown; operation: "login" | "logout" | "boot-session" },
  _options = {},
): void {
  const signingOut = operation === "logout";
  sendAdminFailure({ res, error: new Error("Admin session handling stopped", { cause: error }), reporter: failureReporterOf({ res }) }, {
    operation: `auth-${operation}`,
    message: signingOut ? "Sign-out could not finish." : "Sign-in could not finish.",
    failure: {
      step: `auth-${operation}`,
      action: signingOut ? "Try signing out again. If it still fails, copy details and report this problem." : "Try signing in again. If it still fails, copy details and report this problem.",
    },
  });
}

/** Told after an owner or admin signs in. Only the serving app passes one (its automatic form pull);
 * `signedIn` must return at once: it runs after the session cookie is set and is never awaited. */
export interface AdminSignInPort {
  signedIn(required?: Record<string, never>, optional?: Record<string, never>): void;
}

/** The site's owner (an unconstrained `*` holder) or a holder of the built-in `admin` role — the
 * identity feature's two role classifiers, never a permission string, so a custom role that was
 * granted broad permissions does not count. @complexity Owner check first; role lookup only if not.
 */
async function isOwnerOrBuiltinAdmin({ deps, principalId }: { deps: SessionAuthDeps; principalId: string }, _optional = {}): Promise<boolean> {
  const authDeps = authServiceDepsFrom(deps);
  if (await principalHoldsOwnerWildcard({ deps: authDeps, workspaceId: deps.workspaceId, principalId })) return true;
  return principalHoldsBuiltinAdminRole({ deps: authDeps, workspaceId: deps.workspaceId, principalId });
}

/** After a successful sign-in, tells `port` when the principal is the owner or an admin. Returns at
 * once: the role lookup runs in the background, and its failure (or the port's) is logged without
 * any identity detail and never reaches the sign-in response. @complexity O(1) here. */
function signalAdminSignIn({ deps, principalId, port }: { deps: SessionAuthDeps; principalId: string; port: AdminSignInPort | undefined }, _optional = {}): void {
  if (!port) return;
  void isOwnerOrBuiltinAdmin({ deps, principalId })
    .then((eligible) => { if (eligible) port.signedIn(); })
    .catch((err: unknown) => console.warn("[admin-auth] post-sign-in form pull check failed; sign-in is unaffected", describeErrorForLog({ err })));
}

/** Registers login/logout/me and the loopback boot exchange before the admin session gate.
 * `onAdminSignIn` hears every owner/admin sign-in: password login and both boot-session exchanges.
 * @param required.errors - The owning site's route error ports (`createApp`'s one site reporter), bound to the
 *   seven owner-auth routes mounted directly on http-kit. */
export function registerAuthRoutes(
  { app, deps, errors }: { app: Express; deps: RouteDeps; errors: RouteErrorPorts },
  { localOwnerSignIn = bootLocalOwnerSignIn, localAccess = siteLocalAccess, onAdminSignIn, onAdminSignOut, identityRateLimit, fromAgentRun = isSignInFromAgentRun }: AuthRouteOptions = {},
): void {
  // REQ-14/AC-18: LOGIN_STRICT (10 req/60s per client IP) brute-force guard on
  // AUTH_LOGIN. One limiter instance per `registerAuthRoutes` call, so each
  // `createApp()`/`createRouteDeps()` pair (and therefore each test's server)
  // gets an isolated counter store rather than sharing process-wide state.
  const loginRateLimiter = createRateLimiter({ profile: LOGIN_STRICT, clock: { nowMs: () => Date.parse(deps.clock.nowIso()) } });

  registerOwnerRecoveryRoutes({ errors, app, deps, limiter: loginRateLimiter,
    authenticate: async ({ req }) => (await currentCredential({ deps, req }, { localOwnerSignIn }))?.principal ?? null,
    desktopOwnerReset: localOwnerSignIn.enabled && !!localOwnerSignIn.acceptsCapability,
    ...(localOwnerSignIn.acceptsCapability ? { acceptsDesktopCapability: localOwnerSignIn.acceptsCapability } : {}) });

  registerOwnerMfaRoutes({ errors, app, deps, limiter: loginRateLimiter,
    authenticate: ({ req }) => currentCredential({ deps, req }, { localOwnerSignIn }) });
  registerOwnerPasskeyRoutes({ app, deps, limiter: loginRateLimiter,
    authenticate: ({ req }) => currentCredential({ deps, req }, { localOwnerSignIn }),
    signedIn: async (req, res, result) => {
      await revokeRequestSessions({ deps, req });
      setSessionCookie({ res, rawToken: result.rawToken, expiresAtIso: result.session.expiresAt });
      const user = await deps.userRepo.findByPrincipalId({ workspaceId: deps.workspaceId, principalId: result.principal.id });
      signalAdminSignIn({ deps, principalId: result.principal.id, port: onAdminSignIn });
      res.json({ user: { id: result.principal.id, username: user?.username ?? result.principal.displayName } });
    },
  });
  mountOwnerAuthRoutes({ app, deps, errors }, { loginRateLimiter, localOwnerSignIn, localAccess, onAdminSignIn, onAdminSignOut, identityRateLimit, fromAgentRun });
}

type DesktopControl = Pick<typeof siteLocalAccess, "owned" | "mode" | "appendCookie" | "hasCookie" | "connection">;
export interface AuthRouteOptions {
  localOwnerSignIn?: LocalOwnerSignInPolicy;
  localAccess?: DesktopControl;
  onAdminSignIn?: AdminSignInPort;
  onAdminSignOut?: AdminSignOutPort;
  fromAgentRun?: typeof isSignInFromAgentRun;
  identityRateLimit?: IdentityRequestRateLimit;
}
interface OwnerAuthMountOptions {
  fromAgentRun: typeof isSignInFromAgentRun;
  identityRateLimit: IdentityRequestRateLimit | undefined;
  loginRateLimiter: ReturnType<typeof createRateLimiter>;
  localOwnerSignIn: LocalOwnerSignInPolicy;
  localAccess: DesktopControl;
  onAdminSignIn: AdminSignInPort | undefined;
  onAdminSignOut: AdminSignOutPort | undefined;
}

/** Mounted after the session gate. Fetch the current bearer only for a Copy request. */
export function registerMcpConnectionRoute(
  { app, deps }: { app: Express; deps: SessionAuthDeps },
  { localOwnerSignIn = bootLocalOwnerSignIn, localAccess = siteLocalAccess }: AuthRouteOptions = {},
): void {
  app.get("/api/admin/v1/local-access/mcp-connection", async (req, res, next) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const locked = () => localAccess.owned() && localAccess.mode() === "locked";
      if (req.method !== "GET" || !locked() || !localAccess.hasCookie({ req })
        || !acceptsDesktopOwnerCapability({ req }, { localOwnerSignIn })
        || getAuthedCredentialKind(res) !== "session"
        || !await holdsSiteOwnerAuthority({ deps, workspaceId: deps.workspaceId, principalId: getAuthedPrincipal(res).id })) {
        res.status(403).json({ code: "FORBIDDEN", error: "Open this site as the owner in Tovu Desktop." });
        return;
      }
      const connection = await orFallback({ work: () => localAccess.connection(), fallback: undefined, step: "Read the local MCP connection" });
      if (!connection || !locked()) {
        res.status(503).json({ code: "SERVICE_UNAVAILABLE", error: "Check Local access and try copying again." });
        return;
      }
      res.json({ url: connection.url, token: connection.token });
    } catch (error) { next(error); }
  });
}

const AGENT_SIGN_IN_REFUSAL = "The site's assistant can't sign in as the owner. Use your site tools instead: anything that needs the owner's OK shows an approval card in the chat.";

/** The only place an owner session is minted with no credential, so the only place the caller is
 * checked. A request-scoped store leaves the launcher's pending fallback token untouched. */
async function redeemLocalSession(
  { deps, res, cookieName }: { deps: SessionAuthDeps; res: Response; cookieName: string },
  { fromAgentRun }: Pick<OwnerAuthMountOptions, "fromAgentRun">,
): Promise<OwnerBootRedemption> {
  if (await fromAgentRun({ socket: res.req.socket })) {
    throw new RouteRefusalError({ status: 403, body: { code: "FORBIDDEN", error: AGENT_SIGN_IN_REFUSAL } });
  }
  const store = createBootSessionTokenStore();
  return ownerBootRedemption({ deps, res, token: store.mint() }, { redeem: store.redeem, cookieName });
}

function explicitEmptyObject(req: Request): boolean {
  return !!req.is("application/json") && req.headers["content-length"] !== "0"
    && req.body !== null && typeof req.body === "object" && !Array.isArray(req.body)
    && Object.keys(req.body).length === 0;
}

function ownerSignInPolicy({ req, res, options }: {
  req: Request;
  res: Response;
  options: OwnerAuthMountOptions;
}) {
  const { localOwnerSignIn, localAccess } = options;
  const openDesktop = () => localOwnerSignIn.enabled && !!localOwnerSignIn.acceptsCapability
    && localAccess.owned() && localAccess.mode() === "open";
  const trustedBrowser = () => acceptsDesktopOwnerCapability({ req }, { localOwnerSignIn });
  const installLaunchCookie = () => {
    if (localAccess.owned() && localAccess.mode() === "locked") localAccess.appendCookie({ req, res });
  };
  return { openDesktop, trustedBrowser, installLaunchCookie,
    capability: {
      enabled: localOwnerSignIn.enabled,
      acceptsCapability: () => !localOwnerSignIn.acceptsCapability || openDesktop()
        || localOwnerSignIn.acceptsCapability({ capability: req.get("x-tovu-desktop-owner-signin") }),
      allowsRequest: () => allowsLocalOwnerSignInRequest({
        host: req.headers.host, origin: req.get("origin"), fetchSite: req.get("sec-fetch-site"),
        fetchMode: req.get("sec-fetch-mode"), headers: req.headers,
      }),
    },
  };
}

function authResponseCookies({ res }: { res: Response }): AuthRequest["cookies"] {
  return {
    replaceSession: ({ rawToken, expiresAtIso }, { name } = {}) => { setSessionCookie({ res, rawToken, expiresAtIso }, name ? { name } : {}); return setCookieValues(res); },
    clearSessions: () => { clearSessionCookie(res); return setCookieValues(res); },
  };
}

async function redeemOpenDesktopSession({ deps, res, options, retainSession }: {
  deps: RouteDeps;
  res: Response;
  options: OwnerAuthMountOptions;
  retainSession: () => void;
}): Promise<OwnerBootRedemption> {
  const req = res.req;
  const { localOwnerSignIn } = options;
  res.setHeader("Cache-Control", "no-store");
  if (readSessionToken({ req, localOwnerSignIn }) !== null) {
    const current = await currentCredential({ deps, req }, { localOwnerSignIn });
    if (current?.kind !== "session") return { kind: "refused" };
    // The installed native route calls signedIn for every session answer, including this reuse.
    retainSession();
    return { kind: "session", principal: current.principal, setCookies: [] };
  }
  return redeemLocalSession({ deps, res, cookieName: SESSION_COOKIE }, options);
}

/** The K1 `AuthRequest` for one request: Tovu's cookie, cache-header, limiter, revocation and
 * sign-in policy, bound to the original Express request through `res.req`. Request facts are read
 * lazily, when a route asks for them, exactly where the pre-K1 handlers read them. */
function authRequestFor(
  { deps, res, options }: { deps: RouteDeps; res: Response; options: OwnerAuthMountOptions },
  { browserBoot = false, meterIdentityRead = false } = {},
): AuthRequest {
  const req = res.req;
  const { localOwnerSignIn } = options;
  const { openDesktop, trustedBrowser, installLaunchCookie, capability } = ownerSignInPolicy({ req, res, options });
  let retainedSession = false;
  return {
    // Client-IP resolution (api.spec §3): no explicit trusted-proxy list is supplied here.
    // resolveClientIp falls back to Express's req.ip under the host's trust-proxy policy,
    // or the socket peer; an untrusted X-Forwarded-For is never honored.
    get clientKey() { return resolveClientIp(req); },
    sessionOptions: (): AuthSessionOptions => sessionRequestOptions({ req }),
    rateLimit: { check: async () => {
      const rate = await options.loginRateLimiter.check({ key: resolveClientIp(req) });
      return rate.allowed ? { allowed: true, retryAfterSeconds: 0 } : rate;
    } },
    currentPrincipal: async () => {
      const current = await currentCredential({ deps, req }, { localOwnerSignIn });
      // Account inspection is mounted ahead of the session gate, but shares its read budget.
      if (current && meterIdentityRead && options.identityRateLimit) {
        await enforceIdentityRequestRateLimit({ limit: options.identityRateLimit, res, method: req.method, principalId: current.principal.id });
      }
      if (browserBoot && current?.kind === "session" && trustedBrowser()) installLaunchCookie();
      return current?.principal ?? null;
    },
    revokeSessions: () => signOutRequestSessions({ deps, req, port: options.onAdminSignOut }),
    cookies: authResponseCookies({ res }),
    noStore: () => { res.setHeader("Cache-Control", "no-store"); },
    retryAfter: (seconds) => { res.setHeader("Retry-After", String(seconds)); },
    signedIn: ({ principalId }) => {
      if (!retainedSession) signalAdminSignIn({ deps, principalId, port: options.onAdminSignIn });
    },
    get loopback() { return isLoopbackAddress({ address: req.socket.remoteAddress }) && !hasProxyMarkerHeaders({ headers: req.headers }); },
    localOwnerSignIn: capability,
    redeemBootSession: async ({ token }, { mintLocal } = {}) => {
      if (!mintLocal && token === undefined && openDesktop() && explicitEmptyObject(req)) {
        return redeemOpenDesktopSession({ deps, res, options, retainSession: () => { retainedSession = true; } });
      }
      const result = mintLocal
        ? await redeemLocalSession({ deps, res, cookieName: localSessionCookieName(req) }, options)
        : await ownerBootRedemption({ deps, res, token });
      if (result.kind === "session" && (!mintLocal || trustedBrowser())) installLaunchCookie();
      return result;
    },
  };
}

/** Writes a K1 refusal verbatim. Login and logout answer any other failure with their redacted auth
 * envelope; the boot and `/auth/me*` routes hand it to Express's error chain (OD-2), as their
 * pre-K1 `next(error)` / `asyncRoute` did. */
function ownerAuthErrorPort({ operation }: { operation?: "login" | "logout" }) {
  return ({ res, error }: { res: Response; error: unknown }): void => {
    if (error instanceof RouteRefusalError) { res.status(error.response.status).json(error.response.body); return; }
    // The boot redemption is the only route that throws `OwnerAuthFailure` (`operation: "boot-session"`).
    if (error instanceof OwnerAuthFailure) { sendAuthFailure({ res, error: error.cause, operation: "boot-session" }); return; }
    if (operation) { sendAuthFailure({ res, error, operation }); return; }
    (res.req.next as NextFunction)(error);
  };
}

/** Keep local fixture sign-ins working while requiring a private password on hosted sites. */
function assertHostedPassword({ password }: { password: string }, _optional = {}): void {
  // A persisted starter password can survive a later change to the boot environment.
  if (password === DEFAULT_OWNER_PASSWORD && isServerSite({ env: process.env })) {
    throw new AuthInvalidCredentialsError({ message: "invalid username or password" });
  }
}

/** Mounts the seven `@jini-ai/user-management` owner-auth K1 routes, in their pre-K1 order and
 * position (ahead of the session gate). Deps are read per request, as the inline handlers did.
 * @param required.errors - The owning site's route error ports. They put every mount in reporter mode:
 *   {@link ownerAuthErrorPort} still answers a failure first; a broken answer or write is one record. */
function mountOwnerAuthRoutes({ app, deps, errors }: { app: Express; deps: RouteDeps; errors: RouteErrorPorts }, options: OwnerAuthMountOptions): void {
  // No owner-auth spec asks for `requireSameOrigin`, so this policy is never consulted; it exists only
  // because a reporter-mode host context carries one, and it refuses (fails closed) if a later spec asks.
  const adapter = { originPolicy: { isSameOrigin: () => false }, errors };
  const authenticate = ({ res }: { res: Response }) => authRequestFor({ deps, res, options });
  const ports = (operation?: "login" | "logout") => ({ authenticate, onError: ownerAuthErrorPort({ operation }) });
  const findUserByPrincipalId = (query: { workspaceId: string; principalId: string }) => deps.userRepo.findByPrincipalId(query);
  // Embedding apps may mount auth without the app-wide parser. Keep anonymous login bounded.
  app.use(passwordLoginRoute.path, parsePublicJsonBody);
  mountJsonRoute({ app, spec: { ...passwordLoginRoute, ports: ports("login") }, deps: {
    get identityReady() { return deps.identityReady; }, get mfaStore() { return deps.mfaStore; }, workspaceId: deps.workspaceId,
    login: async (required, sessionOptions) => {
      assertHostedPassword(required.input);
      return login({ deps: authServiceDepsFrom(deps), ...required }, sessionOptions);
    },
    beginOwnerLogin: async (required, sessionOptions) => {
      assertHostedPassword(required.input);
      return beginOwnerLogin({ deps: await ownerMfaDepsFrom({ deps }), ...required }, sessionOptions);
    },
  }, adapter });
  mountJsonRoute({ app, spec: { ...mfaLoginRoute, ports: ports("login") }, deps: {
    workspaceId: deps.workspaceId, findUserByPrincipalId,
    completeOwnerLogin: async (required, sessionOptions) => completeOwnerLogin({ deps: await ownerMfaDepsFrom({ deps }), ...required }, sessionOptions),
  }, adapter });
  mountJsonRoute({ app, spec: { ...logoutRoute, ports: ports("logout") }, deps: { get identityReady() { return deps.identityReady; } }, adapter });
  mountJsonRoute({ app, spec: { ...bootSessionRoute, ports: ports() }, deps: {}, adapter });
  mountJsonRoute({ app, spec: { ...localBootSessionRoute, ports: {
    ...ports(), authenticate: ({ res }) => authRequestFor({ deps, res, options }, { browserBoot: true }),
  } }, deps: {}, adapter });
  mountJsonRoute({ app, spec: { ...currentUserRoute, ports: {
    ...ports(), authenticate: ({ res }) => authRequestFor({ deps, res, options }, { meterIdentityRead: true }),
  } }, deps: {
    workspaceId: deps.workspaceId, findUserByPrincipalId,
    effectivePermissions: ({ workspaceId, principalId }) => getEffectivePermissions({ deps: identityReposFrom({ deps }), input: { workspaceId, principalId } }),
    callerMayManageUserTrash: ({ workspaceId, callerPrincipalId }) => callerMayManageUserTrash({ deps: authServiceDepsFrom(deps), workspaceId, callerPrincipalId }),
    canPublishToLive: () => canPublishToLive({ resolveRuntimeMode }),
  }, adapter });
  mountJsonRoute({ app, spec: { ...createPasswordStatusRoute(), ports: ports() }, deps: {
    workspaceId: deps.workspaceId, findUserByPrincipalId, defaultOwnerPassword: DEFAULT_OWNER_PASSWORD,
    verifyPassword: ({ hash, password }) => deps.passwordHasher.verify({ hash, password }),
  }, adapter });
}
