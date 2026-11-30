import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { OperationTrackingInput, OperationTrackingOutcome, ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import { bootAuthenticated } from "#src/server/__tests__/helpers/http-test-server";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createApp, createRouteDeps } from "../app.js";
import { createServingApp } from "../serving-app.js";
import { ROUTINE_ROUTE_BASE } from "../modules/assistant-routines.js";

const PATTERN = "/api/admin/v1/workspaces/:workspaceId/system/publish-targets";

function recordingPort(_required: Record<string, never> = {}, _optional = {}) {
  const operations: Array<{ input: OperationTrackingInput; outcomes: OperationTrackingOutcome[] }> = [];
  const port: ObservabilityPort = { ...createNoopObservabilityPort({}), trackOperation(input) {
    const entry = { input, outcomes: [] as OperationTrackingOutcome[] };
    operations.push(entry);
    return { run: work => work(), end: outcome => { entry.outcomes.push(outcome); } };
  } };
  return { port, routes: ({ pattern = PATTERN }: { pattern?: string } = {}) =>
    operations.filter(entry => entry.input.attributes?.["http.route"] === pattern) };
}

async function mounted({ t, port }: { t: TestContext; port: ObservabilityPort },
  { configure }: { configure?: (deps: ReturnType<typeof createRouteDeps>) => void } = {}) {
  const deps = createRouteDeps();
  deps.observability = port;
  deps.tracker = createTracker({ observability: port });
  deps.loadDeployTargets = async () => ({ get: () => undefined, list: () => [], refusals: [] });
  configure?.(deps);
  const incidents = createRouteIncidentReporter();
  const work: Promise<void>[] = [], shutdown: Array<() => void> = [];
  const app = createApp(deps, { errorReporter: incidents.reporter,
    onBootWork: ({ work: pending }) => { work.push(pending); }, onShutdown: ({ shutdown: stop }) => { shutdown.push(stop); } });
  t.after(async () => { await Promise.all(work); for (const stop of shutdown) stop(); });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const targets = async ({ workspaceId = deps.workspaceId, query = "" }: { workspaceId?: string; query?: string } = {}) => {
    const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${workspaceId}/system/publish-targets${query}`, { headers: { cookie } });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { deps, incidents, targets };
}

test("createApp sends admitted publish routes to the site's operation port with pattern-only attributes", async t => {
  const observed = recordingPort();
  const h = await mounted({ t, port: observed.port });
  assert.deepEqual(await h.targets({ query: "?token=private-query-canary" }), { status: 200, body: { targets: [] } });
  assert.deepEqual(observed.routes(), [{
    input: { name: "http.route", attributes: { "http.method": "GET", "http.route": PATTERN } },
    outcomes: [{ outcome: "completed", failed: false, attributes: { "http.status_code": 200 } }],
  }]);
  assert.equal(h.incidents.entries.length, 0);
  assert.doesNotMatch(JSON.stringify(observed.routes()), /private-query-canary/);
});

test("a composed publish route refusal ends once without recording an incident", async t => {
  const observed = recordingPort();
  const h = await mounted({ t, port: observed.port });
  assert.equal((await h.targets({ workspaceId: "another-private-site" })).status, 404);
  assert.deepEqual(observed.routes().map(entry => entry.outcomes), [[
    { outcome: "refused", failed: false, attributes: { "http.status_code": 404 } },
  ]]);
  assert.equal(h.incidents.entries.length, 0);
  assert.doesNotMatch(JSON.stringify(observed.routes()), /another-private-site/);
});

test("a composed publish route incident keeps its reporter ID and fails one operation", async t => {
  const observed = recordingPort();
  const h = await mounted({ t, port: observed.port }, { configure: deps => {
    deps.loadDeployTargets = async () => { throw new Error("private-registry-canary"); };
  } });
  const response = await h.targets();
  assert.equal(response.status, 500);
  assert.equal(h.incidents.entries.length, 1);
  assert.equal(h.incidents.reports.length, 1);
  assert.equal(response.body.errorId, h.incidents.entries[0]?.meta?.errorId);
  assert.doesNotMatch(JSON.stringify(response.body), /private-registry-canary/);
  assert.deepEqual(observed.routes().map(entry => entry.outcomes), [[
    { outcome: "failed", failed: true, attributes: { "http.status_code": 500 } },
  ]]);
});

test("two composed sites send their route operations only to their own provider", async t => {
  const first = recordingPort(), second = recordingPort();
  const a = await mounted({ t, port: first.port }), b = await mounted({ t, port: second.port });
  await a.targets();
  assert.equal(first.routes().length, 1);
  assert.equal(second.routes().length, 0);
  await b.targets();
  assert.equal(first.routes().length, 1);
  assert.equal(second.routes().length, 1);
});

for (const broken of ["start", "end"] as const) {
  test(`a provider that throws on operation ${broken} cannot prevent a composed route answering`, async t => {
    let starts = 0;
    const port: ObservabilityPort = { ...createNoopObservabilityPort({}), trackOperation(input) {
      if (input.attributes?.["http.route"] === PATTERN) starts++;
      if (broken === "start") throw new Error("private-provider-canary");
      return { run: work => work(), end() { throw new Error("private-provider-canary"); } };
    } };
    const h = await mounted({ t, port });
    const before = starts;
    assert.deepEqual(await h.targets(), { status: 200, body: { targets: [] } });
    assert.equal(starts, before + 1);
    assert.equal(h.incidents.entries.length, 0);
  });
}

test("an unconfigured site's existing noop provider keeps composed routes working", async t => {
  const h = await mounted({ t, port: createNoopObservabilityPort({}) });
  assert.deepEqual(await h.targets(), { status: 200, body: { targets: [] } });
  assert.equal(h.incidents.entries.length, 0);
});

test("serving-only routine routes use the site's operation port and preserve their availability refusal", async t => {
  const observed = recordingPort(), deps = createRouteDeps();
  deps.observability = observed.port;
  deps.tracker = createTracker({ observability: observed.port });
  const serving = createServingApp(deps);
  t.after(async () => {
    serving.releaseOnShutdown();
    for (const handle of [serving.outboxDrainer, { stop: () => serving.trashSweeper.stop({}) },
      serving.themeWatcher, serving.formPullTrigger, serving.postGoLiveSweep, serving.webhookDeliveryWorker,
      serving.domainBindingSweeper, serving.siteSearchMaintenance, serving.routines]) await handle.stop();
    await Promise.all(serving.bootWork);
  });
  await serving.routines.ready;
  const { baseUrl, cookie } = await bootAuthenticated(serving.app, t);
  const response = await fetch(`${baseUrl}${ROUTINE_ROUTE_BASE}`, { headers: { cookie } });
  assert.equal(response.status, 503);
  const body = await response.json() as { details: { reason: string } };
  assert.equal(body.details.reason, "ROUTINES_UNAVAILABLE");
  assert.deepEqual(observed.routes({ pattern: ROUTINE_ROUTE_BASE }), [{
    input: { name: "http.route", attributes: { "http.method": "GET", "http.route": ROUTINE_ROUTE_BASE } },
    outcomes: [{ outcome: "refused", failed: false, attributes: { "http.status_code": 503 } }],
  }]);
});
