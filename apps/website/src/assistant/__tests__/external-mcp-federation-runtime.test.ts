import assert from "node:assert/strict";
import test from "node:test";

import { createToolRegistry } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";

import { createFederationRuntime } from "../external-mcp-federation-runtime.js";
import type { AttachFederatedMcpToolsParams } from "../mcp-federation/bootstrap.js";
import type { AttachFederatedToolsResult } from "@jini-ai/mcp/federation";
import { InMemoryMcpSession } from "../mcp-federation/adapter.memory.js";
import { FEDERATED_CONNECTION_DEFAULTS, type ResolvedFederatedConnection } from "@jini-ai/mcp/federation";
import type { FederatedMcpConnectionConfig, McpHttpLaunchSpec } from "@jini-ai/mcp/federation";
import type { FederationDeps } from "../mcp-federation/registrations.js";
import { createAssistantServerFederation } from "#src/server/runtime/composition/modules/assistant-server-federation";
import { serverFederationFixture } from "#src/server/runtime/composition/modules/__tests__/helpers/server-federation-fixture";
import { notifyExternalMcpRosterChanged, onExternalMcpRosterChanged, resetExternalMcpRosterChangeListenersForTests } from "../external-mcp-roster-change.js";
import { ToolAccessLoweringError } from "@jini-ai/core/tool-access-change";

/**
 * @file `external-mcp-federation-runtime.ts` — the one federation runtime both the daemon (S3) and
 * BYOK (S5) will build from, per
 * `ADS-memory/.local-artifacts/design-byok-external-mcp-2026-09-24.md` §2.1 item 2 (S1). `attach` is
 * injected exactly the way `mcp-federation.bootstrap.test.ts` and `mcp-federation.reload.test.ts`
 * inject it, so every assertion here is about THIS module's own start/reload sequencing and cached
 * accounting, never about a real handshake — except the one test (below) that deliberately uses the
 * real `attachFederatedMcpTools` to prove the logger prefix this runtime threads through is
 * byte-identical to what the daemon printed before this file existed.
 */

const FEDERATION_DEPS: FederationDeps = {
  authorize: async () => ({ allowed: true, reason: "matched" }),
  workspaceId: "ws-federation-runtime",
};

test("roster change before first chat admits on the server", async t => {
  resetExternalMcpRosterChangeListenersForTests();
  t.after(resetExternalMcpRosterChangeListenersForTests);
  let connects = 0;
  const { surface, save } = serverFederationFixture({ connect: async () => {
    connects++;
    return new InMemoryMcpSession({ tools: [{ name: "echo", description: "Cold server echo", inputSchema: { type: "object" } }] });
  } });
  const server = createAssistantServerFederation({ toolSurface: surface }, {});
  server.registerRosterListener({}, {});
  await save();
  assert.equal(surface.federation?.started, false);
  await notifyExternalMcpRosterChanged();
  assert.equal(surface.federation?.started, true);
  assert.equal(connects, 1);
  const described = await surface.executeMetaTool({ principal: { id: "owner" }, run: { id: "run" }, call: { name: "describe_tool", input: { id: "mcp__hosted__echo" } } });
  assert.notEqual(described.isError, true, JSON.stringify(described));
  assert.match(JSON.stringify(described), /mcp__hosted__echo/);
});

function connection(connectionId: string): ResolvedFederatedConnection {
  const config: FederatedMcpConnectionConfig = {
    connectionId,
    label: connectionId,
    allowedToolNames: [],
    writeAllowedToolNames: [],
    connectTimeoutMs: FEDERATED_CONNECTION_DEFAULTS.connectTimeoutMs,
    callTimeoutMs: FEDERATED_CONNECTION_DEFAULTS.callTimeoutMs,
    maxResultBytes: FEDERATED_CONNECTION_DEFAULTS.maxResultBytes,
    maxTools: FEDERATED_CONNECTION_DEFAULTS.maxTools,
  };
  const launch: McpHttpLaunchSpec = { url: `https://example.invalid/${connectionId}`, headers: {} };
  return { config, launch };
}

