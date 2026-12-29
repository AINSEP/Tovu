import { setTimeout as delay } from "node:timers/promises";
import { tiptapToBlocks } from "@jini-ai/cms/seo/content-analysis";
import { memberSessionTokens } from "@jini-ai/user-management/members/member-credentials";
import { mailSenderIdentityFor } from "../../platform/mail/index.js";
import { orFallback } from "@jini-ai/core/errors/idioms";
import type { ConfirmationDeps } from "@jini-ai/user-management/newsletter/confirmation";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { isMailRateLimited } from "@jini-ai/platform/mail";
import type { SendPipelineDeps } from "@jini-ai/user-management/newsletter/send-pipeline";
import { processOutbox } from "../../contracts/core/events/outbox-worker.js";
import type { SubscriptionsDeps } from "@jini-ai/user-management/newsletter/subscriptions";
import type { NewsletterToolDeps } from "./tool-registrations.js";
import type { UnsubscribeDeps } from "@jini-ai/user-management/newsletter/unsubscribe";

type ConfirmationSourceDeps = Pick<NewsletterToolDeps, "newsletterConfirmationTokenRepo" | "newsletterSubscriptionRepo" | "mailer" | "membersConsentCapability" | "originRegistry" | "clock" | "idGen" | "mailSenderIdentity">;
type UnsubscribeSourceDeps = Pick<NewsletterToolDeps, "newsletterSubscriptionRepo" | "originRegistry" | "membersConsentCapability" | "clock"> & { newsletterKeyring: UnsubscribeDeps["keyring"] };
type SubscriptionsSourceDeps = ConfirmationSourceDeps & Pick<NewsletterToolDeps, "newsletterListRepo" | "newsletterSubscriberDirectory">;
type SendPipelineSourceDeps = Pick<NewsletterToolDeps, "newsletterCampaignRepo" | "newsletterSubscriptionRepo" | "newsletterAudienceSnapshotRepo" | "newsletterSendRepo" | "newsletterSubscriberDirectory" | "newsletterHooks" | "mailer" | "membersConsentCapability" | "originRegistry" | "outbox" | "bus" | "clock" | "idGen">
  // Optional only because the engine's tool deps type does not name this host key; every host bag carries it.
  & { newsletterKeyring?: UnsubscribeDeps["keyring"] };

/** Placeholder From for a non-delivering mailer; real providers get the site's configured sender. */
const NEWSLETTER_FALLBACK_SENDER = { email: "no-reply@newsletter.local", name: "Newsletter" } as const;

/** Assemble the confirmation service's ports from the feature or route deps. @complexity O(1). */
export function buildConfirmationDeps(
  { deps }: { deps: ConfirmationSourceDeps },
  _optional: Record<string, never> = {},
): ConfirmationDeps {
  return {
    tokenRepo: deps.newsletterConfirmationTokenRepo,
    subscriptionRepo: deps.newsletterSubscriptionRepo,
    mailer: deps.mailer,
    consentCapability: deps.membersConsentCapability,
    originRegistry: deps.originRegistry,
    clock: deps.clock,
    ids: deps.idGen,
    resolveFrom: ({ workspaceId }, _optional = {}) => mailSenderIdentityFor({ mailer: deps.mailer }, { senderIdentity: deps.mailSenderIdentity })
      .resolve({ workspaceId, fallback: NEWSLETTER_FALLBACK_SENDER }),
    mintRawToken: memberSessionTokens.newToken,
    hashToken: ({ raw }, _optional = {}) => memberSessionTokens.hashToken({ rawToken: raw }),
  };
}

/** Unsubscribe and campaign delivery use the same host ports, read at request time. */
export function buildUnsubscribeDeps({ deps }: { deps: UnsubscribeSourceDeps }, _optional: Record<string, never> = {}): UnsubscribeDeps {
  return {
    subscriptionRepo: deps.newsletterSubscriptionRepo,
    keyring: deps.newsletterKeyring,
    originRegistry: deps.originRegistry,
    consentCapability: deps.membersConsentCapability,
    clock: deps.clock,
  };
}

/** Assemble the subscription ports; saving a subscription can issue a confirmation token. @complexity O(1). */
export function buildSubscriptionsDeps(
  { deps }: { deps: SubscriptionsSourceDeps },
  _optional: Record<string, never> = {},
): SubscriptionsDeps {
  return {
    subscriptionRepo: deps.newsletterSubscriptionRepo,
    listRepo: deps.newsletterListRepo,
    subscriberDirectory: deps.newsletterSubscriberDirectory,
    confirmationDeps: buildConfirmationDeps({ deps }),
    clock: deps.clock,
    ids: deps.idGen,
  };
}

/** Host collaborators the engine send pipeline receives: this host's outbox claim loop (with its retry policies),
 *  the shared mail rate-limit code, and the redacting error log. */
export const newsletterSendHostBindings: Pick<SendPipelineDeps, "processOutbox" | "isMailRateLimited" | "reportError" | "renderTestCampaignBody"> = {
  // Keep the preheader for older drafts and use the shared document reader for saved body text.
  renderTestCampaignBody: async ({ campaign }) => {
    const blocks = tiptapToBlocks({ bodyJson: campaign.bodyJson });
    const body = blocks.map(block => block.kind === "image" ? block.alt : block.text)
      .filter(part => part != null && part.trim() !== "").join("\n\n");
    // Older drafts can have only a preheader, including one saved as empty text.
    if (!body) return campaign.preheader == null ? {} : { text: campaign.preheader };
    return { text: [campaign.preheader, body].filter(Boolean).join("\n\n") };
  },
  processOutbox,
  isMailRateLimited,
  reportError: ({ message, error }) => { console.error(message, describeErrorForLog({ err: error })); },
};

/**
 * The one builder for the send pipeline, shared by the admin routes and the assistant's tools; callers choose only
 * the launch gate. Delivery controls are built here so no caller can leave them out.
 * @complexity O(1).
 */
export function buildSendPipelineDeps(
  { deps, isSendingEnabled }: { deps: SendPipelineSourceDeps; isSendingEnabled: (workspaceId: string) => Promise<boolean> },
  _optional: Record<string, never> = {},
): SendPipelineDeps {
  return {
    campaignRepo: deps.newsletterCampaignRepo,
    subscriptionRepo: deps.newsletterSubscriptionRepo,
    audienceSnapshotRepo: deps.newsletterAudienceSnapshotRepo,
    sendRepo: deps.newsletterSendRepo,
    subscriberDirectory: deps.newsletterSubscriberDirectory,
    hooks: deps.newsletterHooks,
    mailer: deps.mailer,
    launchGateDeps: {
      isSendingEnabled,
      consentCapability: deps.membersConsentCapability,
      orFallback,
      originRegistry: deps.originRegistry,
      mailer: deps.mailer,
    },
    // Campaign mail is bulk: each recipient gets signed RFC 8058 one-click unsubscribe headers.
    unsubscribe: buildUnsubscribeDeps({ deps: deps as SendPipelineSourceDeps & UnsubscribeSourceDeps }),
    outbox: deps.outbox,
    bus: deps.bus,
    clock: deps.clock,
    ids: deps.idGen,
    // Short provider quota hints are waited out inside the batch (send-pipeline.ts, quota waits).
    sleep: ({ ms }) => delay(ms),
    ...newsletterSendHostBindings,
  };
}
