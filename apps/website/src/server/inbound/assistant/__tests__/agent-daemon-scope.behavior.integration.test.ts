import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createInMemoryToolAttemptAuditSink } from "@jini-ai/observability/tool-audit/repo.memory";
import { daemonStoreRequest } from "#src/assistant/daemon-core-protocol";
import { createAgentDaemonIdlePark } from "../agent-daemon-idle-park.js";
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import express from "express";
import { EventEmitter, once } from "node:events";
import * as http from "@jini-ai/daemon/http";
import * as mounting from "../../../../platform/express/jini-routes.js";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as daemon from "@jini-ai/daemon";
import * as runtime from "@jini-ai/agent-runtime";
import * as childEnvironment from "@jini-ai/platform/child-environment";
import * as agents from "#src/assistant/agents";
import * as access from "#src/assistant/daemon-access";
import * as sessions from "#src/assistant/agent-session-preset";
import * as coordination from "@jini-ai/daemon/session-coordination";
import * as instructions from "@jini-ai/agent-runtime/custom-instructions";
import * as core from "../../../runtime/composition/agent-daemon-core-deps.js";
import * as policy from "../assistant-run-tool-policy.js";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import { resolveNativeToolPolicy } from "@jini-ai/agent-runtime/native-tool-policy";
import { publishJobRecoveryMessage } from "@jini-ai/devops/deploy";
import { constrainPrincipalToReadOnlyTools } from "#src/assistant/read-only-tool-constraint";
import { createComposedIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createSystemClock } from "@jini-ai/platform/system";
import type { ScopeReporterFactory } from "../agent-daemon-scope.js";
import type { PromptAugmenter } from "@jini-ai/core/contracts/agents";

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

const changed = new EventEmitter();
const delegatedRoutes: Parameters<typeof mounting.mountJiniRoutes>[0]["routes"] = [];
const controls = {
  handlers: [] as string[],
  note(event: string) { this.events.push(event); changed.emit("change"); },
  events: [] as string[],
  launches: [] as daemon.AgentExecutorRunInput[],
  failures: [] as Parameters<typeof coordination.failRunBeforeStart>[0][],
  overlays: new Map<string, string>(),
  refresh: undefined as ReturnType<typeof gate> | undefined,
  write: undefined as ReturnType<typeof gate> | undefined,
  execution: undefined as ReturnType<typeof gate> | undefined,
  overlay: undefined as ReturnType<typeof gate> | undefined,
  dispatchError: undefined as Error | undefined,
  rehydrateError: undefined as Error | undefined,
  credential: undefined as ((token: string) => ReturnType<ReturnType<typeof access.createRunScopedCredentials>["resolveCaller"]>) | undefined,
  memory: true,
  /** The scope's real run-credential registry, so a test can mint the token a bridge would carry. */
  runCredentials: undefined as ReturnType<typeof access.createRunScopedCredentials> | undefined,
  /** The bridge injection the scope hands its agent executor (whose launch mints each run's credential). */
  injection: undefined as NonNullable<Parameters<typeof daemon.createAgentExecutor>[1]>["mcpJsonInjection"],
  /** The delete and personal-tool approval ports the scope hands its agent executor. */
  approvalPorts: [] as unknown[],
  deps: undefined as core.AgentDaemonCoreDeps | undefined,
  /** The real host deps the scope hands Jini's delegated route list (the route list itself is stubbed). */
  delegatedDeps: undefined as Parameters<typeof http.delegatedToolRoutes>[0]["deps"] | undefined,
  runDeps: undefined as Parameters<typeof http.runRoutes>[0]['deps'] | undefined,
  recordMessages: false,
  messages: [] as Parameters<ReturnType<typeof daemon.createAgentExecutor>['sendUserMessage']>[],
  /** The site's `/internal/component-catalog` answer; unset, the harness host has no such route (404). */
  componentCatalog: undefined as unknown,
  /** Startup-unwind seams: the agent inventory's dispose and the retained store's close may fail. */
  inventoryDisposals: 0,
  inventoryDisposeError: undefined as Error | undefined,
  storeCloseError: undefined as Error | undefined,
  /** The site's settings read may fail at run start (custom instructions fail open). */
  getEffectiveError: undefined as Error | undefined,
  /** The site's `/internal/tool-catalog` may fail at run start. */
  catalogFails: false,
  retainedAttempt: false,
};

async function until(predicate: () => boolean) {
  const signal = AbortSignal.timeout(2_000);
  while (!predicate()) await once(changed, "change", { signal });
}

