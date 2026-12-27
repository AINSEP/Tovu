import { MEMBER_SENDER_NOT_CONFIGURED_MESSAGE } from "#src/features/members/sign-in-copy";
import { adminRouteMountOptions, adminRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import { createTovuReadyLoginProviderList, loginCredentialPorts } from "#src/features/member-login/bindings";
import { loadBundledLoginProviders } from "../member-login-bundled.js";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { reportServerFailure } from "#src/server/inbound/shared/admin-failure";
import { memberDeleteRoute } from "@jini-ai/cms/admin-http/routes/members/delete";
import { memberDisableRoute } from "@jini-ai/cms/admin-http/routes/members/disable";
import { memberGetRoute } from "@jini-ai/cms/admin-http/routes/members/get-by-id";
import { memberListRoute } from "@jini-ai/cms/admin-http/routes/members/list";
import type { MemberErrorClassifier } from "@jini-ai/cms/admin-http/routes/members/shared";
import { memberRequestMagicLinkRoute } from "@jini-ai/cms/admin-http/routes/members/request-magic-link";
import { toMembersWriteServiceDeps, type MembersRouteDeps } from "#src/server/inbound/admin-http/routes/members/deps";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { registerMemberLoginProvidersRoute, registerPublicMemberForgotPasswordRoute, registerPublicMemberMeRoute, registerPublicMemberPasswordSignInRoute, registerPublicMemberResetPasswordRoute, registerPublicMemberSetPasswordRoute, registerPublicMemberSignOutRoute, registerPublicMemberSignInRequestRoute, registerPublicMemberCompleteSignInRoute } from "./public-members.js";
import type { MemberPublicRouteDeps } from "#src/server/inbound/public-http/routes/members/deps";
import type { RouteRegistration, ServerModuleHandle } from "./types.js";
type MembersRouteRegistrar = (required: { errors: RouteErrorPorts; app: Express; deps: MembersRouteDeps }, optional?: Record<string, never>) => void;

/**
 * @file Public surface (barrel) for the `members` Tier-2 core library (ADR-030).
 *
 * ADR-009 §1: a module's public contract is its `index.ts`; boundary lint
 * forbids deep imports. This now ships the real in-memory repo adapters, the
 * console mail adapter, the `MemberAccessResolver` implementation, and the
 * `MembersWriteService` implementation (the ADR-030 follow-up build) in
 * addition to the original interfaces/types.
 *
 * Placement note: this staging location is `src/members/` per the design brief;
 * the module's production home is `src/features/membership/` (matching the admin
 * sitemap's `features/membership`), and in the target monorepo layout a Tier-2
 * lib at `packages/core/src/lib/members/` (tovu-v2-design §3.5). See ADR-030.
 */
// ADR-046 Phase 1 (2026-07-16): the ADR-006 rule-of-two "second adapter" half — already fully
// built and contract-tested (`__tests__/repo.contract.test.ts`) but never wired into a real
// composition root until now (`apps/website/src/server/runtime/composition/deps.ts`).
// `SubscriberDirectoryPort` consumer-side seam Members implements (`../newsletter/ports`).
// Now: the `members` barrel is gone; each Members module is a leaf subpath of `@jini-ai/user-management/members/*`,
// and this module (with `features/members/repo.ts`'s SQL adapters) is where Tovu composes them.
import { randomBytes } from "node:crypto";
import { resolveLoginCredentials } from "@jini-ai/user-management/member-login/credentials";
import { disableMember } from "@jini-ai/user-management/members/member-admin-writes";
import { trashMember } from "@jini-ai/user-management/members/trash-member";
import { requestSignInLink } from "@jini-ai/user-management/members/member-challenge-request";
import { MemberConflictError, MemberNotFoundError, MemberSignInUnavailableError, MemberValidationError } from "@jini-ai/user-management/members/types";
import { SenderIdentityNotConfiguredError } from "#src/platform/mail/index";
import { SqlMemberExternalIdentityRepo } from "@jini-ai/user-management/members/repo";
import { memberSqlDeps } from "#src/features/members/repo.sqlite";
import { bundledAgentPluginsDir } from "#src/server/runtime/composition/site-paths";
import { createTovuOAuthHttpPorts } from "#src/platform/oauth/endpoint-safety";
import { checkMemberWorkspace, toPublicMembersWriteServiceDeps } from "#src/server/inbound/public-http/routes/members/deps";
import { registerMemberOidcStartRoute } from "#src/server/inbound/public-http/routes/members/oidc-start";
import { registerMemberOidcCallbackRoute } from "#src/server/inbound/public-http/routes/members/oidc-callback";
import { registerMemberOidcVerifyEmailRoute } from "#src/server/inbound/public-http/routes/members/oidc-verify-email";
import { registerMemberUnlinkIdentityRoute } from "#src/server/inbound/public-http/routes/members/unlink-identity";
import { MEMBER_OIDC_PATH } from "@jini-ai/core/contracts/headless/member-login";
import { memberOidcHeaders, type MemberOidcRouteDeps } from "#src/server/inbound/public-http/routes/members/oidc-deps";
import { beginAuthorizationCode, completeAuthorizationCode, createSealedAuthorizationState, createSealerStateCodec, validateOidcIdToken } from "@jini-ai/oauth";
import { formatAad } from "@jini-ai/platform/secrets";
import type { Express } from "express";

/** The members library's error classes live in `features/members` (a Jini spec cannot import them), so the
 *  host names each class for the specs, which own the status each route answers it with. The classes are
 *  plain siblings: the order here is not significant. @complexity O(1). */
const classifyMemberError: MemberErrorClassifier = ({ err }, _optional = {}) => {
  if (err instanceof MemberNotFoundError) return "not-found";
  if (err instanceof MemberConflictError) return "conflict";
  if (err instanceof MemberValidationError) return "validation";
  if (err instanceof MemberSignInUnavailableError) return "sign-in-unavailable";
  if (err instanceof SenderIdentityNotConfiguredError) return "sender-not-configured";
  return undefined;
};

export const registerAdminMemberListRoute: MembersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: memberListRoute, deps: { ...adminRoutePortDeps({ deps }), memberRepo: deps.memberRepo } }, adminRouteMountOptions({ operation: "routes/members/list", authorization: "direct" }));
};

