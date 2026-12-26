import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import { bootAuthenticated, createCapturingResponse, extractRouteHandler } from "./helpers/http-test-server.js";
import express from "express";

import { InMemoryWebhookDeliveryRepo, InMemoryWebhookSubscriptionRepo } from "@jini-ai/integrations/webhooks/site/repo.memory";
import { assertVersionedWrite } from "@jini-ai/core/optimistic-concurrency";
import type { WebhookDeliveryRecord } from "@jini-ai/integrations/webhooks";
import { createRouteDeps } from "../runtime/composition/app.js";
import { registerAuthRoutes, requireAdminSession } from "../inbound/admin-http/dev-auth.js";
import { registerAdminIntegrationsCreateRoute } from "#src/server/runtime/composition/modules/integrations-admin";
import { registerAdminIntegrationsDeleteRoute } from "#src/server/runtime/composition/modules/integrations-admin";
import { registerAdminIntegrationsDeliveriesRoute } from "#src/server/runtime/composition/modules/integrations-admin";
import type { IntegrationsRouteDeps } from "#src/server/runtime/composition/modules/integrations-admin";
import { registerAdminIntegrationsListRoute } from "#src/server/runtime/composition/modules/integrations-admin";
import { registerAdminIntegrationsPauseRoute } from "#src/server/runtime/composition/modules/integrations-admin";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import { extractHandler } from "#src/server/__tests__/helpers/extract-handler";

/**
 * @file Route-level tests for the integrations admin HTTP API (ADR-036 admin wiring).
 *
 * `src/server/runtime/composition/app.ts` is out of scope for this task (see the handoff report for the `createApp`
 * wiring lines), so these tests build a standalone Express app the same way `app.ts` composes
 * one — auth middleware + the route registrars under test — instead of exercising `createApp()`
 * directly. `createRouteDeps()` (already exported by `app.ts`, unmodified) supplies the base
 * `RouteDeps`; the two webhook repos are layered on top to form `IntegrationsRouteDeps`.
 */

/** Express's own (internal, untyped) per-route layer shape — same technique
 *  `route-class-precedence.unit.test.ts` uses for structural inspection, borrowed here to reach
 *  in and call a registered handler DIRECTLY with a hand-built `req`. This is the only way to
 *  exercise `delete.ts`'s `String(req.params.workspaceId ?? "")` / `subscriptionId` fallbacks:
 *  the route pattern declares `:workspaceId`/`:subscriptionId` as REQUIRED segments, so Express's
 *  own router can never dispatch to this handler with either left `undefined` — a real HTTP
 *  request literally cannot trigger the `??` side. Forcing it here is not a trick to inflate a
 *  number: it genuinely executes the fallback assignment and proves what the response becomes
 *  when it fires, the same way a malformed upstream proxy or a future refactor that loosens the
 *  route pattern could. */
/** Minimal fake `res` capturing `status()`/`json()` — enough for any of this file's route
 *  handlers, none of which call other response methods before one of these two. */
function fakeRes(): { res: unknown; getStatus: () => number | undefined; getBody: () => unknown } {
  let statusCode: number | undefined;
  let body: unknown;
  const res = {
    locals: { principal: { id: "forced-input-test-principal" } },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  };
  return { res, getStatus: () => statusCode, getBody: () => body };
}

function makeDelivery(overrides: Partial<WebhookDeliveryRecord> = {}): WebhookDeliveryRecord {
  return {
    id: "delivery-1",
    workspaceId: "workspace-local",
    subscriptionId: "sub-1",
    eventId: "event-1",
    topic: "post.published",
    status: "delivered",
    attempts: 1,
    nextAttemptAt: "2026-07-10T00:00:00.000Z",
    lastResponseStatus: 200,
    lastError: null,
    signedWithVersion: 1,
    createdAt: "2026-07-10T00:00:00.000Z",
    deliveredAt: "2026-07-10T00:00:01.000Z",
    deadAt: null,
    ...overrides,
  };
}

/** The full hermetic `RouteDeps` (the auth middleware and the bare-principal login below need it)
 *  plus the integration routes' own DI seams — the `sites-route.test.ts` convention. */
type IntegrationsTestDeps = ReturnType<typeof createRouteDeps> & IntegrationsRouteDeps;

