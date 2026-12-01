import type { RequestHandler, Response } from "express";
import type { JsonRoutePorts, RouteMountOptions } from "@jini-ai/http-kit";
import type { JsonRouteAuthorizeScope, RouteInputContext } from "@jini-ai/core/contracts/server";
import { RouteRefusalError, rejectRoute } from "@jini-ai/core/errors/route-refusal";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { wasAdmittedInRequest } from "#src/server/inbound/shared/request-admissions";
import type { RouteDeps } from "#src/server/routes/types";
import { failureReporterOf, adminFailureResponse, sendAdminFailure, type FailureOptions } from "#src/server/inbound/shared/admin-failure";
import { getAuthedPrincipal, MISSING_ADMIN_PRINCIPAL, permissionForbiddenBody } from "./admin-request-auth.js";
import type { OperatorPrincipalRecord } from "./dev-auth.js";
import { recordAdminRequestFacts, refuseUnlessSessionCredential, type SessionCredentialGate } from "./admin-request-facts.js";
import { routeRequestFactsFor, writeRefusal, writeReturnedFailure } from "../shared/route-mount-support.js";
import { getPublishTrustContext, publishTrustAuthorizeFor } from "./publish-trust-auth.js";

/**
 * @file The host ports every Jini route spec mounts through (RT-K1-0.T). Jini specs are
 * server-framework neutral and answer in core shapes; these ports keep Tovu's wire contract: the
 * mount-path 404, the session principal, the RBAC/publish-credential 403 and the redacted 500 all
 * come from the same helpers the hand-written routes call, so a route moved to Jini answers
 * byte-for-byte as before. Composition only: nothing here is generic enough to leave Tovu.
 */

/** The only `RouteDeps` fields the ports read; a mount passes these plus its route's own deps. */
export interface AdminJsonRoutePortDeps { workspaceId: string; authorize: RouteDeps["authorize"] }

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

// A publishing credential authorizes from its grant's closed capability set, never from RBAC
// (`authorize-guard.ts`). The authorize port has no `res`, so the decision is resolved when the
// principal is read and keyed on that request's own principal copy — never shared across requests.
const publishTrustByContext = new WeakMap<OperatorPrincipalRecord, ReturnType<typeof publishTrustAuthorizeFor>>();

/** `"guarded"` is `authorizeOrRespond` (a publishing credential answers from its grant);
 * `"direct"` is `authorizeDirectOrRespond`, for routes that never consulted that override —
 * switching them is an authorization change for the owner, not part of a move. */
export type AdminRouteAuthorization = "guarded" | "direct";

/** Bind the host failure contract while each route chooses its authorization mode explicitly. */
export function adminRouteMountOptions(
  { operation, authorization }: { operation: string; authorization: AdminRouteAuthorization },
  { message, ...options }: Pick<FailureOptions, "message"> & Omit<AdminJsonRouteMountOptions, "authorization" | "failure"> = {},
): AdminJsonRouteMountOptions {
  return { authorization, failure: { operation, code: "INTERNAL_ERROR", ...(message === undefined ? {} : { message }) }, ...options };
}

