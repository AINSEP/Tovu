import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";
import { bindMemberOidcCallbackRoute, type MemberOidcCallbackRouteDeps } from "@jini-ai/cms/public-http/routes/members/oidc-callback";
import { completeMemberOidcCallbackRequest, requireOidcContinuationDelivery } from "@jini-ai/user-management/member-login/oidc-request";
import { memberRequestLimitReply } from "@jini-ai/cms/public-http/routes/members/shared";
import { resolveClientIp } from "#src/contracts/core/rate-limit/rate-limit";
import { mountPublicRawRoute } from "#src/server/inbound/admin-http/admin-raw-route-ports";
import { captureMemberSignInFailure, observeMemberSignInFailure } from "./analytics.js";
import { checkMemberWorkspace } from "./deps.js";
import { MEMBER_AUTH_FAILURE } from "./complete-sign-in.js";
import { MEMBER_OIDC_BINDING_COOKIE, memberOidcRequestPorts, memberOidcCookieHeader, memberOidcErrorLocation,
  memberOidcPreflightApp, memberOidcHeaders, MemberOidcCancelled, type MemberOidcHttpRequest, type MemberOidcRouteDeps } from "./oidc-deps.js";

/** Tovu cookie scopes, locations, counters and visitor events; Jini owns completion ordering. */
export const registerMemberOidcCallbackRoute = ({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: MemberOidcRouteDeps }, _options = {}): void => {
  const binding = bindMemberOidcCallbackRoute<MemberOidcHttpRequest>({
    writeHeaders: memberOidcHeaders,
    observe: ({ req, res }) => observeMemberSignInFailure({ deps: deps.members, request: req, response: res, method: "oidc" }),
    check: ({ req, res }) => checkMemberWorkspace({ req, res, deps: deps.members }),
    deps: { ipLimiter: { check: input => deps.members.magicLinkCompleteAttemptLimiter.check(input) }, flowCookie: memberOidcCookieHeader, errorLocation: memberOidcErrorLocation, signedInLocation: "/account" },
    requestDeps: ({ request: { req }, deps: base }) => ({ ...base, callbackUrl: memberOidcRequestPorts({ req, deps, cookieName: MEMBER_OIDC_BINDING_COOKIE }).callbackUrl,
      complete: () => completeMemberOidcCallbackRequest({ ...memberOidcRequestPorts({ req, deps, cookieName: MEMBER_OIDC_BINDING_COOKIE }),
        query: () => req.query, cancelled: () => new MemberOidcCancelled(),
        deliveryAllowed: ({ email }) => requireOidcContinuationDelivery({ check: async () => !await memberRequestLimitReply({ clientAddress: resolveClientIp(req), email,
          emailLimiter: deps.members.magicLinkPerEmailLimiter, ipLimiter: deps.members.magicLinkPerIpLimiter }) }),
        continuationLocation: ({ providerId, challengeId, continuation }) => `/signin#${new URLSearchParams({ oidc: providerId, challengeId, continuation })}` }),
      onFailed: () => captureMemberSignInFailure({ deps: deps.members, request: req, method: "oidc" }),
    }),
  });
  mountPublicRawRoute<MemberOidcCallbackRouteDeps>({ errors, app: memberOidcPreflightApp({ app, method: binding.spec.method, preflight: binding.preflight }), spec: binding.spec, deps: binding.deps, failure: MEMBER_AUTH_FAILURE, workspaceId: deps.members.workspaceId }, { requestDeps: ({ req, res, deps: base }) => binding.requestDeps({ request: { req, res }, deps: base }) });
};
