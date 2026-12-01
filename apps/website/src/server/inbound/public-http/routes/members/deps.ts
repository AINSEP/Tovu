import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { captureVisitorEvent } from "@jini-ai/analytics/site/visitor-analytics";
import type { VisitorAnalyticsDeps } from "@jini-ai/analytics/site/contracts";
/**
 * @file Deps bundle for the new PUBLIC (unauthenticated) `members` route family
 * (ADR-PIPE-013 Decision §2-3).
 *
 * Purpose:
 * `MemberPublicRouteDeps` is deliberately NARROWER than
 * `apps/website/src/server/inbound/admin-http/routes/members/deps.ts`'s `MembersRouteDeps` — no `authorize`, no
 * admin session dependency at all. This route family
 * (`POST .../sign-in`, `POST .../sign-in/complete`) must stay unauthenticated
 * by design (ADR-030 §3): a visitor has no admin session, and must never be
 * required to have one to sign in.
 *
 * Architectural role:
 * Composition-boundary glue only — no business logic. Mirrors
 * `apps/website/src/server/inbound/admin-http/routes/members/deps.ts`'s `toMembersWriteServiceDeps` helper.
 */
import type { MagicLinkTokenRepoPort, MemberRepoPort, MemberSessionRepoPort, MemberSubscriptionRepoPort, MemberTierRepoPort, MembersWriteServiceDeps } from "@jini-ai/user-management/members/ports";
import type { PositionalMailer as MailerPort } from "@jini-ai/platform/mail";
import type { Clock as ClockPort, IdGenerator as IdGeneratorPort, UUID } from "@jini-ai/core/primitives";
import type { OriginRegistryPort } from "@jini-ai/core/contracts/server/verified-origin";
import type { RateLimiter } from "#src/contracts/core/rate-limit/rate-limit";
import type { MailSenderIdentityPort } from "@jini-ai/core/contracts/site/platform-mail";
import type { PasswordHasherPort, PrincipalRepoPort } from "@jini-ai/core/contracts/site/user-management";
import type { Request, Response } from "express";
import { isSameOriginCommentPost } from "../site/comments-submit.js";
import { rejectOversizedJsonBody } from "../../../shared/body-size-limit.js";

/**
 * Deps the public sign-in/complete-sign-in routes need. Intentionally has NO
 * admin `authorize`/session field — see file header. Rate-limiter instances
 * are shared, app-boot-scoped singletons (C-015): `magicLinkPerEmailLimiter`
 * is the SAME instance the admin `request-magic-link.ts` route also
 * consults, so the two surfaces share one counter per email, not two.
 */
export interface MemberPublicRouteDeps extends VisitorAnalyticsDeps<Request> {
  credentialLifecycle?: MembersWriteServiceDeps["credentialLifecycle"];
  workspaceId: UUID;
  memberRepo: MemberRepoPort;
  memberTierRepo: MemberTierRepoPort;
  memberSubscriptionRepo: MemberSubscriptionRepoPort;
  memberSessionRepo: MemberSessionRepoPort;
  magicLinkRepo: MagicLinkTokenRepoPort;
  mailer: MailerPort;
  mailStatus?: MembersWriteServiceDeps["mailStatus"];
  clock: ClockPort;
  idGen: IdGeneratorPort;
  /** Where sign-up writes the member's `kind: "member"` principal — see `MembersWriteServiceDeps.principals`.
   *  Write-only and kind-fixed by the write service, so this family still holds no session or authorize power. */
  principalRepo: Pick<PrincipalRepoPort, "save">;
  /** ADR-040 canonical-origin registry — required for sign-in, see `MembersWriteServiceDeps.origin`. */
  origin?: OriginRegistryPort;
  /** The site's system-email From resolver — see `MembersWriteServiceDeps.senderIdentity`. */
  mailSenderIdentity?: MailSenderIdentityPort;
  /** The host mail transport, bound by the composition root — see `MembersDeps.membersMailTransport`. */
  membersMailTransport: MembersWriteServiceDeps["mailTransport"];
  /** The very same Argon2 adapter used by staff; never construct a route-local hasher. */
  passwordHasher: PasswordHasherPort;
  passwordSignInPerEmailLimiter: RateLimiter;
  passwordSignInPerIpLimiter: RateLimiter;
  passwordSetPerMemberLimiter: RateLimiter;
  magicLinkPerEmailLimiter: RateLimiter;
  magicLinkPerIpLimiter: RateLimiter;
  magicLinkCompleteAttemptLimiter: RateLimiter;
}

/** Assemble the `MembersWriteServiceDeps` bundle from `MemberPublicRouteDeps`. */
export function toPublicMembersWriteServiceDeps(deps: MemberPublicRouteDeps, optional: { request?: Request } = {}): MembersWriteServiceDeps {
  const request = optional.request;
  return {
    orFallbackSync,
    onMemberCreated: request ? ({ workspaceId, memberId, creationSource, initialState }) => {
      void captureVisitorEvent({ deps, request, name: "member_registered", properties: {
        eventId: `member-registered:${workspaceId}:${memberId}`, creationSource, initialState,
      } }, { subjectId: `member:${workspaceId}:${memberId}` });
    } : undefined,
    credentialLifecycle: deps.credentialLifecycle,
    passwordHasher: deps.passwordHasher,
    clock: deps.clock,
    ids: deps.idGen,
    members: deps.memberRepo,
    tiers: deps.memberTierRepo,
    subscriptions: deps.memberSubscriptionRepo,
    sessions: deps.memberSessionRepo,
    magicLinks: deps.magicLinkRepo,
    mailer: deps.mailer,
    mailStatus: deps.mailStatus,
    principals: deps.principalRepo,
    origin: deps.origin,
    senderIdentity: deps.mailSenderIdentity,
    mailTransport: deps.membersMailTransport,
  };
}

/** Workspace mismatch is independent of credentials. @complexity O(1). */
export function checkMemberWorkspace({ req, res, deps }: MemberRequest, _options = {}): boolean {
  if (req.params.workspaceId === deps.workspaceId) return true;
  res.status(404).json({ error: "workspace was not found" });
  return false;
}

const memberBodyLimit = rejectOversizedJsonBody({ maxBytes: 4096 });

type MemberRequest = { req: Request; res: Response; deps: MemberPublicRouteDeps };

/** All member mutations reuse the comments CSRF policy; cap work even after a global JSON parser.
 * @complexity O(n), n is the parsed JSON size, bounded by the ingress parser.
 */
export function checkMemberPost(required: MemberRequest, _options = {}): boolean {
  const { req, res } = required;
  if (!checkMemberWorkspace(required)) return false;
  if (!isSameOriginCommentPost({ request: req })) {
    res.status(403).json({ error: "same-origin request required" });
    return false;
  }
  let accepted = false;
  // The upstream parser already ran; reuse Jini's synchronous post-parse byte cap.
  memberBodyLimit(req, res, () => { accepted = true; });
  return accepted;
}
