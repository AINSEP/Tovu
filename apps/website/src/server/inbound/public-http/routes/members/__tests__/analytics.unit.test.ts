import assert from "node:assert/strict";
import test from "node:test";
import express, { type Request } from "express";
import type { ProductEvent } from "@jini-ai/core/contracts/observability";
import type { VisitorAnalyticsDeps } from "@jini-ai/analytics/site/contracts";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import { dispatchHttpRequest } from "#src/server/__tests__/helpers/in-process-http";
import { observeMemberSignInFailure } from "../analytics.js";

for (const status of [399, 400, 503]) {
  test(`member failure observer at HTTP ${status} captures only finished errors with bounded properties`, { timeout: 3000 }, async () => {
    const events: ProductEvent[] = [];
    const paths: string[] = [];
    const captured = Promise.withResolvers<void>();
    const deps: VisitorAnalyticsDeps<Request> = {
      idGen: { newId: () => "failure-visitor" },
      visitorTracker: createTracker({ productAnalytics: {
        capture(event) { events.push(event); captured.resolve(); }, identify() {},
      } }),
      visitorAnalyticsProof: async ({ request }) => {
        paths.push(request.path);
        return { receiptId: "private-receipt", policyVersion: "policy-7" };
      },
      visitorAnalyticsDeliveryAllowed: async ({ proof }) => proof.receiptId === "private-receipt" && proof.policyVersion === "policy-7",
    };
    const app = express();
    app.get("/complete", (request, response) => {
      observeMemberSignInFailure({ deps, request, response, method: "challenge" });
      assert.deepEqual(events, [], "registering the observer must not report an unfinished response");
      response.status(status).json({ error: "private credential detail" });
    });
    const response = await dispatchHttpRequest({ app, method: "GET", url: "/complete" });
    assert.equal(response.status, status);
    assert.deepEqual(JSON.parse(response.body), { error: "private credential detail" });
    if (status >= 400) await captured.promise;
    assert.deepEqual(paths, status < 400 ? [] : ["/complete"]);
    assert.deepEqual(events, status < 400 ? [] : [{
      name: "member_sign_in_failed", userId: "visitor:failure-visitor",
      properties: { method: "challenge", realm: "member", reasonClass: "authentication_failed" },
    }]);
  });
}