export const registerAdminMemberGetRoute: MembersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: memberGetRoute, deps: { ...adminRoutePortDeps({ deps }), memberRepo: deps.memberRepo, classifyMemberError } }, adminRouteMountOptions({ operation: "routes/members/get-by-id", authorization: "direct" }));
};

/**
 * C058: the reload copy for a disable that lost the member compare-and-set. It is the admin's shared
 * `VERSION_CONFLICT_MESSAGE` text: the members screen shows the server `error` as-is, and the
 * `VERSION_CONFLICT` code lets any caller classify it like the other editors' stale saves.
 */
export const MEMBER_VERSION_CONFLICT_MESSAGE =
  "Someone else changed this while you were editing. Your changes were not saved. Copy anything you want to keep, then reload to see their version.";

/** The write service takes the member bundle built from this request's deps, so it is bound lazily here. The
 *  classifier's `conflict` kind (`MemberConflictError`) is what the spec answers with the reload copy above. */
export const registerAdminMemberDisableRoute: MembersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const disable = {
    disableMember: (input: { workspaceId: string; memberId: string }) => disableMember({ deps: toMembersWriteServiceDeps(deps), input }),
    classifyMemberError, versionConflictMessage: MEMBER_VERSION_CONFLICT_MESSAGE,
  };
  mountAdminJsonRoute({ errors, app, spec: memberDisableRoute, deps: { ...adminRoutePortDeps({ deps }), ...disable } }, adminRouteMountOptions({ operation: "routes/members/disable", authorization: "guarded" }));
};

/** The trash move is the members library's, bound here to this request's repo, remover and clock. The
 *  shared adapter revokes sessions and links in the same transaction. */
export const registerAdminMemberDeleteRoute: MembersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const remove = {
    trashMember: (input: Parameters<typeof trashMember>[0]) => trashMember(input, { members: deps.memberRepo, remove: deps.removeMember, clock: deps.clock }),
    classifyMemberError,
  };
  mountAdminJsonRoute({ errors, app, spec: memberDeleteRoute, deps: { ...adminRoutePortDeps({ deps }), ...remove } }, adminRouteMountOptions({ operation: "routes/members/delete", authorization: "guarded" }));
};

/**
 * POST request-magic-link: an operator-triggered resend of a member's sign-in link. The challenge service
 * takes the member bundle built from this request's deps, so it is bound lazily here; `requestSignInLink` is
 * read from the members library at call time. The limiter is the app's shared `MAGIC_LINK_PER_EMAIL`
 * instance (C-015), consulted by the spec only after `authorize()` (INV-NEW-03). Direct RBAC, as before.
 */