mock.module("@jini-ai/daemon/http", { namedExports: { ...http,
  delegatedToolRoutes: (input: Parameters<typeof http.delegatedToolRoutes>[0]) => { controls.delegatedDeps = input.deps; return delegatedRoutes; },
  runRoutes: (input: Parameters<typeof http.runRoutes>[0]) => { controls.runDeps = input.deps; return http.runRoutes(input); },
} });
mock.module("../../../../platform/express/jini-routes.js", { namedExports: { ...mounting,
  mountJiniRoutes: (required: Parameters<typeof mounting.mountJiniRoutes>[0], optional: Parameters<typeof mounting.mountJiniRoutes>[1]) => {
    if (required.routes !== delegatedRoutes) return mounting.mountJiniRoutes(required, optional);
    const app = required.app as express.Express;
    app.post("/api/delegated-tool-calls", (_req, res) => { controls.handlers.push("delegated"); res.json({ handled: true }); });
  },
} });
mock.module("@jini-ai/platform/child-environment", { namedExports: { ...childEnvironment,
  readLoginShellEnvironment: async () => ({ PATH: "/fixture/bin" }),
} });
mock.module("@jini-ai/agent-runtime", { namedExports: { ...runtime,
  createNativeAgentRuntime: (...args: Parameters<typeof runtime.createNativeAgentRuntime>) => {
    const actual = runtime.createNativeAgentRuntime(...args);
    return { ...actual, resolveAgentLaunch: () => ({ launchPath: process.execPath }),
      getAgentDef: ({ id }: { id: string }) => {
        const def = actual.getAgentDef({ id });
        return def ? { ...def, mcpIsolation: { perRun: "characterization" } } : def;
      },
    };
  },
} });
mock.module("#src/assistant/agents", { namedExports: { ...agents,
  createAssistantAgentInventory: (...args: Parameters<typeof agents.createAssistantAgentInventory>) => {
    const actual = agents.createAssistantAgentInventory(...args);
    return { ...actual, listAssistantAgents: async () => [{ id: "claude", name: "Claude", available: true, authStatus: "unknown" as const }],
      dispose: async (...input: Parameters<typeof actual.dispose>) => {
        controls.inventoryDisposals += 1;
        if (controls.inventoryDisposeError) throw controls.inventoryDisposeError;
        return actual.dispose(...input);
      } };
  },
} });
mock.module("#src/assistant/daemon-access", { namedExports: { ...access,
  createRunScopedCredentials: (...args: Parameters<typeof access.createRunScopedCredentials>) => {
    const actual = access.createRunScopedCredentials(...args);
    controls.runCredentials = actual;
    return { ...actual, resolveCaller: (input: Parameters<typeof actual.resolveCaller>[0]) => controls.credential ? controls.credential(input.token) : actual.resolveCaller(input) };
  },
  createRunOwnerRegistry: (...args: Parameters<typeof access.createRunOwnerRegistry>) => {
    const actual = access.createRunOwnerRegistry(...args);
    return { ...actual, record: (...input: Parameters<typeof actual.record>) => { controls.note("owner"); return actual.record(...input); } };
  },
} });
mock.module("#src/assistant/agent-session-preset", { namedExports: { ...sessions,
  agentCarriesOwnMemory: () => controls.memory,
} });
mock.module("@jini-ai/daemon/session-coordination", { namedExports: { ...coordination,
  createLiveRunTracker: (...args: Parameters<typeof coordination.createLiveRunTracker>) => {
    const actual = coordination.createLiveRunTracker(...args);
    return { ...actual,
      register: (...input: Parameters<typeof actual.register>) => { controls.note("register"); return actual.register(...input); },
      hasConcurrentLiveRun: (...input: Parameters<typeof actual.hasConcurrentLiveRun>) => { controls.note("concurrency"); return actual.hasConcurrentLiveRun(...input); },
    };
  },
  failRunBeforeStart: async (...args: Parameters<typeof coordination.failRunBeforeStart>) => {
    controls.failures.push(args[0]); controls.note("failure");
    return coordination.failRunBeforeStart(...args);
  },
} });
mock.module("@jini-ai/agent-runtime/custom-instructions", { namedExports: { ...instructions,
  createCustomInstructionsCache: (...args: Parameters<typeof instructions.createCustomInstructionsCache>) => {
    const actual = instructions.createCustomInstructionsCache(...args);
    return { ...actual, refresh: async () => { controls.note("refresh"); await controls.refresh?.promise; await actual.refresh(); } };
  },
} });
mock.module("../../../runtime/composition/agent-daemon-core-deps.js", { namedExports: { ...core,
  createAgentDaemonCoreDeps: async (required: Parameters<typeof core.createAgentDaemonCoreDeps>[0], optional: core.AgentDaemonCoreOptions = {}) => {
    const actual = await core.createAgentDaemonCoreDeps(required, { ...optional, onResourceOpened: ({ resource }) => optional.onResourceOpened?.({ resource: {
      close: async () => { await resource.close(); if (controls.storeCloseError) throw controls.storeCloseError; },
    } }) });
    const store = actual.agentSessions;
    const getEffective: typeof actual.getEffective = async (...input) => {
      if (controls.getEffectiveError) throw controls.getEffectiveError;
      return actual.getEffective(...input);
    };
    controls.deps = { ...actual, getEffective, agentSessions: { ...store,
      getSessionId: async input => { controls.note("read"); return store.getSessionId(input); },
      setSessionId: async input => { controls.note("write"); await controls.write?.promise; return store.setSessionId(input); },
      clearSessionId: async input => { controls.note(`clear:${input.conversationId}:${input.agentId}`); return store.clearSessionId(input); },
    } };
    return controls.deps;
  },
} });
mock.module("../assistant-run-tool-policy.js", { namedExports: { ...policy,
  readAssistantRunToolPolicy: async (required: policy.AssistantRunToolPolicyInput) => {
    const def = required.getDef({ id: required.agentId });
    const settings = assistantCliPermissions({ enabled: true });
    const capabilities = { ...settings.capabilities, subagents: required.principalId === "owner" };
    const effective = { ...settings, capabilities };
    return { isOwner: true, def, settings, effective,
      policy: resolveNativeToolPolicy({ def: def ?? {}, policy: { nativeToolAccess: true, nativeCapabilities: capabilities } }),
      nativeCapabilities: capabilities, lock: undefined, settingsSource: "site" as const };
  },
} });
mock.module("@jini-ai/daemon", { namedExports: { ...daemon,
  createRunLifecycle: (...args: Parameters<typeof daemon.createRunLifecycle>) => {
    const actual = daemon.createRunLifecycle(...args);
    return { ...actual,
      rehydrate: async (...input: Parameters<typeof actual.rehydrate>) => {
        if (controls.rehydrateError) throw controls.rehydrateError;
        return actual.rehydrate(...input);
      },
      stream: (...input: Parameters<typeof actual.stream>) => { controls.note("subscribe"); return actual.stream(...input); },
      waitForTerminal: (...input: Parameters<typeof actual.waitForTerminal>) => {
        controls.note(`terminal:${input[0].runId}`);
        if (input[1]?.signal) controls.note(`cleanup-wait:${input[0].runId}`);
        return actual.waitForTerminal(...input);
      },
    };
  },
  createAgentExecutor: (_required: Parameters<typeof daemon.createAgentExecutor>[0], optional: Parameters<typeof daemon.createAgentExecutor>[1]) => {
    const augmenter: PromptAugmenter | undefined = optional?.promptAugmenter;
    controls.injection = optional?.mcpJsonInjection;
    controls.approvalPorts = [optional?.personalToolApproval, optional?.nativeDeleteApproval];
    return { run: async (required: daemon.AgentExecutorRunInput, options: Partial<daemon.AgentExecutorRunInput> = {}) => {
      controls.launches.push({ ...required, ...options }); controls.note("dispatch");
      await controls.overlay?.promise;
      const overlay = augmenter?.systemOverlay?.({ agentId: required.agentId, turnIndex: 0 });
      if (typeof overlay === "string") controls.overlays.set(required.runId, overlay);
      controls.note("overlay");
      if (controls.dispatchError) throw controls.dispatchError;
      await controls.execution?.promise;
    }, sendUserMessage: async (...input: Parameters<ReturnType<typeof daemon.createAgentExecutor>['sendUserMessage']>) => {
      if (!controls.recordMessages) assert.fail('HTTP guard reached executor');
      controls.messages.push(input);
      return 'delivered' as const;
    } };
  },
} });

const { createSiteScope } = await import("../agent-daemon-scope.js");

/** Direct scopes receive an explicit process activity port; no fixture starts idle timers. */
function fixtureActivity(_required = {}, _optional = {}) {
  return createAgentDaemonIdlePark({ isBusy: () => false, exit: () => assert.fail("fixture activity cannot exit") },
    { env: { TOVU_AGENT_DAEMON_IDLE_MINUTES: "0" } });
}


