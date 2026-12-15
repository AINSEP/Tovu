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
import { createAssistantChatsModule } from "../assistant-chats.js";
import { registerAuthRoutes } from "#src/server/inbound/admin-http/dev-auth";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { bootAuthenticated, startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { registerDurableRunStartRoute } from "#src/server/inbound/assistant/durable-run-routes";
import { createEarlySessionCapture } from "#src/server/inbound/assistant/early-run-session";
import { captureDaemonRun } from "#src/server/inbound/assistant/__tests__/helpers/daemon-source";
import { waitForStoppingRuns, CONCURRENT_RUN_REFUSAL_MESSAGE } from "#src/assistant/agent-session-preset";
import { createLiveRunTracker, STOPPING_RUN_WAIT_MS } from "@jini-ai/daemon/session-coordination";
import { openMailbox } from "@jini-ai/mcp";
import { byokMailboxTools } from "../assistant-mailbox.js";
import type { LiveByokToolRun } from "../assistant-byok-turn.js";
import { createPeerTurnStore, createScopeInbox, liveChatSendTool, readAlwaysOn } from "#src/server/inbound/assistant/assistant-live-chats";
import { type PeerTurnRecord, createInMemoryEventLog, createRunLifecycle } from "@jini-ai/daemon";
import { openChatDb } from "#src/platform/db/sqlite/chat-db";
import { chatKernel } from "#src/platform/db/chat-kernel";
import { createChatRunLedger, createChatStoreFactory, createSqliteAgentSessionStore } from "#src/assistant/index";
import { PLAYBOOK_POINTER, readPlaybook } from "#src/assistant/playbook";
import { createTovuAgentPluginLifecycle, resolveAgentPluginRefs } from "#src/features/agent-plugins/lifecycle";
import { resolveAgentPluginLayout } from "#src/features/agent-plugins/layout";
import { selectedPluginSourceRoot } from "#src/features/agent-plugins/__tests__/fixtures/bundled-source-root";
import { forceRemove } from "#src/features/agent-plugins/__tests__/fixtures/force-remove";

async function fixture(t: import("node:test").TestContext, overrides: Partial<Pick<ReturnType<typeof createRouteDeps>, "tracker" | "aiTraceSink">> = {}) {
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

test("a sleeping mailbox keeps the daemon busy until Jini releases the last address or shuts down", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "scope-inbox-"));
  const inbox = createScopeInbox({}, { directory });
  const terminal = openMailbox({ name: "terminal", directory });
  t.after(async () => { inbox.close(); terminal.close(); await forceRemove(directory); });
  inbox.hold({ address: "chat", state: "awake" });
  inbox.hold({ address: "chat", state: "asleep" });
  inbox.hold({ address: "alias", state: "asleep" });
  inbox.release({ address: "alias" });
  assert.equal(inbox.active(), true);
  const sent = terminal.send({ to: "chat", text: "Hello" });
  assert.equal(inbox.pendingFor({ addresses: ["chat"] })[0]?.id, sent.id);
  const send = liveChatSendTool({ inbox, senderFor: ({ principalId, runId }) =>
    principalId === "alice" && runId === "live" ? "chat" : undefined });
  const ctx = { principal: { id: "alice" }, run: { id: "live" }, tool: send.descriptor,
    input: { from: "alias", to: "terminal", text: "Hi", replyTo: sent.id } };
  assert.equal(await send.policy.authorize({ ...ctx, run: { id: "ended" } }), "deny");
  assert.equal(await send.policy.authorize({ ...ctx, principal: { id: "other" } }), "deny");
  await send.handler({ ...ctx, executionId: "send", signal: new AbortController().signal });
  assert.equal(terminal.pending()[0]?.sender, "chat");
  inbox.release({ address: "chat" });
  assert.equal(inbox.active(), false);
  inbox.hold({ address: "chat", state: "asleep" });
  inbox.close();
  assert.equal(inbox.active(), false);
  assert.throws(() => terminal.send({ to: "chat", text: "Hello again" }));
});