/** Per-mount port choices. Every field defaults to the behaviour the hand-written routes had. */
export interface AdminJsonRouteMountOptions {
  /** Per-route `sendAdminFailure` options (operation, status…). */
  failure?: FailureOptions;
  /** The mount-wide decision source; absent means `"guarded"`. */
  authorization?: AdminRouteAuthorization;
  /** Per-permission exceptions to {@link AdminJsonRouteMountOptions.authorization}, keyed by the
   *  permission a spec asks for. A route whose hand-written version answered two checks from two
   *  sources (Menus update-tree: `admin.menus.update` direct, the raw-HTML permission guarded) keeps
   *  both decisions this way instead of forcing one mode on every check. */
  authorizationByPermission?: Readonly<Record<string, AdminRouteAuthorization>>;
  /** Opt-in: a request with no session principal reaches `parse` instead of failing in
   *  `authenticate`. Refused together with {@link AdminJsonRouteMountOptions.sessionCredentialOnly}. Only for routes whose hand-written version refused a bad body BEFORE reading the
   *  principal (so that 400 still wins); the spec must call `authorize` before any side effect,
   *  because that is where the missing principal then fails closed. */
  deferMissingPrincipal?: boolean;
  /** Opt-in: register the handler through `asyncRoute` (named `forwardRejection`), as the
   *  hand-written route was. A rejection that escapes the spec adapter (its own error answer
   *  failing) then reaches `next(error)` and the app's error middleware instead of leaving the
   *  request open; the route-table pin sees the same registration as before the move. */
  forwardRejection?: boolean;
  /** Opt-in (rv1124e FIX 4): an unexpected failure that no `failureFor` claims is rethrown out of `onError`
   *  instead of becoming the generic redacted 500, so `forwardRejection`'s `asyncRoute` hands it to
   *  `next(error)` exactly as the hand-written route did (the app's error middleware picks the status,
   *  including a 4xx `status` passthrough, and sets `res.locals.routeError`). Refusals and failures a
   *  `failureFor` claims (a handler-local catch's own copy) still answer here. Implies `forwardRejection`. */
  forwardUncaughtErrors?: boolean;
  /** Refuse every credential but a session with `rejectUnlessSessionCredential`'s exact 403, in
   *  `authenticate` — after the workspace 404, before parse, authorization or any side effect.
   *  Not combinable with {@link AdminJsonRouteMountOptions.deferMissingPrincipal} (refused at registration):
   *  a deferred missing principal would skip this gate, and gating first would throw on the missing
   *  credential kind and defeat the deferral. No hand-written route needed both. */
  sessionCredentialOnly?: SessionCredentialGate;
  /** The route's own denial reply (media where-used/import-url), instead of `authorizeOrRespond`'s
   *  403 body. Given the decision that was denied; whatever it answers is written as-is. */
  forbidden?: (args: AdminForbiddenArgs) => { status: number; body: unknown };
  /** Per-error failure options (agent-plugins memory: a Node system error has its own operation and
   *  copy); `undefined` keeps {@link AdminJsonRouteMountOptions.failure}. */
  failureFor?: (error: unknown) => FailureOptions | undefined;
  /** `"route"` (default) is `sendAdminFailure`'s method/route-derived copy; `"operation"` is the
   *  operation-only `adminFailureResponse` body the presentation PATCH writes. */
  failureCopy?: "route" | "operation";
  /** Opt-in (w4-routes K): run the workspace refusal INSIDE `authenticate`, after the credential-kind
   *  gate and a deferred missing session, instead of ahead of them — the hand-written order of routes
   *  that called `rejectUnlessSessionCredential` / checked `res.locals.principal` before
   *  `rejectForeignWorkspace` (credential-copy, widget preview). With
   *  {@link AdminJsonRouteMountOptions.deferMissingPrincipal}, a missing session skips the workspace
   *  check and reaches the spec, which must answer its own refusal first (preview's 401). The principal
   *  read still follows the workspace check, as credential-copy's `admitted` did. Refused at
   *  registration on a `requireSameOrigin` spec: http-kit's same-origin gate sits between the workspace
   *  and authenticate ports, so moving the workspace check would silently reorder it too. */
  authenticateBeforeWorkspace?: boolean;
  /** Opt-in (w4-routes K): the route's own legacy workspace refusal instead of the shared
   *  `{ error: "workspace was not found" }` 404. A reply without `body` is `res.sendStatus(status)`
   *  (Express's status text as `text/plain`, site-backups); with `body`, `res.status(status).json(body)`
   *  (the `{ code: "NOT_FOUND", message }` routes). Given the mounted and the requested workspace ids. */
  workspaceRefusal?: (args: AdminWorkspaceRefusalArgs) => AdminWorkspaceRefusalReply;
  /** Opt-in (w4-routes P): a check answered FIRST — in the workspace port, ahead of the workspace 404,
   *  the credential-kind gate and `authenticateBeforeWorkspace`'s order — for a hand-written route that
   *  refused before any of them (the admin-surface writes' own cross-origin 403). It sees only the
   *  request headers it declares (added to the spec's `readHeaders`, so the spec's `raw.headers` also
   *  carries them); a returned reply is written as-is, `undefined` admits the request. */
  preflight?: AdminMountPreflight;
  /** Opt-in: the host's own body-cap 413 for a spec with `maxBodyBytes` (http-kit's `payloadTooLarge` port),
   *  instead of the kit's core envelope. The cap still answers before the workspace 404, as a hand-written
   *  `rejectOversizedJsonBody` middleware did. */
  payloadTooLarge?: (args: { res: Response; maxBytes: number }) => void;
  /** Opt-in: body parsers registered between the path and the handler of THIS route only (http-kit's
   *  `bodyParsers`), as a hand-written route mounted its own `express.urlencoded`. A mount option, not a port. */
  bodyParsers?: readonly RequestHandler[];
  /** Opt-in: writes every `RouteRefusalError` (the workspace 404, the authorize 403, a spec's own refusal) instead of the
   *  flat JSON envelope — for a route whose hand-written version answered `text/plain`. */
  refusalWriter?: (args: { res: Response; error: RouteRefusalError }) => void;
  /** Opt-in: writes an unexpected failure instead of `sendAdminFailure`/`adminFailureResponse`'s JSON — the host owns
   *  the incident report and the copy (a `text/plain` 500). Refusals never reach it. */
  failureWriter?: (args: { res: Response; error: unknown }) => void;
  /** Opt-in: a host check answered in the workspace port RIGHT AFTER the foreign-workspace 404 and before
   *  the principal read, authorization and the handler — for a route whose hand-written version refused on a
   *  deployment gate (sites settings: "Local sites management is disabled.") after the workspace check but
   *  before the session. `preflight` runs before the 404 (wrong order here) and `deferMissingPrincipal`
   *  changes the missing-session answer. A returned reply is written as-is; `undefined` admits the request. */
  afterWorkspace?: (args: { deps: AdminJsonRoutePortDeps }) => { status: number; body: unknown } | undefined;
  /** Opt-in: two unexpected-failure copies by phase — `beforeAuthorize` until the spec's `authorize` has
   *  allowed THIS request (a missing session, an authorizer that crashed), `afterAuthorize` once it has
   *  (sites settings read "Could not read…" vs save "Could not save…"). `failureFor` still wins per error;
   *  `failure` is the fallback for a mount that gives neither. The phase is tracked per request. */
  failureByPhase?: { beforeAuthorize: FailureOptions; afterAuthorize: FailureOptions };
}

