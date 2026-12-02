import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";
import { bindMemberOidcVerifyEmailRoute, type MemberOidcVerifyEmailRouteDeps } from "@jini-ai/cms/public-http/routes/members/oidc-verify-email";
import { memberPostApp } from "./post-app.js";
import { readOidcEmailProof, verifyMemberOidcEmailRequest } from "@jini-ai/user-management/member-login/oidc-request";
import { toPublicMemberResponse } from "@jini-ai/user-management/members/public-member-response";
import { mountPublicRawRoute } from "#src/server/inbound/admin-http/admin-raw-route-ports";
import { observeMemberSignInFailure } from "./analytics.js";
import { checkMemberPost } from "./deps.js";
import { MEMBER_AUTH_FAILURE } from "./complete-sign-in.js";
import { MEMBER_OIDC_PROOF_COOKIE, memberOidcRequestPorts, memberOidcCookieHeader,
  memberOidcHeaders, memberOidcRefusal, type MemberOidcHttpRequest, type MemberOidcRouteDeps } from "./oidc-deps.js";

/** Tovu's strict counters, proof cookie, member-created hook and fail-closed refusal copy. */
export const registerMemberOidcVerifyEmailRoute = ({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: MemberOidcRouteDeps }, _options = {}): void => {
  const binding = bindMemberOidcVerifyEmailRoute<MemberOidcHttpRequest>({
    writeHeaders: memberOidcHeaders,
    observe: ({ req, res }) => observeMemberSignInFailure({ deps: deps.members, request: req, response: res, method: "oidc" }), check: ({ req, res }) => checkMemberPost({ req, res, deps: deps.members }),
    deps: { ipLimiter: { check: input => deps.members.magicLinkCompleteAttemptLimiter.check(input) }, parseProof: readOidcEmailProof,
      flowCookie: memberOidcCookieHeader, signedInLocation: "/account", refusalFor: memberOidcRefusal },
    requestDeps: ({ request: { req }, deps: base }) => ({ ...base,
      callbackUrl: memberOidcRequestPorts({ req, deps, cookieName: MEMBER_OIDC_PROOF_COOKIE }).callbackUrl,
      verify: ({ proof }) => verifyMemberOidcEmailRequest({ ...memberOidcRequestPorts({ req, deps, cookieName: MEMBER_OIDC_PROOF_COOKIE }), proof, member: result => toPublicMemberResponse({ member: result.member }) }),
    }),
  });
  const view = memberPostApp({ app, preflight: binding.preflight });
  mountPublicRawRoute<MemberOidcVerifyEmailRouteDeps>({ errors, app: view, spec: binding.spec, deps: binding.deps, failure: MEMBER_AUTH_FAILURE, workspaceId: deps.members.workspaceId }, { requestDeps: ({ req, res, deps: base }) => binding.requestDeps({ request: { req, res }, deps: base }) });
};