function buildTestApp(): { app: express.Express; deps: IntegrationsTestDeps } {
  const deps: IntegrationsTestDeps = createRouteDeps();

  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));

  registerAdminIntegrationsListRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminIntegrationsCreateRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminIntegrationsPauseRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminIntegrationsDeleteRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminIntegrationsDeliveriesRoute({ errors: createRouteIncidentReporter().errors, app, deps });

  return { app, deps };
}

/** Boots a test app on an ephemeral port and returns an authenticated fetch cookie + base URL. */
test("integrations routes: list is empty before any subscription exists", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`, {
    headers: { cookie },
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { subscriptions: unknown[] };
  assert.deepEqual(body.subscriptions, []);
});

test("integrations routes: list rejects a workspaceId that doesn't match the seeded workspace", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/some-other-workspace/integrations/subscriptions`, {
    headers: { cookie },
  });
  assert.equal(res.status, 404);
});

test("integrations routes: create validates https:// and never leaks secret material in the response", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const rejected = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`,
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ label: "Bad", targetUrl: "http://example.com/hooks", topics: ["post.published"] }),
    }
  );
  assert.equal(rejected.status, 400);

  const created = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      label: "  My Endpoint  ",
      targetUrl: "https://example.com/hooks",
      topics: ["post.published", "post.published"],
    }),
  });
  assert.equal(created.status, 201);
  const { subscription } = (await created.json()) as { subscription: Record<string, unknown> };
  assert.equal(subscription.label, "My Endpoint");
  assert.deepEqual(subscription.topics, ["post.published"]);
  assert.equal(subscription.status, "active");
  assert.equal(subscription.lastDelivery, null);
  // No signing secret was ever stored to begin with (derive-not-store, ADR-036 §5) — assert the
  // response carries only the generation counter, never a `secret`/`signingSecret` field.
  assert.equal("secret" in subscription, false);
  assert.equal("signingSecret" in subscription, false);
  assert.equal(subscription.secretVersion, 1);
});

test("integrations routes: create rejects a private-IP target via the real OriginRegistry oracle (ADR-PIPE-015 GAP-06)", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const rejected = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`,
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        label: "SSRF attempt",
        targetUrl: "https://169.254.169.254/latest/meta-data",
        topics: ["post.published"],
      }),
    }
  );
  assert.equal(rejected.status, 400);
  const body = (await rejected.json()) as { error: string };
  assert.match(body.error, /not an allowed egress target/);

  // A host on the dev-capability egress allowlist (see app.ts's `createRouteDeps`) still works —
  // proves this isn't a blanket rejection of every target.
  const allowed = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ label: "OK", targetUrl: "https://example.com/hooks", topics: ["post.published"] }),
  });
  assert.equal(allowed.status, 201);
});

test("integrations routes: pause rejects a workspaceId that doesn't match the seeded workspace", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/some-other-workspace/integrations/subscriptions/whatever/pause`,
    { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({}) }
  );
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "workspace was not found" });
});

test("integrations routes: pause surfaces an unexpected repo failure as 500 (generic catch, not the not-found/validation branches)", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const created = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ label: "Endpoint", targetUrl: "https://example.com/hooks", topics: ["*"] }),
  });
  const { subscription } = (await created.json()) as { subscription: { id: string } };

  // Same technique as the existing "delete surfaces an unexpected repo failure" test below: swap
  // in a repo whose `save` throws a plain, untyped `Error` (not one of `pauseSubscription`'s own
  // `WebhookSubscription{NotFound,Validation}Error` types) AFTER creation, so `findById` still sees
  // the real row but the write fails -- exercises pause.ts's generic `catch` -> 500 fallthrough,
  // distinct from both typed-error branches already covered elsewhere in this file.
  const originalRepo = deps.webhookSubscriptionRepo;
  deps.webhookSubscriptionRepo = {
    insert: (record) => originalRepo.insert(record),
    findById: (input) => originalRepo.findById(input),
    listByWorkspace: (input) => originalRepo.listByWorkspace(input),
    findMatching: (input) => originalRepo.findMatching(input),
    save: async () => {
      throw new Error("boom");
    },
  };

  const res = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/${subscription.id}/pause`,
    { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({}) }
  );
  assert.equal(res.status, 500);
  // Shared admin failure envelope: a correlatable id, never the repository's cause.
  const body: unknown = await res.json();
  assertAdminResponse({ actual: body, expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The integration operation could not be completed.", action: "Check the result before repeating this operation. Copy details and report this problem.", step: "integration operation" } });
  assert.doesNotMatch(JSON.stringify(body), /boom/);
});