/** Deterministic pause point, matching `mcp-federation.reload.test.ts`'s own helper — no real timer,
 *  so ordering assertions are about the code under test, not about scheduling luck. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Admits every connection handed to it with an empty report — except `"x"`, which comes back with
 *  one `allowlistedButAbsent` drift item, so a reload that admits `"x"` is provably the reload that
 *  makes `refusalPrefix()` change. */
async function admitAllWithDriftOnX(params: AttachFederatedMcpToolsParams): Promise<AttachFederatedToolsResult> {
  // This runtime always passes its resolved roster, including an explicitly empty one.
  assert.ok(params.extraConnections, "the runtime must pass its resolved roster to attach");
  const reports = params.extraConnections.map((c) => ({
    connectionId: c.config.connectionId,
    report: {
      admitted: [],
      refused: [],
      allowlistedButAbsent: c.config.connectionId === "x" ? ["ghost_tool"] : [],
      writeAllowedButNotAllowlisted: [],
    },
    isPreset: false,
  }));
  return { registeredToolIds: [], sessions: [], reports, connectFailures: [] };
}

test("reload() before start() never reads the roster and resolves an empty result", async () => {
  let resolveCalls = 0;
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => {
      resolveCalls += 1;
      return [];
    },
    log: "[test]",
  });

  const result = await runtime.reload();

  assert.deepEqual(result, { newlyAdmittedConnectionIds: [], reports: [], connectFailures: [] });
  assert.equal(resolveCalls, 0, "reload() must not read the roster when start() was never called");
});

test("start() called twice calls attach exactly once — single-flight and idempotent", async () => {
  let attachCalls = 0;
  const entered = deferred<void>();
  const gate = deferred<void>();
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => [],
    log: "[test]",
    attach: async (params) => {
      attachCalls += 1;
      entered.resolve();
      await gate.promise;
      return admitAllWithDriftOnX(params);
    },
  });

  const first = runtime.start();
  await entered.promise;
  const second = runtime.start();
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(attachCalls, 1, "concurrent callers share the pending attachment");
    assert.equal(runtime.started, false);
  } finally {
    gate.resolve();
    await Promise.all([first, second]);
  }
  await runtime.start();

  assert.equal(attachCalls, 1);
  assert.equal(runtime.started, true);
});

test("start() awaits `after` before calling attach", async () => {
  const order: string[] = [];
  const afterGate = deferred<void>();

  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => [],
    after: afterGate.promise.then(() => {
      order.push("after");
    }),
    log: "[test]",
    attach: async (params) => {
      order.push("attach");
      return admitAllWithDriftOnX(params);
    },
  });

  const startPromise = runtime.start();
  afterGate.resolve();
  await startPromise;

  assert.deepEqual(order, ["after", "attach"]);
});

test("a reload that admits a new connection calls onAdmitted once and recomputes refusalPrefix()", async () => {
  const registry = createToolRegistry({});
  let onAdmittedCalls = 0;
  let lastResult: unknown;
  const roster: ResolvedFederatedConnection[] = [];

  const runtime = createFederationRuntime({
    registry,
    deps: FEDERATION_DEPS,
    resolveConnections: async () => [...roster],
    log: "[test]",
    onAdmitted: (result) => {
      onAdmittedCalls += 1;
      lastResult = result;
    },
    attach: admitAllWithDriftOnX,
  });

  await runtime.start();
  const prefixBeforeReload = runtime.refusalPrefix();
  assert.equal(prefixBeforeReload, "", "an empty boot roster reports nothing to withhold");

  roster.push(connection("x"));
  const result = await runtime.reload();

  assert.equal(onAdmittedCalls, 1);
  assert.deepEqual(lastResult, result);
  assert.deepEqual(result.newlyAdmittedConnectionIds, ["x"]);
  assert.notEqual(runtime.refusalPrefix(), prefixBeforeReload, "refusalPrefix() must be recomputed after a non-empty reload");
  assert.ok(runtime.refusalPrefix().includes("'ghost_tool'"), "the new report's drift item must be reflected in the recomputed prefix");
});

test("a no-op reload (nothing new in the roster) never calls onAdmitted", async () => {
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => [],
    log: "[test]",
    onAdmitted: () => {
      throw new Error("onAdmitted must not be called for a no-op reload");
    },
    attach: admitAllWithDriftOnX,
  });

  await runtime.start();
  const result = await runtime.reload();

  assert.deepEqual(result, { newlyAdmittedConnectionIds: [], reports: [], connectFailures: [] });
});