/** Per-request "authorize already allowed" marks behind {@link AdminJsonRouteMountOptions.failureByPhase}.
 *  Keyed on the request's `res` and its own principal copy — never held on the mount, so one request's phase
 *  cannot leak into another's. */
interface AuthorizationPhaseTracker {
  begin: (args: { res: Response; principal: OperatorPrincipalRecord }) => void;
  markAuthorized: (args: { context: OperatorPrincipalRecord | undefined }) => void;
  authorized: (args: { res: Response }) => boolean;
}

/** @complexity O(1) per call; one WeakMap entry per in-flight request. */
function createAuthorizationPhaseTracker(): AuthorizationPhaseTracker {
  const marks = new WeakMap<object, { authorized: boolean }>();
  return {
    begin: ({ res, principal }) => { const mark = { authorized: false }; marks.set(res, mark); marks.set(principal, mark); },
    markAuthorized: ({ context }) => { const mark = context && marks.get(context); if (mark) mark.authorized = true; },
    authorized: ({ res }) => marks.get(res)?.authorized ?? false,
  };
}

/** What a {@link AdminMountPreflight.check} is given: its declared headers (lower-cased keys, an absent
 *  header has no key) and the mount's port deps. */
interface AdminPreflightArgs { headers: Readonly<Record<string, string>>; deps: AdminJsonRoutePortDeps }

/** Per-request host deps for one mount (http-kit `RouteMountOptions.requestDeps`): the host binds the
 *  facts only a request holds (socket addresses, a consent cookie, the failure tracker on `res.locals`)
 *  into closures over THAT request, so the spec receives them as deps and never sees `req`. */
export interface RequestDepsMountOption<Deps> {
  requestDeps?: RouteMountOptions<Deps>["requestDeps"];
}

/** A mount-level check evaluated before every other admin gate ({@link AdminJsonRouteMountOptions.preflight}). */
export interface AdminMountPreflight {
  /** The only request headers the check reads (readHeaders-style). */
  readonly readHeaders: readonly string[];
  readonly check: (args: AdminPreflightArgs) => { status: number; body: unknown } | undefined;
}

/** Runs the mount's preflight on its declared headers; a reply is thrown as a refusal `onError` writes as-is.
 * @complexity O(h) in the declared header count. */
function runPreflight(
  { raw, deps, preflight }: { raw: RouteInputContext; deps: AdminJsonRoutePortDeps; preflight: AdminMountPreflight },
  _optional: Record<string, never> = {},
): void {
  const headers: Record<string, string> = {};
  for (const name of preflight.readHeaders) {
    const key = name.toLowerCase();
    const value = raw.headers?.[key];
    if (value !== undefined) headers[key] = value;
  }
  const reply = preflight.check({ headers, deps });
  if (reply) throw new RouteRefusalError(reply);
}

