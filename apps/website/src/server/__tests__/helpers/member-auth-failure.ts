import express from "express";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { memberAuthRefusal } from "@jini-ai/user-management/members/public-member-auth-response";
import { memberSignInRequestRoute } from "@jini-ai/cms/public-http/routes/members/sign-in";
import { memberCompleteSignInRoute } from "@jini-ai/cms/public-http/routes/members/complete-sign-in";
import { mountPublicJsonRoute } from "../../inbound/admin-http/admin-json-route-ports.js";
import { mountPublicRawRoute } from "../../inbound/admin-http/admin-raw-route-ports.js";
import { MEMBER_AUTH_FAILURE, memberSessionCookie } from "../../inbound/public-http/routes/members/complete-sign-in.js";
import { MEMBER_SIGN_IN_FAILURE, memberSignInRefusal } from "../../inbound/public-http/routes/members/sign-in.js";

/** Exercise the mounted member specs and host policies in place of the retired Express writers. */
export function memberAuthFailureApp({ kind, error, errors }: {
  kind: "sign-in" | "complete"; error: () => unknown; errors: RouteErrorPorts;
}, _optional: Record<string, never> = {}) {
  const app = express();
  app.use(express.json());
  const limiter = { check: async () => ({ allowed: true as const }) };
  const fail = async (): Promise<never> => { throw error(); };
  if (kind === "sign-in") {
    mountPublicJsonRoute({ app, errors, spec: memberSignInRequestRoute, workspaceId: "ws", failure: MEMBER_SIGN_IN_FAILURE,
      deps: { workspaceId: "ws", emailLimiter: limiter, ipLimiter: limiter, prepareSignIn: fail,
        signInRequested: () => {}, deliverInBackground: () => {}, refusalFor: memberSignInRefusal },
    });
  } else {
    mountPublicRawRoute({ app, errors, spec: memberCompleteSignInRoute, workspaceId: "ws", failure: MEMBER_AUTH_FAILURE,
      deps: { workspaceId: "ws", attemptLimiter: limiter, completeSignIn: fail, sessionCookie: memberSessionCookie,
        signedIn: () => {}, toPublicMember: ({ member }: { member: unknown }) => member, refusalFor: memberAuthRefusal },
    });
  }
  return { app, url: `/api/members/v1/workspaces/ws/sign-in${kind === "complete" ? "/complete" : ""}`,
    body: kind === "sign-in" ? { email: "reader@example.test" } : { token: "challenge-token" } };
}