test("the logger prints the daemon's exact byte-identical line, prefixed with the caller's own log tag", async (t) => {
  const logLines: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => {
    logLines.push(args.map(String).join(" "));
  });

  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => [connection("x")],
    log: "[assistant-byok]",
    // No `attach` override — the real `attachFederatedMcpTools` runs, so this proves the runtime's
    // own logger wrapping, not a test double's wording.
    connect: async () => new InMemoryMcpSession({ tools: [] }),
  });

  await runtime.start();

  assert.ok(
    logLines.includes("[assistant-byok] mcp-federation: 'x' registered 0 federated tool(s): (none)"),
    `expected the exact log line; got: ${JSON.stringify(logLines)}`,
  );
});

test("a reload merges its reports onto the boot pass's and never re-admits a boot connection", async () => {
  const roster: ResolvedFederatedConnection[] = [connection("a")];
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => [...roster],
    log: "[test]",
    attach: admitAllWithDriftOnX,
  });

  await runtime.start();
  roster.push(connection("x"));
  const result = await runtime.reload();

  assert.deepEqual(result.newlyAdmittedConnectionIds, ["x"], "the boot connection 'a' must seed the coordinator, not be re-admitted");
  assert.deepEqual(
    runtime.reports().map((entry) => entry.connectionId),
    ["a", "x"],
    "reports() must keep the boot pass's reports alongside the reload's",
  );
});

test("reload() called while start() is in flight waits for the boot pass before settling", async () => {
  const order: string[] = [];
  const afterGate = deferred<void>();
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => [],
    after: afterGate.promise,
    log: "[test]",
    attach: admitAllWithDriftOnX,
  });

  const startPromise = runtime.start().then(() => order.push("start"));
  const reloadPromise = runtime.reload().then(() => order.push("reload"));
  afterGate.resolve();
  await Promise.all([startPromise, reloadPromise]);

  assert.deepEqual(order, ["start", "reload"]);
});

test("the logger prefixes warnings with the caller's own log tag too, and hands the original error to the console sink", async (t) => {
  const warnCalls: unknown[][] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => {
    warnCalls.push(args);
  });
  t.mock.method(console, "log", () => {});
  const failure = new Error("boom");
  failure.stack = "Error: boom\n    at connect fixture";

  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => [connection("x")],
    log: "[assistant-byok]",
    connect: async () => {
      throw failure;
    },
  });

  await runtime.start();

  // Jini logs fixed words as `message` and passes the original error as `{ error }` for the host sink;
  // this console is that sink, so the error is the second console argument (not text folded into the line).
  assert.ok(
    warnCalls.some(([line, cause]) => line === "[assistant-byok] mcp-federation: 'x' failed, continuing without its tools" && cause === failure),
    `expected the fixed warn line with the original error; got: ${JSON.stringify(warnCalls.map(([line]) => line))}`,
  );
});


// ---------------------------------------------------------------------------
// connectFailures() (2026-09-24) — a connection that never reached admission must still be visible
// somewhere other than this process's own stderr; see `bootstrap.ts`'s `AttachFederatedToolsResult
// .connectFailures` and `agent-daemon-server.ts`'s merge into `GET /api/federation/admissions`'s
// `configFailures`.
// ---------------------------------------------------------------------------

test("a connect failure at boot is reported by connectFailures(), with reports() left untouched", async () => {
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => [connection("x")],
    log: "[test]",
    connect: async () => {
      throw new Error("connect timed out after 15000ms");
    },
  });

  await runtime.start();

  assert.deepEqual(runtime.connectFailures(), [{ connectionId: "x", reason: "connect timed out after 15000ms" }]);
  assert.deepEqual(runtime.reports(), [], "a connection that never reached admission must not gain a synthetic report entry");
});

/** Admits every connection EXCEPT those in `failIds`, which come back as a connect failure with a
 *  fixed reason — the connect-failure sibling of `admitAllWithDriftOnX` above. Needed (rather than
 *  the runtime's own `connect` override) because `connect` is a BOOT-pass-only seam — a reload pass
 *  never overrides it (`mcp-federation/reload.ts`'s `runOnePass`) — while `attach` applies to both. */
