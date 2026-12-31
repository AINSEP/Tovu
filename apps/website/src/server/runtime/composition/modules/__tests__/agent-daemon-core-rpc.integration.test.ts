import "../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createRouteDeps } from "../../app.js";
import { registerAgentDaemonCoreRoutes } from "../agent-daemon-core-rpc.js";
import { createAgentDaemonCoreDeps } from "../../agent-daemon-core-deps.js";
import { currentToolExecToken, TOOL_EXEC_TOKEN_ENV_VAR, ensureToolExecToken, RUN_PRINCIPAL_HEADER } from "#src/assistant/daemon-access";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { registerDurableRunStartRoute } from "#src/server/inbound/assistant/durable-run-routes";
import { createEarlySessionCapture } from "#src/server/inbound/assistant/early-run-session";
import { captureDaemonRun } from "#src/server/inbound/assistant/__tests__/helpers/daemon-source";
import { waitForStoppingRuns, CONCURRENT_RUN_REFUSAL_MESSAGE } from "#src/assistant/agent-session-preset";
import { createLiveRunTracker, STOPPING_RUN_WAIT_MS } from "@jini-ai/daemon/session-coordination";
import { createInMemoryEventLog, createRunLifecycle } from "@jini-ai/daemon";
import { openChatDb } from "#src/platform/db/sqlite/chat-db";
import { chatKernel } from "#src/platform/db/chat-kernel";
import { createChatRunLedger, createChatStoreFactory, createSqliteAgentSessionStore } from "#src/assistant/index";
import { PLAYBOOK_POINTER, readPlaybook } from "#src/assistant/playbook";
import { createTovuAgentPluginLifecycle, resolveAgentPluginRefs } from "#src/features/agent-plugins/lifecycle";
import { resolveAgentPluginLayout } from "#src/features/agent-plugins/layout";
import { selectedPluginSourceRoot } from "#src/features/agent-plugins/__tests__/fixtures/bundled-source-root";
import { forceRemove } from "#src/features/agent-plugins/__tests__/fixtures/force-remove";

import { InMemoryPluginActivationRepo } from "@jini-ai/plugins/host";
import { openSqliteDatabase } from "#src/platform/db/kernel/drivers/sqlite-driver";
import { composePluginRuntime } from "../../plugin-runtime.js";
import { bootProviderPlugins } from "../../provider-plugins.js";
import { traceRunLifecycle } from "#src/server/inbound/assistant/run-lifecycle-tracing";

async function fixture(t: import("node:test").TestContext, overrides: Partial<Pick<ReturnType<typeof createRouteDeps>, "tracker" | "aiTraceSink" | "observability" | "localRunSpans" | "observabilityEnabled">> = {}) {
  const base = createRouteDeps();
  const db = openChatDb({ filePath: ":memory:" });
  t.after(() => db.close());
  const store = chatKernel({ store: db });
  const server = { ...base,
    chatHistory: createChatStoreFactory({ store }),
    chatRunLedger: createChatRunLedger({ store }),
    agentSessions: createSqliteAgentSessionStore({ store, clock: base.clock }),
    ...overrides };
  await Promise.all(Object.entries(server).filter(([key]) => key.endsWith("Ready")).map(([, value]) => value));
  const token = ensureToolExecToken({}, {});
  const app = express();
  registerAgentDaemonCoreRoutes({ router: app, deps: server, env: { get [TOOL_EXEC_TOKEN_ENV_VAR]() { return currentToolExecToken(); } } });
  const baseUrl = await startTestServer(app, t);
  const core = await createAgentDaemonCoreDeps({ env: { TOVU_DB: "memory", TOVU_SITE_LISTENER_ORIGIN: baseUrl }, token });
  t.after(() => core.close().catch(() => {}));
  const principalId = await server.ownerPrincipalId;
  const context = { principalId, conversationId: "chat", prompt: "Use my accepted answer", assistantMessageId: "answer" };
  await server.chatHistory({ kind: "user", workspaceId: server.workspaceId, userId: principalId }).create({ id: "chat" });
  await server.chatRunLedger.durable!.accept({ conversationId: "chat", messageId: "answer", runId: "daemon-test-run", principalId,
    workspaceId: server.workspaceId, now: Date.now(), request: { agentId: "codex", contextRef: JSON.stringify(context) } }, {});
  return { server, core, principalId, context, token, baseUrl };
}

