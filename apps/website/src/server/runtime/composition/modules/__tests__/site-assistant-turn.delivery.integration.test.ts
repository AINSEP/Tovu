import "../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test, { type TestContext } from "node:test";
import express, { type Response } from "express";
import { redactSecrets } from "@jini-ai/core";
import type { FrontendInvocationDelivery } from "@jini-ai/daemon";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createMemoryCounterStore } from "@jini-ai/http-kit/rate-limit";
import { writeVisitorTools } from "@jini-ai/cms/settings/site/visitor-tools-write";
import { createVisitorConfirmations } from "#src/assistant/site/visitor-confirmations";
import { createVisitorToolBudgets } from "#src/assistant/site/visitor-tool-budgets";
import { createVisitorAgUiResume } from "#src/assistant/site/visitor-ag-ui-resume";
import { createSiteAssistantErrorReporter } from "#src/assistant/site/public-errors";
import { VISITOR_TOOL_REFUSAL } from "#src/assistant/site/visitor-executor";
import { VISITOR_TOOLS_HOST, SETTINGS_WRITE_POLICIES } from "#src/features/settings/settings-write-policies";
import { startStubProviderServer } from "#src/server/__tests__/helpers/stub-provider-server";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { createRouteDeps } from "../../app.js";
import { createVisitorPageTargets } from "../../visitor-page-targets.js";
import { createVisitorAgUiSegmentWriter, createVisitorLegacyWriter, handleAdmittedChat } from "../site-assistant-turn.js";
import type { SiteAssistantTurnContext } from "../site-assistant.js";
import type { VisitorSegment } from "../site-assistant-ag-ui-approval.js";
import type { VisitorChatWire } from "../site-assistant-ag-ui.js";

const WIRE_IDS = { threadId: "delivery-thread", runId: "segment-1" };
const CHALLENGE = "d".repeat(22);
const INVOCATION = { invocationId: "registry-invocation", capabilityId: "page.click", input: { handle: "reviewed-menu" } };
type Deps = ReturnType<typeof createRouteDeps>;
type ToolCall = Parameters<NonNullable<VisitorSegment["writer"]["toolCall"]>>[0];
type RecordedCall = ToolCall & { segment: string };