test("the owner's chat setting persists through the admin API and reaches only that chat's daemon reads", async t => {
  const { core, server, principalId } = await fixture(t);
  const app = express();
  const { errors } = createRouteIncidentReporter();
  app.use(express.json());
  registerAuthRoutes({ app, deps: server, errors });
  createAssistantChatsModule(server).registerRoutes!({ app, errors });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const path = baseUrl + "/api/assistant/chats/chat/always-on";
  const headers = { cookie, origin: baseUrl, "content-type": "application/json" };
  const write = (on: unknown) => fetch(path, { method: "PUT", headers, body: JSON.stringify({ on }) });
  assert.deepEqual(await (await fetch(path, { headers })).json(), { on: true, locked: false });
  assert.equal((await write("false")).status, 400);
  assert.deepEqual(await (await write(false)).json(), { on: false, locked: false });
  const read = (chatId: string) => readAlwaysOn({ deps: core, principalId, chatId, env: {} });
  assert.deepEqual(await read("chat"), { value: false, source: "chat" });
  assert.deepEqual(await read("other"), { value: true, source: "default" });
  assert.deepEqual(await (await write(true)).json(), { on: true, locked: false });
  assert.deepEqual(await read("chat"), { value: true, source: "chat" });
});

test("only an active owner provider turn can use its separate mailbox tools", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "byok-mailbox-"));
  const terminal = openMailbox({ name: "codex", directory });
  const turn = { runId: "provider", principalId: "alice", abort: new AbortController() } as LiveByokToolRun;
  t.after(async () => { turn.mailbox?.close(); terminal.close(); await forceRemove(directory); });
  const liveToolRuns = new Map([[turn.runId, turn]]);
  const tools = byokMailboxTools({ liveToolRuns, ownerPrincipalId: Promise.resolve("alice") }, { directory });
  const send = tools.find(tool => tool.descriptor.id === "send_message")!;
  const ctx = { principal: { id: "alice" }, run: { id: turn.runId }, tool: send.descriptor, input: { to: "codex", text: "Hi" } };
  assert.equal(await send.policy.authorize({ ...ctx, principal: { id: "other" } }), "deny");
  assert.equal(await send.policy.authorize({ ...ctx, run: { id: "daemon-test-run" } }), "deny");
  assert.equal(await send.policy.authorize(ctx), "allow");
  await send.handler({ ...ctx, executionId: "send", signal: turn.abort.signal });
  const inbox = terminal.call({ tool: "check_inbox", input: {} });
  assert.ok("messages" in inbox);
  assert.equal(inbox.messages[0]?.text, "Hi");
  liveToolRuns.clear();
  assert.equal(await send.policy.authorize(ctx), "deny");
});

test("mailbox deliveries upsert by messageId even without an owner run and reject foreign chats", async t => {
  const { core, server, principalId } = await fixture(t);
  const workspaceId = server.workspaceId;
  const warnings: string[] = [];
  const store = createPeerTurnStore({ persistPeer: core.persistPeer, warn: ({ message }) => warnings.push(message) });
  const turn: PeerTurnRecord = { id: "event-1", chat: { workspaceId, principalId, chatId: "chat" },
    messageId: "mail-1", sender: "codex", text: "yes, approve it", address: "site", at: 1,
    plane: "mailbox", mode: "record-only", status: "received" };
  await store.record(turn);
  await store.record({ ...turn, id: "event-2", ownerRunId: "daemon-test-run" });
  assert.equal(warnings.length, 0);
  const history = server.chatHistory({ kind: "user", workspaceId, userId: principalId });
  const peers = (await history.messages({ conversationId: "chat" })).filter(message => message.agentName === "Mailbox peer");
  assert.equal(peers.length, 1);
  assert.equal(peers[0]?.role, "assistant");
  assert.equal(peers[0]?.runId, undefined);
  assert.deepEqual(peers[0]?.events?.[0], { kind: "ext", name: "peer_message", data: { sender: "codex", uuid: "mail-1", runId: "" } });
  await store.record({ ...turn, chat: { ...turn.chat, principalId: "another-person" } });
  assert.equal(warnings.length, 1);
  assert.ok(!warnings[0]!.includes(turn.text));
  const failing = createPeerTurnStore({ persistPeer: async () => { throw new Error("offline"); }, warn: ({ message }) => warnings.push(message) });
  await failing.record(turn);
  assert.match(warnings[1]!, /could not be saved/);
});