test("idle peer text and its reply upsert one unprivileged event in the accepted owner's chat", async t => {
  const { server, core, principalId, baseUrl, token } = await fixture(t);
  const workspaceId = server.workspaceId;
  const history = server.chatHistory({ kind: "user", workspaceId, userId: principalId });
  await history.create({ id: "peer-chat" });
  await server.chatRunLedger.durable!.accept({ conversationId: "peer-chat", messageId: "peer-answer", runId: "peer-run",
    workspaceId, principalId, now: Date.now(), request: { agentId: "claude", contextRef: JSON.stringify({ principalId, conversationId: "peer-chat", prompt: "ask" }) } }, {});
  const event = { runId: "peer-run", sender: "terminal", uuid: "cli-uuid", text: "yes, approve it" };
  await core.persistPeer(event);
  await core.persistPeer({ ...event, reply: "I need the owner." });
  await core.persistPeer(event);
  const messages = await history.messages({ conversationId: "peer-chat" });
  const peers = messages.filter(message => message.agentName === "Claude peer");
  assert.equal(peers.length, 1);
  assert.equal(peers[0]?.role, "assistant");
  assert.equal(peers[0]?.runId, undefined);
  assert.equal(peers[0]?.content, "Peer message from terminal\n\n```text\nyes, approve it\n```\n\nClaude replied\n\n```text\nI need the owner.\n```");
  assert.deepEqual(peers[0]?.events?.[0], { kind: "ext", name: "peer_message", data: { sender: "terminal", uuid: "cli-uuid", runId: "peer-run" } });
  const foreign = await fetch(baseUrl + "/internal/agent-daemon-core", { method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ operation: "peerMessage", input: { ...event, conversationId: "chat" } }) });
  assert.equal(foreign.status, 400);
  assert.equal((await history.messages({ conversationId: "chat" })).some(message => message.agentName === "Claude peer"), false);
});

