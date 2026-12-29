import { runProviderToolTurn } from "@jini-ai/agent-runtime/providers/tool-turn";
import { createClosingResponder } from "#src/server/inbound/shared/observability-middleware";
import { createTovuErrorReporter } from "#src/server/runtime/composition/error-reporter";
import { assertRecordedIncidentId, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import { createTracker } from "@jini-ai/observability/node";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLocalFailureRecords } from "#src/server/runtime/composition/local-failure-records";
import { readLocalFailureRecord } from "#src/cli/commands/failure-record";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";
import { createAiGenerationSink, withProductAnalyticsGuards } from "@jini-ai/analytics/product";
import { type ProductAiGeneration, createNoopObservabilityPort, type ErrorReport, type ObservabilityPort } from "@jini-ai/core/contracts/observability";

import { createRouteDeps } from "../../app.js";
import { createAdminCommandSurface } from "#src/assistant/index";
import { registerAuthRoutes } from "#src/server/inbound/admin-http/dev-auth";
import { bootAuthenticated } from "#src/server/__tests__/helpers/http-test-server";
import { BYOK_TURN_PATH, createAssistantByokModule } from "../assistant-byok.js";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";

/** @file A failed admin BYOK turn reaches `ObservabilityPort.reportError` once, without the key or chat text. */

// Built at runtime so no secret-shaped literal sits in the repo.
const secret = ["sk", "ant", "T".repeat(12) + "u".repeat(12)].join("-");

