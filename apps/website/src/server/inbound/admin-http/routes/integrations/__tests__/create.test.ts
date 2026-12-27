import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";
import type { NextFunction, Request, Response } from "express";

import { createRouteDeps } from "#src/server/runtime/composition/app";
import {
  createCapturingResponse,
  extractRouteHandler,
  startTestServer,
} from "#src/server/__tests__/helpers/http-test-server";
import { registerAdminIntegrationsCreateRoute } from "#src/server/runtime/composition/modules/integrations-admin";
import type { IntegrationsRouteDeps } from "#src/server/runtime/composition/modules/integrations-admin";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createFakeClock } from "#src/__tests__/support/fake-clock";

/**
 * @file Unit-tier coverage for `POST .../integrations/subscriptions` (`registerAdminIntegrationsCreateRoute`).
 * Isolated/fast: a bare Express app with a stubbed `res.locals.principal` (skips real login/session,
 * `getAuthedPrincipal` only ever reads that field) and real in-memory repos narrowed out of
 * `createRouteDeps()` — same technique `explore-liquid-readable.test.ts` already uses. `authorize`
 * defaults to a permissive fake so most tests reach the route's own business logic; the one 403 test
 * overrides it to `allowed: false`.
 *
 * Every distinct outcome this file's real logic can produce is covered below: workspace mismatch
 * (404, both the real-HTTP mismatch and the direct-invoke `?? ""` fallback -- see the dedicated
 * test below), forbidden (403), each of `createSubscription`'s validation-error triggers (400 x6 —
 * label required, malformed URL, non-https URL, disallowed egress target, missing topics, non-array
 * topics), success (201), and a generic unexpected failure (500).
 *
 * Verified directly against this file's own raw V8 coverage (byte-offset ranges, not the lossier
 * line-based lcov view -- see this session's report for the technique): after the fixes above, the
 * only remaining zero-hit ranges are esbuild's own CJS/ESM interop shim internals (`__copyProps`'s
 * dead `typeof from === "function"` arm, and the `0 && (module.exports = {...})` TS-declaration
 * annotation esbuild always emits as unreachable-by-construction) -- neither is code this file
 * authored, both confirmed by diffing this file's own esbuild-transpiled output.
 */

const WORKSPACE_ID = "workspace-local";
const BASE = `/api/admin/v1/workspaces/${WORKSPACE_ID}/integrations/subscriptions`;

function buildApp(depsOverrides: Partial<IntegrationsRouteDeps> = {}): express.Express {
  const base = createRouteDeps();
  const deps: IntegrationsRouteDeps = {
    workspaceId: base.workspaceId,
    authorize: async () => ({ allowed: true, reason: "matched" }),
    clock: base.clock,
    trash: base.trash,
    idGen: base.idGen,
    webhookSubscriptionRepo: base.webhookSubscriptionRepo,
    webhookDeliveryRepo: base.webhookDeliveryRepo,
    originRegistry: base.originRegistry,
    ...depsOverrides,
  };
  const app = express();
  app.use(express.json());
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.locals.principal = { id: "test-principal" };
    next();
  });
  registerAdminIntegrationsCreateRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  return app;
}

