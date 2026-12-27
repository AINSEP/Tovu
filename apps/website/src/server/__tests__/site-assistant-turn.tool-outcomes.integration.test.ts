import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { createTracker } from "@jini-ai/observability/node";
import { createNoopObservabilityPort, type AgentRunTrackingOutcome, type MetricInput, type MetricOptions } from "@jini-ai/core/contracts/observability";
import express, { type Request, type Response } from "express";
import { set as setLegacySetting } from "@jini-ai/core/settings";

import { setPublicAssistantSettings, setSiteAssistantCredential } from "../../assistant/index.js";
import type { SiteAssistantErrorLogEntry } from "../../assistant/index.js";
import { createRouteDeps } from "../runtime/composition/app.js";
import { createSiteAssistantModule } from "../runtime/composition/modules/site-assistant.js";
import { beginStream } from "../runtime/composition/stream-response.js";
import { startTestServer } from "./helpers/http-test-server.js";
import { startStubProviderServer, type StubProviderReply } from "./helpers/stub-provider-server.js";
import { assertRecordedIncidentId, createComposedIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";

/**
 * @file What one visitor turn does with each tool outcome the capability registry can hand back,
 * driven through the real public chat route against a loopback stand-in for the provider: a tool
 * whose store fails, a tool called with no arguments, the public site guide, a failing audit sink,
 * and an unreadable visitor-tools policy. The model's view is read from the continuation request
 * the provider receives; the site's view from the error log the module is given.
 */

type RouteDeps = ReturnType<typeof createRouteDeps>;
const alwaysAllow = async () => ({ allowed: true, reason: "test" });
const PROVIDER_KEY = "test-fake-key-not-real";

function chunk(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}
function functionCall(name: string, args: unknown, id: string): StubProviderReply {
  return { status: 200, body: chunk({ candidates: [{ content: { role: "model", parts: [{ functionCall: { name, args, id } }] }, finishReason: "STOP", index: 0 }] }) };
}
function text(reply: string): StubProviderReply {
  return { status: 200, body: chunk({ candidates: [{ content: { role: "model", parts: [{ text: reply }] }, finishReason: "STOP", index: 0 }] }) };
}
/** The function responses the provider received on a continuation: what the model learns. */
function toolResults(request: Record<string, unknown>): unknown[] {
  const contents = (request.contents ?? []) as { parts?: { functionResponse?: { response?: unknown } }[] }[];
  return contents.flatMap((content) => (content.parts ?? []).filter((part) => part.functionResponse).map((part) => part.functionResponse!.response));
}

/** Boots the module with a scripted provider; `override` swaps route deps before the module sees them. */
async function boot({ t, call, override = (deps) => deps, provider = { model: "gemini-flash-latest" }, done = text("Done."), afterDone = done }: {
  t: TestContext; call: StubProviderReply; override?: (deps: RouteDeps) => RouteDeps; provider?: { provider?: string; model: string };
  done?: StubProviderReply; afterDone?: StubProviderReply;
}) {
  const created = createRouteDeps();
  await created.siteTitleReady;
  await setPublicAssistantSettings({ settingsRepo: created.settingsRepo, getEffective: created.getEffective, set: setLegacySetting,
    clock: created.clock, ids: created.idGen, authorize: alwaysAllow, principals: created.principalRepo },
  { workspaceId: created.workspaceId, patch: { publicEnabled: true }, callerPrincipalId: "test-caller" });
  const requests: Record<string, unknown>[] = [];
  const providerUrl = await startStubProviderServer(t, (count, body) => {
    requests.push(body);
    return [call, done][count - 1] ?? afterDone;
  });
  await setSiteAssistantCredential({ repo: created.siteAssistantCredentialRepo, sealer: created.siteAssistantSecretSealer,
    keyring: created.siteAssistantSecretKeyring, clock: created.clock },
  { workspaceId: created.workspaceId, apiKey: PROVIDER_KEY, ...provider, baseUrl: providerUrl });
  const logs: SiteAssistantErrorLogEntry[] = [];
  const deps = { ...override(created), siteAssistantErrorLog: (entry: SiteAssistantErrorLogEntry) => { logs.push(entry); } };
  const app = express();
  app.use(express.json());
  const incidents = createComposedIncidentReporter({ clock: deps.clock });
  createSiteAssistantModule({ deps, reporter: incidents.reporter },
    { env: { ...process.env, GEMINI_API_KEY: PROVIDER_KEY, TOVU_SITE_ASSISTANT_BASE_URL: providerUrl, TOVU_VISITOR_TOOLS_POLICY: "on" } }).registerRoutes?.({ app });
  const baseUrl = await startTestServer(app, t);
  const response = await fetch(`${baseUrl}/api/site-assistant/chat`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: "Help me." }) });
  const body = await response.text();
  return { requests, logs, incidents, status: response.status, body };
}

