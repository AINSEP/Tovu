import type { DeliveryEnvelopeStorePort as DeliveryEnvelopeStore, WebhookDeliveryRepoPort, WebhookSubscriptionRepoPort } from "@jini-ai/integrations/webhooks";
import type { AgentPauseGate } from "./agent-pause-gate.js";
import type { HttpClientPort } from "#src/platform/http/ports";
import { processDueDeliveries } from "@jini-ai/integrations/webhooks/site/delivery";
import { TOVU_WEBHOOK_HEADERS } from "#src/features/webhooks/wire-headers";
import type { WebhookSigner } from "@jini-ai/integrations/webhooks/site/signing";
import { createDefaultHttpClient } from "#src/platform/http/client";
import { SINGLE_HOP_HTTPS_EGRESS_POLICY } from "#src/platform/http/egress-policies";
import { createTracker } from "@jini-ai/observability/node";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { startWebhookDeliveryWorker, type WebhookDeliveryWorker, type WebhookDeliveryWorkerOptional } from "@jini-ai/integrations/webhooks";
import { webhookEnvelopeStoreFor } from "./modules/integrations.js";

// Loop lifecycle (interval, single flight, cancel-on-stop, grace, scrubbed tick-error line) and
// its rationale: Jini/packages/integrations/src/webhooks/worker.ts.
export {
  describeWebhookTickError,
  nodeWebhookDeliveryScheduler,
  startWebhookDeliveryWorker,
  WEBHOOK_DELIVERY_FAILED_LINE,
  WEBHOOK_DELIVERY_INTERVAL_MS,
  WEBHOOK_DELIVERY_STOP_GRACE_MS,
  WEBHOOK_DELIVERY_STOP_LATE_LINE,
} from "@jini-ai/integrations/webhooks";
export type { WebhookDeliveryScheduler, WebhookDeliveryTimer, WebhookDeliveryWorker, WebhookDeliveryWorkerOptional } from "@jini-ai/integrations/webhooks";

/**
 * @file Tovu's wiring of the outbound webhook delivery loop: every interval it runs
 * `processDueDeliveries` once, which claims a bounded batch of due deliveries, signs and POSTs them,
 * and records each outcome (retry with backoff, or dead-letter).
 *
 * Why it exists: the integrations module's fan-out (`modules/integrations.ts`) only ENQUEUES. Until
 * this loop, nothing ever called `processDueDeliveries` outside tests, so every webhook delivery sat
 * `pending` forever.
 *
 * Only `createServingApp` starts it, for the outbox drainer's reason: this is the one process pair
 * that serves a site. A delivery loop in the exporter, the agent daemon or `app.ts`'s eager app
 * would POST a site's data from a process nobody is watching.
 *
 * Stop grace: shutdown closes the site store at most 4 s after a signal (`closeStoreOnShutdown`),
 * shared with the other loops' stops, so a tick gets 1 s ({@link WEBHOOK_DELIVERY_STOP_GRACE_MS}).
 * `stop` aborts the running pass first, so the in-flight POST rejects at once and unattempted claims
 * return to `pending` inside that second; a pass still running then is abandoned, and the claim
 * lease makes its rows claimable again after a restart.
 */

/** The serving deps the loop reads (all on `RouteDeps`). */
export interface ServingWebhookDeliveryDeps {
  webhookDeliveryRepo: WebhookDeliveryRepoPort;
  webhookSubscriptionRepo: WebhookSubscriptionRepoPort;
  webhookSigner: WebhookSigner;
  clock: { nowIso(): string };
  observability: ObservabilityPort;
  /**
   * The admin assistant's off switch (`TOVU_ADMIN_ASSISTANT=off`, `RouteDeps.adminAssistantEnabled`).
   * While false, deliveries for subscriptions the agent created are held (`pending`, attempt not
   * charged, nothing failed, disabled or deleted) and go out once it is true again; person-created
   * and unattributed subscriptions always deliver (bt2-todos G11·P10-H4). Read on every tick, so a
   * live deps object can flip it. Absent: treated as on (a composition without the switch).
   */
  adminAssistantEnabled?: boolean;
  /**
   * The switch's resume hold (`agent-pause-gate.ts`, H4). When present it decides instead of the bare
   * flag: off holds agent-made deliveries as above, and back on keeps them held until the owner
   * approves the resume card, so a restart with the assistant on resumes nothing silently.
   */
  agentPauseGate?: Pick<AgentPauseGate, "isAgentWorkAllowed">;
}

/**
 * Starts the loop over the serving process's own webhook ports. The envelope store is the one the
 * fan-out writes to ({@link webhookEnvelopeStoreFor}). Outbound POSTs go through a guarded client on
 * `SINGLE_HOP_HTTPS_EGRESS_POLICY`: https only, private/loopback addresses refused, no redirects
 * (a redirect would replay a signed body to a host the subscriber never named), 1 MB response cap.
 *
 * @param optional.httpClient replaces the guarded client (tests).
 * @complexity O(1); each tick's cost is `processDueDeliveries`'s.
 */
export function startServingWebhookDeliveryWorker(
  required: { deps: ServingWebhookDeliveryDeps },
  optional: WebhookDeliveryWorkerOptional & { httpClient?: HttpClientPort } = {},
): WebhookDeliveryWorker {
  const { deps } = required;
  const { httpClient = createDefaultHttpClient({ policy: SINGLE_HOP_HTTPS_EGRESS_POLICY }, { observability: deps.observability }), ...workerOptional } = optional;
  const envelopeStore: DeliveryEnvelopeStore = webhookEnvelopeStoreFor({ deliveryRepo: deps.webhookDeliveryRepo });
  const tracker = createTracker({ observability: deps.observability });
  const deliveryDeps = {
    deliveryRepo: deps.webhookDeliveryRepo,
    subscriptionRepo: deps.webhookSubscriptionRepo,
    envelopeStore,
    httpClient,
    signer: deps.webhookSigner,
    headers: TOVU_WEBHOOK_HEADERS,
    clock: deps.clock,
  };
  const isAgentEnabled = agentWorkAllowedFor({ deps });
  const processDue = ({ signal }: { signal: AbortSignal }) => tracker.trace({
    name: "webhook.delivery.batch",
    run: async span => {
      const result = await processDueDeliveries({ deps: deliveryDeps }, { signal, isAgentEnabled });
      // A pass can return normally after scheduling retries. Record the delivery outcome separately
      // from a thrown worker failure, using counts that carry no subscription or payload data.
      span.setOutcome({
        outcome: signal.aborted ? "cancelled" : result.failed > 0 ? "delivery_failed" : "completed",
        failed: !signal.aborted && result.failed > 0,
        attributes: {
          processed: result.processed, delivered: result.delivered, failed: result.failed,
          dead: result.dead, paused: result.paused ?? 0,
        },
      });
    },
  });
  return startWebhookDeliveryWorker({ processDue }, workerOptional);
}

/** The gate when the composition carries one, else the bare switch (absent switch = on). */
function agentWorkAllowedFor(required: { deps: Pick<ServingWebhookDeliveryDeps, "adminAssistantEnabled" | "agentPauseGate"> }): () => boolean | Promise<boolean> {
  const { deps } = required;
  return () => (deps.agentPauseGate ? deps.agentPauseGate.isAgentWorkAllowed() : deps.adminAssistantEnabled !== false);
}
