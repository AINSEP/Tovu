import { createConsoleLogger, type Clock as ClockPort } from "@jini-ai/core/primitives";
import type { EventBusPort, OutboxPort } from "@jini-ai/core/contracts/events";
import { processDomainOutbox } from "@jini-ai/infra/events/domain-outbox";
import { createNodeOutboxScheduler } from "@jini-ai/infra/events/outbox";
import { outboxRetryPolicyForEvent } from "./outbox-retry-policies.js";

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
  return { scheduler: createNodeOutboxScheduler({}), logger: createConsoleLogger({ prefix: "" }) };
}

/** Drain with the site’s per-event retry policy and host services.
 * @throws RangeError before claiming if batch/timeout bounds are invalid or outlast the lease.
 * @example await processOutbox({ outbox, bus, clock }, { batchSize: 1 });
 * @complexity O(batchSize) publish attempts, each O(subscribed handlers for the event's name).
 */
export async function processOutbox(
  required: { outbox: OutboxPort; bus: EventBusPort; clock: ClockPort },
  optional: { batchSize?: number; random?: () => number; deliveryTimeoutMs?: number } = {}
): Promise<number> {
  return processDomainOutbox({ ...required, ...createOutboxHostServices({}) }, { ...optional, retryPolicyForEvent: outboxRetryPolicyForEvent });
}