test("a failed capability reports once and a failed parent keeps the tool run ID", async t => {
  const offline = new Error("taxonomy store offline");
  const failing = new Proxy({}, { get: () => async () => { throw offline; } });
  const runs: Array<{ runId: string; outcome: AgentRunTrackingOutcome }> = [];
  const obs = { ...createNoopObservabilityPort({}),
    trackAgentRun: ({ runId }: { runId: string }) => ({ run: <T>(work: () => T): T => work(),
      end: (outcome: AgentRunTrackingOutcome) => { runs.push({ runId, outcome }); } }),
  };
  const turn = await boot({ t, call: functionCall("list_categories", {}, "cat-call"),
    done: { status: 503, body: "private provider continuation" },
    override: deps => ({ ...deps, observability: obs, tracker: createTracker({ observability: obs }),
      taxonomyRepo: failing as RouteDeps["taxonomyRepo"], termRepo: failing as RouteDeps["termRepo"] }),
  });
  assert.equal(turn.status, 200);
  assert.equal(turn.requests.length, 2);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.outcome.status, "failed");
  const reports = turn.incidents.reports;
  assert.equal(reports.length, 1);
  assert.equal(reports[0]?.context.attributes?.runId, runs[0]?.runId);
  assert.deepEqual(turn.logs.filter(entry => entry.code === "unavailable" || entry.code === "visitor_tools_audit"), []);
  const id = assertRecordedIncidentId({ report: reports[0] });
  const seen = JSON.stringify(toolResults(turn.requests[1]!));
  assert.match(seen, new RegExp(`Reference ${id}`));
  assert.doesNotMatch(seen, /taxonomy store offline/);
});
test("two executions throwing the same error independently get distinct tool incidents", async t => {
  const repeated = new Error(`same private taxonomy failure with ${PROVIDER_KEY}`);
  const failing = new Proxy({}, { get: () => async () => { throw repeated; } });
  const turn = await boot({ t, call: functionCall("list_categories", {}, "cat-call-a"),
    done: functionCall("list_categories", {}, "cat-call-b"),
    override: deps => ({ ...deps, taxonomyRepo: failing as RouteDeps["taxonomyRepo"], termRepo: failing as RouteDeps["termRepo"] }),
    afterDone: text("Finished."),
  });
  const reports = turn.incidents.reports;
  assert.equal(reports.length, 2);
  assert.equal(turn.incidents.forwarded.length, 2);
  const ids = reports.map(report => assertRecordedIncidentId({ report }));
  assert.equal(new Set(ids).size, 2);
  const executionIds = new Set<string>();
  for (const [index, id] of ids.entries()) {
    const ownResult = toolResults(turn.requests[index + 1]!).at(-1);
    assert.match(JSON.stringify(ownResult), new RegExp(`Reference ${id}[.]`));
    assert.doesNotMatch(JSON.stringify(ownResult), new RegExp(String(ids[1 - index])));
    const error = reports[index]!.error as Error;
    assert.equal(error.message, repeated.message);
    assert.equal(error.stack, repeated.stack);
    const exported = turn.incidents.forwarded[index]!;
    const executionId = String(exported.context?.attributes?.executionId);
    assert.match(executionId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
    executionIds.add(executionId);
    assert.equal(exported.context?.operation, "assistant.visitor-tool");
    assert.equal(exported.context?.attributes?.incidentId, id);
    assert.equal(exported.error.message.includes(PROVIDER_KEY), false);
    assert.equal(exported.error.stack?.includes(PROVIDER_KEY), false);
  }
  assert.equal(executionIds.size, 2);
  assert.equal(turn.requests.length, 3);
  assert.doesNotMatch(JSON.stringify(turn.requests), /same private taxonomy failure/);
  assert.match(turn.body, /Finished\./);
});

test("the model's site_guide call runs the public guide and returns only public topics", async (t) => {
  const turn = await boot({ t, call: functionCall("site_guide", { operation: "overview" }, "guide-call") });
  assert.equal(turn.requests.length, 2);
  const seen = JSON.stringify(toolResults(turn.requests[1]!));
  assert.match(seen, /\\"id\\":\\"content\\"|"id":"content"/);
  assert.doesNotMatch(seen, /plugins/);
  assert.deepEqual(turn.logs, []);
});

test("an audit sink that fails is reported as visitor_tools_audit and the tool still answers", async (t) => {
  const sinkDown = new Error("audit sink down");
  const turn = await boot({ t, call: functionCall("list_categories", {}, "cat-call"),
    override: (deps) => ({ ...deps, toolAttemptAuditSink: { append: async () => { throw sinkDown; } } as unknown as RouteDeps["toolAttemptAuditSink"] }) });
  assert.equal(turn.requests.length, 2);
  const audit = turn.logs.filter((entry) => entry.code === "visitor_tools_audit");
  assert.ok(audit.length >= 1, "every failed audit append is reported");
  assert.match(String(audit[0]!.diagnostic), /audit sink down/);
});

test("an unreadable visitor-tools policy is reported as visitor_tools_policy", async (t) => {
  const turn = await boot({ t, call: text("No tools needed."),
    override: (deps) => {
      const repo = deps.settingsRepo;
      const settingsRepo = new Proxy(repo, { get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver) as unknown;
        if (property !== "findActiveDefinition" || typeof value !== "function") return typeof value === "function" ? value.bind(target) : value;
        return async (required: { namespace: string; key: string }) => {
          if (required.namespace === "site.assistant" && required.key === "visitor_tools") throw new Error("policy row unreadable");
          return value.call(target, required) as unknown;
        };
      } });
      return { ...deps, settingsRepo };
    } });
  assert.equal(turn.status, 200);
  const policy = turn.logs.filter((entry) => entry.code === "visitor_tools_policy");
  assert.ok(policy.length >= 1);
  assert.match(String(policy[0]!.diagnostic), /policy row unreadable/);
  assert.match(turn.body, /No tools needed\./);
});