function attachFailing(failIds: ReadonlySet<string>) {
  return async (params: AttachFederatedMcpToolsParams): Promise<AttachFederatedToolsResult> => {
    const reports: AttachFederatedToolsResult["reports"][number][] = [];
    const connectFailures: AttachFederatedToolsResult["connectFailures"][number][] = [];
    assert.ok(params.extraConnections, "the runtime must pass its resolved roster to attach");
    for (const c of params.extraConnections) {
      if (failIds.has(c.config.connectionId)) {
        connectFailures.push({ connectionId: c.config.connectionId, reason: "boom" });
        continue;
      }
      params.registry.register({
        descriptor: { id: `mcp__${c.config.connectionId}__tool` },
        handler: async () => "ok",
        policy: { authorize: async () => "allow" as const },
      });
      reports.push({
        connectionId: c.config.connectionId,
        report: { admitted: [], refused: [], allowlistedButAbsent: [], writeAllowedButNotAllowlisted: [] },
        isPreset: false,
      });
    }
    return { registeredToolIds: reports.map((r) => `mcp__${r.connectionId}__tool`), sessions: [], reports, connectFailures };
  };
}

test("a reload's own connect failure is merged onto connectFailures() even though nothing was newly admitted", async () => {
  const roster: ResolvedFederatedConnection[] = [];
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => [...roster],
    log: "[test]",
    attach: attachFailing(new Set(["y"])),
  });

  await runtime.start();
  assert.deepEqual(runtime.connectFailures(), []);

  roster.push(connection("y"));
  const result = await runtime.reload();

  assert.deepEqual(result.newlyAdmittedConnectionIds, [], "a connection whose connect failed was never admitted");
  assert.deepEqual(result.connectFailures, [{ connectionId: "y", reason: "boom" }]);
  assert.deepEqual(runtime.connectFailures(), [{ connectionId: "y", reason: "boom" }], "the reload's own connect failure must be merged onto the live accessor");
});

test("a connection that failed at boot and then admits on a reload is no longer listed in connectFailures()", async () => {
  const failIds = new Set(["y"]);
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => [connection("y")],
    log: "[test]",
    attach: attachFailing(failIds),
  });

  await runtime.start();
  assert.deepEqual(runtime.connectFailures(), [{ connectionId: "y", reason: "boom" }]);

  failIds.delete("y");
  const result = await runtime.reload();

  assert.deepEqual(result.newlyAdmittedConnectionIds, ["y"]);
  // A stale entry would put "y" in BOTH `connections` and `configFailures` on the admissions wire
  // (documented as disjoint), and let the BYOK diagnosis blame a connect failure that no longer holds.
  assert.deepEqual(runtime.connectFailures(), [], "an admitted connection must not keep its old connect failure");
});

// ---------------------------------------------------------------------------
// A rejecting boot pass must still SETTLE (2026-09-25) — see
// `ADS-memory/.local-artifacts/handoffs/2026-09-25-mcp-followups.md`. Before this fix, a rejection
// from `resolveConnections()` or `after` left `startPromise` permanently rejected and `started`
// permanently `false`, which made `federated-refusal-diagnosis.ts`'s "still connecting" branch
// answer every `mcp__`-prefixed call forever, even long after the underlying failure was fixed.
// `attachFederatedMcpTools` itself never rejects (`bootstrap.ts`'s own FAIL-OPEN contract) — a
// runtime-level rejection can only come from these two params.
// ---------------------------------------------------------------------------

test("a boot pass whose resolveConnections() rejects still settles: start() resolves and started becomes true, not stuck false forever", async () => {
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => {
      throw new Error("roster read failed");
    },
    log: "[test]",
  });

  assert.equal(runtime.started, false);
  await runtime.start(); // must not reject

  assert.equal(runtime.started, true);
  assert.deepEqual(runtime.reports(), []);
  assert.deepEqual(runtime.connectFailures(), []);
});