export const registerAdminMemberRequestMagicLinkRoute: MembersRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const magicLink = {
    magicLinkPerEmailLimiter: deps.magicLinkPerEmailLimiter,
    requestSignInLink: (input: { workspaceId: string; email: string; redirectPath: string | undefined }) => requestSignInLink({ deps: toMembersWriteServiceDeps(deps), input }),
    classifyMemberError, senderNotConfiguredMessage: MEMBER_SENDER_NOT_CONFIGURED_MESSAGE,
  };
  mountAdminJsonRoute({ errors, app, spec: memberRequestMagicLinkRoute, deps: { ...adminRoutePortDeps({ deps }), ...magicLink } }, adminRouteMountOptions({ operation: "routes/members/request-magic-link", authorization: "direct" }));
};

/** Composition owns the only identity adapter and transaction binding. An in-memory-only boot
 * has no transactional member store: keep OIDC unavailable rather than mix durable identities
 * with unrelated memory members. Tests inject complete route deps at the HTTP boundary.
 * @complexity O(1) construction; providers/credentials are re-admitted on each protocol leg.
 */
export function createMemberOidcRouteDeps(required: { admin: MembersRouteDeps; public: MemberPublicRouteDeps; reporter: Pick<ErrorReporter, "record"> }, _options = {}): MemberOidcRouteDeps | undefined {
  const { admin, public: members, reporter } = required;
  const kernel = admin.contentKernel;
  if (!kernel || !members.origin) return undefined;
  const credentials = { repo: admin.customCredentialSetRepo, sealer: admin.siteAssistantSecretSealer };
  const sourceRoot = bundledAgentPluginsDir();
  const listProviders = createTovuReadyLoginProviderList({ loadBundledProviders: () => loadBundledLoginProviders({ sourceRoot }),
    loadContributions: admin.agentPluginLifecycle.loadPluginContributions, credentials });
  return { members, listProviders,
    protocol: { clock: members.clock, randomBytesFn: ({ byteLength }) => randomBytes(byteLength),
      httpPorts: createTovuOAuthHttpPorts({ http: admin.mediaGenerationHttpClient }),
      sealer: admin.siteAssistantSecretSealer, keyring: admin.siteAssistantSecretKeyring, origin: members.origin,
      resolveProvider: async ({ workspaceId, providerId }) => (await listProviders({ workspaceId })).find(provider => provider.id === providerId) ?? null,
      resolveClient: input => resolveLoginCredentials({ deps: loginCredentialPorts({ credentials }), ...input }),
      appIdentity: { clientDisplayName: "Tovu members", softwareId: "tovu-member-login" },
      beginAuthorizationCode, completeAuthorizationCode, createSealedAuthorizationState, createSealerStateCodec, validateOidcIdToken, formatAad },
    links: { ...toPublicMembersWriteServiceDeps(members), identities: new SqlMemberExternalIdentityRepo(memberSqlDeps({ store: kernel })),
      transaction: body => kernel.transaction(body), lockKey: key => kernel.lockKey(key),
      // The visitor gets only the fixed LOGIN_UNAVAILABLE code; the redacted cause goes to the server log.
      reportFailure: ({ operation, error }) => { reportServerFailure({ error, operation: `public:${operation}` }, { reporter }); } } };
}

/** Register the public-only dependency bundle. No admin capability reaches an OIDC handler.
 * @complexity O(1), fixed route count. Missing durable composition fails closed.
 */
function registerOidcRoutes({ errors, app, deps, members }: { errors: RouteErrorPorts; app: Express; deps?: MemberOidcRouteDeps; members: MemberPublicRouteDeps }, _options = {}): void {
  if (!deps) {
    app.get("/api/members/v1/workspaces/:workspaceId/login-providers", (req, res) => {
      memberOidcHeaders({ res });
      if (!checkMemberWorkspace({ req, res, deps: members })) return;
      res.json({ providers: [] });
    });
    app.all([`${MEMBER_OIDC_PATH}/start`, `${MEMBER_OIDC_PATH}/callback`, `${MEMBER_OIDC_PATH}/verify-email`,
      "/api/members/v1/workspaces/:workspaceId/identities/:providerId/unlink"], (req, res) => {
      memberOidcHeaders({ res });
      if (!checkMemberWorkspace({ req, res, deps: members })) return;
      res.status(503).json({ error: "member login failed", code: "LOGIN_UNAVAILABLE" });
    });
    return;
  }
  registerMemberLoginProvidersRoute({ errors, app, deps });
  registerMemberOidcStartRoute({ errors, app, deps });
  registerMemberOidcCallbackRoute({ errors, app, deps });
  registerMemberOidcVerifyEmailRoute({ errors, app, deps });
  registerMemberUnlinkIdentityRoute({ errors, app, deps });
}

