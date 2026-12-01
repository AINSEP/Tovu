import type { Request } from "express";
import type { VisitorAnalyticsDeps } from "@jini-ai/analytics/site/contracts";
/**
 * @file Deps bundle for the 2 PUBLIC (unauthenticated) newsletter routes — `newsletter-confirm.ts`/
 * `newsletter-unsubscribe.ts` (api.spec.md §1a). Mirrors `routes/members/deps.ts`'s
 * `MemberPublicRouteDeps` split rationale exactly: deliberately narrower than the admin
 * `NewsletterRouteDeps` (`apps/website/src/server/inbound/admin-http/routes/newsletter/deps.ts`) — no `authorize`, no session/principal
 * field at all. These two routes must never touch a session cookie (REQ-30/AC-39/INV-09) — a
 * visitor clicking an email link has no admin session, and must never be required to have one.
 *
 * Architectural role:
 * Composition-boundary glue only — no business logic. Mirrors `apps/website/src/server/inbound/admin-http/routes/newsletter/deps.ts`'s
 * feature dependency builders, over this narrower deps shape.
 */
import type { UUID } from "@jini-ai/core/primitives";
import type { KeyringPort } from "@jini-ai/core/contracts/vault";
import type { PositionalMailer as MailerPort, MailSenderIdentityPort } from "@jini-ai/platform/mail";
import type { OriginRegistryPort } from "@jini-ai/core/contracts/server/verified-origin";
import type {
  MembersConsentCapability,
  NewsletterConfirmationTokenRepoPort,
  NewsletterSubscriptionRepoPort,
} from "@jini-ai/user-management/newsletter/ports";

export interface NewsletterPublicRouteDeps extends VisitorAnalyticsDeps<Request> {
  workspaceId: UUID;
  newsletterReady: Promise<void>;
  newsletterConfirmationTokenRepo: NewsletterConfirmationTokenRepoPort;
  newsletterSubscriptionRepo: NewsletterSubscriptionRepoPort;
  newsletterKeyring: KeyringPort;
  mailer: MailerPort;
  membersConsentCapability: MembersConsentCapability | null;
  originRegistry: OriginRegistryPort;
  clock: { nowIso(): string };
  idGen: { newId(): string };
  /** The site's system-email From resolver, passed to the confirmation service. */
  mailSenderIdentity?: MailSenderIdentityPort;
}