test("integrations routes: pause's workspaceId/subscriptionId params can never actually be undefined through real routing (Express only invokes a matched `:param` handler with populated segments) -- their `?? \"\"` fallbacks are reached by calling the real handler directly, the same type-bypass technique a `default: throw` exhaustiveness guard would need", async (t) => {
  const { app, deps } = buildTestApp();
  const handler = extractRouteHandler(
    app,
    "post",
    "/api/admin/v1/workspaces/:workspaceId/integrations/subscriptions/:subscriptionId/pause"
  );

  // workspaceId undefined -> `String(undefined ?? "") !== deps.workspaceId` -> the mismatch 404.
  {
    const { res, capture } = createCapturingResponse();
    const req = { params: { workspaceId: undefined, subscriptionId: "sub-1" }, body: {} } as unknown as Parameters<
      typeof handler
    >[0];
    await handler(req, res);
    assert.equal(capture.statusCode, 404);
    assert.deepEqual(capture.jsonBody, { error: "workspace was not found" });
  }

  // subscriptionId undefined -> `String(undefined ?? "")` resolves to "", which `findById` (real
  // in-memory repo, no subscription ever has an empty-string id) genuinely can't find, surfacing
  // `pauseSubscription`'s own real `WebhookSubscriptionNotFoundError` -> 404. `getAuthedPrincipal`
  // and `authorize` both run before that (no `requireAdminSession` middleware here, since the
  // handler is invoked directly), so both are stood up by hand exactly as this route needs them.
  {
    const originalAuthorize = deps.authorize;
    deps.authorize = async () => ({ allowed: true, reason: "matched" });
    t.after(() => {
      deps.authorize = originalAuthorize;
    });

    const { res, capture } = createCapturingResponse();
    res.locals.principal = { id: "test-principal" };
    const req = {
      params: { workspaceId: deps.workspaceId, subscriptionId: undefined },
      body: {},
    } as unknown as Parameters<typeof handler>[0];
    await handler(req, res);
    assert.equal(capture.statusCode, 404);
    assert.deepEqual(capture.jsonBody, { error: "webhook subscription '' was not found" });
  }
});

test("integrations routes: pause toggles active <-> paused, and a disabled subscription rejects pause", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const created = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ label: "Endpoint", targetUrl: "https://example.com/hooks", topics: ["*"] }),
  });
  const { subscription } = (await created.json()) as { subscription: { id: string } };

  const paused = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/${subscription.id}/pause`,
    { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({}) }
  );
  assert.equal(paused.status, 200);
  assert.equal(((await paused.json()) as { subscription: { status: string } }).subscription.status, "paused");

  const resumed = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/${subscription.id}/pause`,
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ paused: false }),
    }
  );
  assert.equal(resumed.status, 200);
  assert.equal(((await resumed.json()) as { subscription: { status: string } }).subscription.status, "active");

  const deleted = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/${subscription.id}`,
    { method: "DELETE", headers: { cookie } }
  );
  assert.equal(deleted.status, 200);
  assert.equal(((await deleted.json()) as { subscription: { status: string } }).subscription.status, "disabled");

  const pauseAfterDelete = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/${subscription.id}/pause`,
    { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({}) }
  );
  assert.equal(pauseAfterDelete.status, 400);
});

test("integrations routes: pause/delete on an unknown subscription id returns 404", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const pause = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/missing/pause`,
    { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({}) }
  );
  assert.equal(pause.status, 404);

  const del = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/missing`,
    { method: "DELETE", headers: { cookie } }
  );
  assert.equal(del.status, 404);
});