/**
 * @file ADR-046 Phase 3 (SPEC-038) — the `members` server module (ADR-030 Members admin CRUD +
 * ADR-PIPE-013 public sign-in).
 *
 * K1 (RT-K1-adm-members): list, get-by-id, disable and delete are Jini route specs
 * (`@jini-ai/cms/admin-http/routes/members/*`) mounted behind the admin ports; `RouteDeps` is read only
 * here, at registration, so each spec sees its own small deps. The members library is not in Jini yet,
 * so the specs take its collaborators as injected deps: the disable write service, the trash move and
 * `classifyMemberError` (the library's error classes). `request-magic-link` (w3 C2d) is a spec too: its 429
 * carries `Retry-After` through `routeReply`, and the limiter and sender-not-configured copy are injected.
 *
 * Owns 18 registrations: 5 admin routes (list/get/disable/delete/request-magic-link), 8
 * public member auth routes and 5 member OIDC routes. The original registrations moved here
 * from `app.ts`'s `createApp()` retain their relative order. Owner 2026-10-24
 * adds DELETE-to-Trash alongside Disable.
 *
 * Genuinely needs TWO deps objects, not one: `MembersRouteDeps`/`MemberPublicRouteDeps` already
 * existed pre-slice as a deliberate split (`apps/website/src/server/inbound/admin-http/routes/members/deps.ts`/`routes/members/deps.ts`)
 * — the public sign-in family must never carry an `authorize`/session field (ADR-PIPE-013
 * Enforcement: "no route in either family may read the other's cookie"), while the admin family
 * needs the full session-gated surface. This module does not force them into one shape; see those
 * two files' own headers for the full split rationale.
 *
 * `MembersRouteDeps extends RouteDeps` (a widening, not a narrowing — see that file's header, which
 * documents this as a historical artifact awaiting `RouteDeps` to carry the fields directly), so
 * `deps.admin` is passed straight through to each admin registrar's existing `RouteRegistrar`
 * (`(app, deps: RouteDeps) => void`) signature unchanged; no retyping of those 4 route files was
 * needed or done, unlike `media`/`taxonomy` in SPEC-034 (which were genuine narrowings).
 */
export function createMembersModule(deps: {
  admin: MembersRouteDeps;
  public: MemberPublicRouteDeps;
  /** The site's composed failure reporter: the detached delivery and login-link failures have no request to read it from. */
  reporter: Pick<ErrorReporter, "record">;
}, options: { oidc?: MemberOidcRouteDeps } = {}): ServerModuleHandle<RouteRegistration> {
  const oidc = options.oidc ?? createMemberOidcRouteDeps(deps);
  return {
    name: "members",
    registerRoutes: ({ errors, app }, _options = {}) => {
      registerAdminMemberListRoute({ errors, app, deps: deps.admin });
      registerAdminMemberGetRoute({ errors, app, deps: deps.admin });
      registerAdminMemberDisableRoute({ errors, app, deps: deps.admin });
      registerAdminMemberDeleteRoute({ errors, app, deps: deps.admin });
      registerAdminMemberRequestMagicLinkRoute({ errors, app, deps: deps.admin });
      registerPublicMemberSignInRequestRoute({ errors, app, deps: deps.public, reporter: deps.reporter });
      registerPublicMemberCompleteSignInRoute({ errors, app, deps: deps.public });
      registerPublicMemberPasswordSignInRoute({ errors, app, deps: deps.public });
      registerPublicMemberForgotPasswordRoute({ errors, app, deps: deps.public, reporter: deps.reporter });
      registerPublicMemberResetPasswordRoute({ errors, app, deps: deps.public });
      registerPublicMemberSetPasswordRoute({ errors, app, deps: deps.public });
      registerPublicMemberMeRoute({ errors, app, deps: deps.public }, { login: oidc });
      registerPublicMemberSignOutRoute({ errors, app, deps: deps.public });
      registerOidcRoutes({ errors, app, deps: oidc, members: deps.public });
    },
  };
}