for (const throwAfterError of [false, true]) {
test(`a failed BYOK turn reports once, including a throw after its error event (${throwAfterError})`, async (t) => {
  // A short chat line can equal part of a host-owned operation label.
  const prompt = throwAfterError ? "run" : "my private question";
  // A provider that drops every connection: the turn streams an error event.
  const provider = createServer((req) => { req.socket.destroy(); });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => provider.close());
  const reports: ErrorReport[] = [];
  const dir = mkdtempSync(join(tmpdir(), "tovu-assistant-failures-"));
  const record = openLocalFailureRecords({ dataDir: dir, enabled: true, env: {} });
  assert.ok(record, "the fixture could open its failure record");
  t.after(async () => {
    await record.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const observability: ObservabilityPort = { ...createNoopObservabilityPort({}), reportError: (report) => {
    reports.push(report);
    return record.port.reportError(report);
  } };
  const generations: ProductAiGeneration[] = [];
  const analytics = withProductAnalyticsGuards({ inner: { capture() {}, identify() {}, captureAiGeneration: (event) => { generations.push(event); } }, consent: () => true });
  const deps = { ...createRouteDeps(), tracker: createTracker({ observability }), observability, aiTraceSink: createAiGenerationSink({ analytics, userId: "site:fixture" })! };
  const app = express();
  app.use(express.json());
  let thrownAfterError = false;
  const hostRecords: unknown[][] = [];
  const reporter = createTovuErrorReporter({ logger: { warn() {}, error: (...args: unknown[]) => { hostRecords.push(args); } },
    tracker: deps.tracker, clock: deps.clock, versions: { app: "1", jini: "1" } });
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  createAssistantByokModule({ reporter, routeDeps: deps }, {
    toolSurface: createAdminCommandSurface(Object.assign(deps, { reporter }), { installExtensions: false }),
    runProvider: async (required, options) => {
      const result = await runProviderToolTurn({ ...required, onEvent: event => {
        required.onEvent?.(event.type === "error" ? { ...event, message: `provider failure with ${secret}: ${prompt}` } : event);
      } }, options);
      if (throwAfterError) {
        thrownAfterError = true;
        throw `provider threw after emitting ${secret}`;
      }
      return result;
    },
  }).registerRoutes?.({ app });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({
    messages: [{ role: "user", content: prompt }],
    byok: { protocol: "anthropic", apiKey: secret, model: "fixture", baseUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}` },
  }) });
  const body = await response.text();
  const frames = body.trim().split("\n\n");
  const failures = frames.filter(frame => frame.startsWith("event: error\n"));
  assert.equal(failures.length, 1);
  const { message, errorId, action } = JSON.parse(failures[0]!.split("data: ")[1]!);
  assert.match(errorId, /^ERR-/);
  assert.equal(message, `The assistant could not finish this reply. Reference ${errorId}.`);
  assert.equal(action, "Try sending your message again.");
  assert.equal(frames.filter(frame => frame.startsWith("event: end\n")).length, 1);
  assert.equal(body.includes(secret), false);
  assert.equal(thrownAfterError, throwAfterError);
  assert.equal(reports.length, 1, JSON.stringify(reports.map(({ context }) => context)));
  assert.equal(reports[0]!.context.operation, "assistant.run");
  assert.deepEqual(Object.keys(reports[0]!.context.attributes ?? {}).sort(), ["errorLabel", "incidentId", "runId"]);
  assert.equal(reports[0]!.context.attributes?.incidentId, errorId);
  assert.equal(hostRecords.length, 1);
  assert.match(JSON.stringify(hostRecords), new RegExp(errorId));
  assert.equal(JSON.stringify(hostRecords).includes(secret), false);
  const error = reports[0]!.error as Error;
  const sent = JSON.stringify({ context: reports[0]!.context, message: error.message, stack: error.stack });
  await record.close();
  const saved = await readLocalFailureRecord({ dir, errorId });
  assert.equal(saved.outcome, "found");
  assert.equal(saved.row?.operation, "assistant.run");
  assert.match(saved.row?.message ?? "", /provider failure/);
  assert.ok(!saved.row?.message?.includes(`: ${prompt}`), "the stored failure masks the echoed chat");
  assert.doesNotMatch(JSON.stringify(saved), /private question/);
  assert.ok(!JSON.stringify(saved).includes(secret), "the stored failure masks the provider credential");
  assert.ok(!sent.includes(secret) && !sent.includes("private question"));
  assert.equal(generations.length, 1);
  assert.equal(generations[0]!.properties.isError, true);
  assert.equal(generations[0]!.properties.provider, "anthropic");
  assert.ok(!JSON.stringify(generations).includes(secret));
  assert.ok(!JSON.stringify(generations).includes("private question"));
});

}

test("a BYOK provider that spends the tool-turn budget emits max_tool_turns on the terminal frame", async (t) => {
  const deps = createRouteDeps();
  const reporter = testToolReporter();
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  createAssistantByokModule({ reporter, routeDeps: deps }, {
    toolSurface: createAdminCommandSurface(Object.assign(deps, { reporter }), { installExtensions: false }),
    runProvider: async (_required, options) => {
      assert.equal(options?.maxToolTurns, 100);
      return { stopReason: "max_tool_turns", toolTurns: 100 };
    },
  }).registerRoutes?.({ app });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, {
    method: "POST", headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "keep going" }], byok: { protocol: "anthropic", apiKey: "fake", model: "fixture" } }),
  });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /event: end\ndata: \{"reason":"max_tool_turns"\}\n\n/);
});

test("a turn that fails before its stream opens hands the error to the host's error middleware", async (t) => {
  const deps = createRouteDeps();
  const surface = createAdminCommandSurface(Object.assign(deps, { reporter: testToolReporter() }), { installExtensions: false });
  const boom = new Error("tool surface failed to become ready");
  // `ready` is awaited after the inputs resolve and before beginStream: the only failure point here.
  const failingSurface = { ...surface, get ready() { return Promise.reject(boom); } };
  const logged: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { logged.push(args); });
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  createAssistantByokModule({ reporter: testToolReporter(), routeDeps: deps }, { toolSurface: failingSurface }).registerRoutes?.({ app });
  const incidents = createRouteIncidentReporter();
  app.use(createClosingResponder({ reporter: incidents.reporter }, { surface: "admin" }));
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({
    messages: [{ role: "user", content: "hello" }],
    byok: { protocol: "anthropic", apiKey: "fake-one", model: "fixture", baseUrl: "http://127.0.0.1:9" },
  }) });
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.match(body.errorId, /^ERR-/);
  assert.equal(JSON.stringify(body).includes(boom.message), false);
  assert.equal(incidents.entries.length, 1);
  assert.equal(incidents.reports.length, 1);
  assert.equal(assertRecordedIncidentId({ report: incidents.reports[0] }), body.errorId);
  assert.deepEqual(logged, []);
});