test("integrations routes: delete rejects a workspaceId that doesn't match the seeded workspace", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/some-other-workspace/integrations/subscriptions/whatever`,
    { method: "DELETE", headers: { cookie } }
  );
  assert.equal(res.status, 404);
});

test("integrations routes: delete surfaces an unexpected repo failure as 500 (generic catch, not the not-found branch)", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const created = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ label: "Endpoint", targetUrl: "https://example.com/hooks", topics: ["*"] }),
  });
  const { subscription } = (await created.json()) as { subscription: { id: string } };

  // Fail the removal write after creating the real row. The lookup still succeeds, so this
  // exercises the generic 500 mapping rather than the separate missing-subscription branch.
  t.mock.method(deps.trash, "trash", async () => { throw new Error("boom"); });

  const res = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/${subscription.id}`,
    { method: "DELETE", headers: { cookie } }
  );
  assert.equal(res.status, 500);
});

test("integrations routes: delete's `req.params.workspaceId ?? \"\"` fallback -- forced via a direct handler call with workspaceId omitted, since Express itself can never leave a required :workspaceId segment unset -- still 404s as a mismatch, not a crash", async () => {
  const { app } = buildTestApp();
  const handler = extractHandler(
    app,
    "delete",
    "/api/admin/v1/workspaces/:workspaceId/integrations/subscriptions/:subscriptionId"
  );
  const { res, getStatus, getBody } = fakeRes();

  await handler({ params: { subscriptionId: "sub-1" } }, res);

  assert.equal(getStatus(), 404);
  assert.deepEqual(getBody(), { error: "workspace was not found" });
});

test("integrations routes: delete's `req.params.subscriptionId ?? \"\"` fallback -- forced via a direct handler call with subscriptionId omitted -- falls through to deleteSubscription with id:\"\", which 404s with the not-found message for an empty id", async () => {
  const deps: IntegrationsRouteDeps = {
    ...createRouteDeps(),
    webhookSubscriptionRepo: new InMemoryWebhookSubscriptionRepo({ assertVersionedWrite }),
    webhookDeliveryRepo: new InMemoryWebhookDeliveryRepo(),
    authorize: async () => ({ allowed: true, reason: "matched" }),
  };
  const app = express();
  registerAdminIntegrationsDeleteRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  const handler = extractHandler(
    app,
    "delete",
    "/api/admin/v1/workspaces/:workspaceId/integrations/subscriptions/:subscriptionId"
  );
  const { res, getStatus, getBody } = fakeRes();

  await handler({ params: { workspaceId: deps.workspaceId } }, res);

  assert.equal(getStatus(), 404);
  assert.deepEqual(getBody(), { error: "webhook subscription '' was not found" });
});

