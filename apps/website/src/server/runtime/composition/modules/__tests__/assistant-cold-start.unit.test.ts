import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { Request, Response } from "express";
import { AGENT_DEFS, createNativeAgentRuntime, type DetectedAgent } from "@jini-ai/agent-runtime";
import { AGENT_DAEMON_EXIT_CODE } from "@tovu/contracts/daemon-exit-codes";
import { createAssistantAgentInventory, type AssistantAgentSummary } from "#src/assistant/agents";
import { createAgentDaemonIdlePark } from "#src/server/inbound/assistant/agent-daemon-idle-park";
import * as daemonClient from "../assistant-daemon-client.js";
import * as assistantModule from "../assistant.js";
import { readServerAdmissions } from "#src/features/external-mcp/external-mcp-host-copy";
import { clearAssistantDaemonFailure, recordAssistantDaemonFailure } from "../../../lifecycle/readiness-state.js";
import { resetAssistantDaemonSingletonForTests } from "../../../lifecycle/daemon-supervisor.js";

// Namespace imports keep the suite loadable on a build without these seams, so regressions in the
// pre-existing entry points (fetchAgentDaemon and admissions) fail on behaviour.
const { fetchAgentDaemon, parkColdFrontendStream } = daemonClient;
const { respondWithEnrichedAgentList } = assistantModule;

function response() {
  const events = new EventEmitter();
  const chunks: string[] = []; const headers = new Map<string, unknown>();
  let status = 200; let body: unknown; let ended = false;
  const res = Object.assign(events, {
    locals: { principal: { id: "owner" } },
    status(code: number) { status = code; return res; },
    json(value: unknown) { body = value; return res; },
    sendStatus(code: number) { status = code; ended = true; return res; },
    setHeader(key: string, value: unknown) { headers.set(key, value); return res; },
    flushHeaders() {}, write(value: string) { chunks.push(value); return true; },
    end() { ended = true; events.emit("close"); },
  }) as unknown as Response;
  return { res, chunks, headers, status: () => status, body: () => body, ended: () => ended };
}
const req = (method = "GET", originalUrl = "/api/agents") => ({ method, originalUrl, get: () => undefined }) as unknown as Request;

test.afterEach(() => { clearAssistantDaemonFailure(); resetAssistantDaemonSingletonForTests(); });

const defs = AGENT_DEFS.filter(def => def.id === "claude" || def.id === "codex");
function detected(id: string, expiresAt: number, launchFingerprint: string): DetectedAgent {
  const def = defs.find(candidate => candidate.id === id);
  assert.ok(def);
  const model = id === "claude" ? "claude-opus-5-5" : "codex-fixture";
  const models = [{ id: model, label: model, identityKind: "concrete" as const }];
  const fetchedAt = new Date(Date.now()).toISOString();
  return { ...def, available: true, path: "/fixture/" + id, models, modelsSource: "live",
    modelCatalog: { models, source: "rpc", freshness: "fresh", coverage: "account", fetchedAt,
      expiresAt: new Date(expiresAt).toISOString(), launchFingerprint, diagnostics: [] },
    defaultModelResolution: { status: "resolved", id: model, source: "rpc", resolvedAt: fetchedAt, launchFingerprint } };
}

async function readPicker(assistantAgentInventory: ReturnType<typeof createAssistantAgentInventory>) {
  const result = response();
  const routeDeps = { workspaceId: "site-a", assistantAgentInventory } as Parameters<typeof respondWithEnrichedAgentList>[0]["routeDeps"];
  await respondWithEnrichedAgentList({ req: req(), res: result.res, routeDeps,
    liveModels: { getLiveClaudeModels: async () => null } }, {});
  assert.equal(result.status(), 200);
  return (result.body() as { agents: AssistantAgentSummary[] }).agents;
}

test("park → GET keeps Claude ready while another CLI's expired catalog refreshes", async t => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  let observe!: () => void;
  let exitCode: number | undefined;
  const idle = createAgentDaemonIdlePark({ isBusy: () => false, exit: ({ code }) => { exitCode = code; } }, {
    env: { TOVU_AGENT_DAEMON_IDLE_MINUTES: "1" }, clock: { nowMs: () => now },
    scheduler: { schedule: ({ callback }) => { observe = callback; return () => {}; } },
  });
  const runtime = createNativeAgentRuntime({ env: { PATH: "/missing", HOME: "/missing" } });
  const inventory = createAssistantAgentInventory({ runtime, defs, detector: async () =>
    [detected("claude", 900_000, "site"), detected("codex", now + 60_000, "other")] });
  try {
    await inventory.listAssistantAgents({}, { waitForProbe: true });
    idle.start({});
    now = 60_000;
    observe();
    assert.equal(exitCode, AGENT_DAEMON_EXIT_CODE.IDLE_PARK);
    const rows = await readPicker(inventory);
    assert.equal(rows.find(row => row.id === "codex")?.discoveryPending, true);
    assert.equal(rows.find(row => row.id === "claude")?.discoveryPending, false);
    assert.equal(rows.find(row => row.id === "claude")?.modelCatalog?.launchFingerprint, "site");
  } finally { idle.stop({}); await inventory.dispose({}); }
});

