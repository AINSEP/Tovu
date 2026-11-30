import type { ProductEvent } from "@jini-ai/core/contracts/observability";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import type { Request } from "express";
import type { MemberPublicRouteDeps } from "../../inbound/public-http/routes/members/deps.js";

/** Observe the real request passed to the consent port, including hooks after async service work.
 * Capture completion is explicit so the tests need no sleeps or assumptions about delivery timing. */
export function memberAnalyticsProbe(
  { deps, expectedEvents }: { deps: MemberPublicRouteDeps; expectedEvents: number },
  _optional = {},
) {
  const requests: Request[] = [];
  const events: ProductEvent[] = [];
  const captured = Promise.withResolvers<void>();
  deps.visitorTracker = createTracker({ productAnalytics: {
    capture(event) {
      events.push(event);
      if (events.length === expectedEvents) captured.resolve();
    },
    identify() {},
  } });
  deps.visitorAnalyticsProof = async ({ request }) => {
    requests.push(request);
    return { receiptId: "member-scope-receipt", policyVersion: "1" };
  };
  deps.visitorAnalyticsDeliveryAllowed = async ({ proof }) =>
    proof.receiptId === "member-scope-receipt" && proof.policyVersion === "1";
  return { requests, events, captured: captured.promise };
}