/** What a {@link AdminJsonRouteMountOptions.workspaceRefusal} override is given. */
interface AdminWorkspaceRefusalArgs { workspaceId: string; requested: string }

/** A legacy workspace refusal: no `body` is `sendStatus`'s text reply, a `body` is written as JSON. */
interface AdminWorkspaceRefusalReply { status: number; body?: unknown }

/** Thrown by the workspace check when the mount overrides the refusal; written by `onError` as-is. */
class AdminWorkspaceRefusal extends Error {
  constructor(readonly reply: AdminWorkspaceRefusalReply) { super("workspace was not found"); }
}

/** The workspace refusal (`rejectForeignWorkspace`'s rule, including its `?? ""` fallback): the
 *  shared 404, or the mount's legacy {@link AdminJsonRouteMountOptions.workspaceRefusal}.
 * @complexity O(1). */
function refuseForeignWorkspace(
  { raw, deps, options }: { raw: RouteInputContext; deps: AdminJsonRoutePortDeps; options: AdminJsonRouteMountOptions },
  _optional: Record<string, never> = {},
): void {
  const requested = String(raw.params.workspaceId ?? "");
  if (requested === deps.workspaceId) return;
  if (options.workspaceRefusal) throw new AdminWorkspaceRefusal(options.workspaceRefusal({ workspaceId: deps.workspaceId, requested }));
  rejectRoute({ status: 404, error: "workspace was not found" });
}

/** Writes a legacy workspace refusal exactly as the hand-written route did. @complexity O(1). */
function writeWorkspaceRefusal({ res, reply }: { res: Response; reply: AdminWorkspaceRefusalReply }, _optional: Record<string, never> = {}): void {
  if (reply.body === undefined) { res.sendStatus(reply.status); return; }
  res.status(reply.status).json(reply.body);
}

/** The denied decision a {@link AdminJsonRouteMountOptions.forbidden} override answers. */
interface AdminForbiddenArgs { principalId: string; permission: string; entityType?: string; entityId?: string; reason: string }

/** The mode one permission is answered by: its override, else the mount default (`"guarded"`).
 * @complexity O(1). */
function authorizationFor({ options, permission }: { options: AdminJsonRouteMountOptions; permission: string }, _optional: Record<string, never> = {}): AdminRouteAuthorization {
  const overrides = options.authorizationByPermission;
  const override = overrides && Object.hasOwn(overrides, permission) ? overrides[permission] : undefined;
  return override ?? options.authorization ?? "guarded";
}

/** Whether any check on this mount may answer from a publishing grant, so `authenticate` must read it.
 * @complexity O(k) in the override count. */
function mountMayUseGrant({ options }: { options: AdminJsonRouteMountOptions }, _optional: Record<string, never> = {}): boolean {
  if (options.authorization !== "direct") return true;
  return Object.values(options.authorizationByPermission ?? {}).includes("guarded");
}

type AdminPorts = JsonRoutePorts<AdminJsonRoutePortDeps, OperatorPrincipalRecord>;

/** The host `authorize` port. A by-id route names its entity (`entityId`), as the hand-written routes
 * passed it to `deps.authorize`; an id-free route (list, import) sends no `entityId` key, and a
 * type-free check (users list-roles) no `entityType` key — the hand-written calls pinned exactly that.
 * @complexity O(1) plus the injected authorizer.
 */
async function authorizeWithPorts(
  { args, scope, options }: { args: Parameters<NonNullable<AdminPorts["authorize"]>>[0]; scope: JsonRouteAuthorizeScope; options: AdminJsonRouteMountOptions },
  _optional: Record<string, never> = {},
): Promise<void> {
  const { context, deps, permission } = args;
  // Read off the args object (not destructured with a type) so this compiles whether the adapter's
  // `entityType` is required or optional; the key is forwarded only when the spec named one.
  const entityType: string | undefined = args.entityType;
  if (!context) throw new Error(MISSING_ADMIN_PRINCIPAL);
  // Per permission: a `"direct"` check never consults the grant even when another check on
  // this mount does (Menus update-tree asks one of each).
  const grant = authorizationFor({ options, permission }) === "guarded" ? publishTrustByContext.get(context) : undefined;
  const authorize = grant ?? deps.authorize;
  const entity = { ...(entityType === undefined ? {} : { entityType }), ...(scope.entityId === undefined ? {} : { entityId: scope.entityId }) };
  const result = await authorize({ principalId: context.id, permission, workspaceId: deps.workspaceId, ...entity });
  if (result.allowed) return;
  if (options.forbidden) throw new RouteRefusalError(options.forbidden({ principalId: context.id, permission, ...entity, reason: result.reason }));
  // Same 403 body `authorizeOrRespond` writes (authorize-guard.ts `writeForbidden`).
  throw new RouteRefusalError({ status: 403, body: permissionForbiddenBody({ principalId: context.id, permission, reason: result.reason }) });
}