test("a failed cold probe cannot promote PATH hints to a settled catalog, and Retry forces a new read", async () => {
  const runtime = createNativeAgentRuntime({ env: { PATH: "/missing", HOME: "/missing" } });
  const inventory = createAssistantAgentInventory({ runtime, defs, detector: async (_, options) => {
    if (!options?.force) throw new Error("catalog unavailable");
    return [detected("claude", Date.now() + 60_000, "retried")];
  } });
  try {
    await inventory.listAssistantAgents({}, { waitForProbe: true });
    assert.equal((await readPicker(inventory)).find(row => row.id === "claude")?.discoveryPending, true);
    await inventory.rescanAssistantAgents({}, { waitForProbe: true });
    const [row] = await readPicker(inventory);
    assert.equal(row?.discoveryPending, false);
    assert.equal(row.modelCatalog?.launchFingerprint, "retried");
    const [rescanning] = await inventory.rescanAssistantAgents();
    assert.equal(rescanning?.discoveryPending, true, "an explicit rescan refreshes even an unexpired catalog");
  } finally { await inventory.dispose({}); }
});

test("site restart → GET publishes the new Claude pair before the last CLI finishes", { timeout: 2_000 }, async () => {
  const runtime = createNativeAgentRuntime({ env: { PATH: "/missing", HOME: "/missing" } });
  const inventory = createAssistantAgentInventory({ runtime, defs });
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  // Prime the new host's actual detection jobs with controlled effects. The inventory joins them.
  const probes = runtime.detectAgents({ agentIds: ["claude", "codex"] }, { probeAgent: async ({ def }) => {
    if (def.id === "codex") await slow;
    return detected(def.id, Date.now() + 60_000, "restarted");
  } });
  try {
    assert.equal((await readPicker(inventory)).find(row => row.id === "claude")?.discoveryPending, true);
    await new Promise<void>(resolve => setImmediate(resolve));
    const rows = await readPicker(inventory);
    const claude = rows.find(row => row.id === "claude");
    assert.equal(claude?.discoveryPending, false);
    assert.equal(claude.modelCatalog?.launchFingerprint, "restarted");
    assert.equal(claude.defaultModelResolution?.status, "resolved");
    assert.equal(claude.defaultModelResolution.launchFingerprint, "restarted");
    assert.equal(rows.find(row => row.id === "codex")?.discoveryPending, true);
    release();
    const settled = await inventory.listAssistantAgents({}, { waitForProbe: true });
    assert.deepEqual(settled.map(row => [row.id, row.discoveryPending]), [["claude", false], ["codex", false]]);
  } finally { release(); await probes; await inventory.dispose({}); }
});

test("availability and rescan read the API inventory, preserving models, capabilities and discoveryPending without a daemon", async () => {
  const reads: (string | undefined)[] = [];
  const rescans: (string | undefined)[] = [];
  const agents = [{ id: "codex", models: [{ id: "model-a", label: "Model A" }], supportsImages: true, discoveryPending: true }];
  let choice = "codex";
  const routeDeps = { workspaceId: "site-a", executionSettingsReady: Promise.resolve(), getEffective: async (input: unknown) => {
    assert.deepEqual(input, { deps: { repo: undefined }, namespace: "core.execution", key: "localCli.agentId",
      scopeContext: { workspaceId: "site-a", principalId: "owner" } });
    return { value: choice };
  }, assistantAgentInventory: {
    listAssistantAgents: async ({ selectedAgentId }: { selectedAgentId?: string }) => { reads.push(selectedAgentId); return agents; },
    rescanAssistantAgents: async ({ selectedAgentId }: { selectedAgentId?: string }) => { rescans.push(selectedAgentId); return agents; },
  } } as unknown as Parameters<typeof respondWithEnrichedAgentList>[0]["routeDeps"];
  for (const method of ["GET", "GET", "POST"]) {
    const result = response();
    await respondWithEnrichedAgentList({ req: req(method), res: result.res, routeDeps, liveModels: {} as never }, {});
    assert.deepEqual(result.body(), { agents });
    choice = "";
  }
  assert.deepEqual(reads, ["codex", undefined]);
  assert.deepEqual(rescans, [undefined]);
});