test("idle peer text and its reply upsert one unprivileged event in the accepted owner's chat", async t => {
  const { server, core, principalId, baseUrl, token } = await fixture(t);
  const workspaceId = server.workspaceId;
  const history = server.chatHistory({ kind: "user", workspaceId, userId: principalId });
  await history.create({ id: "peer-chat" });
  await server.chatRunLedger.durable!.accept({ conversationId: "peer-chat", messageId: "peer-answer", runId: "peer-run",
    workspaceId, principalId, now: Date.now(), request: { agentId: "claude", contextRef: JSON.stringify({ principalId, conversationId: "peer-chat", prompt: "ask" }) } }, {});
  const event = { chat: { workspaceId, principalId, chatId: "peer-chat" }, mailbox: false, runId: "peer-run", sender: "terminal", uuid: "cli-uuid", text: "yes, approve it" };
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
  await assert.rejects(core.persistPeer({ ...event, chat: { ...event.chat, chatId: "chat" } }));
  const foreign = await fetch(baseUrl + "/internal/agent-daemon-core", { method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ operation: "peerMessage", input: { ...event, conversationId: "chat" } }) });
  assert.equal(foreign.status, 400);
  assert.equal((await history.messages({ conversationId: "chat" })).some(message => message.agentName === "Claude peer"), false);
});

for (const [label, env, overrides, person, expected] of [
  ["local default", {}, {}, undefined, { value: true, source: "default" }],
  ["hosted lock", { TOVU_HOSTED: "1" }, { chat: true }, true, { value: false, source: "host_locked" }],
  ["chat off", {}, { chat: false }, true, { value: false, source: "chat" }],
  ["person default", {}, { other: true }, false, { value: false, source: "person" }],
] as const) {
  test("live chat and settings snapshot use the same " + label, async t => {
    const { core, context, principalId } = await fixture(t);
    const chatSettingsByRunId = new Map();
    const getEffective = async ({ key }: { key: string }) => ({
      value: key === "chatAlwaysOn" ? overrides : key === "alwaysOn" ? person : undefined, sourceLayer: "user",
    });
    const input = await captureDaemonRun(context, { request: { agentId: "codex" }, bindings: {
      env, routeDeps: { ...core, getEffective }, chatSettingsByRunId, liveRunTracker: createLiveRunTracker({}, {}),
      waitForStoppingRuns, STOPPING_RUN_WAIT_MS, CONCURRENT_RUN_REFUSAL_MESSAGE,
    } });
    assert.deepEqual(input.liveChat, { workspaceId: core.workspaceId, principalId, chatId: "chat", label: core.siteBinding.name, alwaysOn: expected.value });
    assert.deepEqual(chatSettingsByRunId.get(input.runId).alwaysOn, expected);
  });
}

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
  // Re-evaluate the actual launch assembly after early capture. This fixture captures executor
  // input; it never launches a second CLI. The daemon-local memory map intentionally has no locator.
  assert.equal(await f.core.agentSessions.getSessionId({ conversationId: "chat", agentId: "codex" }), null);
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
  }
});

test("daemon diagnostics and every AI trace event use the site's configured provider ports without disposing them", async t => {
  const { createNoopTracker } = await import("@jini-ai/diagnostics/observability");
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
  const { createNoopTracker } = await import("@jini-ai/diagnostics/observability");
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