async function post(
  t: import("node:test").TestContext,
  app: express.Express,
  body: unknown,
  options: { noBody?: boolean; path?: string } = {}
): Promise<{ status: number; json: unknown }> {
  const baseUrl = await startTestServer(app, t);
  const res = await fetch(`${baseUrl}${options.path ?? BASE}`, {
    method: "POST",
    headers: options.noBody ? {} : { "content-type": "application/json" },
    body: options.noBody ? undefined : JSON.stringify(body ?? {}),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test("create: a mismatched workspaceId in the URL 404s", async (t) => {
  const app = buildApp();
  const { status } = await post(t, app, { label: "x" }, { path: "/api/admin/v1/workspaces/not-real/integrations/subscriptions" });
  assert.equal(status, 404);
});

test("create: authorize() returning allowed:false 403s", async (t) => {
  const app = buildApp({ authorize: async () => ({ allowed: false, reason: "no grant" }) });
  const { status } = await post(t, app, { label: "x", targetUrl: "https://example.com/hook", topics: ["a"] });
  assert.equal(status, 403);
});

test("create: no body at all (req.body undefined) still 400s on the missing-label validation", async (t) => {
  const app = buildApp();
  const { status, json } = await post(t, app, undefined, { noBody: true });
  assert.equal(status, 400);
  assert.deepEqual(json, { error: "label is required" });
});

test("create: empty object body 400s — label is required", async (t) => {
  const app = buildApp();
  const { status, json } = await post(t, app, {});
  assert.equal(status, 400);
  assert.deepEqual(json, { error: "label is required" });
});

test("create: label present, malformed targetUrl 400s", async (t) => {
  const app = buildApp();
  const { status, json } = await post(t, app, { label: "x", targetUrl: "not-a-url", topics: ["a"] });
  assert.equal(status, 400);
  assert.deepEqual(json, { error: "target_url 'not-a-url' is not a valid URL" });
});

test("create: label + non-https targetUrl 400s", async (t) => {
  const app = buildApp();
  const { status, json } = await post(t, app, { label: "x", targetUrl: "http://example.com/hook", topics: ["a"] });
  assert.equal(status, 400);
  assert.deepEqual(json, { error: "target_url must use https://" });
});

test("create: label + https targetUrl but disallowed egress target 400s", async (t) => {
  const app = buildApp({
    originRegistry: { isAllowedEgressTarget: async () => false } as unknown as IntegrationsRouteDeps["originRegistry"],
  });
  const { status, json } = await post(t, app, { label: "x", targetUrl: "https://example.com/hook", topics: ["a"] });
  assert.equal(status, 400);
  assert.deepEqual(json, { error: "target_url 'https://example.com/hook' is not an allowed egress target" });
});

test("create: valid label/url, topics omitted (defaults to []) 400s — at least one topic is required", async (t) => {
  const app = buildApp();
  const { status, json } = await post(t, app, { label: "x", targetUrl: "https://example.com/hook" });
  assert.equal(status, 400);
  assert.deepEqual(json, { error: "at least one topic is required" });
});

test("create: valid label/url, topics is not an array 400s the same way as omitted", async (t) => {
  const app = buildApp();
  const { status, json } = await post(t, app, { label: "x", targetUrl: "https://example.com/hook", topics: "not-an-array" });
  assert.equal(status, 400);
  assert.deepEqual(json, { error: "at least one topic is required" });
});

test("create: fully valid request succeeds (201) and echoes the created subscription", async (t) => {
  const deps = createRouteDeps();
  const app = buildApp({ webhookSubscriptionRepo: deps.webhookSubscriptionRepo });
  const { status, json } = await post(t, app, { label: "x", targetUrl: "https://example.com/hooks/comment-created?source=tovu", topics: ["a", "b"] });
  assert.equal(status, 201, JSON.stringify(json));
  const body = json as { subscription: { id: string; label: string; targetUrl: string; topics: string[] } };
  assert.equal(body.subscription.label, "x");
  assert.deepEqual(body.subscription.topics, ["a", "b"]);
  assert.equal(body.subscription.targetUrl, "https://example.com/hooks/comment-created?source=tovu");
  const stored = await deps.webhookSubscriptionRepo.findById({ workspaceId: WORKSPACE_ID, id: body.subscription.id });
  assert.ok(stored);
  assert.equal(stored.label, "x");
  assert.equal(stored.targetUrl, "https://example.com/hooks/comment-created?source=tovu");
  assert.deepEqual(stored.topics, ["a", "b"]);
  assert.equal(stored.status, "active");
  // B236: the owner and creator are the calling principal, not a fixed placeholder.
  assert.equal(stored.ownerPrincipalId, "test-principal");
  assert.equal(stored.createdByPrincipalId, "test-principal");
});

test("create: an undefined workspaceId param (impossible via real routing -- a matched `:workspaceId` segment is always a populated string) still 404s through the `?? \"\"` fallback", async (t) => {
  // Express's router never invokes this handler at all unless `:workspaceId` matched a non-empty
  // path segment, so `req.params.workspaceId` can never actually be `undefined` here through any
  // real request -- confirmed by V8's own per-branch coverage data (`??` on this exact expression
  // is the one real, always-zero-hit branch left after exhaustive HTTP-level testing; see this
  // session's report). Reached the same way a `default: throw` exhaustiveness guard is reached:
  // deliberately violate the (Express-guaranteed, not just TypeScript-inferred) contract by calling
  // the real handler directly with a `req.params.workspaceId` the router itself would never produce.
  const app = buildApp();
  const handler = extractRouteHandler(app, "post", "/api/admin/v1/workspaces/:workspaceId/integrations/subscriptions");
  const { res, capture } = createCapturingResponse();
  const req = { params: { workspaceId: undefined }, body: { label: "x" } } as unknown as Parameters<typeof handler>[0];

  await handler(req, res);

  assert.equal(capture.statusCode, 404);
  assert.deepEqual(capture.jsonBody, { error: "workspace was not found" });
});

test("create: an unexpected repo failure (not a validation/not-found error) 500s", async (t) => {
  const base = createRouteDeps();
  let insertReached = false;
  const app = buildApp({
    webhookSubscriptionRepo: new Proxy(base.webhookSubscriptionRepo, {
      get(target, key) {
        if (key === "insert") return async () => { insertReached = true; throw new Error("injected insert failure"); };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  });
  const { status, json } = await post(t, app, { label: "x", targetUrl: "https://example.com/hook", topics: ["a"] });
  assert.equal(insertReached, true);
  assert.equal(status, 500);
  assertAdminResponse({ actual: json, expected: { error: "internal error" } }, { failure: {"message":"The integration operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"integration operation"} });
  assert.deepEqual(await base.webhookSubscriptionRepo.listByWorkspace({ workspaceId: WORKSPACE_ID }), []);
});

test("create: retrying after an insert failure stores exactly one subscription with the submitted fields and actor", async (t) => {
  const base = createRouteDeps();
  const repo = base.webhookSubscriptionRepo;
  const realInsert = repo.insert.bind(repo);
  let attempts = 0;
  t.mock.method(repo, "insert", async (record: Parameters<typeof repo.insert>[0]) => {
    attempts += 1;
    if (attempts === 1) throw new Error("private storage outage");
    return realInsert(record);
  });
  let nextId = 0;
  const app = buildApp({ webhookSubscriptionRepo: repo,
    clock: createFakeClock({ startIso: "2026-12-01T00:00:00.000Z" }), idGen: { newId: () => `retry-sub-${++nextId}` } });
  const request = { label: "Release alerts", targetUrl: "https://example.com/releases?source=tovu", topics: ["post.published", "post.updated"] };

  const failed = await post(t, app, request);
  assert.equal(failed.status, 500);
  assertAdminResponse({ actual: failed.json, expected: { error: "internal error" } }, {
    failure: {
      message: "The integration operation could not be completed.",
      action: "Check the result before repeating this operation. Copy details and report this problem.",
      step: "integration operation",
    },
  });
  assert.equal(attempts, 1);
  assert.deepEqual(await repo.listByWorkspace({ workspaceId: WORKSPACE_ID }), []);

  const retried = await post(t, app, request);
  assert.equal(retried.status, 201, JSON.stringify(retried.json));
  assert.equal(attempts, 2);
  const body = retried.json as { subscription: { id: string } };
  const rows = await repo.listByWorkspace({ workspaceId: WORKSPACE_ID });
  assert.equal(rows.length, 1);
  const stored = await repo.findById({ workspaceId: WORKSPACE_ID, id: body.subscription.id });
  assert.ok(stored);
  assert.deepEqual(rows, [stored]);
  assert.equal(stored.label, "Release alerts");
  assert.equal(stored.targetUrl, "https://example.com/releases?source=tovu");
  assert.deepEqual(stored.topics, ["post.published", "post.updated"]);
  assert.equal(stored.status, "active");
  assert.equal(stored.ownerPrincipalId, "test-principal");
  assert.equal(stored.createdByPrincipalId, "test-principal");
});
