import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { registerPublicNewsletterConfirmRoute } from "#src/server/inbound/public-http/routes/site/newsletter-confirm";
import type { NewsletterPublicRouteDeps } from "#src/server/inbound/public-http/routes/site/newsletter-deps";
import { registerPublicNewsletterUnsubscribeRoute } from "#src/server/inbound/public-http/routes/site/newsletter-unsubscribe";
import { describeRequestFailure } from "@jini-ai/core";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import { ADMIN_FAILURE_VOCABULARY } from "@tovu/contracts/admin-failure-copy";
import { newsletterArchiveListRoute } from "@jini-ai/cms/admin-http/routes/newsletter/archive-list";
import { newsletterCancelCampaignRoute } from "@jini-ai/cms/admin-http/routes/newsletter/cancel-campaign";
import { newsletterCreateCampaignRoute } from "@jini-ai/cms/admin-http/routes/newsletter/create-campaign";
import { newsletterCreateListRoute } from "@jini-ai/cms/admin-http/routes/newsletter/create-list";
import { newsletterCreateSubscriptionRoute } from "@jini-ai/cms/admin-http/routes/newsletter/create-subscription";
import { newsletterGetCampaignRoute } from "@jini-ai/cms/admin-http/routes/newsletter/get-campaign";
import { newsletterImportSubscriptionsRoute } from "@jini-ai/cms/admin-http/routes/newsletter/import-subscriptions";
import { newsletterListCampaignsRoute } from "@jini-ai/cms/admin-http/routes/newsletter/list-campaigns";
import { newsletterListListsRoute } from "@jini-ai/cms/admin-http/routes/newsletter/list-lists";
import { newsletterListSendLogRoute } from "@jini-ai/cms/admin-http/routes/newsletter/list-send-log";
import { newsletterListSubscriptionsRoute } from "@jini-ai/cms/admin-http/routes/newsletter/list-subscriptions";
import { newsletterPauseCampaignRoute } from "@jini-ai/cms/admin-http/routes/newsletter/pause-campaign";
import { newsletterRemoveSubscriptionRoute } from "@jini-ai/cms/admin-http/routes/newsletter/remove-subscription";
import { newsletterResendConfirmationRoute } from "@jini-ai/cms/admin-http/routes/newsletter/resend-confirmation";
import { newsletterResumeCampaignRoute } from "@jini-ai/cms/admin-http/routes/newsletter/resume-campaign";
import { newsletterScheduleCampaignRoute } from "@jini-ai/cms/admin-http/routes/newsletter/schedule-campaign";
import { newsletterSendCampaignRoute, type NewsletterSendPipeline } from "@jini-ai/cms/admin-http/routes/newsletter/send-campaign";
import { newsletterSendTestCampaignRoute } from "@jini-ai/cms/admin-http/routes/newsletter/send-test-campaign";
import { newsletterUpdateCampaignRoute } from "@jini-ai/cms/admin-http/routes/newsletter/update-campaign";
import { cancelCampaign, saveCampaign, scheduleCampaign } from "@jini-ai/user-management/newsletter/campaign-write-service";
import { issueConfirmationToken } from "@jini-ai/user-management/newsletter/confirmation";
import { newsletterErrorResponse } from "@jini-ai/user-management/newsletter/http-error-responses";
import { archiveList, saveList } from "@jini-ai/user-management/newsletter/lists";
import { authorizeSend, claimBatch, freezeAudience, pauseCampaign, resumeCampaign, sendTestCampaign, type SendPipelineDeps } from "@jini-ai/user-management/newsletter/send-pipeline";
import { importSubscriptions, saveSubscription, unsubscribeSubscription } from "@jini-ai/user-management/newsletter/subscriptions";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { type AdminJsonRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import { toCampaignWriteServiceDeps, toConfirmationDeps, toListsDeps, toSendPipelineDeps, toSubscriptionsDeps, toUnsubscribeSubscriptionDeps, type NewsletterRouteDeps } from "#src/server/inbound/admin-http/routes/newsletter/deps";
import type { RouteRegistrar } from "#src/server/routes/types";
import type { RouteRegistration, ServerModuleHandle } from "./types.js";
/**
 * @file Barrel for newsletter's cross-module data contract (ADS-memory/reports/architecture/
 * 2026-08-13-api-surface-trace-A.md, proposal N-1).
 *
 * Composition-root wiring (repo adapters, hooks, send pipeline, campaign/list/subscription/
 * confirmation/unsubscribe services, data-module manifest) is deliberately NOT re-exported here —
 * same boundary as `comments/index.ts`'s existing precedent and the `forms/index.ts` barrel this
 * mirrors. Only the typed domain errors and the port interfaces — including the dependency-
 * inversion seam into Members (`SubscriberContact`/`SubscriberDirectoryPort`, ADR-030 §4) and the
 * send-pipeline job payload (`SendBatchJob`) — live behind this door. `MailerPort` is re-exported
 * from `ports.ts` itself for internal use only; it is not re-exported here because no external
 * importer reaches it through `newsletter/ports` (every external caller already gets it directly
 * from `../mail`).
 */
// Now: the barrel is gone; the errors and ports are the leaf subpaths `@jini-ai/user-management/newsletter/{errors,ports}`.

/**
 * @file SPEC-011 (Newsletter, ADR-PIPE-011) Stage 5 — the `newsletter` server module: 19 admin
 * routes (each gated by its specific `admin.newsletter.*` permission, checked directly via
 * `authorize()` per api.spec.md's Purpose section) + 2 public, cookie-less, token-only routes.
 *
 * Genuinely needs TWO deps objects, mirroring `modules/members.ts`'s exact rationale: the public
 * confirm/unsubscribe family must never carry an `authorize`/session field (REQ-30/INV-09 — a
 * visitor clicking an email link has no admin session), while the admin family needs the full
 * session-gated surface. `app.ts`/`deps.ts` build each object from the SAME underlying repo/port
 * instances (so both families read/write the identical `p_newsletter__*` rows), never two
 * disconnected composition subtrees.
 */
export function createNewsletterModule(deps: {
  admin: NewsletterRouteDeps;
  public: NewsletterPublicRouteDeps;
}): ServerModuleHandle<RouteRegistration> {
  return {
    name: "newsletter",
    registerRoutes: ({ errors, app }, _options = {}) => {
      // Campaign routes.
      registerAdminNewsletterListCampaignsRoute({ errors, app, deps: deps.admin });
      registerAdminNewsletterGetCampaignRoute({ errors, app, deps: deps.admin });
      registerAdminNewsletterCreateCampaignRoute({ errors, app, deps: deps.admin });
      registerAdminNewsletterUpdateCampaignRoute({ errors, app, deps: deps.admin });
      registerAdminNewsletterCancelCampaignRoute({ errors, app, deps: deps.admin });
      registerAdminNewsletterScheduleCampaignRoute({ errors, app, deps: deps.admin });
      registerAdminNewsletterSendCampaignRoute({ app, errors, deps: deps.admin });
      registerAdminNewsletterSendTestCampaignRoute({ errors, app, deps: deps.admin });
      registerAdminNewsletterPauseCampaignRoute({ errors, app, deps: deps.admin });
      registerAdminNewsletterResumeCampaignRoute({ errors, app, deps: deps.admin });
      // List routes.
      registerAdminNewsletterListListsRoute({ errors, app, deps: deps.admin });
      registerAdminNewsletterCreateListRoute({ errors, app, deps: deps.admin });
      registerAdminNewsletterArchiveListRoute({ errors, app, deps: deps.admin });
      // Subscription routes.
      registerAdminNewsletterListSubscriptionsRoute({ errors, app, deps: deps.admin });
      registerAdminNewsletterCreateSubscriptionRoute({ errors, app, deps: deps.admin });
      registerAdminNewsletterRemoveSubscriptionRoute({ errors, app, deps: deps.admin });
      registerAdminNewsletterImportSubscriptionsRoute({ errors, app, deps: deps.admin });
      // Confirmation + send-log.
      registerAdminNewsletterResendConfirmationRoute({ errors, app, deps: deps.admin });
      registerAdminNewsletterListSendLogRoute({ errors, app, deps: deps.admin });
      // Public, cookie-less, token-only routes (outside /api/admin's session gate).
      registerPublicNewsletterConfirmRoute({ errors, app, deps: deps.public });
      registerPublicNewsletterUnsubscribeRoute({ errors, app, deps: deps.public });
    },
  };
}

const consoleLogger = createConsoleLogger({ prefix: "" });

/**
 * K1 (RT-K1-adm-newsletter): all nineteen admin routes (campaigns, send-log, lists, subscriptions) are Jini route specs
 * (`@jini-ai/cms/admin-http/routes/newsletter/*`) mounted behind the admin ports. `NewsletterRouteDeps`
 * is read only here, at registration: each mount builds that route's own small deps object. The
 * newsletter domain is this host's, so every service a spec calls (campaign-write-service,
 * send-pipeline) is bound here with its deps bundle, as is the typed-error table
 * (`@jini-ai/user-management/newsletter/http-error-responses`).
 */

/** The 500 copy the hand-written routes' shared `newsletterErrorToResponse` fallback wrote. It called
 *  `adminFailureResponse` with the operation only — no method or route — so the copy was always the
 *  operation's ("The newsletter operation could not be completed."). The failure port passes the
 *  request's method and route template, which would pick route-specific copy for some paths ("The
 *  newsletters could not be loaded."), so the operation-only copy is pinned here as the override. */
const NEWSLETTER_FAILURE_COPY = describeRequestFailure({ operation: "http/newsletter", vocabulary: ADMIN_FAILURE_VOCABULARY });

/** Every newsletter mount answers an unexpected failure with that copy (operation `http/newsletter`, code
 *  `INTERNAL_ERROR`), and authorizes `"direct"`: `requireNewsletterPermissionOrRespond` called
 *  `authorizeDirectOrRespond`, so a publishing credential's grant was never consulted. Switching that is
 *  an authorization change. */
const NEWSLETTER_MOUNT = {
  authorization: "direct",
  failure: { operation: "http/newsletter", message: NEWSLETTER_FAILURE_COPY.message, failure: NEWSLETTER_FAILURE_COPY },
} as const;

/** The body-validating mounts whose hand-written routes answered a malformed body's 400 BEFORE reading the
 *  session (create-list, create-subscription, import-subscriptions, send-test). Deferring the missing
 *  principal keeps that order; every newsletter spec's `handle` authorizes first, so it still fails closed. */
const NEWSLETTER_BODY_FIRST_MOUNT = { ...NEWSLETTER_MOUNT, deferMissingPrincipal: true } as const;

/** The port fields plus the base newsletter deps every spec reads. `authorize` is read per request, as
 *  the hand-written routes read `deps.authorize`, so a later reassignment of it is still honoured. */
function newsletterBaseDeps({ deps }: { deps: NewsletterRouteDeps }, _optional: Record<string, never> = {}) {
  const portDeps: AdminJsonRoutePortDeps = { workspaceId: deps.workspaceId, authorize: (params) => deps.authorize(params) };
  return { ...portDeps, newsletterReady: deps.newsletterReady, mapNewsletterError: newsletterErrorResponse };
}

/** `campaign-write-service.ts`'s functions with their deps bundle bound per call, as the routes built it. */
function campaignWriteDeps({ deps }: { deps: NewsletterRouteDeps }, _optional: Record<string, never> = {}) {
  return {
    saveCampaign: (input: Parameters<typeof saveCampaign>[0]["input"]) => saveCampaign({ deps: toCampaignWriteServiceDeps(deps), input }),
    scheduleCampaign: (input: Parameters<typeof scheduleCampaign>[0]["input"]) => scheduleCampaign({ deps: toCampaignWriteServiceDeps(deps), input }),
    cancelCampaign: (input: Parameters<typeof cancelCampaign>[0]["input"]) => cancelCampaign({ deps: toCampaignWriteServiceDeps(deps), input }),
  };
}

/** One request's send pipeline: `authorizeSend` -> `freezeAudience` -> `claimBatch` over ONE deps bundle. */
function bindSendPipeline({ pipelineDeps }: { pipelineDeps: SendPipelineDeps }, _optional: Record<string, never> = {}): NewsletterSendPipeline {
  return {
    authorizeSend: (input) => authorizeSend({ deps: pipelineDeps, input }),
    freezeAudience: (input) => freezeAudience({ deps: pipelineDeps, input }),
    claimBatch: () => claimBatch({ deps: pipelineDeps }),
  };
}

export const registerAdminNewsletterListCampaignsRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  mountAdminJsonRoute({ errors, app, spec: newsletterListCampaignsRoute, deps: { ...newsletterBaseDeps({ deps }), newsletterCampaignRepo: deps.newsletterCampaignRepo } }, NEWSLETTER_MOUNT);
};

export const registerAdminNewsletterGetCampaignRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  mountAdminJsonRoute({ errors, app, spec: newsletterGetCampaignRoute, deps: { ...newsletterBaseDeps({ deps }), newsletterCampaignRepo: deps.newsletterCampaignRepo } }, NEWSLETTER_MOUNT);
};

export const registerAdminNewsletterCreateCampaignRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  mountAdminJsonRoute({ errors, app, spec: newsletterCreateCampaignRoute, deps: { ...newsletterBaseDeps({ deps }), saveCampaign: campaignWriteDeps({ deps }).saveCampaign } }, NEWSLETTER_MOUNT);
};

export const registerAdminNewsletterUpdateCampaignRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  const updateDeps = { ...newsletterBaseDeps({ deps }), newsletterCampaignRepo: deps.newsletterCampaignRepo, saveCampaign: campaignWriteDeps({ deps }).saveCampaign };
  mountAdminJsonRoute({ errors, app, spec: newsletterUpdateCampaignRoute, deps: updateDeps }, NEWSLETTER_MOUNT);
};

export const registerAdminNewsletterCancelCampaignRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  mountAdminJsonRoute({ errors, app, spec: newsletterCancelCampaignRoute, deps: { ...newsletterBaseDeps({ deps }), cancelCampaign: campaignWriteDeps({ deps }).cancelCampaign } }, NEWSLETTER_MOUNT);
};

export const registerAdminNewsletterScheduleCampaignRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  const scheduleDeps = { ...newsletterBaseDeps({ deps }), clock: deps.clock, scheduleCampaign: campaignWriteDeps({ deps }).scheduleCampaign };
  mountAdminJsonRoute({ errors, app, spec: newsletterScheduleCampaignRoute, deps: scheduleDeps }, NEWSLETTER_MOUNT);
};

/** Composition seams for {@link createAdminNewsletterSendCampaignRoute}. */
export interface SendCampaignRouteOptions {
  /**
   * Builds the send pipeline's deps from the route deps. Production wires `deps.ts`'s
   * `toSendPipelineDeps`, whose Launch Gate precondition (a) is hard-wired off; a caller that owns a
   * real `sending_enabled` source (or a test) passes its own builder to reach the 202 path.
   */
  buildSendPipelineDeps?: (deps: NewsletterRouteDeps) => SendPipelineDeps;
}

/** `SEND_CAMPAIGN` with its pipeline-deps seam. In practice the production builder's Launch Gate
 *  always blocks (409): no `sending_enabled` toggle exists yet (see `deps.ts`'s `toSendPipelineDeps`). */
export function createAdminNewsletterSendCampaignRoute(optional: SendCampaignRouteOptions = {}): (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void {
  const { buildSendPipelineDeps = toSendPipelineDeps } = optional;
  return ({ errors, app, deps: routeDeps }, _options = {}) => {
    const deps = routeDeps as NewsletterRouteDeps;
    const sendDeps = {
      ...newsletterBaseDeps({ deps }),
      // Built per request, after boot readiness, as the hand-written route built it.
      openSendPipeline: () => bindSendPipeline({ pipelineDeps: buildSendPipelineDeps(deps) }),
      reportDeliveryFailure: ({ message }: { message: string }) => consoleLogger.error({ message }),
    };
    mountAdminJsonRoute({ errors, app, spec: newsletterSendCampaignRoute, deps: sendDeps }, NEWSLETTER_MOUNT);
  };
}

/** The production `SEND_CAMPAIGN` registrar — {@link createAdminNewsletterSendCampaignRoute} with its default seams. */
export const registerAdminNewsletterSendCampaignRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = createAdminNewsletterSendCampaignRoute();

export const registerAdminNewsletterSendTestCampaignRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  const sendTestDeps = {
    ...newsletterBaseDeps({ deps }),
    sendTestCampaign: (input: Parameters<typeof sendTestCampaign>[0]["input"]) => sendTestCampaign({ deps: toSendPipelineDeps(deps), input }),
  };
  mountAdminJsonRoute({ errors, app, spec: newsletterSendTestCampaignRoute, deps: sendTestDeps }, NEWSLETTER_BODY_FIRST_MOUNT);
};

export const registerAdminNewsletterPauseCampaignRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  const pauseDeps = { ...newsletterBaseDeps({ deps }), pauseCampaign: (input: { workspaceId: string; campaignId: string }) => pauseCampaign({ deps: toSendPipelineDeps(deps), input }) };
  mountAdminJsonRoute({ errors, app, spec: newsletterPauseCampaignRoute, deps: pauseDeps }, NEWSLETTER_MOUNT);
};

export const registerAdminNewsletterResumeCampaignRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  const resumeDeps = { ...newsletterBaseDeps({ deps }), resumeCampaign: (input: { workspaceId: string; campaignId: string }) => resumeCampaign({ deps: toSendPipelineDeps(deps), input }) };
  mountAdminJsonRoute({ errors, app, spec: newsletterResumeCampaignRoute, deps: resumeDeps }, NEWSLETTER_MOUNT);
};

export const registerAdminNewsletterListSendLogRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  const sendLogDeps = { ...newsletterBaseDeps({ deps }), newsletterCampaignRepo: deps.newsletterCampaignRepo, newsletterSendRepo: deps.newsletterSendRepo };
  mountAdminJsonRoute({ errors, app, spec: newsletterListSendLogRoute, deps: sendLogDeps }, NEWSLETTER_MOUNT);
};