/** A response that records what beginStream sets, with or without the optional `flushHeaders`. */
function recordingResponse({ flush }: { flush: boolean }) {
  const seen: { status?: number; headers?: Record<string, string>; flushed: number } = { flushed: 0 };
  const res = {
    status(code: number) { seen.status = code; return res; },
    set(headers: Record<string, string>) { seen.headers = headers; return res; },
    ...(flush ? { flushHeaders() { seen.flushed += 1; } } : {}),
  };
  return { res: res as unknown as Response, seen };
}

test("beginStream sends no connection header on HTTP/2 and tolerates a response without flushHeaders", () => {
  const { res, seen } = recordingResponse({ flush: false });
  beginStream({ req: { httpVersionMajor: 2 } as Request, res });
  assert.equal(seen.status, 200);
  assert.deepEqual(seen.headers, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" });
  assert.equal(seen.flushed, 0);
});

test("beginStream keeps keep-alive on HTTP/1.1 and flushes the headers at once", () => {
  const { res, seen } = recordingResponse({ flush: true });
  beginStream({ req: { httpVersionMajor: 1 } as Request, res });
  assert.deepEqual(seen.headers, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
  assert.equal(seen.flushed, 1);
});

type Captured = { tracker: string; name: string; userId?: string; properties?: Record<string, unknown> };
/** Consented-visitor analytics around one list_categories call; every tracker records what it was handed. */
function analytics({ captured, visitorTracker, delivery, committed }: { captured: Captured[]; visitorTracker: boolean;
  delivery: "allowed" | "refused" | "absent"; committed: "yes" | "append-only" }) {
  // The composed tracker is frozen: a recording copy, not a patched one.
  const recorder = (base: RouteDeps["tracker"], tracker: string): RouteDeps["tracker"] => ({ ...base,
    capture: (event: { name: string; userId?: string }, options: { properties?: Record<string, unknown> } = {}) => {
      captured.push({ tracker, name: event.name, userId: event.userId, properties: options.properties });
    } });
  return (deps: RouteDeps): RouteDeps => ({ ...deps, tracker: recorder(deps.tracker, "site"),
    ...(visitorTracker ? { visitorTracker: recorder(deps.tracker, "visitor") } : {}),
    visitorAnalyticsProof: async () => ({ kind: "fake-consent-proof" }) as never,
    visitorAnalyticsDeliveryAllowed: delivery === "absent" ? undefined : async () => delivery === "allowed",
    toolAttemptAuditSink: (committed === "yes"
      ? { append: async () => assert.fail("a committing sink is written through appendCommitted"), appendCommitted: async () => true }
      : { append: async () => {} }) as unknown as RouteDeps["toolAttemptAuditSink"] });
}
const toolUses = (captured: Captured[]) => captured.filter((entry) => entry.name === "assistant_tool_used");

test("a consented visitor's committed tool attempt is captured on the visitor tracker, without its 'requested' phase", async (t) => {
  const captured: Captured[] = [];
  const turn = await boot({ t, call: functionCall("list_categories", {}, "cat-call"),
    override: analytics({ captured, visitorTracker: true, delivery: "allowed", committed: "yes" }) });
  assert.equal(turn.requests.length, 2);
  const uses = toolUses(captured);
  assert.deepEqual(uses.map((entry) => [entry.tracker, entry.properties?.toolId, entry.properties?.outcome, entry.properties?.chatSurface]),
    [["visitor", "list_categories", "completed", "public"]]);
  assert.match(String(uses[0]?.userId), /^visitor:/);
  assert.equal(uses[0]?.properties?.eventId, `assistant-tool:${String(uses[0]?.properties?.attemptId)}`);
});

test("without a visitor tracker a committed tool attempt is captured on the site tracker", async (t) => {
  const captured: Captured[] = [];
  await boot({ t, call: functionCall("list_categories", {}, "cat-call"),
    override: analytics({ captured, visitorTracker: false, delivery: "allowed", committed: "yes" }) });
  assert.deepEqual(toolUses(captured).map((entry) => [entry.tracker, entry.properties?.outcome]), [["site", "completed"]]);
});

test("an append-only audit sink, a refused delivery, or a site with no delivery check captures no tool use", async (t) => {
  for (const [delivery, committed] of [["allowed", "append-only"], ["refused", "yes"], ["absent", "yes"]] as const) {
    const captured: Captured[] = [];
    const turn = await boot({ t, call: functionCall("list_categories", {}, "cat-call"),
      override: analytics({ captured, visitorTracker: true, delivery, committed }) });
    assert.equal(turn.requests.length, 2, `${delivery}/${committed}: the tool still answered`);
    assert.deepEqual(toolUses(captured), [], `${delivery}/${committed}`);
  }
});

/** Real OpenAI `chat/completions` streaming framing for one tool call whose arguments are `argsJson`. */
function openAiToolCall(name: string, argsJson: string, id: string): StubProviderReply {
  return { status: 200, body: chunk({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: argsJson } }] }, finish_reason: null }] })
    + chunk({ id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }) + "data: [DONE]\n\n" };
}
function openAiText(reply: string): StubProviderReply {
  return { status: 200, body: chunk({ id: "c2", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: reply }, finish_reason: null }] })
    + chunk({ id: "c2", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) + "data: [DONE]\n\n" };
}