test("integrations routes: list's lastDelivery picks the newest row by createdAt, not insertion order", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const created = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ label: "Endpoint", targetUrl: "https://example.com/hooks", topics: ["*"] }),
  });
  const { subscription } = (await created.json()) as { subscription: { id: string } };

  // Insert out of chronological order — a repo/adapter is free to return rows in any order, so
  // the route (not insertion order) must be what decides "most recent" (adversarial ordering case).
  await deps.webhookDeliveryRepo.enqueue({
    record: makeDelivery({
      id: "delivery-mid",
      eventId: "event-mid",
      subscriptionId: subscription.id,
      createdAt: "2026-07-10T01:00:00.000Z",
      status: "delivered",
    })
  });
  await deps.webhookDeliveryRepo.enqueue({
    record: makeDelivery({
      id: "delivery-newest",
      eventId: "event-newest",
      subscriptionId: subscription.id,
      createdAt: "2026-07-10T03:00:00.000Z",
      status: "failed",
      lastResponseStatus: 500,
    })
  });
  await deps.webhookDeliveryRepo.enqueue({
    record: makeDelivery({
      id: "delivery-oldest",
      eventId: "event-oldest",
      subscriptionId: subscription.id,
      createdAt: "2026-07-10T00:00:00.000Z",
      status: "delivered",
    })
  });

  const list = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`, {
    headers: { cookie },
  });
  const { subscriptions } = (await list.json()) as {
    subscriptions: Array<{ id: string; lastDelivery: { id: string; status: string } | null }>;
  };
  const row = subscriptions.find((s) => s.id === subscription.id);
  assert.ok(row);
  assert.equal(row?.lastDelivery?.id, "delivery-newest");
  assert.equal(row?.lastDelivery?.status, "failed");
});

test("integrations routes: deliveries endpoint returns the log newest-first and 404s for an unknown subscription", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const created = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ label: "Endpoint", targetUrl: "https://example.com/hooks", topics: ["*"] }),
  });
  const { subscription } = (await created.json()) as { subscription: { id: string } };
  assert.equal(created.status, 201);
  const otherCreated = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`, {
    method: "POST", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ label: "Other endpoint", targetUrl: "https://example.com/other-hooks", topics: ["*"] }),
  });
  assert.equal(otherCreated.status, 201);
  const other = (await otherCreated.json()) as { subscription: { id: string } };

  await deps.webhookDeliveryRepo.enqueue({
    record: makeDelivery({ id: "d-1", eventId: "event-d-1", subscriptionId: subscription.id, createdAt: "2026-07-10T00:00:00.000Z" })
  });
  await deps.webhookDeliveryRepo.enqueue({ record: makeDelivery({ id: "other-mid", eventId: "event-other-mid", subscriptionId: other.subscription.id, createdAt: "2026-07-10T01:00:00.000Z" }) });
  await deps.webhookDeliveryRepo.enqueue({
    record: makeDelivery({
      id: "d-2",
      eventId: "event-d-2",
      subscriptionId: subscription.id,
      createdAt: "2026-07-10T02:00:00.000Z",
      status: "failed",
      lastResponseStatus: 502,
      lastError: "bad gateway",
    })
  });
  await deps.webhookDeliveryRepo.enqueue({ record: makeDelivery({ id: "other-newest", eventId: "event-other-newest", subscriptionId: other.subscription.id, createdAt: "2026-07-10T03:00:00.000Z" }) });

  const res = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/${subscription.id}/deliveries`,
    { headers: { cookie } }
  );
  assert.equal(res.status, 200);
  const { deliveries } = (await res.json()) as { deliveries: Array<{ id: string; status: string }> };
  assert.deepEqual(
    deliveries.map((d) => d.id),
    ["d-2", "d-1"]
  );
  assert.equal(deliveries[0].status, "failed");
  assert.deepEqual((deliveries as Array<{ id: string; subscriptionId: string; eventId: string; status: string }>).map(({ id, subscriptionId, eventId, status }) => ({ id, subscriptionId, eventId, status })), [
    { id: "d-2", subscriptionId: subscription.id, eventId: "event-d-2", status: "failed" },
    { id: "d-1", subscriptionId: subscription.id, eventId: "event-d-1", status: "delivered" },
  ]);
  const limited = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/${subscription.id}/deliveries?limit=1`, { headers: { cookie } });
  assert.equal(limited.status, 200);
  assert.deepEqual(await limited.json(), { deliveries: [deliveries[0]] });

  const missing = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/missing/deliveries`,
    { headers: { cookie } }
  );
  assert.equal(missing.status, 404);
});

/**
 * Registers a principal with a login but no role/policy grants at all — `authorize()` returns
 * `no_grant` for any permission it's checked against (mirrors `identity-routes.test.ts`'s viewer
 * construction, minus the role assignment). Used to prove the denied side of
 * `admin.integrations.manage`.
 */
async function loginAsBarePrincipal(
  deps: ReturnType<typeof buildTestApp>["deps"],
  baseUrl: string
): Promise<string> {
  await deps.identityReady;
  const bareId = "bare-principal-integrations";
  await deps.principalRepo.save({
    id: bareId,
    workspaceId: deps.workspaceId,
    kind: "user",
    displayName: "No Grants",
    status: "active",
    createdAt: deps.clock.nowIso(),
  });
  await deps.userRepo.save({
    version: 1,
    principalId: bareId,
    workspaceId: deps.workspaceId,
    username: "bare-integrations",
    passwordHash: await deps.passwordHasher.hash({ password: "bare-pw" }),
  });

  const login = await fetch(`${baseUrl}/api/admin/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "bare-integrations", password: "bare-pw" }),
  });
  assert.equal(login.status, 200);
  return login.headers.get("set-cookie")?.split(";")[0] ?? "";
}