/** Per-error copy takes precedence over the authorize phase and the mount default. */
function failureOptionsFor({ options, authorized, error }: { options: AdminJsonRouteMountOptions; authorized: boolean; error: unknown }): FailureOptions | undefined {
  const byPhase = options.failureByPhase && (authorized ? options.failureByPhase.afterAuthorize : options.failureByPhase.beforeAuthorize);
  return options.failureFor?.(error) ?? byPhase ?? options.failure;
}

/** An unexpected failure: the per-error options if `failureFor` claims it, else the mount's; written
 * with `sendAdminFailure`'s route-derived copy, or — `failureCopy: "operation"` — exactly as the
 * presentation PATCH writes `adminFailureResponse` (operation-only copy, the request's tracker).
 * @complexity The shared failure lifecycle.
 */
function writeAdminFailure({ res, error, options, authorized, reporter }: { res: Response; error: unknown; options: AdminJsonRouteMountOptions; authorized: boolean; reporter?: Pick<ErrorReporter, "record"> }, _optional: Record<string, never> = {}): void {
  const failure = failureOptionsFor({ options, authorized, error });
  if (options.failureCopy !== "operation") { sendAdminFailure({ res, error, reporter: reporter ?? failureReporterOf({ res }) }, failure); return; }
  const { status, body } = adminFailureResponse({ error, reporter: reporter ?? failureReporterOf({ res }), trackerAlreadyReported: wasAdmittedInRequest({ scope: res.locals?.adminFailureReportScope, error }) }, failure);
  res.status(status).json(body);
}

/** `forwardUncaughtErrors`: a failure `failureFor` claims is written as usual; anything else is rethrown so the
 * mount's `asyncRoute` forwards it to `next(error)`. `failureFor` runs once (it may consume the error, as the
 * folder picker's set does), and its answer is reused for the write.
 * @throws The original error, when unclaimed.
 * @complexity O(1).
 */
function forwardUnlessClaimed({ res, error, options, reporter }: { res: Response; error: unknown; options: AdminJsonRouteMountOptions; reporter?: Pick<ErrorReporter, "record"> }, _optional: Record<string, never> = {}): void {
  const claimed = options.failureFor?.(error);
  if (!claimed) throw error;
  writeAdminFailure({ res, error, options: { ...options, failureFor: () => claimed }, authorized: true, ...(reporter ? { reporter } : {}) });
}

/** Build the admin ports; `failure` carries the per-route `sendAdminFailure` options (operation, status…).
 * @throws At registration, for `deferMissingPrincipal` together with `sessionCredentialOnly`.
 * @returns Ports for `mountJsonRoute`; the workspace and authorize ports read only `AdminJsonRoutePortDeps`.
 * @throws Error at registration for `deferMissingPrincipal` + `sessionCredentialOnly` (rv1123l T6): a
 *   deferred sessionless request would skip the credential gate, which must answer before parse.
 * @complexity O(1) per request beyond the injected authorizer and the shared failure lifecycle.
 */
