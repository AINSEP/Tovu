import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import express from "express";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import { createNoopObservabilityPort, type ErrorReport } from "@jini-ai/core/contracts/observability";
import { createByokToolSurface } from "#src/assistant/index";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";
import { registerAuthRoutes } from "#src/server/inbound/admin-http/dev-auth";
import { bootAuthenticated } from "#src/server/__tests__/helpers/http-test-server";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { startStubProviderServer } from "#src/server/__tests__/helpers/stub-provider-server";
import { createRouteDeps } from "../../app.js";
import { BYOK_TURN_PATH, createAssistantByokModule } from "../assistant-byok.js";

/** @file TB13: diagnostics remain reportable without becoming the admin's BYOK reply. */
const diagnostic = "PRIVATE-PROVIDER-DETAIL /private/tb13/site.db credential=opaque-diagnostic-value";
const recovery = "The assistant could not finish that request. Check your API provider settings and send it again.";

async function bootPrivacyRoute(
  { t, snapshotFailure }: { t: TestContext; snapshotFailure?: { error: unknown } },
  _optional = {},
) {
  const reports: ErrorReport[] = [];
  const observability = { ...createNoopObservabilityPort({}), reportError: (report: ErrorReport) => { reports.push(report); } };
  const deps = { ...createRouteDeps(), observability, tracker: createTracker({ observability }) };
  const reporter = testToolReporter();
  const surface = createByokToolSurface({ ...deps, reporter }, { installExtensions: false });
  // Inject failure at the run-owned snapshot port, inside the real turn's try/catch.
  const toolSurface = snapshotFailure ? { ...surface, createRun: (required: Parameters<typeof surface.createRun>[0], optional = {}) => ({
    ...surface.createRun(required, optional), getToolSnapshot: () => { throw snapshotFailure.error; },
  }) } : surface;
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  createAssistantByokModule({ reporter, routeDeps: deps }, { toolSurface }).registerRoutes?.({ app });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const post = async ({ providerUrl, protocol = "anthropic" }: {
    providerUrl: string; protocol?: "anthropic" | "openai" | "azure" | "google";
  }, _options = {}) => {
    const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, {
      method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "hello" }],
        byok: { protocol, apiKey: "opaque-fixture-key", model: "fixture", baseUrl: providerUrl } }),
    });
    assert.equal(response.status, 200);
    return response.text();
  };
  return { post, reports };
}

function assertPrivateFailure({ wire }: { wire: string }, _optional = {}) {
  assert.doesNotMatch(wire, /PRIVATE-PROVIDER-DETAIL|\/private\/tb13|opaque-diagnostic-value|opaque-fixture-key/);
  const errors = wire.split("\n\n").filter(frame => frame.startsWith("event: error\n"));
  assert.equal(errors.length, 1, "the browser receives one error event");
  assert.deepEqual(JSON.parse(errors[0]!.slice("event: error\ndata: ".length)), { type: "error", message: recovery });
  assert.match(wire, /event: end\ndata: \{"reason":"error"\}\n\n$/);
}

for (const protocol of ["anthropic", "openai", "azure", "google"] as const) {
  test(`BYOK ${protocol}: an upstream HTTP error stays private and is still reported`, async t => {
    const providerUrl = await startStubProviderServer(t, () => ({
      status: 401, body: JSON.stringify({ error: { message: diagnostic, type: "authentication_error" } }),
    }));
    const { post, reports } = await bootPrivacyRoute({ t });
    assertPrivateFailure({ wire: await post({ providerUrl, protocol }) });
    assert.equal(reports.length, 1);
    assert.equal(reports[0]!.context.operation, "assistant.run");
    assert.match((reports[0]!.error as Error).message, /PRIVATE-PROVIDER-DETAIL/);
  });
}

test("BYOK preserves a partial reply while concealing an in-stream provider error", async t => {
  const frame = ({ type, data }: { type: string; data: unknown }, _options = {}) =>
    `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  const providerUrl = await startStubProviderServer(t, () => ({ status: 200, body: [
    frame({ type: "message_start", data: { type: "message_start", message: {
      id: "reply", role: "assistant", content: [], model: "fixture", usage: { input_tokens: 1, output_tokens: 0 },
    } } }),
    frame({ type: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } }),
    frame({ type: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "partial reply" } } }),
    frame({ type: "error", data: { type: "error", error: { type: `api_error ${diagnostic}`, message: diagnostic } } }),
  ].join("") }));
  const { post, reports } = await bootPrivacyRoute({ t });
  const wire = await post({ providerUrl });
  assertPrivateFailure({ wire });
  assert.match(wire, /event: agent\ndata: \{"type":"text_delta","delta":"partial reply"\}/);
  assert.equal(reports.length, 1);
  assert.match((reports[0]!.error as Error).message, /PRIVATE-PROVIDER-DETAIL/);
});

for (const error of [new Error(diagnostic), diagnostic]) {
  test(`BYOK conceals a thrown ${error instanceof Error ? "Error" : "string"} from its tool snapshot`, async t => {
    let calls = 0;
    const providerUrl = await startStubProviderServer(t, () => {
      calls += 1;
      return { status: 500, body: "This provider must not be called." };
    });
    const { post, reports } = await bootPrivacyRoute({ t, snapshotFailure: { error } });
    assertPrivateFailure({ wire: await post({ providerUrl }) });
    assert.equal(calls, 0);
    assert.equal(reports.length, 1);
    assert.equal(reports[0]!.context.operation, "assistant.run");
    assert.match((reports[0]!.error as Error).message, /PRIVATE-PROVIDER-DETAIL/);
  });
}