async function harness({ rehydrateError, retainedAttempt = false, createErrorReporter, durableSiteDir }: {
  rehydrateError?: Error; retainedAttempt?: boolean; createErrorReporter?: ScopeReporterFactory; durableSiteDir?: string;
} = {}) {
  controls.events = []; controls.handlers = []; controls.launches = []; controls.failures = []; controls.overlays.clear();
  controls.refresh = undefined; controls.write = undefined; controls.execution = undefined; controls.overlay = undefined;
  controls.dispatchError = undefined; controls.credential = undefined; controls.memory = true; controls.deps = undefined; controls.delegatedDeps = undefined; controls.componentCatalog = undefined;
  controls.inventoryDisposals = 0; controls.inventoryDisposeError = undefined; controls.storeCloseError = undefined; controls.getEffectiveError = undefined; controls.catalogFails = false;
  controls.rehydrateError = rehydrateError;
  controls.retainedAttempt = retainedAttempt;
  controls.runDeps = undefined; controls.recordMessages = false; controls.messages = [];
  const dir = durableSiteDir ?? await mkdtemp(join(tmpdir(), "scope-behavior-"));
  const host = express();
  host.get("/internal/tool-catalog", (_req, res) => { if (controls.catalogFails) res.status(500).json({}); else res.json({ tools: [] }); });
  host.get("/internal/component-catalog", (_req, res, next) => { if (controls.componentCatalog === undefined) next(); else res.json(controls.componentCatalog); });
  host.post("/internal/agent-plugin-preflight", (_req, res) => res.json({ prefix: "", refusalPrefix: "", pluginIds: [] }));
  const server = host.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string", "the harness listens on a TCP address");
  const url = `http://127.0.0.1:${address.port}`;
  const token = "scope-behavior-token";
  const sessions = new Map<string, string>();
  const audit = createInMemoryToolAttemptAuditSink({});
  const scope = await createSiteScope({ idlePark: fixtureActivity(), siteId: "behavior", token: "rpc-token", env: {
    PATH: "", HOME: dir, TOVU_SITE_DIR: dir, TOVU_DB: durableSiteDir === undefined ? "memory" : "sqlite", TOVU_SITE_LISTENER_ORIGIN: url,
    TOVU_AGENT_DAEMON_TOKEN: token, JINI_AGENT_DAEMON_URL: url, TOVU_AGENT_DAEMON_IDLE_MINUTES: "0",
  } }, { probeBridge: async () => {}, ...(createErrorReporter ? { createErrorReporter } : {}), coreOptions: { fetch: async (_input, init) => {
    const request = JSON.parse(String(init?.body)) as { operation: string; input?: { runId?: string; conversationId?: string; agentId?: string; sessionId?: string } };
    if (request.operation === "auditAppend") {
      const auditCall = daemonStoreRequest.parse(request);
      assert.equal(auditCall.operation, "auditAppend");
      const { detail, ...event } = auditCall.input;
      await audit.append(event, detail === undefined ? {} : { detail });
      return Response.json({ value: null });
    }
    if (request.operation === "captureSession") return Response.json({ value: controls.retainedAttempt });
    const sessionKey = JSON.stringify([request.input?.conversationId, request.input?.agentId]);
    if (request.operation === "sessionSet") {
      const sessionId = request.input?.sessionId;
      assert.ok(typeof sessionId === "string", "The daemon returns a string session ID");
      sessions.set(sessionKey, sessionId);
    }
    if (request.operation === "sessionClear") sessions.delete(sessionKey);
    if (request.operation === "sessionGet") return Response.json({ value: sessions.get(sessionKey) ?? null });
    return Response.json({ value: request.operation === "bootstrap" ? {
      workspaceId: "behavior", ownerPrincipalId: "owner", siteBinding: { dir, name: "behavior" },
      siteStoragePaths: { contentDbPath: join(dir, "content.db"), mediaUploadsDir: join(dir, "uploads"), chatAttachmentsDir: join(dir, "attachments") },
      traceCapture: "off", traceEnabled: false,
    } : request.operation === 'find' && controls.retainedAttempt ? {
      runId: request.input?.runId, workspaceId: 'behavior', messageId: 'answer-retained', conversationId: 'binding-chat',
      principalId: 'owner', cancelReason: null, message: { runStatus: 'running' }, request: { contextRef: '{}' },
    } : null });
  } } });
  host.use(scope.app);
  const start = async (conversationId: string, principalId = "owner") => {
    const response = await fetch(`${url}/api/runs`, { method: "POST", headers: {
      authorization: `Bearer ${token}`, "x-tovu-principal-id": principalId, "content-type": "application/json",
    }, body: JSON.stringify({ agentId: "claude", contextRef: JSON.stringify({ prompt: "hello", principalId, conversationId }) }) });
    assert.equal(response.status, 201);
    return ((await response.json()) as { run: { id: string } }).run.id;
  };
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  return { scope, url, token, start, flush, dir, audit,
    close: async () => {
      controls.refresh?.release(); controls.write?.release(); controls.overlay?.release(); controls.execution?.release();
      for (const run of await scope.lifecycle.list({})) {
        if (!["succeeded", "failed", "cancelled"].includes(run.state)) await scope.lifecycle.finish({ runId: run.id, status: "cancelled", code: null, signal: null, resumable: false });
      }
      await scope.dispose({}, {}); server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      if (durableSiteDir === undefined) await rm(dir, { recursive: true, force: true });
    },
  };
}

void test("an owned last-event cursor replays the remaining assistant events after the site restarts", async t => {
  const dir = await mkdtemp(join(tmpdir(), "scope-replay-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const before = await harness({ durableSiteDir: dir });
  let runId: string;
  let cursor: string;
  try {
    controls.execution = gate();
    runId = await before.start("reconnect");
    await until(() => controls.launches.length === 1);
    await before.scope.lifecycle.emit({ runId, input: { event: "stdout", data: { chunk: "already seen" } } });
    await before.scope.lifecycle.emit({ runId, input: { event: "stdout", data: { chunk: "still unseen" } } });
    await before.scope.lifecycle.finish({ runId, status: "succeeded", code: 0, signal: null, resumable: false });
    const stream = await fetch(`${before.url}/api/runs/${runId}/events`, {
      headers: { authorization: `Bearer ${before.token}`, "x-tovu-principal-id": "owner" },
    });
    assert.equal(stream.status, 200);
    const seen = (await stream.text()).match(/^id: (\d+)\nevent: stdout\ndata: .*already seen/m);
    assert.ok(seen?.[1], "the first connection supplies a real SSE cursor");
    cursor = seen[1];
  } finally { await before.close(); }

  const after = await harness({ durableSiteDir: dir });
  try {
    const url = `${after.url}/api/runs/${runId}/events`;
    const headers = { authorization: `Bearer ${after.token}`, "Last-Event-ID": cursor };
    const stranger = await fetch(url, { headers: { ...headers, "x-tovu-principal-id": "stranger" } });
    assert.doesNotMatch(await stranger.text(), /still unseen/);
    const resumed = await fetch(url, { headers: { ...headers, "x-tovu-principal-id": "owner" } });
    assert.equal(resumed.status, 200);
    const remaining = await resumed.text();
    assert.match(remaining, /still unseen/);
    assert.match(remaining, /event: end/);
    assert.doesNotMatch(remaining, /already seen/);
    assert.equal(controls.launches.length, 0, "replaying events never launches an agent");

    const malformed = await fetch(url, { headers: { ...headers, "x-tovu-principal-id": "owner", "Last-Event-ID": "invalid" } });
    assert.equal(malformed.status, 400);
  } finally { await after.close(); }
});

test("scope stays available after run rehydration fails and records the bootstrap fault", async t => {
  const fault = new Error("retained attempts could not be loaded");
  const errors = t.mock.method(console, "error", () => {});
  const h = await harness({ rehydrateError: fault });
  try {
    const response = await fetch(`${h.url}/api/runs`, { headers: {
      authorization: `Bearer ${h.token}`, "x-tovu-principal-id": "owner",
    } });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body, { runs: [] });
    const failures = errors.mock.calls.filter(call => String(call.arguments[0]).includes("[agent-daemon] lifecycle.rehydrate() failed"));
    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.arguments.length, 1);
    const { level, event, message } = JSON.parse(String(failures[0]?.arguments[0]));
    assert.deepEqual({ level, event }, { level: "error", event: "assistant.scope" });
    assert.match(message, /lifecycle\.rehydrate\(\) failed.*retained attempts could not be loaded/);
  } finally { await h.close(); }
});

