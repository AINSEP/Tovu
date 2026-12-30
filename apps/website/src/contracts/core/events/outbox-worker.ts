import { createJsonConsoleLogger, type Clock as ClockPort } from "@jini-ai/core/primitives";
import type { EventBusPort, OutboxPort } from "@jini-ai/core/contracts/events";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import { outboxWorkerArgs, trackOutboxDelivery } from "@jini-ai/infra/events/domain-outbox";
import { createNoopTracker } from "@jini-ai/observability";
import { createNodeOutboxScheduler, processOutbox as runOutboxWorker } from "@jini-ai/infra/events/outbox";
import { outboxRetryPolicyForEvent } from "./outbox-retry-policies.js";
import { readOutboxTraceParent, withoutOutboxTraceParent } from "./outbox-trace-parent.js";

/** Bind the site’s retry table to Jini/infra/events/domain-outbox.
 * Inline drains and the background drainer must share outbox-retry-policies.ts.
 * Jini owns claim/lease, delivery timeout, backoff and terminal-state mechanics.
 */

/**
 * The host-owned timer scheduler and error sink every outbox drain here runs with (inline after a
 * route write and the background drainer alike). The generic worker owns neither: the scheduler
 * defers and `unref`s its timers, and the logger writes the unprefixed console line the site has
 * always emitted for a failed delivery or drain.
 *
 * @example const { scheduler, logger } = createOutboxHostServices({});
 */
export function createOutboxHostServices(_required: Record<string, never>, _optional = {}) {
  return { scheduler: createNodeOutboxScheduler({}), logger: createJsonConsoleLogger({ event: "outbox" }) };
}

/** Bind the same delivery telemetry for inline and scheduled drains. */
export function withOutboxDeliveryTelemetry(
  { bus, tracker }: Omit<Parameters<typeof trackOutboxDelivery>[0], "tracker"> & { tracker?: Tracker | undefined },
  { readParent = readOutboxTraceParent }: { readParent?: typeof readOutboxTraceParent | undefined } = {},
) {
  // The parent is read from the stored row, then the reserved value is stripped: subscribers (and
  // the webhook payloads they build) never see the transport value. A timer-inherited context is
  // neither durable nor attributable to the right request, so delivery never relies on it.
  return trackOutboxDelivery({ bus, tracker: tracker ?? createNoopTracker({}) }, { readParent, prepareEvent: withoutOutboxTraceParent });
}

/** Drain with the site’s per-event retry policy and host services.
 * @throws RangeError before claiming if batch/timeout bounds are invalid or outlast the lease.
 * @example await processOutbox({ outbox, bus, clock }, { batchSize: 1 });
 * @complexity O(batchSize) publish attempts, each O(subscribed handlers for the event's name).
 */
export async function processOutbox(
  { tracker, ...required }: { outbox: OutboxPort; bus: EventBusPort; clock: ClockPort; tracker?: Tracker | undefined },
  { random, ...options }: { batchSize?: number; random?: () => number; deliveryTimeoutMs?: number } = {}
): Promise<number> {
  const args = outboxWorkerArgs({ ...required, ...createOutboxHostServices({}) }, { random });
  return runOutboxWorker({ ...args, bus: withOutboxDeliveryTelemetry({ bus: args.bus, tracker }) }, { ...options, retryPolicyForEvent: outboxRetryPolicyForEvent });
}