test("a boot pass whose 'after' rejects also settles rather than leaving started() false forever", async () => {
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => [],
    after: Promise.reject(new Error("installed-extension registration failed")),
    log: "[test]",
  });

  await runtime.start(); // must not reject

  assert.equal(runtime.started, true);
});

test("a failed boot pass logs the underlying error instead of swallowing it silently", async (t) => {
  const warnLines: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => {
    warnLines.push(args.map(String).join(" "));
  });

  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => {
      throw new Error("roster read failed");
    },
    log: "[assistant-byok]",
  });

  await runtime.start();

  assert.ok(
    warnLines.some((line) => line.includes("[assistant-byok]") && line.includes("roster read failed")),
    `expected a warn line naming the failure; got: ${JSON.stringify(warnLines)}`,
  );
});

test("reload() after a failed boot resolves an empty no-op result rather than hanging or throwing", async () => {
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => {
      throw new Error("roster read failed");
    },
    log: "[test]",
  });

  await runtime.start();
  const result = await runtime.reload(); // must not hang or reject

  assert.deepEqual(result, { newlyAdmittedConnectionIds: [], reports: [], connectFailures: [] });
});

// ---------------------------------------------------------------------------
// configuredConnectionIds() (2026-09-25) — the boot roster, known as soon as `resolveConnections()`
// resolves, so `federated-refusal-diagnosis.ts` can tell "still connecting" (a real, pending roster
// connection) apart from "never configured" (a hallucinated/stale id) even while `!started`.
// ---------------------------------------------------------------------------

test("configuredConnectionIds() is undefined before resolveConnections() resolves, then the resolved roster's ids once known", async () => {
  const rosterGate = deferred<ResolvedFederatedConnection[]>();
  const attachGate = deferred<AttachFederatedToolsResult>();
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: () => rosterGate.promise,
    log: "[test]",
    attach: async () => attachGate.promise,
  });

  const startPromise = runtime.start();
  assert.equal(runtime.configuredConnectionIds(), undefined, "the roster is not resolved yet");

  rosterGate.resolve([connection("a"), connection("b")]);
  await rosterGate.promise;
  await Promise.resolve(); // let runStart()'s own continuation past `await resolveConnections()` run

  assert.deepEqual(runtime.configuredConnectionIds(), ["a", "b"], "known as soon as the roster resolves, before attach() ever settles");
  assert.equal(runtime.started, false, "attach() has not resolved yet");

  attachGate.resolve({ registeredToolIds: [], sessions: [], reports: [], connectFailures: [] });
  await startPromise;
  assert.equal(runtime.started, true);
});

test("a connection that fails again on every reload is listed once, with its latest reason", async () => {
  let attempts = 0;
  const fail = attachFailing(new Set(["y"]));
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => [connection("y")],
    log: "[test]",
    attach: async (params) => {
      const result = await fail(params);
      attempts++;
      return { ...result, connectFailures: [{ connectionId: "y", reason: `failure-${attempts}` }] };
    },
  });

  await runtime.start();
  await runtime.reload();
  await runtime.reload();

  assert.deepEqual(runtime.connectFailures(), [{ connectionId: "y", reason: "failure-3" }], "repeated failures must replace, not accumulate");
});

test("a boot pass rejecting with a non-Error value logs that raw value and still settles", async (t) => {
  const warnLines: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => {
    warnLines.push(args.map(String).join(" "));
  });
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: () => Promise.reject("roster locked"),
    log: "[assistant-byok]",
  });
  await runtime.start();
  assert.equal(runtime.started, true);
  // why: Jini's federation runtime now keeps the failure out of the line text and hands it to the
  // console logger's error bag, which prints the raw value as its own console argument.
  assert.ok(
    warnLines.includes("[assistant-byok] mcp-federation: boot pass failed, continuing without federated tools roster locked"),
    `expected the exact warn line followed by the raw rejection value; got: ${JSON.stringify(warnLines)}`,
  );
});