export function createAdminJsonRoutePorts(
  required: AdminJsonRouteMountOptions & { workspaceScoped?: boolean; requireSameOrigin?: boolean } = {},
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> } = {},
): AdminPorts {
  if (required.deferMissingPrincipal && required.sessionCredentialOnly) {
    throw new Error("admin route ports: deferMissingPrincipal cannot be combined with sessionCredentialOnly — the credential gate must run before parse");
  }
  if (required.authenticateBeforeWorkspace && required.requireSameOrigin) {
    throw new Error("an admin mount cannot set authenticateBeforeWorkspace on a same-origin spec: it would move the same-origin gate ahead of the workspace check too");
  }
  const workspaceFirst = required.workspaceScoped !== false && !required.authenticateBeforeWorkspace;
  // Only a mount that asked for phased copy tracks anything; every other mount's ports are unchanged.
  const phase = required.failureByPhase ? createAuthorizationPhaseTracker() : undefined;
  return {
    // Same rule and body as `rejectForeignWorkspace` (shared/route-guards.ts), before any auth —
    // including its `?? ""` fallback, so a missing param on a workspace path is still the 404.
    // Deployment-level paths (`/api/admin/v1/database/*`, `/recovery/*`) never ran that guard.
    workspace: ({ raw, deps }) => {
      // `preflight`: the mount's own first refusal, before the workspace 404 and every later gate.
      if (required.preflight) runPreflight({ raw, deps, preflight: required.preflight });
      if (workspaceFirst) refuseForeignWorkspace({ raw, deps, options: required });
      // `afterWorkspace`: the host's own refusal, once the workspace is the mounted one and before the session.
      const reply = required.afterWorkspace?.({ deps });
      if (reply) throw new RouteRefusalError(reply);
    },
    // A missing session is deferred only on an opted-in mount (`deferMissingPrincipal`): those
    // hand-written routes validated the body before reading the principal, so their 400 must still
    // win, and `authorize` fails closed below with `getAuthedPrincipal`'s own error (the same
    // redacted 500). Every other mount throws here, before parse, exactly as before.
    authenticate: ({ raw, res, deps }) => {
      if (required.deferMissingPrincipal && !res.locals.principal) return undefined;
      if (required.sessionCredentialOnly) refuseUnlessSessionCredential({ res, gate: required.sessionCredentialOnly });
      // `authenticateBeforeWorkspace`: the refusal the workspace port skipped, after the gates above.
      if (required.authenticateBeforeWorkspace && required.workspaceScoped !== false) refuseForeignWorkspace({ raw, deps, options: required });
      const principal = { ...getAuthedPrincipal(res) };
      recordAdminRequestFacts({ principal, res });
      const publishTrust = mountMayUseGrant({ options: required }) ? getPublishTrustContext(res) : null;
      if (publishTrust) publishTrustByContext.set(principal, publishTrustAuthorizeFor(publishTrust));
      phase?.begin({ res, principal });
      return principal;
    },
    authorize: async (args, scope = {}) => {
      await authorizeWithPorts({ args, scope, options: required });
      phase?.markAuthorized({ context: args.context });
    },
    onError: ({ res, error }) => {
      if (error instanceof RouteRefusalError) { (required.refusalWriter ?? writeRefusal)({ res, error }); return; }
      if (error instanceof AdminWorkspaceRefusal) { writeWorkspaceRefusal({ res, reply: error.reply }); return; }
      if (required.failureWriter) { required.failureWriter({ res, error }); return; }
      if (required.forwardUncaughtErrors) { forwardUnlessClaimed({ res, error, options: required, ...(reporter ? { reporter } : {}) }); return; }
      writeAdminFailure({ res, error, options: required, authorized: phase?.authorized({ res }) ?? false, ...(reporter ? { reporter } : {}) });
    },
    onReturnedError: writeReturnedFailure,
    requestFacts: routeRequestFactsFor,
    // Present only when the mount supplied one, so a default mount's ports carry no extra key.
    ...(required.payloadTooLarge ? { payloadTooLarge: required.payloadTooLarge } : {}),
  };
}

/** The default admin ports: `sendAdminFailure`'s route-derived copy for unexpected failures. */
export const adminJsonRoutePorts = createAdminJsonRoutePorts();

/** The admin ports one mount uses: the shared default instance unless the mount customizes them or its
 * path is deployment-level.
 * Shared by `mountAdminJsonRoute` and `admin-raw-route-ports.ts`'s `mountAdminRawRoute`.
 * @complexity O(options).
 */
export function adminPortsFor(
  { path, options, requireSameOrigin }: { path: string; options: AdminJsonRouteMountOptions; requireSameOrigin?: boolean },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> } = {},
): AdminPorts {
  // A path without `:workspaceId` is deployment-level: its hand-written route never ran the guard.
  const workspaceScoped = path.includes(":workspaceId");
  const customized = Object.values(options).some((value) => value !== undefined);
  return reporter || customized || !workspaceScoped ? createAdminJsonRoutePorts({ ...options, workspaceScoped, requireSameOrigin }, { ...(reporter ? { reporter } : {}) }) : adminJsonRoutePorts;
}