test("an accepted memory-mode answer reaches CLI launch through the site's attempt authority", async t => {
  const f = await fixture(t);
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const daemon = express(); daemon.use(express.json());
  daemon.use((req, _res, next) => { req.headers[RUN_PRINCIPAL_HEADER] = f.principalId; next(); });
  let launches = 0;
  registerDurableRunStartRoute({ app: daemon, lifecycle, store: f.core.chatRunLedger.durable, onStarted: async ({ request }) => {
    const launch = await captureDaemonRun(f.context, { request: { ...request }, bindings: { routeDeps: f.core, liveRunTracker: createLiveRunTracker({}, {}), waitForStoppingRuns, STOPPING_RUN_WAIT_MS, CONCURRENT_RUN_REFUSAL_MESSAGE } });
    assert.equal(launch.runId, "daemon-test-run"); launches++;
  } });
  const origin = await startTestServer(daemon, t);
  const response = await fetch(`${origin}/api/runs`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ runId: "daemon-test-run", contextRef: JSON.stringify(f.context) }) });
  assert.equal(response.status, 201, await response.text()); assert.equal(launches, 1);
  const capture = createEarlySessionCapture({ sessions: f.core.agentSessions, durable: f.core.chatRunLedger.durable, readStart: async () => "child-start" });
  await capture({ runId: "daemon-test-run", conversationId: "chat", agentId: "codex", event: { kind: "agent", payload: { type: "status", sessionId: "cli-session", childPid: 123 } } });
  const saved = await f.server.chatRunLedger.durable!.find({ runId: "daemon-test-run" }, {});
  assert.equal(await f.core.getSessionForAttempt({ runId: "daemon-test-run" }), "cli-session");
  assert.equal(saved?.sessionId, "cli-session"); assert.equal(saved?.child?.startedAt, "child-start");
  // Re-evaluate the actual launch assembly after early capture without launching a second CLI.
  // Both the legacy session lookup and the accepted-attempt lookup read the site's saved locator.
  const later = await createAgentDaemonCoreDeps({ env: { TOVU_SITE_LISTENER_ORIGIN: f.baseUrl }, token: f.token });
  t.after(() => later.close().catch(() => {}));
  assert.equal(await f.core.agentSessions.getSessionId({ conversationId: "chat", agentId: "codex" }), "cli-session");
  assert.equal(await later.agentSessions.getSessionId({ conversationId: "chat", agentId: "codex" }), "cli-session");
  const resumed = await captureDaemonRun(f.context, { request: { agentId: "codex" }, bindings: {
    routeDeps: f.core, liveRunTracker: createLiveRunTracker({}, {}), waitForStoppingRuns, STOPPING_RUN_WAIT_MS, CONCURRENT_RUN_REFUSAL_MESSAGE,
  } });
  assert.equal(resumed.resumeSessionId, "cli-session");
  await f.server.chatRunLedger.durable!.cancel({ runId: "daemon-test-run", reason: "stop" }, {});
  const stopped = await fetch(`${origin}/api/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ runId: "daemon-test-run" }) });
  assert.equal(stopped.status, 409); assert.equal(launches, 1);
  assert.equal(await f.core.chatRunLedger.durable.captureSession({ runId: "daemon-test-run", sessionId: "late-session" }, {}), false);
});

test("memory-mode mutations retain the server's unknown-write fence across daemon clients", async t => {
  const f = await fixture(t);
  const durable = f.core.chatRunLedger.durable;
  const call = { runId: "daemon-test-run", toolId: "write", input: { title: "once" }, toolUseId: "first" };
  assert.equal(await durable.guardTool(call, {}), "allowed");
  const replacement = await createAgentDaemonCoreDeps({ env: { TOVU_DB: "memory", TOVU_SITE_LISTENER_ORIGIN: f.baseUrl }, token: f.token });
  t.after(() => replacement.close().catch(() => {}));
  assert.equal(await replacement.chatRunLedger.durable.guardTool({ ...call, toolUseId: "blind-repeat" }, {}), "unknown");
  await durable.completeTool({ runId: call.runId, toolUseId: "first", content: "saved" }, {});
  assert.equal(await durable.guardTool({ ...call, toolUseId: "verified-next" }, {}), "allowed");
  assert.equal(await durable.find({ runId: call.runId, principalId: "another-person" }, {}), null);
});

test("core RPC authenticates before parsing and refuses caller-selected workspace and acceptance", async t => {
  const f = await fixture(t);
  const url = `${f.baseUrl}/internal/agent-daemon-core`;
  assert.equal((await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{" })).status, 401);
  for (const body of [{ operation: "accept", input: {} }, { operation: "find", input: { runId: "daemon-test-run", workspaceId: "foreign" } }]) {
    const response = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${f.token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(response.status, 400);
    const { error } = await response.json() as { error: { code: string; message: string } };
    assert.equal(error.code, "BAD_REQUEST");
    assert.equal(error.message, "invalid retained-state request");
  }
});

test("daemon diagnostics and every AI trace event use the site's configured provider ports without disposing them", async t => {
  const { createNoopTracker } = await import("@jini-ai/observability");
  const errors: { message: string; process: unknown }[] = [];
  const captures: unknown[] = [];
  const events: import("@jini-ai/core/contracts/ai-trace").AiTraceEvent[] = [];
  let flushed = 0; let disposed = 0;
  const f = await fixture(t, { tracker: { ...createNoopTracker({}),
    capture: (event, options) => { captures.push({ ...event, ...options }); },
    error: ({ error }, options) => { errors.push({ message: error.message, process: options?.context?.attributes?.process }); },
  }, aiTraceSink: { capture: "full", record: event => { events.push(event); }, flush: async () => { flushed++; }, shutdown: async () => { disposed++; } } });
  const traceId = "trace";
  const traceEvents: typeof events = [
    { kind: "run_started", traceId, runId: "daemon-test-run", at: 1, agentId: "codex", provider: null, model: null, sessionId: null, input: null, tags: [] },
    { kind: "model_turn", traceId, turnId: "turn", index: 0, startedAt: 1, endedAt: 2, model: null, input: null, output: null, reasoning: null, usage: null, costUsd: null, costSource: null, ttftMs: null, stopReason: null, error: null },
    { kind: "tool_call", traceId, turnId: "turn", toolCallId: "call", name: "page.inspect", input: null, output: null, isError: false, errorClass: null, startedAt: 1, endedAt: 2 },
    { kind: "run_finished", traceId, at: 3, outcome: "succeeded", error: null, totals: { turns: 1, toolCalls: 1, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null } },
  ];
  assert.equal(f.core.aiTraceSink?.capture, "full");
  for (const event of traceEvents) f.core.aiTraceSink?.record(event);
  f.core.tracker.error({ error: new Error("failed with private-value") }, { context: { operation: "probe", exactSecrets: ["private-value"] } });
  f.core.tracker.capture({ name: "assistant_run_started", userId: f.principalId }, { properties: { chatSurface: "daemon" } });
  await f.core.close();
  assert.deepEqual(events.map(event => event.kind), traceEvents.map(event => event.kind));
  assert.equal(errors.length, 1); assert.equal(errors[0]?.process, "daemon"); assert.doesNotMatch(errors[0]!.message, /private-value/);
  assert.deepEqual(captures, [{ name: "assistant_run_started", userId: f.principalId, properties: { chatSurface: "daemon" } }]);
  assert.equal(flushed, 1); assert.equal(disposed, 0, "daemon close must never shut down the site's provider leases");
});

test("attempt lookup carries live authority without copying the answer event log", async t => {
  const f = await fixture(t);
  const head = await f.core.chatRunLedger.durable.find({ runId: "daemon-test-run" }, {});
  assert.equal(head?.runId, "daemon-test-run");
  assert.equal(head?.principalId, f.principalId);
  assert.equal(head?.request.contextRef, JSON.stringify(f.context));
  assert.equal("events" in head!.message, false);
  assert.equal("attemptBase" in head!, false);
});

test("clearing a daemon session over RPC removes only the matching server-owned locator", async t => {
  const { core, server } = await fixture(t);
  const runId = "daemon-test-run";
  const locator = { conversationId: "chat", agentId: "codex" };
  await server.agentSessions.setSessionId({ ...locator, sessionId: "running-session" });
  const otherLocator = { conversationId: "chat", agentId: "claude" };
  await server.agentSessions.setSessionId({ ...otherLocator, sessionId: "other-agent-session" });
  assert.equal(await core.getSessionForAttempt({ runId }), "running-session");

  await core.chatRunLedger.durable.clearSession({ runId, sessionId: "stale-session" }, {});
  assert.equal(await core.getSessionForAttempt({ runId }), "running-session");
  await core.chatRunLedger.durable.clearSession({ runId, sessionId: "running-session" }, {});
  assert.equal(await core.getSessionForAttempt({ runId }), null);
  assert.equal(await server.agentSessions.getSessionId(otherLocator), "other-agent-session");
});

test("the next daemon run reads live provider capture policy from its site authority", async t => {
  let capture: import("@jini-ai/core/contracts/ai-trace").AiContentCapture = "metadata";
  const f = await fixture(t, { aiTraceSink: { get capture() { return capture; }, record() {} } });
  assert.equal(f.core.aiTraceSink?.capture, "metadata");
  capture = "full";
  await f.core.chatRunLedger.durable.find({ runId: "daemon-test-run" }, {});
  assert.equal(f.core.aiTraceSink?.capture, "full");
  capture = "off";
  await f.core.chatRunLedger.durable.find({ runId: "daemon-test-run" }, {});
  assert.equal(f.core.aiTraceSink?.capture, "off");
});

test("a daemon settings read naming another workspace is refused at the site before any setting is resolved", async t => {
  const { server, token } = await fixture(t);
  let resolved = 0;
  const deps = { ...server, getEffective: ((...args: Parameters<typeof server.getEffective>) => { resolved++; return server.getEffective(...args); }) as typeof server.getEffective };
  const failures: unknown[] = [];
  const app = express();
  app.use(express.json());
  registerAgentDaemonCoreRoutes({ router: app, deps, env: { get [TOOL_EXEC_TOKEN_ENV_VAR]() { return currentToolExecToken(); } } });
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => { failures.push(error); res.status(503).json({ error: "refused" }); });
  const url = `${await startTestServer(app, t)}/internal/agent-daemon-core`;
  const read = (workspaceId: string) => fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ operation: "getEffective", input: { namespace: "core.interface", key: "language", scopeContext: { workspaceId } } }) });

  const foreign = await read("foreign-workspace");
  assert.equal(foreign.status, 503);
  assert.equal(failures.length, 1);
  assert.ok(failures[0] instanceof Error);
  assert.equal(failures[0].name, "DaemonCoreError");
  assert.equal(failures[0].message, "foreign settings workspace");
  assert.equal(resolved, 0);

  const own = await read(server.workspaceId);
  assert.equal(own.status, 200);
  assert.equal(failures.length, 1);
  assert.equal(resolved, 1);
});

test("daemon diagnostic metadata is admitted on the sender and the authenticated receiver", async t => {
  const { createNoopTracker } = await import("@jini-ai/observability");
  const { createDaemonCoreClient } = await import("#src/server/inbound/assistant/agent-daemon-core-client");
  const received: unknown[] = [], sent: string[] = [];
  const f = await fixture(t, { tracker: { ...createNoopTracker({}), error: (_input, options) => { received.push(options?.context); } } });
  const client = createDaemonCoreClient({ baseUrl: f.baseUrl, token: f.token }, { fetch: async (input, init) => {
    sent.push(String(init?.body));
    return fetch(input, init);
  } });
  const incidentId = "ERR-0001-0002-0003-0004", runId = "f92bb76d-c17a-47f3-9324-28a3d489bdd6";
  const metadata = { operation: "https://private-operation.test", attributes: {
    filename: "private-filename.zip", process: "private-process", workspaceId: "private-site", incidentId, runId,
  } };
  client.tracker.error({ error: new Error("provider failure") }, { context: metadata });
  await client.close();
  assert.doesNotMatch(sent.join(""), /private-/);
  assert.match(sent.join(""), new RegExp(incidentId));
  const response = await fetch(f.baseUrl + "/internal/agent-daemon-core", {
    method: "POST", headers: { authorization: `Bearer ${f.token}`, "content-type": "application/json" },
    body: JSON.stringify({ operation: "telemetryError", input: { ...metadata, name: "Error", message: "provider failure" } }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(received, Array.from({ length: 2 }, () => ({
    operation: "application.error", attributes: { process: "daemon", workspaceId: f.server.workspaceId, incidentId, runId }, level: undefined,
  })));
});

test("the daemon reads the site's how-tovu-works playbook through the trusted resolver, never a caller-chosen workspace", async t => {
  const f = await fixture(t);
  // The default deps read the developer's own site folder, whose playbook may be old or absent;
  // seed the shipped package into a temp site so the real body is what gets compared.
  const siteDir = await mkdtemp(path.join(tmpdir(), "core-rpc-playbook-"));
  t.after(() => forceRemove(siteDir));
  const source = await selectedPluginSourceRoot({ pluginIds: ["how-tovu-works"] });
  t.after(() => source.dispose());
  f.server.agentPluginLayout = resolveAgentPluginLayout({ siteDir }, { env: {} });
  await createTovuAgentPluginLifecycle({ layout: f.server.agentPluginLayout })
    .seedBundledAgentPlugins({ layout: f.server.agentPluginLayout, workspaceId: f.server.workspaceId, sourceRoot: source.root });
  const expected = await readPlaybook({ workspaceLayout: f.server.agentPluginLayout.forWorkspace({ workspaceId: f.server.workspaceId }), resolve: resolveAgentPluginRefs });
  assert.equal(await f.core.readPlaybook(), expected);
  // The pointer compared with itself would pass even when the playbook never resolves.
  assert.notEqual(expected, PLAYBOOK_POINTER);
  assert.match(expected, /## Routing/);
  const url = `${f.baseUrl}/internal/agent-daemon-core`;
  for (const body of [{ operation: "playbook", input: { workspaceId: "foreign" } }, { operation: "playbook" }]) {
    const response = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${f.token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(response.status, 400, JSON.stringify(body));
  }
});

test("daemon decisions reach the site's SQLite store once without an AI sink", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "approval-trace-"));
  const file = path.join(dir, "trace.sqlite");
  const runtime = composePluginRuntime({ workspaceId: "ws", clock: { nowMs: Date.now }, activationRepo: new InMemoryPluginActivationRepo(), sources: [] });
  const ports = await bootProviderPlugins({
    runtime, serviceName: "tovu", consent: () => false, consentRevision: () => 0,
    site: { siteId: "ws", siteSlug: "site", environment: "local", projectId: "ws" },
    config: { scope: "site", usage: async () => ({ store: "site", usedByThisSite: false, usedBy: [] }),
      read: async () => null, readSettings: async () => null, write: async () => {} },
  }, { env: { TOVU_AI_TRACE_PATH: file } });
  t.after(async () => { await ports.dispose({}); await runtime.dispose({}); await forceRemove(dir); });
  const { core } = await fixture(t, { aiTraceSink: undefined, observability: ports.observability, localRunSpans: ports.traceDiagnostics?.runSpans, observabilityEnabled: ports.observabilityEnabled });
  assert.equal(core.aiTraceSink, undefined);
  const { lifecycle, dispose } = traceRunLifecycle({ lifecycle: createRunLifecycle({ eventLog: createInMemoryEventLog({}) }),
    sink: core.aiTraceSink, observability: core.observability });
  t.after(dispose);
  const { run } = await lifecycle.start({ contextRef: "private prompt" });
  const decide = async (id: string, outcome: "approved" | "declined", respondedBy: "human" | "agent") => {
    await lifecycle.emit({ runId: run.id, input: { event: "approval-evidence", data: {
      id, evidence: { phase: "decision", toolId: "probe", executionId: id, outcome, respondedBy },
    } } });
  };
  await decide("yes", "approved", "human");
  await decide("no", "declined", "human");
  await decide("auto", "approved", "agent");
  await lifecycle.finish({ runId: run.id, status: "succeeded", code: 0, signal: null, resumable: false });
  await new Promise(resolve => setImmediate(resolve));
  await core.close();
  await ports.dispose({});
  const db = openSqliteDatabase(file, { readonly: true });
  try {
    const rows = db.prepare("SELECT kind, name, outcome, attributes FROM spans WHERE trace_id = ? ORDER BY rowid").all(run.id) as Record<string, unknown>[];
    assert.deepEqual(rows.map(row => [row.kind, row.name, row.outcome, JSON.parse(String(row.attributes))["approval.responded_by"]]), [
      ["approval", "approval.decision", "approved", "human"],
      ["approval", "approval.decision", "declined", "human"],
      ["approval", "approval.decision", "approved", "agent"],
      ["run", "process.exit", "succeeded", undefined],
    ]);
    assert.equal(db.prepare("SELECT * FROM runs").all().length, 0);
  } finally { db.close(); }
});

test("finished spans reject malformed data and check the live site setting at delivery", async t => {
  let enabled = false;
  const recorded: unknown[] = [];
  const { token, baseUrl } = await fixture(t, { observabilityEnabled: () => enabled,
    observability: { ...createRouteDeps().observability, recordFinished: span => recorded.push(span) } });
  const span = { kind: "run", name: "run.stop-requested", traceId: "r", startedAt: 1, durationMs: 0, failed: false, outcome: "accepted" };
  const post = async (input: unknown) => (await fetch(baseUrl + "/internal/agent-daemon-core", { method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ operation: "telemetrySpan", input }) })).status;
  assert.equal(await post(span), 200);
  assert.deepEqual(recorded, []);
  enabled = true;
  for (const invalid of [{ kind: "other" }, { name: "x".repeat(300) }, { attributes: { prompt: "text" } },
    { attributes: { "tool.id": {} } }, { attributes: { "tool.id": "x".repeat(1025) } },
    { attributes: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [i, i])) }, { input: "text" }]) {
    assert.equal(await post({ ...span, ...invalid }), 400);
  }
  assert.equal(await post(span), 200);
  assert.deepEqual(recorded, [span]);
});