test("an installed catalog change invalidates discovery without starting federation early", async () => {
  const events: string[] = [];
  let changed = true;
  const reports: AttachFederatedToolsResult["reports"][] = [];
  const runtime = createFederationRuntime({
    registry: createToolRegistry({}),
    deps: FEDERATION_DEPS,
    resolveConnections: async () => { events.push("read-roster"); return []; },
    beforeReload: async () => { events.push("refresh-installed"); return changed; },
    onAdmitted: result => { events.push("invalidate-discovery"); reports.push(result.reports); },
    log: "[cold-discovery]",
  });

  assert.deepEqual(await runtime.reload(), { newlyAdmittedConnectionIds: [], reports: [], connectFailures: [] });
  assert.equal(runtime.started, false);
  assert.deepEqual(events, ["refresh-installed", "invalidate-discovery"]);
  assert.deepEqual(reports, [[]]);

  changed = false;
  assert.deepEqual(await runtime.reload(), { newlyAdmittedConnectionIds: [], reports: [], connectFailures: [] });
  assert.deepEqual(events, ["refresh-installed", "invalidate-discovery", "refresh-installed"]);
  assert.deepEqual(reports, [[]]);
});

test("reset detaches both roster listeners and allows a fresh listener under the same key", async t => {
  resetExternalMcpRosterChangeListenersForTests();
  t.after(resetExternalMcpRosterChangeListenersForTests);
  const delivered: string[] = [];
  onExternalMcpRosterChanged({ key: "byok", listener: async () => { delivered.push("old byok"); } });
  onExternalMcpRosterChanged({ key: "daemon", listener: async () => { delivered.push("old daemon"); } });
  await notifyExternalMcpRosterChanged();
  assert.deepEqual([...delivered].sort(), ["old byok", "old daemon"]);

  resetExternalMcpRosterChangeListenersForTests();
  await notifyExternalMcpRosterChanged();
  assert.deepEqual([...delivered].sort(), ["old byok", "old daemon"]);

  onExternalMcpRosterChanged({ key: "byok", listener: async () => { delivered.push("new byok"); } });
  await notifyExternalMcpRosterChanged();
  assert.deepEqual([...delivered].sort(), ["new byok", "old byok", "old daemon"]);
});

test("a failed roster lowering rejects with the host error and a replacement listener can recover", async t => {
  resetExternalMcpRosterChangeListenersForTests();
  t.after(resetExternalMcpRosterChangeListenersForTests);
  const changes: unknown[] = [];
  const lowered = { serverIds: ["mail"] };
  onExternalMcpRosterChanged({ key: "daemon", listener: async change => {
    changes.push(change);
    throw new Error("private-transport-failure");
  } });
  await assert.rejects(notifyExternalMcpRosterChanged({ lowered }), error => {
    assert.ok(error instanceof ToolAccessLoweringError);
    assert.equal(error.message.includes("private-transport-failure"), false);
    return true;
  });
  assert.deepEqual(changes, [lowered]);
  onExternalMcpRosterChanged({ key: "daemon", listener: async change => { changes.push(change); } });
  await notifyExternalMcpRosterChanged({ lowered });
  assert.deepEqual(changes, [lowered, lowered]);
});

test("boot admits an executable tool into the caller's registry without reconnecting on a second start", async () => {
  const registry = createToolRegistry({});
  const resolved = connection("callable");
  const session = new InMemoryMcpSession({ tools: [{ name: "echo", inputSchema: { type: "object" } }] });
  const connected: ResolvedFederatedConnection[] = [];
  const runtime = createFederationRuntime({
    registry, deps: FEDERATION_DEPS, log: "[callable]",
    resolveConnections: async () => [{ ...resolved, config: {
      ...resolved.config, allowedToolNames: ["echo"], readOnlyRemoteNames: new Set(["echo"]),
    } }],
    connect: async value => { connected.push(value); return session; },
  });

  await runtime.start();
  await runtime.start();
  assert.deepEqual(registry.list({}).map(tool => tool.id), ["mcp__callable__echo"]);
  assert.equal(connected.length, 1);
  assert.deepEqual(connected[0]!.launch, { url: "https://example.invalid/callable", headers: {} });
  const result = await createToolExecutor({ registry }).execute({
    principal: { id: "owner" }, run: { id: "run-callable" }, toolId: "mcp__callable__echo", input: { message: "hello" },
  });
  assert.equal(result.status, "completed");
  assert.deepEqual(session.calls, [{ name: "echo", arguments: { message: "hello" } }]);
  assert.deepEqual(runtime.connectFailures(), []);
});
