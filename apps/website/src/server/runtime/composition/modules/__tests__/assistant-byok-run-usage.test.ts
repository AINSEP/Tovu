import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import type { AgentRunTrackingOutcome } from "@jini-ai/core/contracts/observability";
import { turnUsage } from "@jini-ai/chat/core";
import { parseUsageEvent } from "@jini-ai/chat/core/run-events";
import { createRouteDeps } from "../../app.js";
import { createAdminCommandSurface } from "#src/assistant/index";
import { registerAuthRoutes } from "#src/server/inbound/admin-http/dev-auth";
import { bootAuthenticated } from "#src/server/__tests__/helpers/http-test-server";
import { startStubProviderServer } from "#src/server/__tests__/helpers/stub-provider-server";
import { BYOK_TURN_PATH, createAssistantByokModule } from "../assistant-byok.js";
import { createByokRunUsage } from "../assistant-byok-run-usage.js";

/**
 * @file The usage a BYOK turn's agent-run span ends with. Source semantics, read from the adapters in
 * `@jini-ai/agent-runtime/providers`: every provider request opens with `status: requesting`, and the
 * `usage` events inside one request are CUMULATIVE snapshots (Anthropic merges each `message_delta`
 * into the `message_start` usage and re-emits the whole; Gemini re-sends `usageMetadata`), so the
 * per-request delta is that request's last snapshot. The run total is the sum of those deltas across
 * the tool loop's requests. Cost is never priced from tokens; only an explicitly reported USD value counts.
 */

const event = (frame: Record<string, unknown>) => `event: ${String(frame.type)}\ndata: ${JSON.stringify(frame)}`;
const TOOL_REQUEST = [
  event({ type: "message_start", message: { id: "one", role: "assistant", content: [], model: "fixture-model", usage: { input_tokens: 3, output_tokens: 0 } } }),
  event({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_fixture", name: "fixture_absent_tool", input: {} } }),
  event({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{}" } }),
  event({ type: "content_block_stop", index: 0 }),
  event({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 2 } }),
  // A second, cumulative snapshot of the SAME request: 5 output tokens in total, not 2 + 5.
  event({ type: "message_delta", delta: {}, usage: { output_tokens: 5 } }),
  event({ type: "message_stop" }), "",
].join("\n\n");
const TEXT_REQUEST = [
  event({ type: "message_start", message: { id: "two", role: "assistant", content: [], model: "fixture-model", usage: { input_tokens: 7, output_tokens: 0 } } }),
  event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Done" } }),
  event({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } }),
  event({ type: "message_stop" }), "",
].join("\n\n");

test("the chat and run span count each provider request once without inventing cost", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  const outcomes: AgentRunTrackingOutcome[] = [];
  const base = createRouteDeps();
  // Records every outcome the turn's span ends with, then hands it to the real span unchanged.
  type RunSpan = { setOutcome(outcome: AgentRunTrackingOutcome): void };
  type RunSpec = { name: string; run: (span: RunSpan) => Promise<unknown> };
  const trace = base.tracker.trace.bind(base.tracker) as unknown as (spec: RunSpec, options: unknown) => Promise<unknown>;
  const recordingTrace = (spec: RunSpec, options: unknown) => trace({ ...spec, run: (span) => spec.run({
    setOutcome: (outcome) => { outcomes.push(outcome); span.setOutcome(outcome); },
  }) }, options);
  const tracker = { ...base.tracker, trace: recordingTrace as unknown as typeof base.tracker.trace };
  const deps = { ...base, tracker };
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ errors: routeErrors, app, deps });
  createAssistantByokModule({ routeDeps: deps, reporter: routeErrors.reporter }, { toolSurface: createAdminCommandSurface({ ...deps, reporter: routeErrors.reporter }, { installExtensions: false }) }).registerRoutes?.({ app });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const providerUrl = await startStubProviderServer(t, (callCount) => ({ status: 200, body: callCount === 1 ? TOOL_REQUEST : TEXT_REQUEST }));
  const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({
    messages: [{ role: "user", content: "Hello" }], byok: { protocol: "anthropic", apiKey: ["fixture", "key"].join("-"), model: "fixture-model", baseUrl: providerUrl },
  }) });
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.match(body, /event: end/);
  const wireUsage = [...body.matchAll(/^event: agent\ndata: (.+)$/gm)]
    .map(([, data]) => JSON.parse(data!))
    .filter((payload) => payload.type === "usage")
    .map((payload) => parseUsageEvent({ payload }));
  const chatUsage = turnUsage({ events: wireUsage });
  assert.equal(chatUsage?.inputTokens, 10);
  assert.equal(chatUsage?.outputTokens, 9);
  assert.equal(chatUsage?.costUsd, undefined);
  assert.ok((chatUsage?.durationMs ?? -1) >= 0, "The recorded chat usage duration is nonnegative");
  // Two requests: 3 + 7 input, 5 + 4 output. The adapters report tokens only, so no cost key at all.
  assert.deepEqual(outcomes.map((outcome) => outcome.usage), [{ inputTokens: 10, outputTokens: 9 }]);
});

test("a reported zero stays known, an unreported counter stays absent, and only reported USD is cost", () => {
  const usage = createByokRunUsage();
  usage.observe({ type: "status", label: "requesting" });
  usage.observe({ type: "usage", usage: { output_tokens: 0, cost: 99 } });
  assert.deepEqual(usage.total(), { outputTokens: 0 });
  usage.observe({ type: "status", label: "requesting" });
  usage.observe({ type: "usage", usage: { output_tokens: 1 }, costUsd: 0.25 } as never);
  assert.deepEqual(usage.total(), { outputTokens: 1, costUsd: 0.25 });
});

test("a turn whose provider reported no recognizable usage leaves the span without usage", () => {
  const usage = createByokRunUsage();
  usage.observe({ type: "status", label: "requesting" });
  usage.observe({ type: "usage", usage: null });
  usage.observe({ type: "usage", usage: { unrelated: 4 } });
  assert.equal(usage.total(), undefined);
  assert.deepEqual(usage.withUsage({ status: "succeeded" }), { status: "succeeded" });
});

test("sparse BYOK snapshots do not erase previously reported counters or replace USD with a non-finite number", () => {
  const usage = createByokRunUsage();
  const withCost = { type: "usage" as const, usage: { input_tokens: 11 }, costUsd: 0.125 };
  const withBadCost = { type: "usage" as const, usage: { output_tokens: 4 }, costUsd: Infinity };
  usage.observe({ type: "status", label: "requesting" });
  usage.observe(withCost);
  usage.observe(withBadCost);
  assert.deepEqual(usage.withUsage({ status: "succeeded" }), {
    status: "succeeded", usage: { inputTokens: 11, outputTokens: 4, costUsd: 0.125 },
  });
});

test("a counter only an earlier request reported survives a later request that omits it", () => {
  const usage = createByokRunUsage();
  usage.observe({ type: "status", label: "requesting" });
  usage.observe({ type: "usage", usage: { input_tokens: 7 }, costUsd: 0.5 } as never);
  usage.observe({ type: "status", label: "requesting" });
  usage.observe({ type: "usage", usage: { output_tokens: 3 } });
  assert.deepEqual(usage.total(), { inputTokens: 7, outputTokens: 3, costUsd: 0.5 });
});