test("known daemon failure leaves inventory reads and rescans available", async () => {
  recordAssistantDaemonFailure({ reasonCode: "crash cap" });
  const before = [{ id: "codex", discoveryPending: true }];
  const after = [{ id: "codex", discoveryPending: false }];
  const routeDeps = { workspaceId: "site-a", assistantAgentInventory: {
    listAssistantAgents: async () => before,
    rescanAssistantAgents: async () => after,
  } } as unknown as Parameters<typeof respondWithEnrichedAgentList>[0]["routeDeps"];

  const initial = response();
  await respondWithEnrichedAgentList({ req: req(), res: initial.res, routeDeps, liveModels: {} as never }, {});
  assert.equal(initial.status(), 200);
  assert.deepEqual(initial.body(), { agents: before });

  const rescan = response();
  await respondWithEnrichedAgentList({ req: req("POST"), res: rescan.res, routeDeps, liveModels: {} as never }, {});
  assert.equal(rescan.status(), 200);
  assert.deepEqual(rescan.body(), { agents: after });
});

test("a parked page stream refuses without a session; an explicit wake reaches the real bind-token response", async (t) => {
  let ready = false;
  const first = response();
  assert.equal(parkColdFrontendStream({ res: first.res, isReady: () => ready }, {}), true);
  assert.equal(first.status(), 503);
  assert.deepEqual(first.body(), { error: "the agent daemon is parked", code: "AGENT_DAEMON_PARKED" });
  assert.deepEqual(first.chunks, []);
  assert.equal(first.headers.has("Content-Type"), false);
  ready = true;
  const reconnect = response();
  assert.equal(parkColdFrontendStream({ res: reconnect.res, isReady: () => ready }, {}), false);
  t.mock.method(globalThis, "fetch", async () => new globalThis.Response('data: {"type":"attached","bindToken":"real-token"}\n\n'));
  const urlBefore = process.env.JINI_AGENT_DAEMON_URL;
  process.env.JINI_AGENT_DAEMON_URL = "http://127.0.0.1:12345";
  t.after(() => { if (urlBefore === undefined) delete process.env.JINI_AGENT_DAEMON_URL; else process.env.JINI_AGENT_DAEMON_URL = urlBefore; });
  const upstream = await fetchAgentDaemon({ req: req("GET", "/api/frontend-sessions/stream"), res: reconnect.res }, { ensureReady: async () => {} });
  assert.match(await upstream!.text(), /real-token/);
});

test("first proxy request waits before forwarding and succeeds once ready", async (t) => {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  let sends = 0;
  t.mock.method(globalThis, "fetch", async () => { sends++; return new globalThis.Response("accepted"); });
  const urlBefore = process.env.JINI_AGENT_DAEMON_URL;
  process.env.JINI_AGENT_DAEMON_URL = "http://127.0.0.1:12345";
  t.after(() => { if (urlBefore === undefined) delete process.env.JINI_AGENT_DAEMON_URL; else process.env.JINI_AGENT_DAEMON_URL = urlBefore; });
  const pending = fetchAgentDaemon({ req: req("POST", "/api/runs"), res: response().res }, { ensureReady: () => ready, body: {} });
  assert.equal(sends, 0); release();
  assert.equal(await (await pending)!.text(), "accepted"); assert.equal(sends, 1);
});

test("activation racing park waits for an accepting daemon before allowing frontend rebind", async t => {
  let sends = 0; let wakes = 0;
  const urlBefore = process.env.JINI_AGENT_DAEMON_URL;
  process.env.JINI_AGENT_DAEMON_URL = "http://127.0.0.1:12345";
  t.after(() => { if (urlBefore === undefined) delete process.env.JINI_AGENT_DAEMON_URL; else process.env.JINI_AGENT_DAEMON_URL = urlBefore; });
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    assert.equal(new URL(String(input)).pathname, "/api/active");
    assert.equal(init?.method, "GET");
    return ++sends === 1
      ? new Response(null, { status: 503, headers: { "x-tovu-daemon-parked": "1", "x-tovu-daemon-pid": "800" } })
      : Response.json({ active: false });
  });
  const result = response();
  await assistantModule.activateFrontendDaemon({ req: req("POST", "/api/frontend-sessions/activate"), res: result.res }, {
    ensureReady: async () => { wakes++; }, onParked: () => {},
  });
  assert.equal(result.status(), 204); assert.equal(wakes, 2); assert.equal(sends, 2);
});

test("admissions reads the server while the daemon stays stopped", async t => {
  let sends = 0;
  t.mock.method(globalThis, "fetch", async () => { sends++; throw new Error("must stay cold"); });
  assert.deepEqual(await readServerAdmissions({ awaitFederation: async () => ({ settled: true }), readAdmissions: async () => ({ connections: [] }) }), { ok: true, connections: [] });
  assert.equal(sends, 0);
});

