import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";

import { createRouteDeps } from "../../runtime/composition/app.js";
import { registerSiteRoutes } from "../../inbound/public-http/routes/site/pages.js";
import { registerResolvePhase } from "#src/platform/routing/adapter";
import { assertVisitorFailureHtml } from "../helpers/assert-visitor-failure.js";
import { assertIncidentDiagnostics, createRouteIncidentReporter } from "../helpers/route-incident-reporter.js";
import { startTestServer } from "../helpers/http-test-server.js";

/**
 * @file The route-level half of t91 F4.3: `runPhase`'s error policy is per-registration
 * (`onError: "skip" | "fail"`, default `"fail"`), not universal skip. This proves what the
 * DEFAULT actually does through a real HTTP request, not just at `routing.ts`'s own unit level —
 * `routing.phase-lifecycle.test.ts` pins the phase-runner contract directly; this file pins that
 * `routes/site/pages.ts`'s own catch is what a default-policy throw reaches.
 */

function buildTestApp() {
  const deps = createRouteDeps();
  const incidents = createRouteIncidentReporter();
  const app = express();
  app.locals.failureReporter = incidents.reporter;
  app.use(express.json());
  registerSiteRoutes({ app, deps });
  return { app, incidents };
}

test("a default-policy pre_content handler that throws turns GET / into a 500, not served content", async (t) => {
  const { app, incidents } = buildTestApp();
  const baseUrl = await startTestServer(app, t);

  const baseline = await fetch(`${baseUrl}/`);
  const baselineBody = await baseline.text();
  assert.equal(baseline.status, 200, `the baseline must render, got ${baseline.status} with body ${baselineBody}`);
  assert.doesNotMatch(baselineBody, /<title>Page unavailable<\/title>/);
  assert.deepEqual(incidents.entries, []);

  const dispose = registerResolvePhase({ phase: "pre_content", resolver: async () => {
    throw new Error("guard down");
  } });
  t.after(dispose);

  const response = await fetch(`${baseUrl}/`);
  assert.equal(response.status, 500, "a default (fail) policy throw must reach the route's own 500");
  const [errorId] = assertIncidentDiagnostics({ incidents, step: "public.home.render", diagnostics: [/guard down/] });
  assertVisitorFailureHtml({ html: await response.text(), errorId: errorId! });
});

test("a default-policy post_content handler that throws turns GET /:slug for a missing post into a logged 500, not a hung request", async (t) => {
  const { app, incidents } = buildTestApp();
  const baseUrl = await startTestServer(app, t);
  const url = `${baseUrl}/no-such-post-fail-policy`;

  // Baseline: a slug with no post must 404 today, or this case would pass for the wrong reason.
  const baseline = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5_000) });
  await baseline.text();
  assert.equal(baseline.status, 404, "baseline: a slug with no post must 404, or this case passes for the wrong reason");
  assert.deepEqual(incidents.entries, [], "the ordinary 404 records no incident");

  const dispose = registerResolvePhase({ phase: "post_content", resolver: async () => {
    throw new Error("post guard down");
  } });
  t.after(dispose);

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));

  // Keep a timeout so the pre-fix hang fails visibly.
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5_000) });
  assert.equal(response.status, 500, "a default-policy post_content throw must complete the route's own 500");
  const [errorId] = assertIncidentDiagnostics({ incidents, step: "public.slug.render", diagnostics: [/post guard down/] });
  assertVisitorFailureHtml({ html: await response.text(), errorId: errorId! });
  assert.deepEqual(unhandled, []);
});