// Mutation: mounting the JSON parser before authentication returns 400 instead of 401.
test("HTTP rejects malformed anonymous JSON before parsing", async () => {
  const h = await harness();
  try {
    const response = await fetch(`${h.url}/api/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
    assert.equal(response.status, 401); await response.body?.cancel();
    assert.deepEqual(controls.launches, []);
  } finally { await h.close(); }
});

// Mutations: cache the first credential resolution; remove the delegated body/run binding.
for (const disappearing of [true, false]) {
  test(`HTTP rechecks ${disappearing ? "an expired credential" : "a mismatched delegated run"} without executing`, async () => {
    const h = await harness();
    let lookups = 0;
    try {
      controls.execution = gate();
      const liveRun = disappearing ? "A" : await h.start("credential");
      if (!disappearing) await until(() => controls.launches.length === 1);
      controls.credential = token => token === "run-token" && (!disappearing || ++lookups === 1)
        ? { runId: liveRun, principalId: "owner" } : undefined;
      const response = await fetch(`${h.url}/api/delegated-tool-calls`, {
        method: "POST", headers: { authorization: "Bearer run-token", "content-type": "application/json" },
        body: JSON.stringify({ runId: disappearing ? "A" : "B", toolId: "guard-sentinel", input: {} }),
      });
      assert.equal(response.status, disappearing ? 404 : 403); await response.body?.cancel();
      if (disappearing) assert.ok(lookups >= 2, "a disappearing run is rechecked before delegated execution");
      assert.deepEqual(controls.handlers, []);
    } finally { await h.close(); }
  });
}

// Mutation: defer owner/tracker registration or session subscription until after refresh.
test("run admission registers ownership and subscribes while refresh is blocked", async () => {
  const h = await harness();
  try {
    controls.refresh = gate();
    const runId = await h.start("registration");
    assert.ok(controls.events.includes("refresh"), "run admission reaches refresh");
    assert.ok(controls.events.includes("owner"), "run admission registers the owner");
    assert.ok(controls.events.includes("register"), "run admission registers the tracker");
    assert.ok(controls.events.indexOf("owner") < controls.events.indexOf("refresh"), "owner registration precedes refresh");
    assert.ok(controls.events.indexOf("register") < controls.events.indexOf("refresh"), "tracker registration precedes refresh");
    assert.equal(controls.events.filter(event => event === "subscribe").length, 2);
    const owned = await fetch(`${h.url}/api/runs/${runId}`, { headers: { authorization: `Bearer ${h.token}`, "x-tovu-principal-id": "owner" } });
    assert.equal(owned.status, 200); await owned.body?.cancel();
    assert.deepEqual(controls.launches, []);
  } finally { await h.close(); }
});

test("lowering tool access notifies and cancels the affected run before confirming cleanup", { timeout: 10_000 }, async () => {
  const h = await harness();
  try {
    controls.execution = gate();
    const runId = await h.start("lowering");
    await until(() => controls.launches.length === 1);
    let cancellations = 0;
    const unsubscribe = h.scope.lifecycle.onCancelRequested({ runId, listener: () => { cancellations++; } });
    const lower = () => fetch(`${h.url}/api/tool-access/lower`, {
      method: "POST", headers: { authorization: `Bearer ${h.token}`, "content-type": "application/json" },
      body: JSON.stringify({ agentIds: ["claude"] }),
    });
    let answered = false;
    const response = lower().then(reply => { answered = true; return reply; });
    await until(() => controls.events.includes(`cleanup-wait:${runId}`));
    assert.equal(answered, false);
    assert.equal(cancellations, 1);
    unsubscribe();
    const notices: unknown[] = [];
    const statusNotice = () => notices.some(value => typeof value === "object" && value !== null
      && "label" in value && value.label === "tool_access_changed"
      && "detail" in value && value.detail === "Stopped because tool access changed.");
    const chatNotice = () => notices.some(value => typeof value === "object" && value !== null
      && "type" in value && value.type === "text_delta"
      && "delta" in value && value.delta === "\n\nStopped because tool access changed.");
    let noticed!: () => void;
    const bothNoticed = new Promise<void>(resolve => { noticed = resolve; });
    const replay = await h.scope.lifecycle.stream({ runId, onEvent: event => {
      if (event.kind === "agent") notices.push(event.payload);
      if (statusNotice() && chatNotice()) noticed();
    } });
    if (replay.kind !== "ok") assert.fail("the live run's notice stream must be readable");
    // Why: the stop notices are best effort and never delay Stop, so the chat line can land just
    // after the cleanup wait starts. Both must still reach the live run before cleanup is confirmed.
    await Promise.race([bothNoticed, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`stop notices missing: ${JSON.stringify(notices)}`)), 2_000).unref())]);
    replay.unsubscribe();
    assert.equal(answered, false, "both notices arrive while the lowering request is still waiting for cleanup");
    assert.ok(statusNotice(), "The status stream emits its notice");
    assert.ok(chatNotice(), "The chat stream emits its notice");
    await h.scope.lifecycle.finish({ runId, status: "cancelled", code: null, signal: null, resumable: false });
    const reply = await response;
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), { ok: true, stoppedRunIds: [runId], failedRunIds: [] });
  } finally { await h.close(); }
});

// Mutation: omit clearing a failed effective resume's matching conversation/agent binding.
test("a failed resumed run clears its matching stored session", async () => {
  const h = await harness();
  try {
    await controls.deps!.agentSessions.setSessionId({ conversationId: "resume", agentId: "claude", sessionId: "stored" });
    controls.execution = gate();
    const runId = await h.start("resume"); await until(() => controls.launches.length === 1);
    assert.equal(controls.launches[0]?.resumeSessionId, "stored");
    await h.scope.lifecycle.finish({ runId, status: "failed", code: 1, signal: null, resumable: false });
    await until(() => controls.events.includes("clear:resume:claude"));
    assert.ok(controls.events.includes("clear:resume:claude"), "a failed resume clears its matching stored binding");
    assert.equal(await controls.deps!.agentSessions.getSessionId({ conversationId: "resume", agentId: "claude" }), null);
  } finally { await h.close(); }
});

// bug#7881: a shared daemon hosts several sites, so each site's run lines are kept in that site's own log.
test("how a run ended and the scope's incident lines are kept in the site's ops/logs/daemon.log", async t => {
  t.mock.method(console, "error", () => {});
  const h = await harness();
  const logFile = join(h.dir, "ops", "logs", "daemon.log");
  const logged = () => existsSync(logFile) ? readFileSync(logFile, "utf8") : "";
  try {
    controls.execution = gate();
    const runId = await h.start("site-log"); await until(() => controls.launches.length === 1);
    await h.scope.lifecycle.finish({ runId, status: "failed", code: 3, signal: null, resumable: false });
    for (let turn = 0; turn < 100 && !logged().includes(`run ${runId} ended`); turn++) await h.flush();
    assert.ok(logged().includes(`[agent-daemon] run ${runId} ended: failed (code=3, signal=none`), "the exit code outlives the daemon");

    controls.execution.release(); controls.execution = undefined; controls.dispatchError = new Error("dispatch sentinel");
    const failedRunId = await h.start("site-log-incident");
    await h.scope.lifecycle.waitForTerminal({ runId: failedRunId }, { signal: AbortSignal.timeout(2_000) });
    for (let turn = 0; turn < 100 && !logged().includes("[agent-daemon site=behavior]"); turn++) await h.flush();
    assert.ok(logged().includes("[agent-daemon site=behavior]"), "the reporter's incident line is filed with the site");
  } finally { await h.close(); }
});

// Mutations: bypass the memory refusal; pass storedSessionId instead of effectiveResumeSessionId.
for (const memory of [true, false]) {
  test(`a concurrent ${memory ? "memory agent refuses" : "non-memory agent omits resume"} with a stored session`, async () => {
    const h = await harness();
    try {
      controls.memory = memory; controls.execution = gate();
      await controls.deps!.agentSessions.setSessionId({ conversationId: "concurrent", agentId: "claude", sessionId: "stored" });
      await h.start("concurrent"); await until(() => controls.launches.length === 1);
      const second = await h.start("concurrent"); await h.flush();
      if (memory) {
        const terminal = await h.scope.lifecycle.waitForTerminal({ runId: second }, { signal: AbortSignal.timeout(2_000) });
        assert.equal(terminal.state, "failed"); assert.equal(controls.launches.length, 1);
        assert.equal(controls.failures.at(-1)?.message, sessions.CONCURRENT_RUN_REFUSAL_MESSAGE);
      } else {
        await until(() => controls.launches.length === 2);
        assert.equal(controls.launches[1]?.resumeSessionId, undefined);
      }
    } finally { await h.close(); }
  });
}

// Mutations: remove the write await; hold the lock through dispatch settlement.
test("the pending session write fences dispatch while a held executor permits the next binding", async () => {
  const h = await harness();
  try {
    controls.memory = false; controls.write = gate(); controls.execution = gate();
    await h.start("write-lock");
    await until(() => controls.events.includes("write"));
    await h.flush();
    assert.deepEqual(controls.launches, []);
    controls.write.release();
    await until(() => controls.launches.length === 1);
    await h.start("write-lock");
    await until(() => controls.launches.length === 2);
    assert.equal(controls.events.filter(event => event === "read").length, 2);
  } finally { await h.close(); }
});

// Mutation: check concurrency before awaiting terminalization of a stopping run.
test("a stopping run's terminal wait precedes the next concurrency decision", async () => {
  const h = await harness();
  try {
    controls.execution = gate();
    const first = await h.start("stopping");
    await until(() => controls.launches.length === 1);
    await h.scope.lifecycle.cancel({ runId: first });
    controls.events = [];
    const next = await h.start("stopping");
    await until(() => controls.events.includes(`terminal:${first}`));
    assert.equal(controls.events.includes("concurrency"), false);
    assert.equal(controls.launches.length, 1);
    await h.scope.lifecycle.finish({ runId: first, status: "cancelled", code: null, signal: null, resumable: false });
    await until(() => controls.launches.length === 2);
    assert.equal(controls.launches[1]?.runId, next);
    assert.ok(controls.events.indexOf(`terminal:${first}`) < controls.events.indexOf("concurrency"), "the stopping run reaches its terminal event before the next concurrency admission");
  } finally { await h.close(); }
});

// Mutation: share one grant slot across concurrent launches instead of using async contexts.
test("the augmenter reads each principal's grant after an await with both runs in flight", async () => {
  const h = await harness();
  try {
    controls.overlay = gate(); controls.execution = gate();
    const owner = await h.start("owner-chat", "owner");
    const other = await h.start("other-chat", "other");
    await until(() => controls.launches.length === 2);
    assert.equal(controls.launches.length, 2);
    controls.overlay.release(); await until(() => controls.overlays.size === 2);
    assert.notEqual(controls.overlays.get(owner), controls.overlays.get(other));
    assert.equal(controls.launches.find(run => run.runId === owner)?.nativeCapabilities?.subagents, true);
    assert.equal(controls.launches.find(run => run.runId === other)?.nativeCapabilities?.subagents, false);
  } finally { await h.close(); }
});

// Mutations: wrap the executor error; change the startup stage at the failure boundary.
test("dispatch failure retains its error object and CLI execution stage", async () => {
  const incidents = createComposedIncidentReporter({ clock: createSystemClock() });
  const h = await harness({ createErrorReporter: () => incidents.reporter });
  try {
    const sentinel = new Error("dispatch sentinel"); controls.dispatchError = sentinel;
    const runId = await h.start("dispatch-error");
    await h.scope.lifecycle.waitForTerminal({ runId }, { signal: AbortSignal.timeout(2_000) });
    assert.equal(incidents.reports.length, 1);
    const [report] = incidents.reports;
    assert.strictEqual(report?.error, sentinel);
    assert.equal(report?.context.operation, "assistant.run.prepare");
    assert.deepEqual(report?.context.attributes, { runId, stage: "cli-execution" });
    const id = report?.context.incidentId;
    assert.match(String(id), /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
    assert.equal(incidents.forwarded.length, 1);
    assert.equal(incidents.forwarded[0]?.context?.attributes?.incidentId, id);
    assert.equal(incidents.forwarded[0]?.context?.attributes?.stage, "cli-execution");
    assert.equal(controls.failures.length, 1);
    assert.equal(controls.failures[0]?.message,
      `The assistant could not start. Correct the reported cause, then send again.\nStartup stage: CLI execution\nCause: dispatch sentinel\nReference ${id}.`);
  } finally { await h.close(); }
});

test("a failed tool catalog read reports its own startup stage, not the plugin preflight's", async () => {
  const incidents = createComposedIncidentReporter({ clock: createSystemClock() });
  const h = await harness({ createErrorReporter: () => incidents.reporter });
  try {
    controls.catalogFails = true;
    const runId = await h.start("catalog-error");
    await h.scope.lifecycle.waitForTerminal({ runId }, { signal: AbortSignal.timeout(2_000) });
    const report = incidents.reports.find(entry => entry.context.operation === "assistant.run.prepare");
    assert.equal(report?.context.attributes?.stage, "site-tool-catalog");
  } finally { await h.close(); }
});

// Mutation: the claim gate admits a bearer that names no live run credential.
test("the message-claim route refuses a caller without a live run credential before parsing", async () => {
  const h = await harness();
  try {
    const missing = await fetch(`${h.url}/api/runs/any-run/messages/claim`, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
    const stale = await fetch(`${h.url}/api/runs/any-run/messages/claim`, { method: "POST", headers: { authorization: "Bearer gone-token", "content-type": "application/json" }, body: "{" });
    const expected = { error: { code: "UNAUTHENTICATED", message: "a live run credential is required" } };
    assert.deepEqual([missing.status, await missing.json(), stale.status, await stale.json()], [401, expected, 401, expected]);
  } finally { await h.close(); }
});

// Mutation: principalOfLiveRun answers no principal for a live run. (After the run ends the 401 also comes
// from terminal cleanup revoking the credential itself, so that half does not isolate principalOfLiveRun.)
test("a bridge credential minted for a live run admits its claim calls until the run ends", async () => {
  const h = await harness();
  try {
    controls.execution = gate();
    const runId = await h.start("live-credential");
    await until(() => controls.launches.length === 1);
    const token = controls.runCredentials!.mint({ runId }, {});
    const claim = () => fetch(`${h.url}/api/runs/${runId}/messages/claim`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}" });
    const live = await claim();
    // Past the credential gate: the body check answers, not the 401.
    assert.deepEqual([live.status, await live.json()], [400, { error: { code: "BAD_REQUEST", message: "body must contain only via: tool-result or check_messages" } }]);
    await h.scope.lifecycle.finish({ runId, status: "cancelled", code: null, signal: null, resumable: false });
    await h.flush();
    const ended = await claim();
    assert.deepEqual([ended.status, await ended.json()], [401, { error: { code: "UNAUTHENTICATED", message: "a live run credential is required" } }]);
  } finally { await h.close(); }
});

test("the executor gets both approval ports, so a full-access run is not refused for lack of a delete card", async () => {
  const h = await harness();
  try {
    assert.equal(controls.approvalPorts.length, 2);
    for (const port of controls.approvalPorts) assert.equal(typeof port, "object");
  } finally { await h.close(); }
});

// Mutations: drop the revoked-run check from principalOfLiveRun; mint through a fixed run id instead of the launch's.
// (Lowering revokes the run's existing token itself, so only a credential minted after it isolates the check.)

test("the bridge credential the executor mints for a run is admitted until tool access is lowered, then cannot be re-minted", { timeout: 10_000 }, async () => {
  const h = await harness();
  try {
    controls.execution = gate();
    const runId = await h.start("bridge-revoked");
    await until(() => controls.launches.length === 1);
    const credential = controls.injection?.credential;
    assert.equal(typeof credential, "function");
    const token = credential!({ runId });
    const claim = () => fetch(`${h.url}/api/runs/${runId}/messages/claim`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}" });
    const live = await claim();
    assert.deepEqual([live.status, await live.json()], [400, { error: { code: "BAD_REQUEST", message: "body must contain only via: tool-result or check_messages" } }]);
    const lowered = fetch(`${h.url}/api/tool-access/lower`, { method: "POST", headers: { authorization: `Bearer ${h.token}`, "content-type": "application/json" }, body: JSON.stringify({ agentIds: ["claude"] }) });
    // The run has not ended (its cleanup wait is pending), so only the revocation can refuse it.
    await until(() => controls.events.includes(`cleanup-wait:${runId}`));
    const revoked = await claim();
    assert.deepEqual([revoked.status, await revoked.json()], [401, { error: { code: "UNAUTHENTICATED", message: "a live run credential is required" } }]);
    assert.throws(() => credential!({ runId }), { message: `cannot mint a credential for run "${runId}": it is not live` });
    await h.scope.lifecycle.finish({ runId, status: "cancelled", code: null, signal: null, resumable: false });
    assert.equal((await lowered).status, 200);
  } finally { await h.close(); }
});

// Mutation: drop the disposed-scope check from principalOfLiveRun. Disposal revokes only the tokens that exist
// when it lists the runs, so a credential minted after the fence but before the run ends isolates the check.
test("once the scope starts disposing, the executor can no longer mint a credential for a still-live run", { timeout: 10_000 }, async () => {
  const h = await harness();
  try {
    controls.execution = gate();
    const runId = await h.start("bridge-disposed");
    await until(() => controls.launches.length === 1);
    const credential = controls.injection!.credential;
    assert.equal(typeof credential!({ runId }), "string");
    // Synchronously after the fence: the run cannot have ended yet, so its principal is still tracked.
    const disposing = h.scope.dispose({}, {});
    assert.throws(() => credential!({ runId }), { message: `cannot mint a credential for run "${runId}": it is not live` });
    // Disposal drains accepted work, so let the held executor return before waiting on it.
    controls.execution!.release();
    await h.scope.lifecycle.finish({ runId, status: "cancelled", code: null, signal: null, resumable: false });
    await disposing;
  } finally { await h.close(); }
});

// Mutations: readSnapshot ignores the principal; ignores revocation.
test("chat_settings_get answers the run's launch snapshot to its own principal only, and nothing once tool access is lowered", { timeout: 10_000 }, async () => {
  const h = await harness();
  try {
    controls.execution = gate();
    const runId = await h.start("settings-read");
    await until(() => controls.launches.length === 1);
    const executor = controls.delegatedDeps!.toolExecutor;
    const read = (principalId: string) => executor.execute({ principal: { id: principalId }, run: { id: runId }, toolId: "chat_settings_get", input: {} });
    const own = await read("owner");
    assert.equal(own.status, "completed");
    const snapshot = own.output as { agent: string; verdict: string; capabilities: { subagents: boolean }; toolIds: string[] };
    // The harness policy grants subagents to "owner" only, so this snapshot is the owner's launch facts.
    assert.deepEqual([snapshot.agent, snapshot.verdict, snapshot.capabilities.subagents], ["claude", "RUN", true]);
    assert.ok(snapshot.toolIds.includes("chat_settings_get"));
    assert.equal((await read("intruder")).status, "denied");
    const lowered = fetch(`${h.url}/api/tool-access/lower`, { method: "POST", headers: { authorization: `Bearer ${h.token}`, "content-type": "application/json" }, body: JSON.stringify({ agentIds: ["claude"] }) });
    await until(() => controls.events.includes(`cleanup-wait:${runId}`));
    // Still before the run ends: only the revocation hides the snapshot.
    assert.equal((await read("owner")).status, "denied");
    await h.scope.lifecycle.finish({ runId, status: "cancelled", code: null, signal: null, resumable: false });
    assert.equal((await lowered).status, 200);
  } finally { await h.close(); }
});

// Mutation: the run's attachment resolver reads no store (getAttachmentStore returns undefined), which fails the
// run with "attachments are not ready yet" instead of reaching the opened store's claim.
test("a run naming an attachment the opened store never registered fails before launch as an unreadable file", { timeout: 10_000 }, async () => {
  const h = await harness();
  try {
    const response = await fetch(`${h.url}/api/runs`, { method: "POST", headers: {
      authorization: `Bearer ${h.token}`, "x-tovu-principal-id": "owner", "content-type": "application/json",
    }, body: JSON.stringify({ agentId: "claude", contextRef: JSON.stringify({ prompt: "hello", principalId: "owner", conversationId: "attachment-missing", attachmentIds: ["att-missing"] }) }) });
    assert.equal(response.status, 201);
    const runId = ((await response.json()) as { run: { id: string } }).run.id;
    await until(() => controls.failures.length === 1);
    assert.deepEqual(controls.failures.map(failure => failure.runId), [runId]);
    assert.match(controls.failures[0]!.message, /\nStartup stage: attachment preparation\nCause: .+\nReference ERR-/s);
    assert.equal(controls.launches.length, 0);
    assert.equal((await h.scope.lifecycle.get({ runId }))?.state, "failed");
  } finally { await h.close(); }
});

// Mutations: drop the frontend control's own descriptor (the no-tab explanation is lost and the click reads as a
// permission denial); ask or read the view before the missing tab refuses; hasExchanges reports a parked exchange.
test("an opaque click with no admin tab is refused as a missing tab before it asks, reads the view or parks", { timeout: 10_000 }, async () => {
  const h = await harness();
  try {
    controls.execution = gate();
    const runId = await h.start("click-without-tab");
    await until(() => controls.launches.length === 1);
    const result = await controls.delegatedDeps!.toolExecutor.execute({ principal: { id: "owner" }, run: { id: runId }, toolId: "page.click", input: { handle: "btn-1" } });
    assert.deepEqual({ ...result, executionId: undefined }, { executionId: undefined, status: "denied", errorCode: "TOOL_OPERATION_DENIED",
      error: "frontend_disconnected (retryable): no admin tab is connected to this run, so this tool could not run and nothing was changed. Ask the user to open or reload the admin page, then retry once it reconnects; or use the server-side tool for the same action if one exists (e.g. publish_content_publish instead of admin.publish_content)." });
    assert.deepEqual(h.audit.events.filter(event => event.runId === runId).map(event => [event.toolId, event.principalId, event.phase, event.detail]), [
      ["page.click", "owner", "requested", "keys: handle"],
      ["page.click", "owner", "denied", null],
    ]);
    assert.equal(h.scope.hasExchanges(), false);
  } finally { await h.close(); }
});

// Mutations: page approval reads the view through something other than the scope's own executor (the closure
// answers directly, so no audited page.find_elements attempt exists); hasExchanges reports a parked exchange that is not there.
test("an opaque click on an attached tab reads the view through the scope's audited executor, then refuses without parking when the view cannot be read", { timeout: 10_000 }, async () => {
  const h = await harness();
  const controller = new AbortController();
  try {
    controls.execution = gate();
    const tab = { authorization: `Bearer ${h.token}`, "x-tovu-principal-id": "owner", "x-frontend-tab-id": "tab-click" };
    const stream = await fetch(`${h.url}/api/frontend-sessions/stream?capability=page.click&capability=page.approval&capability=page.find_elements`, { headers: tab, signal: controller.signal });
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    let buffered = "";
    const nextEvent = async () => {
      while (!buffered.includes("\n\n")) buffered += new TextDecoder().decode((await reader.read()).value);
      const frame = buffered.slice(0, buffered.indexOf("\n\n"));
      buffered = buffered.slice(buffered.indexOf("\n\n") + 2);
      return JSON.parse(frame.slice(frame.indexOf("data: ") + "data: ".length)) as Record<string, unknown>;
    };
    const attached = await nextEvent() as { type: string; sessionId: string; bindToken: string };
    assert.equal(attached.type, "attached");
    const started = await fetch(`${h.url}/api/runs`, { method: "POST", headers: { authorization: `Bearer ${h.token}`, "x-tovu-principal-id": "owner", "content-type": "application/json" },
      body: JSON.stringify({ agentId: "claude", contextRef: JSON.stringify({ prompt: "hello", principalId: "owner", conversationId: "click-with-tab", frontendTabId: "tab-click", frontendBindToken: attached.bindToken }) }) });
    assert.equal(started.status, 201);
    const runId = ((await started.json()) as { run: { id: string } }).run.id;
    await until(() => controls.launches.length === 1);
    const clicked = controls.delegatedDeps!.toolExecutor.execute({ principal: { id: "owner" }, run: { id: runId }, toolId: "page.click", input: { handle: "btn-1" } });
    const invocation = await nextEvent() as { type: string; invocationId: string; capabilityId: string };
    assert.deepEqual([invocation.type, invocation.capabilityId], ["invocation", "page.find_elements"], "the click asks the tab for its view before any card");
    const answered = await fetch(`${h.url}/api/frontend-sessions/${attached.sessionId}/responses`, { method: "POST",
      headers: { ...tab, "content-type": "application/json", "x-frontend-bind-token": attached.bindToken },
      body: JSON.stringify({ invocationId: invocation.invocationId, ok: false, message: "the view could not be read" }) });
    assert.deepEqual(await answered.json(), { settled: true });
    const result = await clicked;
    assert.deepEqual([result.status, result.status === "failed" ? result.error : undefined],
      ["failed", "The admin tab could not verify the current view for this click, so nothing was changed. Retry the action on the current view."]);
    // Observe the site end of the audit transport, including the nested view read.
    // Reading the view is the click's own nested, audited attempt recorded by the site sink.
    assert.deepEqual(h.audit.events.filter(event => event.runId === runId).map(event => [event.toolId, event.principalId, event.phase, event.detail?.startsWith("errorId=") ? "errorId" : event.detail]), [
      ["page.click", "owner", "requested", "keys: handle"],
      ["page.find_elements", "owner", "requested", "keys: query"],
      ["page.find_elements", "owner", "failed", "errorId"],
      ["page.click", "owner", "failed", null],
    ]);
    assert.equal(h.scope.hasExchanges(), false);
  } finally { controller.abort(); await h.close(); }
});

// Mutations: fabricate a principal for an untracked run; ignore `requireReadOnly`; attenuate every call.
test("delegated calls resolve the run's tracked principal, attenuated only for a read-only request", async () => {
  const h = await harness();
  try {
    controls.execution = gate();
    const runId = await h.start("delegated-principal");
    await until(() => controls.launches.length === 1);
    const resolve = controls.delegatedDeps?.resolvePrincipal;
    assert.equal(typeof resolve, "function");
    const tracked = await resolve!({ request: { runId, toolId: "content_read", toolUseId: "use-1", input: {} } });
    assert.equal(tracked.id, "owner");
    assert.deepEqual(await resolve!({ request: { runId, toolId: "content_read", toolUseId: "use-2", input: {}, requireReadOnly: true } }), constrainPrincipalToReadOnlyTools(tracked));
    assert.notDeepEqual(constrainPrincipalToReadOnlyTools(tracked), tracked);
    assert.throws(() => resolve!({ request: { runId: "untracked-run", toolId: "content_read", toolUseId: "use-3", input: {} } }), { message: 'no principal is tracked for run "untracked-run"' });
  } finally { await h.close(); }
});

test('mounted run delivery ports preserve the text and message id for plain and attachment-aware turns', async () => {
  const h = await harness();
  try {
    controls.execution = gate();
    const runId = await h.start('message-delivery');
    await until(() => controls.launches.length === 1);
    controls.recordMessages = true;
    const message = { runId, text: 'Continue with the revised title', id: 'user-message-27' };
    assert.equal(await controls.runDeps!.deliverUserMessage?.(message), 'delivered');
    assert.equal(await controls.runDeps!.deliverUserMessageWithAttachments?.({ ...message, attachmentIds: [] }), 'delivered');
    assert.deepEqual(controls.messages, [[message], [message]]);
  } finally { await h.close(); }
});

for (const durableBinding of [false, true]) {
  test(`a missing retained attempt ${durableBinding ? 'refuses its bound answer' : 'preserves standalone delegation'}`, async () => {
    const h = await harness({ retainedAttempt: durableBinding });
    try {
      controls.execution = gate();
      const started = await fetch(`${h.url}/api/runs`, { method: 'POST', headers: {
        authorization: `Bearer ${h.token}`, 'x-tovu-principal-id': 'owner', 'content-type': 'application/json',
      }, body: JSON.stringify({ agentId: 'claude', contextRef: JSON.stringify({ prompt: 'hello', principalId: 'owner',
        conversationId: 'binding-chat', ...(durableBinding ? { assistantMessageId: 'answer-retained' } : {}) }) }) });
      assert.equal(started.status, 201);
      const { run } = await started.json() as { run: { id: string } };
      await until(() => controls.launches.length === 1);
      controls.retainedAttempt = false;
      const runToken = controls.runCredentials!.mint({ runId: run.id }, {});
      const response = await fetch(`${h.url}/api/delegated-tool-calls`, { method: 'POST', headers: {
        authorization: `Bearer ${runToken}`, 'content-type': 'application/json',
      }, body: JSON.stringify({ runId: run.id, toolId: 'chat_settings_get', toolUseId: 'read-settings', input: {} }) });
      assert.equal(response.status, durableBinding ? 409 : 200);
      assert.deepEqual(await response.json(), durableBinding
        ? { error: { code: 'STALE_RUN_ATTEMPT', message: 'This execution attempt no longer owns the answer.' } }
        : { handled: true });
      assert.deepEqual(controls.handlers, durableBinding ? [] : ['delegated']);
    } finally { await h.close(); }
  });
}

// Mutations: recover every interrupted tool; return undefined (or the raw failure) when the status read cannot confirm a publish.
test("an interrupted static publish recovers with the unconfirmed-status guidance; other tools are not recovered", async () => {
  const h = await harness();
  try {
    const recover = controls.delegatedDeps?.recoverInterruptedTool;
    assert.equal(typeof recover, "function");
    const principal = { id: "owner" };
    const result: daemon.ToolExecutionResult = { executionId: "exec-lost", status: "failed", error: "response lost" };
    assert.equal(await recover!({ principal, runId: "run-1", toolId: "content_read", result }), undefined);
    assert.equal(await recover!({ principal, runId: "run-1", toolId: "deployment_execute_static_publish", result }),
      publishJobRecoveryMessage({ statusToolId: "deployment_get_static_publish_status" }));
  } finally { await h.close(); }
});

// Mutation: let component discovery proceed (or 500) when the site's component catalog cannot be read.
test("component discovery for a live run answers 503 with the recorded reference when the site catalog cannot be read", async t => {
  const errors = t.mock.method(console, "error", () => {});
  const h = await harness();
  try {
    controls.execution = gate();
    const runId = await h.start("components");
    await until(() => controls.launches.length === 1);
    controls.credential = token => token === "run-token" ? { runId, principalId: "owner" } : undefined;
    const response = await fetch(`${h.url}/api/components/search?q=chart`, { headers: { authorization: "Bearer run-token" } });
    const { error: { code, details: { errorId } } } = await response.json();
    assert.equal(response.status, 503);
    assert.equal(code, "COMPONENT_CATALOG_UNAVAILABLE");
    assert.match(errorId, /^ERR-/);
    const incidents = errors.mock.calls.filter(call => JSON.stringify(call.arguments).includes(errorId));
    assert.equal(incidents.length, 1);
  } finally { await h.close(); }
});

// Mutation: answer discovery from a stale or unscoped catalog instead of the refreshed site snapshot.
test("component discovery for a live run searches and describes the site's refreshed chart catalog", async () => {
  const h = await harness();
  try {
    controls.execution = gate();
    const runId = await h.start("components-ok");
    await until(() => controls.launches.length === 1);
    controls.componentCatalog = { snapshot: { generation: "gen-1", siteProvider: "fixture-charts", providers: [
      { id: "fixture-charts", kinds: ["bar"], javascript: "export const render = () => null;" },
    ] } };
    controls.credential = token => token === "run-token" ? { runId, principalId: "owner" } : undefined;
    const headers = { authorization: "Bearer run-token" };
    const response = await fetch(`${h.url}/api/components/search?q=bar`, { headers });
    const body = await response.json() as { hits: { id: string; provider: string }[] };
    assert.equal(response.status, 200);
    assert.equal(body.hits[0]?.id, "fixture-charts.bar-chart");
    assert.deepEqual([...new Set(body.hits.map(hit => hit.provider))], ["fixture-charts"]);
    const describe = await fetch(`${h.url}/api/components/fixture-charts.bar-chart`, { headers });
    assert.equal(describe.status, 200);
    const component = await describe.json();
    assert.equal(component.id, "fixture-charts.bar-chart");
    assert.equal(component.provider, "fixture-charts");
    assert.ok(Array.isArray(component.capabilities));
    assert.ok(component.propsSchema?.properties);
    const missing = await fetch(`${h.url}/api/components/no.such.component`, { headers });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error?.code, "NOT_FOUND");
  } finally { await h.close(); }
});

// Mutation: call next() without binding the caller's run (siteTools.withRun), so a dead run's call reaches the catalog.
// (Removing only the try/catch stays green: Express itself turns a synchronous middleware throw into the same 500.)
test("discovery for a credential whose run is not live fails without reaching the catalog", async () => {
  const h = await harness();
  try {
    controls.credential = token => token === "run-token" ? { runId: "ghost-run", principalId: "owner" } : undefined;
    const response = await fetch(`${h.url}/api/components/search?q=bar`, { headers: { authorization: "Bearer run-token" } });
    const text = await response.text();
    assert.equal(response.status, 500);
    assert.match(text, /ERR-/);
    assert.doesNotMatch(text, /a live run is required for site discovery/);
  } finally { await h.close(); }
});

/** A scope configuration that passes every startup check; each case below removes one piece. */
function scopeEnv(dir: string): NodeJS.ProcessEnv {
  return { PATH: "", HOME: dir, TOVU_SITE_DIR: dir, TOVU_DB: "memory", TOVU_SITE_LISTENER_ORIGIN: "http://127.0.0.1:9",
    TOVU_AGENT_DAEMON_TOKEN: "tok-a", JINI_AGENT_DAEMON_URL: "http://127.0.0.1:9", TOVU_AGENT_DAEMON_IDLE_MINUTES: "0" };
}

/** The site server's bootstrap answer for `dir`, bound to `workspaceId`; every call is counted. */
function bootstrapFor(dir: string, workspaceId = "unwind") {
  const calls: string[] = [];
  const fetch: NonNullable<core.AgentDaemonCoreOptions["fetch"]> = async (_input, init) => {
    const request = JSON.parse(String(init?.body)) as { operation: string };
    calls.push(request.operation);
    return Response.json({ value: request.operation === "bootstrap" ? {
      workspaceId, ownerPrincipalId: "owner", siteBinding: { dir, name: "unwind" },
      siteStoragePaths: { contentDbPath: join(dir, "content.db"), mediaUploadsDir: join(dir, "uploads"), chatAttachmentsDir: join(dir, "attachments") },
      traceCapture: "off", traceEnabled: false,
    } : null });
  };
  return { fetch, calls };
}

// Mutations: drop either operand of the directory/credential check, or of the endpoint/credential
// check (each case below breaks exactly one of the four).
for (const [missing, edit, message] of [
  ["the site directory", (env: NodeJS.ProcessEnv) => { delete env.TOVU_SITE_DIR; return "rpc-a"; }, "site daemon requires an explicit directory and RPC credential"],
  ["the site RPC credential", () => "", "site daemon requires an explicit directory and RPC credential"],
  ["the daemon endpoint", (env: NodeJS.ProcessEnv) => { delete env.JINI_AGENT_DAEMON_URL; return "rpc-a"; }, "site daemon endpoint and credential are required"],
  ["the proxy credential", (env: NodeJS.ProcessEnv) => { delete env.TOVU_AGENT_DAEMON_TOKEN; return "rpc-a"; }, "site daemon endpoint and credential are required"],
] as const) {
  test(`a scope without ${missing} is refused before it contacts its site server`, async () => {
    controls.inventoryDisposals = 0;
    const dir = await mkdtemp(join(tmpdir(), "scope-config-"));
    try {
      const env = scopeEnv(dir);
      const token = edit(env);
      const site = bootstrapFor(dir);
      // A scope that wrongly starts is disposed at once, so the failed case cannot leak its resources.
      const outcome = await createSiteScope({ idlePark: fixtureActivity(), siteId: "unwind", env, token }, { probeBridge: async () => {}, coreOptions: { fetch: site.fetch } })
        .then(async scope => { await scope.dispose({}, {}); return "started"; }, (error: unknown) => error instanceof Error ? error.message : String(error));
      assert.equal(outcome, message);
      assert.deepEqual(site.calls, []);
      assert.equal(controls.inventoryDisposals, 0);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
}

// Mutation: drop the inventory dispose from the startup unwind.
test("a scope whose site server answers for another workspace releases the agent inventory and rethrows the refusal", async t => {
  const errors = t.mock.method(console, "error", () => {});
  controls.inventoryDisposals = 0; controls.inventoryDisposeError = undefined; controls.storeCloseError = undefined;
  const dir = await mkdtemp(join(tmpdir(), "scope-unwind-"));
  try {
    const site = bootstrapFor(dir, "someone-else");
    await assert.rejects(createSiteScope({ idlePark: fixtureActivity(), siteId: "unwind", env: scopeEnv(dir), token: "rpc-a" }, { probeBridge: async () => {}, coreOptions: { fetch: site.fetch } }),
      (error: unknown) => error instanceof Error && error.message.includes("the daemon workspace does not match its site server"));
    assert.deepEqual(site.calls, ["bootstrap"]);
    assert.equal(controls.inventoryDisposals, 1);
    assert.deepEqual(errors.mock.calls.filter(call => String(call.arguments[0]).includes("after startup failed")), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// Mutations: let either cleanup failure replace the startup error; drop either cleanup log.
test("a scope that fails its last startup step reports both failed cleanups and rethrows the startup error itself", async t => {
  const errors = t.mock.method(console, "error", () => {});
  const fault = new Error("bridge probe refused");
  controls.inventoryDisposals = 0;
  controls.inventoryDisposeError = Object.assign(new Error("inventory busy"), { code: "EBUSY" });
  controls.storeCloseError = Object.assign(new Error("store busy"), { code: "SQLITE_BUSY" });
  const dir = await mkdtemp(join(tmpdir(), "scope-unwind-"));
  try {
    const site = bootstrapFor(dir);
    await assert.rejects(createSiteScope({ idlePark: fixtureActivity(), siteId: "unwind", env: scopeEnv(dir), token: "rpc-a" }, { probeBridge: async () => { throw fault; }, coreOptions: { fetch: site.fetch } }),
      (error: unknown) => error === fault);
    assert.equal(controls.inventoryDisposals, 1);
    assert.deepEqual(errors.mock.calls.filter(call => String(call.arguments[0]).includes("after startup failed")).map(call => call.arguments), [
      ["[agent-daemon] Could not dispose the agent inventory after startup failed:", "Error(EBUSY)"],
      ["[agent-daemon] Could not close the daemon store after startup failed:", "Error(SQLITE_BUSY)"],
    ]);
  } finally {
    controls.inventoryDisposeError = undefined; controls.storeCloseError = undefined;
    await rm(dir, { recursive: true, force: true });
  }
});

// Mutation: make the custom-instructions warn port a no-op.
test("a site settings read that fails at run start is reported and the run still launches", async t => {
  const errors = t.mock.method(console, "error", () => {});
  const incidents = createComposedIncidentReporter({ clock: createSystemClock() });
  const h = await harness({ createErrorReporter: () => incidents.reporter });
  try {
    const fault = new Error("settings store offline");
    controls.getEffectiveError = fault;
    const runId = await h.start("instructions-offline");
    await until(() => controls.overlays.has(runId));
    // The logger writes each record as one JSON line.
    const records = errors.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith("{"))
      .map(line => JSON.parse(line) as { message?: string });
    const lines = records.filter(record => record.message?.startsWith("[assistant]"));
    assert.equal(lines.length, 1);
    assert.match(String(lines[0]!.message), /^\[assistant\] Custom instructions could not be read\. This run is using no custom instructions\. \(error ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}\) Error$/, "the log names the error type; the fault itself goes to the incident record");
    assert.ok(!JSON.stringify(records).includes(fault.message), "the fault text stays out of the log");
    assert.equal(incidents.reports.length, 1);
    assert.strictEqual(incidents.reports[0]?.error, fault);
    assert.deepEqual(controls.launches.map(run => run.runId), [runId]);
  } finally { await h.close(); }
});

test("the real scoped app closes authenticated parser refusals without reporting them", async t => {
  const errors = t.mock.method(console, "error", () => {});
  const h = await harness();
  try {
    const post = (body: string) => fetch(h.url + "/api/runs", {
      method: "POST", body, headers: { authorization: `Bearer ${h.token}`, "content-type": "application/json" },
    });
    const bad = await post("{");
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { code: "INVALID_JSON", message: "The request body must contain valid JSON." });
    const large = await post(JSON.stringify({ pad: "x".repeat(6 * 1024 * 1024) }));
    assert.equal(large.status, 413);
    assert.deepEqual(await large.json(), { code: "PAYLOAD_TOO_LARGE", error: "Request body is too large." });
    assert.equal(errors.mock.calls.filter(call => String(call.arguments[0]).includes("[incident]")).length, 0);
    assert.deepEqual(controls.launches, []);
  } finally { await h.close(); }
});
