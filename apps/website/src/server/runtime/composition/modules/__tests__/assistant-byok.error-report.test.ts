import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";
import { createAiGenerationSink, withProductAnalyticsGuards } from "@jini-ai/analytics/product";
import { type ProductAiGeneration, createNoopObservabilityPort, type ErrorReport, type ObservabilityPort } from "@jini-ai/core/contracts/observability";

import { createRouteDeps } from "../../app.js";
import { createByokToolSurface } from "#src/assistant/index";
import { registerAuthRoutes } from "#src/server/inbound/admin-http/dev-auth";
import { bootAuthenticated } from "#src/server/__tests__/helpers/http-test-server";
import { BYOK_TURN_PATH, createAssistantByokModule } from "../assistant-byok.js";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";

/** @file A failed admin BYOK turn reaches `ObservabilityPort.reportError` once, without the key or chat text. */

// Built at runtime so no secret-shaped literal sits in the repo.
const secret = ["sk", "ant", "T".repeat(12) + "u".repeat(12)].join("-");

for (const throwAfterError of [false, true]) {
test(`a failed BYOK turn reports once, including a throw after its error event (${throwAfterError})`, async (t) => {
  // A provider that drops every connection: the turn streams an error event.
  const provider = createServer((req) => { req.socket.destroy(); });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => provider.close());
  const reports: ErrorReport[] = [];
  const observability: ObservabilityPort = { ...createNoopObservabilityPort({}), reportError: (report) => { reports.push(report); } };
  const generations: ProductAiGeneration[] = [];
  const analytics = withProductAnalyticsGuards({ inner: { capture() {}, identify() {}, captureAiGeneration: (event) => { generations.push(event); } }, consent: () => true });
  const deps = { ...createRouteDeps(), tracker: createTracker({ observability }), observability, aiTraceSink: createAiGenerationSink({ analytics, userId: "site:fixture" })! };
  const app = express();
  app.use(express.json());
  let thrownAfterError = false;
  app.use((req, res, next) => {
    if (throwAfterError && req.path === BYOK_TURN_PATH) {
      const write = res.write.bind(res);
      res.write = ((...args: Parameters<typeof res.write>) => {
        if (!thrownAfterError && String(args[0]).includes('event: error')) {
          thrownAfterError = true;
          throw new Error('response write failed after provider error');
        }
        return write(...args);
      }) as typeof res.write;
    }
    next();
  });
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  createAssistantByokModule({ reporter: testToolReporter(), routeDeps: deps }, { toolSurface: createByokToolSurface(Object.assign(deps, { reporter: testToolReporter() }), { installExtensions: false }) }).registerRoutes?.({ app });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({
    messages: [{ role: "user", content: "my private question" }],
    byok: { protocol: "anthropic", apiKey: secret, model: "fixture", baseUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}` },
  }) });
  await response.text();
  assert.equal(thrownAfterError, throwAfterError);
  assert.equal(reports.length, 1, JSON.stringify(reports.map(({ context }) => context)));
  assert.equal(reports[0]!.context.operation, "assistant.run");
  assert.deepEqual(Object.keys(reports[0]!.context.attributes ?? {}).sort(), ["agent", "runId"]);
  const error = reports[0]!.error as Error;
  const sent = JSON.stringify({ context: reports[0]!.context, message: error.message, stack: error.stack });
  assert.ok(!sent.includes(secret) && !sent.includes("private question"));
  assert.equal(generations.length, 1);
  assert.equal(generations[0]!.properties.isError, true);
  assert.equal(generations[0]!.properties.provider, "anthropic");
  assert.ok(!JSON.stringify(generations).includes(secret));
  assert.ok(!JSON.stringify(generations).includes("private question"));
});

}

test("a turn that fails before its stream opens hands the error to the host's error middleware", async (t) => {
  const deps = createRouteDeps();
  const surface = createByokToolSurface(Object.assign(deps, { reporter: testToolReporter() }), { installExtensions: false });
  const boom = new Error("tool surface failed to become ready");
  // `ready` is awaited after the inputs resolve and before beginStream: the only failure point here.
  const failingSurface = { ...surface, get ready() { return Promise.reject(boom); } };
  const logged: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { logged.push(args); });
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  createAssistantByokModule({ reporter: testToolReporter(), routeDeps: deps }, { toolSurface: failingSurface }).registerRoutes?.({ app });
  const received: unknown[] = [];
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    received.push(error);
    res.status(599).json({ handled: "host" });
  });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({
    messages: [{ role: "user", content: "hello" }],
    byok: { protocol: "anthropic", apiKey: "fake-one", model: "fixture", baseUrl: "http://127.0.0.1:9" },
  }) });
  assert.equal(response.status, 599);
  assert.deepEqual(await response.json(), { handled: "host" });
  assert.deepEqual(received, [boom]);
  assert.deepEqual(logged, [["[assistant-byok] unhandled error", boom]]);
});

test("a turn whose tracking port fails after headers ends with one private SSE error", async (t) => {
  const deps = createRouteDeps();
  const failure = new Error("private trace backend unavailable");
  const trace = deps.tracker.trace.bind(deps.tracker);
  const traced: string[] = [];
  deps.tracker = { ...deps.tracker, trace: (required, optional) => {
    if (required.name !== "assistant.run") return trace(required, optional);
    traced.push(required.name);
    return Promise.reject(failure);
  } };
  const logged: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { logged.push(args); });
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  createAssistantByokModule({ reporter: testToolReporter(), routeDeps: deps }, {
    toolSurface: createByokToolSurface({ ...deps, reporter: testToolReporter() }, { installExtensions: false }),
  }).registerRoutes?.({ app });
  const received: unknown[] = [];
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    received.push(error); res.status(599).end();
  });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({
    messages: [{ role: "user", content: "hello" }],
    byok: { protocol: "anthropic", apiKey: "fake-one", model: "fixture", baseUrl: "http://127.0.0.1:9" },
  }) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
  assert.equal(await response.text(), 'event: error\ndata: {"message":"assistant failed"}\n\n');
  assert.deepEqual(traced, ["assistant.run"]);
  assert.deepEqual(received, []);
  assert.deepEqual(logged, [["[assistant-byok] unhandled error", failure]]);
});
