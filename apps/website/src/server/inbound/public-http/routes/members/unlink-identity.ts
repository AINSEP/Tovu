import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express, Request, Response, NextFunction } from "express";
import { nowIso } from "@jini-ai/core/primitives";
import { bindMemberUnlinkIdentityRoute } from "@jini-ai/cms/public-http/routes/members/unlink-identity";
import { memberPreflightApp } from "@jini-ai/cms/public-http/routes/members/route-binding";
import { createMemberIdentityUnlinkRequests } from "@jini-ai/user-management/member-login/unlink-identity";
import { mountPublicRawRoute } from "#src/server/inbound/admin-http/admin-raw-route-ports";
import { checkMemberPost } from "./deps.js";
import { MEMBER_AUTH_FAILURE, memberSessionCookie } from "./complete-sign-in.js";
import { currentOidcMember, memberOidcHeaders, memberOidcProviderId, memberOidcRefusal, type MemberOidcRouteDeps } from "./oidc-deps.js";

/** Raw mounting appends the reissued member cookie after any earlier Set-Cookie. */
export const registerMemberUnlinkIdentityRoute = ({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: MemberOidcRouteDeps }, _options = {}): void => {
  const binding = bindMemberUnlinkIdentityRoute({
    writeHeaders: ({ res }: { req: Request; res: Response }) => memberOidcHeaders({ res }), observe: () => undefined,
    check: ({ req, res }) => checkMemberPost({ req, res, deps: deps.members }),
    deps: { ...createMemberIdentityUnlinkRequests({
      workspaceId: () => deps.members.workspaceId, readLinks: () => deps.links,
      readCurrent: ({ cookieHeader }) => currentOidcMember({ req: { headers: { cookie: cookieHeader } }, deps: deps.members }),
      readProviderId: ({ providerId }) => memberOidcProviderId({ req: { params: { providerId: providerId as string } } }),
      readPasswordHash: input => deps.members.memberRepo.findPasswordHash(input), revokeSessions: input => deps.members.memberSessionRepo.revokeAllForMember(input),
      saveMember: member => deps.members.memberRepo.save(member), nowIso: () => nowIso({ clock: deps.members.clock }),
    }), ipLimiter: { check: input => deps.members.passwordSignInPerIpLimiter.check(input) }, perMemberLimiter: { check: input => deps.members.passwordSetPerMemberLimiter.check(input) },
    sessionCookie: memberSessionCookie, refusalFor: memberOidcRefusal },
  });
  // Origin policy and the post-parse cap need the whole host request, ahead of the spec.
  const view = memberPreflightApp<Express, Request, Response, NextFunction>({ app, method: "post", register: (path, handler) => app.post(path, handler), preflight: binding.preflight });
  mountPublicRawRoute({ errors, app: view, spec: binding.spec, deps: binding.deps, failure: MEMBER_AUTH_FAILURE, workspaceId: deps.members.workspaceId });
};