test("integrations routes: SPEC-006 REQ-05 — a principal without admin.integrations.manage is denied 403 on every route, and a grant restores access", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie: ownerCookie } = await bootAuthenticated(app, t);
  const bareCookie = await loginAsBarePrincipal(deps, baseUrl);

  const listDenied = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`, {
    headers: { cookie: bareCookie },
  });
  assert.equal(listDenied.status, 403);
  const listDeniedBody = (await listDenied.json()) as {
    code: string;
    details: { permission: string; reason: string };
  };
  assert.equal(listDeniedBody.code, "FORBIDDEN");
  assert.equal(listDeniedBody.details.permission, "admin.integrations.manage");
  assert.equal(listDeniedBody.details.reason, "no_grant");

  const createDenied = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`,
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie: bareCookie },
      body: JSON.stringify({ label: "Should not exist", targetUrl: "https://example.com/hooks", topics: ["*"] }),
    }
  );
  assert.equal(createDenied.status, 403);
  assert.equal(((await createDenied.json()) as { code: string }).code, "FORBIDDEN");

  // No subscription was created for the denied caller.
  const listAfterDenied = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`,
    { headers: { cookie: ownerCookie } }
  );
  const { subscriptions: subsAfterDenied } = (await listAfterDenied.json()) as { subscriptions: unknown[] };
  assert.equal(subsAfterDenied.length, 0, "the denied create must not have written a subscription");

  // The owner (wildcard '*') succeeds where the bare principal was denied.
  const createAllowed = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`,
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ label: "Owner Endpoint", targetUrl: "https://example.com/hooks", topics: ["*"] }),
    }
  );
  assert.equal(createAllowed.status, 201);
  const { subscription } = (await createAllowed.json()) as { subscription: { id: string } };

  const pauseDenied = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/${subscription.id}/pause`,
    { method: "POST", headers: { "content-type": "application/json", cookie: bareCookie }, body: JSON.stringify({}) }
  );
  assert.equal(pauseDenied.status, 403);

  const deliveriesDenied = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/${subscription.id}/deliveries`,
    { headers: { cookie: bareCookie } }
  );
  assert.equal(deliveriesDenied.status, 403);

  const deleteDenied = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/${subscription.id}`,
    { method: "DELETE", headers: { cookie: bareCookie } }
  );
  assert.equal(deleteDenied.status, 403);

  // The subscription is untouched by any of the denied mutation attempts.
  const stillActive = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/integrations/subscriptions`,
    { headers: { cookie: ownerCookie } }
  );
  const { subscriptions: stillActiveList } = (await stillActive.json()) as {
    subscriptions: Array<{ id: string; status: string }>;
  };
  const row = stillActiveList.find((s) => s.id === subscription.id);
  assert.equal(row?.status, "active", "the denied pause/delete attempts must not have applied");
});

test("a deleted webhook restores its prior paused state and can be permanently removed", async t => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const base = `${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/integrations/subscriptions`;
  const headers = { cookie, "content-type": "application/json" };
  const created = await fetch(base, { method: "POST", headers,
    body: JSON.stringify({ label: "Editor notifications", targetUrl: "https://example.com/hooks", topics: ["*"] }) });
  assert.equal(created.status, 201);
  const { subscription } = (await created.json()) as { subscription: { id: string } };
  const target = `${base}/${subscription.id}`;
  assert.equal((await fetch(`${target}/pause`, { method: "POST", headers, body: JSON.stringify({ paused: true }) })).status, 200);
  assert.equal((await fetch(target, { method: "DELETE", headers })).status, 200);

  const identity = { workspaceId: deps.workspaceId, entityType: "webhook_subscription", entityId: subscription.id };
  const listTrash = () => deps.trash.list({ workspaceId: deps.workspaceId, now: deps.clock.nowIso(), limit: 10 });
  const stored = () => deps.webhookSubscriptionRepo.findById({ workspaceId: deps.workspaceId, id: subscription.id });
  assert.equal((await stored())?.status, "disabled");
  assert.equal((await listTrash()).items[0]?.priorMarker, "paused");
  assert.equal(await deps.trash.restore({ ...identity, at: deps.clock.nowIso() }), "restored");
  assert.equal((await stored())?.status, "paused");
  assert.equal((await stored())?.disabledAt, null);
  assert.equal((await stored())?.targetUrl, "https://example.com/hooks");

  assert.equal((await fetch(target, { method: "DELETE", headers })).status, 200);
  const { items } = await listTrash();
  const result = await deps.trash.purgeSelected({ workspaceId: deps.workspaceId, ids: [items[0]!.id],
    actor: { principalId: items[0]!.actorPrincipalId }, authorizeItem: async () => true });
  assert.equal(result.purged, 1);
  assert.equal(await stored(), null);
});