test("a tool call whose arguments are JSON null is checked as a call with no arguments", async (t) => {
  const turn = await boot({ t, call: openAiToolCall("site_guide", "null", "guide-call"), provider: { provider: "openai", model: "gpt-x" }, done: openAiText("Done.") });
  assert.equal(turn.status, 200);
  assert.equal(turn.requests.length, 2, "the model is asked to continue with the tool's answer");
  const answers = ((turn.requests[1]!.messages ?? []) as { role?: string; content?: unknown }[]).filter((message) => message.role === "tool");
  assert.equal(answers.length, 1);
  assert.equal(answers[0]!.content, "[tool error] site_guide: operation must be overview, explain or search.",
    "checked as an empty argument object, not refused as a non-object");
  assert.equal(turn.incidents.reports.length, 0);
  assert.equal(turn.incidents.entries.length, 0);
  assert.deepEqual(turn.logs.filter(entry => entry.code === "unavailable"), []);
  assert.match(turn.body, /Done\./);
});

test("one visitor run counts the latest usage per provider request across a tool continuation", async t => {
  const outcomes: AgentRunTrackingOutcome[] = [];
  const metrics: Array<{ input: MetricInput; options?: MetricOptions | undefined }> = [];
  const obs = { ...createNoopObservabilityPort({}),
    metric: (input: MetricInput, options?: MetricOptions) => { metrics.push({ input, options }); },
    trackAgentRun: () => ({ run: <T>(work: () => T): T => work(),
      end: (outcome: AgentRunTrackingOutcome) => { outcomes.push(outcome); } }),
  };
  const usage = (promptTokenCount: number, candidatesTokenCount: number) =>
    chunk({ usageMetadata: { promptTokenCount, candidatesTokenCount } });
  const turn = await boot({ t,
    call: { status: 200, body: usage(8, 1) + usage(8, 3) + functionCall("list_categories", {}, "categories").body },
    done: { status: 200, body: usage(12, 4) + text("Done.").body },
    override: deps => ({ ...deps, observability: obs, tracker: createTracker({ observability: obs }) }),
  });
  assert.equal(turn.requests.length, 2);
  assert.deepEqual(outcomes, [{ status: "succeeded", usage: { inputTokens: 20, outputTokens: 7 } }]);
  assert.equal(metrics.length, 1, "one measurement for the logical run, including its tool continuation");
  const { input, options } = metrics[0]!;
  assert.equal(input.name, "agent.run.duration");
  assert.ok(Number.isFinite(input.value) && input.value >= 0, "The emitted metric value is finite and nonnegative");
  assert.deepEqual(options, { kind: "histogram", unit: "ms", attributes: { surface: "visitor", outcome: "completed" } });
});
