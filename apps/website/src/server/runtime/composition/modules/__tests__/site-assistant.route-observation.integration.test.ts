import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import test, { type TestContext } from "node:test";
import express from "express";
import { createNoopObservabilityPort, type ErrorReport, type ObservabilityPort, type OperationTrackingInput, type OperationTrackingOutcome } from "@jini-ai/core/contracts/observability";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import type { SiteAssistantErrorLogEntry } from "#src/assistant/index";
import { VISITOR_TOOL_REFUSAL } from "#src/assistant/site/visitor-executor";
import { dispatchHttpRequest } from "#src/server/__tests__/helpers/in-process-http";
import { createRouteDeps } from "../../app.js";
import { createTovuErrorReporter } from "../../error-reporter.js";
import { createSiteAssistantModule } from "../site-assistant.js";

const PATH = "/api/site-assistant/confirm";

function recordingProvider(_required = {}, { broken }: { broken?: "start" | "end" } = {}) {
  const scope = new AsyncLocalStorage<string>();
  const operations: Array<{ input: OperationTrackingInput; ends: OperationTrackingOutcome[] }> = [];
  const reports: ErrorReport[] = [];
  const port: ObservabilityPort = { ...createNoopObservabilityPort({}), reportError: report => { reports.push(report); }, trackOperation(input) {
    const entry = { input, ends: [] as OperationTrackingOutcome[] };
    operations.push(entry);
    if (broken === "start") throw new Error("private-provider-canary");
    return { run: work => scope.run(input.name, work), end(outcome) {
      entry.ends.push(outcome);
      if (broken === "end") throw new Error("private-provider-canary");
    } };
  } };
  return { port, operations, reports, current: () => scope.getStore() };
}

function fixture({ t, port }: { t: TestContext; port: ObservabilityPort }, { failure, readScope }: { failure?: Error; readScope?: () => string | undefined } = {}) {
  const base = createRouteDeps(), hostRecords: unknown[] = [], visitorRecords: SiteAssistantErrorLogEntry[] = [];
  const readOperations: Array<string | undefined> = [];
  let reads = 0;
  const tracker = createTracker({ observability: port }, { warn: () => {} });
  const reporter = createTovuErrorReporter({ tracker, clock: base.clock, versions: { app: "test", jini: "0.x" },
    logger: { warn: (...args) => { hostRecords.push(args); }, error: (...args) => { hostRecords.push(args); } } });
  const deps = { ...base, observability: port, tracker, siteAssistantErrorLog: (entry: SiteAssistantErrorLogEntry) => { visitorRecords.push(entry); },
    getEffective: (required: Parameters<typeof base.getEffective>[0]) => {
      reads++;
      if (readScope) readOperations.push(readScope());
      if (failure) throw failure;
      return base.getEffective(required);
    } };
  const app = express();
  const module = createSiteAssistantModule({ deps, reporter }, { env: { TOVU_VISITOR_TOOLS_POLICY: "on" } });
  module.registerRoutes?.({ app });
  t.after(() => module.shutdown());
  const post = () => dispatchHttpRequest({ app, method: "POST", url: `${PATH}?token=private-query-canary`,
    headers: { "content-type": "application/json", authorization: "Bearer private-header-canary" },
    body: { challengeId: "private-challenge-canary", allow: true } });
  return { post, hostRecords, visitorRecords, readOperations, reads: () => reads };
}

function assertRefusedOperation({ observed, status }: { observed: ReturnType<typeof recordingProvider>; status: number }, _optional = {}) {
  assert.deepEqual(observed.operations, [{ input: { name: "http.route", attributes: { "http.method": "POST", "http.route": PATH } },
    ends: [{ outcome: "refused", failed: false, attributes: { "http.status_code": status } }] }]);
  assert.doesNotMatch(JSON.stringify(observed.operations), /private-|challenge|authorization/);
}

test("visitor confirmation uses its site's server port and preserves the disabled refusal", async t => {
  const observed = recordingProvider(), h = fixture({ t, port: observed.port }, { readScope: observed.current });
  const response = await h.post();
  assert.equal(response.status, 404);
  assert.deepEqual(JSON.parse(response.body), { error: VISITOR_TOOL_REFUSAL });
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(h.reads(), 1);
  assert.deepEqual(h.readOperations, ["http.route"]);
  assertRefusedOperation({ observed, status: 404 });
  assert.deepEqual(h.hostRecords, []);
  assert.deepEqual(h.visitorRecords, []);
  assert.deepEqual(observed.reports, []);
});

test("a visitor confirmation settings failure keeps its refusal and single existing incident", async t => {
  const observed = recordingProvider(), failure = new Error("private-settings-canary");
  const h = fixture({ t, port: observed.port }, { failure });
  const response = await h.post();
  assert.equal(response.status, 400);
  assert.deepEqual(JSON.parse(response.body), { error: VISITOR_TOOL_REFUSAL });
  assert.equal(h.reads(), 1);
  assertRefusedOperation({ observed, status: 400 });
  assert.deepEqual(h.hostRecords, [], "the existing visitor reporter owns this handled failure");
  assert.deepEqual(h.visitorRecords.map(entry => entry.code), ["visitor_tools_confirm"]);
  assert.equal(observed.reports.length, 1);
  assert.equal(observed.reports[0]!.context.operation, "site_assistant.chat");
  assert.equal(observed.reports[0]!.context.attributes?.errorId, h.visitorRecords[0]!.errorId);
});

test("visitor confirmation ports stay isolated between two sites", async t => {
  const first = recordingProvider(), second = recordingProvider();
  const a = fixture({ t, port: first.port }), b = fixture({ t, port: second.port });
  assert.equal((await a.post()).status, 404);
  assert.equal(first.operations.length, 1);
  assert.equal(second.operations.length, 0);
  assert.equal((await b.post()).status, 404);
  assertRefusedOperation({ observed: first, status: 404 });
  assertRefusedOperation({ observed: second, status: 404 });
});

for (const broken of ["start", "end"] as const) {
  for (const failSettings of [false, true]) test(`visitor telemetry ${broken} failure preserves ${failSettings ? "the existing settings incident" : "the disabled refusal"}`, async t => {
    const observed = recordingProvider({}, { broken });
    const h = fixture({ t, port: observed.port }, failSettings ? { failure: new Error("private-settings-canary") } : {});
    const response = await h.post();
    assert.equal(response.status, failSettings ? 400 : 404);
    assert.deepEqual(JSON.parse(response.body), { error: VISITOR_TOOL_REFUSAL });
    assert.equal(h.reads(), 1);
    assert.equal(observed.operations.length, 1);
    assert.equal(observed.operations[0]!.ends.length, broken === "start" ? 0 : 1);
    assert.equal(h.visitorRecords.length, failSettings ? 1 : 0);
    assert.equal(observed.reports.length, failSettings ? 1 : 0);
    assert.deepEqual(h.hostRecords, []);
  });
}

test("an unconfigured visitor route keeps its existing no-op behavior", async t => {
  const h = fixture({ t, port: createNoopObservabilityPort({}) });
  const response = await h.post();
  assert.equal(response.status, 404);
  assert.deepEqual(JSON.parse(response.body), { error: VISITOR_TOOL_REFUSAL });
  assert.equal(h.reads(), 1);
  assert.deepEqual(h.hostRecords, []);
  assert.deepEqual(h.visitorRecords, []);
});