test("activation keeps the upstream refusal status and redacted recovery details", async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'The page service has no credential. Restart the site.',
    code: 'DAEMON_TOKEN_MISSING', errorId: 'ERR-ABCD-EF01-2345-6789', internal: 'private diagnostic', detail: 'Authorization: Bearer secret-token-value' }, { status: 503 }));
  const urlBefore = process.env.JINI_AGENT_DAEMON_URL;
  process.env.JINI_AGENT_DAEMON_URL = 'http://127.0.0.1:12345';
  t.after(() => { if (urlBefore === undefined) delete process.env.JINI_AGENT_DAEMON_URL; else process.env.JINI_AGENT_DAEMON_URL = urlBefore; });
  const result = response();
  await assistantModule.activateFrontendDaemon({ req: req('POST', '/api/frontend-sessions/activate'), res: result.res }, {
    ensureReady: async () => {},
  });
  assert.equal(result.status(), 503);
  assert.match(JSON.stringify(result.body()), /no credential/);
  assert.match(JSON.stringify(result.body()), /DAEMON_TOKEN_MISSING/);
  assert.match(JSON.stringify(result.body()), /ERR-ABCD-EF01-2345-6789/);
  assert.doesNotMatch(JSON.stringify(result.body()), /secret-token-value/);
  assert.doesNotMatch(JSON.stringify(result.body()), /private diagnostic/);
});

test("activation preserves a safe parse cause for a non-JSON upstream refusal", async t => {
  const previous = process.env.JINI_AGENT_DAEMON_URL;
  process.env.JINI_AGENT_DAEMON_URL = 'http://127.0.0.1:12345';
  t.after(() => { if (previous === undefined) delete process.env.JINI_AGENT_DAEMON_URL; else process.env.JINI_AGENT_DAEMON_URL = previous; });
  const sends: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    sends.push([String(url), init?.method]);
    return new Response('<html>PRIVATE_UPSTREAM_PAGE</html>', { status: 502 });
  });
  const result = response();
  await assistantModule.activateFrontendDaemon({ req: req('POST', '/activate'), res: result.res }, { ensureReady: async () => {} });
  assert.equal(result.status(), 502);
  assert.deepEqual(result.body(), {
    error: 'The assistant could not attach to this page. Retry your message; if it keeps failing, restart the site.',
    code: 'FRONTEND_ACTIVATION_FAILED', detail: 'GET /api/active: HTTP 502; {"message":"The daemon returned invalid JSON."}',
  });
  assert.deepEqual(sends, [['http://127.0.0.1:12345/api/active', 'GET']]);
});

test("activation keeps why an upstream refusal body could not be read, and logs it", async t => {
  const previous = process.env.JINI_AGENT_DAEMON_URL;
  process.env.JINI_AGENT_DAEMON_URL = 'http://127.0.0.1:12345';
  t.after(() => { if (previous === undefined) delete process.env.JINI_AGENT_DAEMON_URL; else process.env.JINI_AGENT_DAEMON_URL = previous; });
  const warnings: string[] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args.join(' ')); });
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({ start(controller) {
    controller.error(new TypeError('terminated', { cause: Object.assign(new Error('socket closed'), { code: 'ECONNRESET' }) }));
  } }), { status: 502 }));
  const result = response();
  await assistantModule.activateFrontendDaemon({ req: req('POST', '/activate'), res: result.res }, { ensureReady: async () => {} });
  assert.equal(result.status(), 502);
  assert.deepEqual(result.body(), {
    error: 'The assistant could not attach to this page. Retry your message; if it keeps failing, restart the site.',
    code: 'FRONTEND_ACTIVATION_FAILED',
    detail: 'GET /api/active: HTTP 502; {"message":"The daemon response could not be read."}',
  });
  assert.ok(warnings.some(line => line.includes('TypeError cause=Error(ECONNRESET)')), 'the read failure is logged with its class and cause code');
});

test("activation leaves the readiness refusal intact and never sends an upstream request", async t => {
  let sends = 0;
  t.mock.method(globalThis, 'fetch', async () => { sends++; throw new Error('must not send'); });
  const result = response();
  await assistantModule.activateFrontendDaemon({ req: req('POST', '/activate'), res: result.res }, {
    ensureReady: async () => { throw new Error('service unavailable'); },
  });
  assert.equal(result.status(), 503);
  assert.deepEqual(result.body(), {
    error: 'The assistant did not start, so nothing was sent. Send your message again; if it keeps failing, restart the site.',
    code: 'AGENT_DAEMON_UNAVAILABLE', action: 'Retry your message. If it keeps failing, restart the site.', errorId: 'ERR-0000-0000-0000-0000',
  });
  assert.equal(sends, 0);
});
