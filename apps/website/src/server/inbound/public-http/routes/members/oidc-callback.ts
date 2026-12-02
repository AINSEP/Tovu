import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express, Request, Response } from "express";
import { bindMemberOidcCallbackRoute, type MemberOidcCallbackRouteDeps } from "@jini-ai/cms/public-http/routes/members/oidc-callback";
import { completeMemberOidcCallbackRequest, requireOidcContinuationDelivery } from "@jini-ai/user-management/member-login/oidc-request";
import { captureVisitorEvent } from "@jini-ai/analytics/site/visitor-analytics";
import { mountPublicRawRoute } from "#src/server/inbound/admin-http/admin-raw-route-ports";
import { observeMemberSignInFailure } from "./analytics.js";
import { checkMemberRequestLimits, checkMemberWorkspace } from "./deps.js";
import { MEMBER_AUTH_FAILURE } from "./complete-sign-in.js";
import { MEMBER_OIDC_BINDING_COOKIE, memberOidcRequestPorts, memberOidcCookieHeader, memberOidcErrorLocation,
  memberOidcGetApp, memberOidcHeaders, MemberOidcCancelled, type MemberOidcRouteDeps } from "./oidc-deps.js";

const discarded = { setHeader: () => discarded, status: () => discarded, json: () => discarded };
/** Tovu cookie scopes, locations, counters and visitor events; Jini owns completion ordering. */
export const registerMemberOidcCallbackRoute = ({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: MemberOidcRouteDeps }, _options = {}): void => {
  const binding = bindMemberOidcCallbackRoute({
    writeHeaders: (req: Request) => memberOidcHeaders({ res: req.res! }),
    observe: req => observeMemberSignInFailure({ deps: deps.members, request: req, response: req.res!, method: "oidc" }), check: req => checkMemberWorkspace({ req, res: req.res!, deps: deps.members }),
    deps: { ipLimiter: { check: input => deps.members.magicLinkCompleteAttemptLimiter.check(input) }, flowCookie: memberOidcCookieHeader, errorLocation: memberOidcErrorLocation, signedInLocation: "/account" },
    requestDeps: ({ request: req, deps: base }) => ({ ...base, callbackUrl: memberOidcRequestPorts({ req, deps, cookieName: MEMBER_OIDC_BINDING_COOKIE }).callbackUrl,
      complete: () => completeMemberOidcCallbackRequest({ ...memberOidcRequestPorts({ req, deps, cookieName: MEMBER_OIDC_BINDING_COOKIE }),
        query: () => req.query, cancelled: () => new MemberOidcCancelled(),
        deliveryAllowed: ({ email }) => requireOidcContinuationDelivery({ check: () => checkMemberRequestLimits({ req, res: discarded as unknown as Response, deps: deps.members, email,
          emailLimiter: deps.members.magicLinkPerEmailLimiter, ipLimiter: deps.members.magicLinkPerIpLimiter }) }),
        continuationLocation: ({ providerId, challengeId, continuation }) => `/signin#${new URLSearchParams({ oidc: providerId, challengeId, continuation })}` }),
      onFailed: () => void captureVisitorEvent({ deps: deps.members, request: req, name: "member_sign_in_failed", properties: { method: "oidc", realm: "member", reasonClass: "authentication_failed" } }),
    }),
  });
  mountPublicRawRoute<MemberOidcCallbackRouteDeps>({ errors, app: memberOidcGetApp({ app, deps: deps.members }), spec: binding.spec, deps: binding.deps, failure: MEMBER_AUTH_FAILURE, workspaceId: deps.members.workspaceId }, { requestDeps: ({ req, deps: base }) => binding.requestDeps({ request: req, deps: base }) });
};