/** `lists.ts`'s functions with the lists deps bundle bound per call, as the routes built it. */
function listWriteDeps({ deps }: { deps: NewsletterRouteDeps }, _optional: Record<string, never> = {}) {
  return {
    saveList: (input: Parameters<typeof saveList>[0]["input"]) => saveList({ deps: toListsDeps(deps), input }),
    archiveList: (input: Parameters<typeof archiveList>[0]["input"]) => archiveList({ deps: toListsDeps(deps), input }),
  };
}

/** `subscriptions.ts`'s and `confirmation.ts`'s functions, each with the deps bundle its hand-written route
 *  built (the unsubscribe bundle differs from the create/import one), bound per call so the bundle is only
 *  assembled when the route actually reaches the service. */
function subscriptionWriteDeps({ deps }: { deps: NewsletterRouteDeps }, _optional: Record<string, never> = {}) {
  return {
    saveSubscription: (input: Parameters<typeof saveSubscription>[0]["input"]) => saveSubscription({ deps: toSubscriptionsDeps(deps), input }),
    importSubscriptions: (input: Parameters<typeof importSubscriptions>[0]["input"]) => importSubscriptions({ deps: toSubscriptionsDeps(deps), input }),
    unsubscribeSubscription: (input: Parameters<typeof unsubscribeSubscription>[0]["input"]) => unsubscribeSubscription({ deps: toUnsubscribeSubscriptionDeps(deps), input }),
    issueConfirmationToken: (input: Parameters<typeof issueConfirmationToken>[0]["input"]) => issueConfirmationToken({ deps: toConfirmationDeps(deps), input }),
  };
}

export const registerAdminNewsletterListListsRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  mountAdminJsonRoute({ errors, app, spec: newsletterListListsRoute, deps: { ...newsletterBaseDeps({ deps }), newsletterListRepo: deps.newsletterListRepo } }, NEWSLETTER_MOUNT);
};

export const registerAdminNewsletterCreateListRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  mountAdminJsonRoute({ errors, app, spec: newsletterCreateListRoute, deps: { ...newsletterBaseDeps({ deps }), saveList: listWriteDeps({ deps }).saveList } }, NEWSLETTER_BODY_FIRST_MOUNT);
};

export const registerAdminNewsletterArchiveListRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  mountAdminJsonRoute({ errors, app, spec: newsletterArchiveListRoute, deps: { ...newsletterBaseDeps({ deps }), archiveList: listWriteDeps({ deps }).archiveList } }, NEWSLETTER_MOUNT);
};

export const registerAdminNewsletterListSubscriptionsRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  mountAdminJsonRoute({ errors, app, spec: newsletterListSubscriptionsRoute, deps: { ...newsletterBaseDeps({ deps }), newsletterSubscriptionRepo: deps.newsletterSubscriptionRepo } }, NEWSLETTER_MOUNT);
};

export const registerAdminNewsletterCreateSubscriptionRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  mountAdminJsonRoute({ errors, app, spec: newsletterCreateSubscriptionRoute, deps: { ...newsletterBaseDeps({ deps }), saveSubscription: subscriptionWriteDeps({ deps }).saveSubscription } }, NEWSLETTER_BODY_FIRST_MOUNT);
};

export const registerAdminNewsletterImportSubscriptionsRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  mountAdminJsonRoute({ errors, app, spec: newsletterImportSubscriptionsRoute, deps: { ...newsletterBaseDeps({ deps }), importSubscriptions: subscriptionWriteDeps({ deps }).importSubscriptions } }, NEWSLETTER_BODY_FIRST_MOUNT);
};

export const registerAdminNewsletterRemoveSubscriptionRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  const removeDeps = { ...newsletterBaseDeps({ deps }), newsletterSubscriptionRepo: deps.newsletterSubscriptionRepo, unsubscribeSubscription: subscriptionWriteDeps({ deps }).unsubscribeSubscription };
  mountAdminJsonRoute({ errors, app, spec: newsletterRemoveSubscriptionRoute, deps: removeDeps }, NEWSLETTER_MOUNT);
};

export const registerAdminNewsletterResendConfirmationRoute: (required: Parameters<RouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps: routeDeps }, _options = {}) => {
  const deps = routeDeps as NewsletterRouteDeps;
  const resendDeps = {
    ...newsletterBaseDeps({ deps }),
    newsletterSubscriptionRepo: deps.newsletterSubscriptionRepo,
    newsletterSubscriberDirectory: deps.newsletterSubscriberDirectory,
    issueConfirmationToken: subscriptionWriteDeps({ deps }).issueConfirmationToken,
  };
  mountAdminJsonRoute({ errors, app, spec: newsletterResendConfirmationRoute, deps: resendDeps }, NEWSLETTER_MOUNT);
};