function deferred<T>(_required = {}, _optional = {}) {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

/** Only the frontend binding port is controlled. Delivery, projection, segments, confirmations,
 * policy, capability execution and provider encoding use their production implementations. */
function frontendPort({ deps }: { deps: Deps }, _optional = {}) {
  const owner = { workspaceId: deps.workspaceId, principalId: "delivery-guest", tabId: "delivery-tab" };
  let binding: { runId: string; delivery?: FrontendInvocationDelivery } | undefined;
  let releases = 0;
  let released = false;
  const frontend: Pick<SiteAssistantTurnContext["frontend"], "bindRequest" | "resolveApprovalOwner"> = {
    bindRequest: async ({ runId }, { deliverInvocation } = {}) => {
      binding = { runId, delivery: deliverInvocation };
      return { owner, publication: null, release: () => {
        if (!released) { released = true; releases += 1; }
      } };
    },
    resolveApprovalOwner: async () => owner,
  };
  return {
    // Publication is null, so this boundary never reads the frontend's route/control ports.
    frontend: frontend as SiteAssistantTurnContext["frontend"], owner,
    runId: () => { assert.ok(binding); return binding.runId; },
    hasDelivery: () => typeof binding?.delivery === "function",
    releases: () => releases,
    deliver({ runId }: { runId?: string } = {}, _options = {}) {
      assert.ok(binding?.delivery, "AG-UI must bind a request-specific delivery callback");
      binding.delivery({ runId: runId ?? binding.runId, invocation: INVOCATION });
    },
  };
}

function approvalPorts({ deps, reports }: { deps: Deps; reports: unknown[] }, _optional = {}) {
  const scheduler = { schedule: () => () => {} };
  const confirmations = createVisitorConfirmations({ nowMs: () => deps.clock.nowMs(),
    exchanges: createSurfaceExchangeStore({ clock: deps.clock, scheduler,
      idGenerator: { newId: () => CHALLENGE }, defaultChannel: "visitor-tool-confirmation" },
    { idleTtlMs: 60_000, maxLifetimeMs: 60_000 }) });
  const approvalResume = createVisitorAgUiResume<VisitorSegment>({ nowMs: () => deps.clock.nowMs(), scheduler,
    confirm: confirmations.confirm, reportError: ({ error }) => { reports.push(error); } });
  return { confirmations, approvalResume,
    visitorToolBudgets: createVisitorToolBudgets({ clock: deps.clock, createCounterStore: () => createMemoryCounterStore({}) }) };
}

function recordingSegment({ res, deps, calls, runId, parentRunId }: {
  res: Response; deps: Deps; calls: RecordedCall[]; runId: string; parentRunId?: string;
}, _optional = {}): VisitorSegment {
  const writer = createVisitorAgUiSegmentWriter({ res, deps, wireIds: { threadId: WIRE_IDS.threadId, runId } }, { parentRunId });
  return { res, runId, writer: { ...writer, toolCall: (required, optional = {}) => {
    // Record attempts before the real writer's terminal latch: a parked delivery must be rejected
    // by the turn guard even if the old HTTP segment could no longer emit its bytes.
    calls.push({ segment: runId, ...required });
    writer.toolCall(required, optional);
  } } };
}

async function setCategoryMode({ deps, ask }: { deps: Deps; ask: boolean }, _optional = {}) {
  await writeVisitorTools({ visitorTools: VISITOR_TOOLS_HOST, writePolicies: SETTINGS_WRITE_POLICIES,
    deps: { repo: deps.settingsRepo, clock: deps.clock, ids: deps.idGen, principals: deps.principalRepo,
      authorize: async () => ({ allowed: true, reason: "test" }) },
    workspaceId: deps.workspaceId, callerPrincipalId: "test-caller",
    value: { version: 1, tools: { list_categories: { mode: ask ? "ask" : "auto" } } } });
}

function providerReply({ tool }: { tool: boolean }, _optional = {}) {
  const parts = tool ? [{ functionCall: { name: "list_categories", args: {}, id: "provider-call" } }] : [{ text: "Public answer" }];
  return { status: 200, body: `data: ${JSON.stringify({
    candidates: [{ content: { role: "model", parts }, finishReason: "STOP", index: 0 }],
  })}\n\n` };
}

function mountTurn({ app, context, providerUrl, calls, finished, wire }: {
  app: express.Express; context: SiteAssistantTurnContext & { reportError: ReturnType<typeof createSiteAssistantErrorReporter> };
  providerUrl: string; calls: RecordedCall[]; finished: ReturnType<typeof deferred<unknown>>; wire: VisitorChatWire;
}, _optional = {}) {
  app.post("/turn", async (req, res) => {
    const writer = wire === "ag-ui" ? recordingSegment({ res, deps: context.deps, calls, runId: WIRE_IDS.runId }).writer
      : createVisitorLegacyWriter({ res });
    try {
      await handleAdmittedChat({ req, res, context: { ...context, secrets: [], stream: { wire, writer, wireIds: WIRE_IDS } },
        preflight: { message: "List categories", priorTurns: [], provider: {
          protocol: "google", apiKey: "delivery-test-key", model: "test-model", baseUrl: providerUrl,
        } }, turn: { providerStarted: () => {} } });
      finished.resolve(null);
    } catch (error) {
      finished.resolve(error);
      res.end();
    }
  });
}

async function bootDelivery({ t }: { t: TestContext }, {
  ask = false, tool = ask, wire = "ag-ui",
}: { ask?: boolean; tool?: boolean; wire?: VisitorChatWire } = {}) {
  const deps = createRouteDeps();
  await deps.siteTitleReady;
  await setCategoryMode({ deps, ask });
  const reports: unknown[] = []; const calls: RecordedCall[] = [];
  const frontend = frontendPort({ deps });
  const context = { deps, env: { TOVU_VISITOR_TOOLS_POLICY: "on" }, frontend: frontend.frontend,
    ...approvalPorts({ deps, reports }), pageTargets: createVisitorPageTargets({ deps }),
    reportError: createSiteAssistantErrorReporter({ ids: deps.idGen, redact: redactSecrets, log: entry => { reports.push(entry); } }) };
  const requests: Record<string, unknown>[] = [];
  const actions = { onRequest: () => {} };
  const providerUrl = await startStubProviderServer(t, (count, body) => {
    requests.push(body);
    actions.onRequest();
    return providerReply({ tool: tool && count === 1 });
  });
  const app = express();
  const finished = deferred<unknown>();
  mountTurn({ app, context, providerUrl, calls, finished, wire });
  const baseUrl = await startTestServer(app, t);
  t.after(() => context.approvalResume.shutdownVisitorApprovals());
  return { baseUrl, deps, context, frontend, calls, reports, requests, actions, finished };
}

function events({ wire }: { wire: string }, _optional = {}): Record<string, unknown>[] {
  return wire.trim().split("\n\n").map(frame => {
    const data = /^data: (.+)$/m.exec(frame);
    assert.ok(data, `expected an SSE data frame: ${frame}`);
    return JSON.parse(data[1]!) as Record<string, unknown>;
  });
}

function expectedCall({ segment, runId }: { segment: string; runId: string }, _optional = {}): RecordedCall {
  return { segment, toolCallId: INVOCATION.invocationId, toolCallName: "tovu.page_action", args: JSON.stringify({ runId, ...INVOCATION }) };
}

function resumedResponse(_required = {}, _optional = {}) {
  const chunks: string[] = [];
  const response = Object.assign(new EventEmitter(), {
    writableEnded: false,
    write(chunk: string) { chunks.push(chunk); return true; },
    end() { response.writableEnded = true; response.emit("close"); return response; },
  });
  return { res: response as unknown as Response, chunks };
}

function toolResponse({ requests }: { requests: Record<string, unknown>[] }, _optional = {}) {
  assert.equal(requests.length, 2, "a tool result must produce exactly one continuation");
  const contents = requests[1]!.contents as {
    parts: { functionResponse?: { name: string; response: { content: string; isError: boolean } } }[];
  }[];
  const responses = contents.flatMap(content => content.parts).flatMap(part => part.functionResponse ? [part.functionResponse] : []);
  assert.equal(responses.length, 1, "the provider receives exactly the requested tool result");
  assert.equal(responses[0]!.name, "list_categories");
  return responses[0]!.response;
}

test("visitor delivery refuses foreign logical and client segment runs while delivering its own run", { timeout: 15_000 }, async t => {
  const f = await bootDelivery({ t });
  f.actions.onRequest = () => {
    f.frontend.deliver({ runId: "foreign-logical-run" });
    f.frontend.deliver({ runId: WIRE_IDS.runId });
    assert.deepEqual(f.calls, [], "neither another turn nor the client wire id is this logical run");
    f.frontend.deliver();
  };
  const response = await fetch(`${f.baseUrl}/turn`, { method: "POST" });
  assert.equal(response.status, 200);
  const frames = events({ wire: await response.text() });
  assert.equal(await f.finished.promise, null);
  assert.deepEqual(f.calls, [expectedCall({ segment: WIRE_IDS.runId, runId: f.frontend.runId() })]);
  assert.equal(frames.filter(frame => frame.type === "TOOL_CALL_START").length, 1);
  assert.deepEqual(frames.find(frame => frame.type === "TOOL_CALL_ARGS"), {
    type: "TOOL_CALL_ARGS", toolCallId: INVOCATION.invocationId,
    delta: JSON.stringify({ runId: f.frontend.runId(), ...INVOCATION }),
  });
  assert.equal(f.requests.length, 1);
  assert.equal(f.frontend.releases(), 1);
  assert.deepEqual(f.reports, []);
});

test("legacy visitor turns keep session delivery instead of installing an AG-UI invocation callback", { timeout: 15_000 }, async t => {
  const f = await bootDelivery({ t }, { wire: "legacy" });
  const response = await fetch(`${f.baseUrl}/turn`, { method: "POST" });
  assert.equal(response.status, 200);
  const wire = await response.text();
  assert.equal(await f.finished.promise, null);
  assert.equal(f.frontend.hasDelivery(), false);
  assert.match(wire, /event: text\ndata: \{"delta":"Public answer"\}/);
  assert.deepEqual(f.calls, []);
  assert.equal(f.frontend.releases(), 1);
  assert.deepEqual(f.reports, []);
});

test("a parked visitor drops delivery and the same logical run uses only its resumed segment", { timeout: 15_000 }, async t => {
  const f = await bootDelivery({ t }, { ask: true });
  const initial = await fetch(`${f.baseUrl}/turn`, { method: "POST" });
  assert.equal(initial.status, 200);
  const parkedFrames = events({ wire: await initial.text() });
  assert.equal(parkedFrames.at(-1)?.type, "RUN_FINISHED");
  assert.equal(f.requests.length, 1, "the original provider call remains held at its Ask");
  f.frontend.deliver();
  assert.deepEqual(f.calls, [], "parked delivery must not even call the old writer's latched toolCall");
  assert.equal(f.frontend.releases(), 0, "the parked approval retains its frontend binding");
  f.actions.onRequest = () => {
    f.frontend.deliver({ runId: "foreign-logical-run" });
    f.frontend.deliver();
  };
  const resumed = resumedResponse();
  const result = await f.context.approvalResume.resumeVisitorApproval({ owner: f.frontend.owner,
    input: { threadId: WIRE_IDS.threadId, parentRunId: WIRE_IDS.runId, runId: "segment-2",
      state: {}, messages: [], tools: [], context: [], resume: [{ interruptId: CHALLENGE, status: "resolved", payload: "deny" }] },
    attachResponse: ({ runId, parentRunId }) => {
      const segment = recordingSegment({ res: resumed.res, deps: f.deps, calls: f.calls, runId, parentRunId });
      segment.writer.start();
      return segment;
    } });
  assert.equal(result, "resumed");
  assert.equal(await f.finished.promise, null);
  const resumedFrames = events({ wire: resumed.chunks.join("") });
  assert.deepEqual(f.calls, [expectedCall({ segment: "segment-2", runId: f.frontend.runId() })]);
  assert.equal(resumedFrames.filter(frame => frame.type === "TOOL_CALL_START").length, 1);
  assert.equal(resumedFrames.at(-1)?.type, "RUN_FINISHED");
  assert.equal(f.requests.length, 2, "resume continues the existing tool turn once");
  assert.deepEqual(toolResponse(f), { content: VISITOR_TOOL_REFUSAL, isError: true });
  assert.equal(f.frontend.releases(), 1);
  assert.deepEqual(f.reports, []);
});

test("a successful visitor capability sends its serialized result to the provider without a browser directive", { timeout: 15_000 }, async t => {
  const f = await bootDelivery({ t }, { tool: true });
  await f.deps.taxonomyRepo.insert({ id: "delivery-topics", name: "Topics", hierarchical: true,
    status: "active", updatedAt: "2026-11-30", version: 1 });
  await f.deps.termRepo.insert({ id: "delivery-travel", name: "Travel", taxonomyId: "delivery-topics", parentId: null,
    status: "active", updatedAt: "2026-11-30", version: 1 });
  const response = await fetch(`${f.baseUrl}/turn`, { method: "POST" });
  const frames = events({ wire: await response.text() });
  assert.equal(response.status, 200);
  assert.equal(await f.finished.promise, null);
  assert.deepEqual(toolResponse(f), { content: '["Travel"]', isError: false });
  assert.deepEqual(f.calls, []);
  assert.deepEqual(frames.filter(frame => frame.type === "CUSTOM" || String(frame.type).startsWith("TOOL_CALL_")), []);
  assert.equal(frames.at(-1)?.type, "RUN_FINISHED");
  assert.deepEqual(f.reports, []);
});

test("a failed visitor capability sends only its correlated public error to the provider and keeps streaming", { timeout: 15_000 }, async t => {
  const f = await bootDelivery({ t }, { tool: true });
  // The real registry/executor receives a failing repository port; neither is replaced.
  f.deps.taxonomyRepo.list = async () => { throw new Error("taxonomy storage failed: private-category-detail"); };
  const response = await fetch(`${f.baseUrl}/turn`, { method: "POST" });
  const wire = await response.text();
  assert.equal(response.status, 200);
  assert.equal(await f.finished.promise, null);
  const entries = f.reports as { code?: string; errorId?: string }[];
  const entry = entries.find(value => value.code === "unavailable");
  assert.ok(entry?.errorId, "the handler failure must have a correlated public report");
  assert.deepEqual(toolResponse(f), { isError: true,
    content: `The assistant couldn't answer right now. Please try again. (error ${entry.errorId})` });
  assert.doesNotMatch(JSON.stringify(f.requests), /private-category-detail/);
  assert.doesNotMatch(wire, /private-category-detail/);
  assert.equal(events({ wire }).at(-1)?.type, "RUN_FINISHED");
  assert.deepEqual(f.calls, []);
});
