import assert from "node:assert/strict";
import test from "node:test";

import type { ToolDescriptor, ToolRegistration, ToolRegistry } from "@jini-ai/core";
import { ScriptedMcpStdioChannel } from "../mcp-federation/adapter.memory.js";

import { FEDERATED_CONNECTION_DEFAULTS, type ResolvedFederatedConnection } from "@jini-ai/mcp/federation";
import { McpLaunchUnavailableError, type McpStdioLaunchResolver, type ResolvedStdioLaunch } from "@jini-ai/mcp/federation/stdio";
import type {
  FederatedCallTarget,
  FederatedMcpConnectionConfig,
  McpHttpLaunchSpec,
  McpSessionPort,
  McpStdioChannel,
  McpStdioLaunchSpec,
} from "@jini-ai/mcp/federation";

/**
 * @file `bootstrap.ts`'s `defaultConnect` — the production session factory `attachFederatedMcpTools`
 * falls back to when no `connect` override is injected — must give the HOSTED (HTTP) transport
 * `callTimeoutMs` as its per-request bound, the same as the stdio arm 25 lines below it.
 *
 * `adapter.http.ts`'s `requestTimeoutMs` is not a handshake-only bound: `McpHttpSession.send` (via
 * `postWithTimeout`) applies it to EVERY request the session ever makes, `initialize` included but
 * not exclusively — `callTool` uses the exact same field. So whatever `defaultConnect` hands it
 * becomes the ceiling on every hosted federated tool call for the life of the connection, not just
 * the handshake. Handing it `connectTimeoutMs` (60s as of 2026-09-25, owner decision — was 15s)
 * instead of `callTimeoutMs` (30s) would therefore make `callTimeoutMs` dead configuration on this
 * transport regardless of which of the two is numerically larger — concretely, a `sync:true` poll
 * that legitimately takes ~45s would incorrectly succeed under this bug (bounded by 60s) instead of
 * correctly timing out at the configured 30s. The stdio arm gets this right:
 * `connectMcpStdioSession` is handed `callTimeoutMs` as its `requestTimeoutMs`, and
 * `connectTimeoutMs` bounds only the outer `spawn` race that has nothing to do with any one request.
 *
 * `defaultConnect` is private and not injectable (unlike `attachFederatedMcpTools`'s own `connect`
 * parameter, which every OTHER test in this subtree uses instead), so this exercises it the only way
 * available without a live remote: mock `adapter.http.ts`'s exported `connectMcpHttpSession` — the
 * one call `defaultConnect` makes — via `--experimental-test-module-mocks`, and assert what it was
 * constructed with. Same technique, same ordering requirement (the mock must be registered before
 * anything else in this process imports the module), as
 * `server/inbound/admin-http/routes/assistant/__tests__/test-agent-mock-module.test.ts`.
 */

const WORKSPACE_ID = "ws-timeouts";

const CONFIG: FederatedMcpConnectionConfig = {
  connectionId: "hosted-vendor",
  label: "Hosted Vendor",
  allowedToolNames: [],
  writeAllowedToolNames: [],
  connectTimeoutMs: FEDERATED_CONNECTION_DEFAULTS.connectTimeoutMs,
  callTimeoutMs: FEDERATED_CONNECTION_DEFAULTS.callTimeoutMs,
  maxResultBytes: FEDERATED_CONNECTION_DEFAULTS.maxResultBytes,
  maxTools: FEDERATED_CONNECTION_DEFAULTS.maxTools,
};

const HTTP_LAUNCH: McpHttpLaunchSpec = { url: "https://example.invalid/mcp", headers: {} };

const HTTP_CONNECTION: ResolvedFederatedConnection = { config: CONFIG, launch: HTTP_LAUNCH };

function fakeSession(): McpSessionPort {
  return {
    listTools: async () => [],
    callTool: async () => ({ content: [] }),
    close: async () => undefined,
  };
}

function fakeRegistry(): ToolRegistry & { registered: ToolRegistration[] } {
  const registered: ToolRegistration[] = [];
  const descriptors: ToolDescriptor[] = [];
  return {
    registered,
    register(registration) {
      registered.push(registration);
      descriptors.push(registration.descriptor);
    },
    has: ({ toolId }: { toolId: string }) => descriptors.some((descriptor) => descriptor.id === toolId),
    list: () => descriptors,
  };
}

// Transport timeout policy coverage: Jini/packages/mcp/src/federation/__tests__/mcp-federation.bootstrap.test.ts.

test("attachFederatedMcpTools stamps preset connections with a preset origin, for external-mcp-revocation.ts's roster/preset split", async () => {
  const { attachFederatedMcpTools } = await import("../mcp-federation/bootstrap.js");
  const seenOrigins: (FederatedCallTarget["origin"] | undefined)[] = [];
  const config: FederatedMcpConnectionConfig = { ...CONFIG, allowedToolNames: ["ping"] };
  const registry = fakeRegistry();

  await attachFederatedMcpTools({
    registry,
    deps: {
      authorize: async () => ({ allowed: true, reason: "matched" }),
      workspaceId: WORKSPACE_ID,
      assertConnectionUsable: (_connectionId: string, call: FederatedCallTarget) => {
        seenOrigins.push(call.origin);
      },
    },
    connections: [{ config, launch: HTTP_LAUNCH }],
    connect: async () => ({
      // Server-marked read-only, so the call runs without a G3 card — this case is only about origin.
      listTools: async () => [{ name: "ping", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }],
      callTool: async () => ({ content: [] }),
      close: async () => undefined,
    }),
  });

  assert.equal(registry.registered.length, 1, "the fixture's one allowlisted tool should have registered");
  await registry.registered[0]?.handler({
    executionId: "exec-1",
    principal: { id: "p1" },
    run: { id: "run-1" },
    input: {},
    signal: new AbortController().signal,
  });

  assert.deepEqual(seenOrigins, [{ kind: "preset" }]);
});

// ---------------------------------------------------------------------------
// `createDefaultConnect` — S2 of the desktop-npx plan: `resolveFederationAttachInputs`'s default
// `connect` now runs every stdio launch through an injected `McpStdioLaunchResolver` BEFORE
// spawning anything. A resolver that throws `McpLaunchUnavailableError` (the desktop resolver's
// contract for "uvx"/"docker"/an unresolvable bare command, per `stdio-launch-resolver.ts`) must
// become this connection's own connect failure — logged and stepped over by the existing fail-open
// loop in `attachOneFederatedConnection`, exactly like a real spawn failure — and must never reach
// `spawnMcpStdioChannel` at all. `createDefaultConnect` is exported for exactly this: a fake
// `spawnChannel` lets this be asserted without a real child process.
// ---------------------------------------------------------------------------

function collectingLogger() {
  const messages: string[] = [];
  // Jini logs fixed words as `message` and hands the original error as `{ error }` for the host sink.
  const errors: unknown[] = [];
  const keep = ({ error }: { error?: unknown }) => { if (error !== undefined) errors.push(error); };
  return { messages, errors, logger: {
    info: ({ message }: { message: string }, optional: { error?: unknown } = {}) => { messages.push(`info:${message}`); keep(optional); },
    warn: ({ message }: { message: string }, optional: { error?: unknown } = {}) => { messages.push(`warn:${message}`); keep(optional); },
  } };
}

const UVX_UNAVAILABLE_MESSAGE =
  'This server needs "uvx" (from uv), which isn\'t installed on this computer. Tovu includes ' +
  "Node.js (node, npm, npx) but not uv. Install uv from https://docs.astral.sh/uv/ and restart Tovu.";

const UVX_LAUNCH: McpStdioLaunchSpec = { command: "uvx", args: ["some-package"], env: {} };

const UVX_CONFIG: FederatedMcpConnectionConfig = { ...CONFIG, connectionId: "uvx-vendor", allowedToolNames: [] };
const OK_CONFIG: FederatedMcpConnectionConfig = { ...CONFIG, connectionId: "ok-vendor", allowedToolNames: ["ping"] };

test("createDefaultConnect: a stdioLaunchResolver that throws McpLaunchUnavailableError prevents any spawn and is reported through logger.warn", async () => {
  const { attachFederatedMcpTools, createDefaultConnect } = await import("../mcp-federation/bootstrap.js");

  let spawnCalls = 0;
  const failure = new McpLaunchUnavailableError({ message: UVX_UNAVAILABLE_MESSAGE });
  failure.stack = `McpLaunchUnavailableError: ${UVX_UNAVAILABLE_MESSAGE}\n    at resolver fixture`;
  const throwingResolver: McpStdioLaunchResolver = {
    resolve(): ResolvedStdioLaunch {
      throw failure;
    },
  };
  const fakeSpawnChannel = (): McpStdioChannel => {
    spawnCalls += 1;
    throw new Error("spawnChannel must not be called — the resolver must throw before any spawn");
  };
  const uvxConnect = createDefaultConnect({ resolver: throwingResolver }, { spawnChannel: fakeSpawnChannel });

  const okSession: McpSessionPort = {
    listTools: async () => [{ name: "ping", inputSchema: { type: "object", properties: {} } }],
    callTool: async () => ({ content: [] }),
    close: async () => undefined,
  };

  const { messages, errors, logger } = collectingLogger();
  const registry = fakeRegistry();

  const result = await attachFederatedMcpTools({
    registry,
    deps: { authorize: async () => ({ allowed: true, reason: "matched" }), workspaceId: WORKSPACE_ID },
    connections: [
      { config: UVX_CONFIG, launch: UVX_LAUNCH },
      { config: OK_CONFIG, launch: HTTP_LAUNCH },
    ],
    logger,
    // A single dispatcher standing in for `resolveFederationAttachInputs`'s own default: the uvx
    // connection goes through the real `createDefaultConnect` + resolver + fake spawnChannel wiring
    // under test; the other connection just proves one connection's resolver failure does not stop
    // the loop from reaching the next one (the existing fail-open behaviour, unaffected by S2).
    connect: async (connection) => (connection.config.connectionId === UVX_CONFIG.connectionId ? uvxConnect(connection) : okSession),
  });

  assert.equal(spawnCalls, 0, "the resolver's throw must prevent any spawn from ever happening");
  assert.ok(
    messages.includes(`warn:mcp-federation: '${UVX_CONFIG.connectionId}' failed, continuing without its tools`),
    `expected the fixed warn line; got ${JSON.stringify(messages)}`,
  );
  assert.ok(errors.includes(failure), "the resolver's own error object reaches the logger's host-sink argument");
  assert.equal(registry.registered.length, 1, "the other connection must still attach and register its tool");
  assert.deepEqual(result.registeredToolIds, ["mcp__ok-vendor__ping"]);
  // Operator-facing admissions read connectFailures; logger warnings alone do not reach them.
  assert.deepEqual(result.connectFailures, [{ connectionId: UVX_CONFIG.connectionId, reason: UVX_UNAVAILABLE_MESSAGE }]);
  assert.deepEqual(
    result.reports.map((entry) => entry.connectionId),
    ["ok-vendor"],
    "the failed connection must still contribute no report entry — connectFailures is a SEPARATE list, not a synthetic report",
  );
});

test("a connect timeout produces a human-readable connectFailures entry with no report entry, for the connection admin admissions must surface", async () => {
  const { attachFederatedMcpTools } = await import("../mcp-federation/bootstrap.js");
  const registry = fakeRegistry();
  const timeoutMessage = "connect timed out after 15000ms";

  const result = await attachFederatedMcpTools({
    registry,
    deps: { authorize: async () => ({ allowed: true, reason: "matched" }), workspaceId: WORKSPACE_ID },
    connections: [{ config: { ...CONFIG, connectionId: "namecom" }, launch: HTTP_LAUNCH }],
    connect: async () => {
      throw new Error(timeoutMessage);
    },
  });

  assert.deepEqual(result.reports, []);
  assert.deepEqual(result.connectFailures, [{ connectionId: "namecom", reason: timeoutMessage }]);
});

test("createDefaultConnect: a resolved stdio launch is handed to the injected spawnChannel, and a channel that closes fails only that connection", async () => {
  const { createDefaultConnect } = await import("../mcp-federation/bootstrap.js");
  const resolved: ResolvedStdioLaunch = { command: "/opt/tools/vendor-mcp", args: ["--stdio"], env: {}, launchEnv: {} };
  const spawned: ResolvedStdioLaunch[] = [];
  const closingChannel = (launch: ResolvedStdioLaunch): McpStdioChannel => {
    spawned.push(launch);
    let onClose: ((required: { reason: string }) => void) | undefined;
    return {
      send: () => { onClose?.({ reason: "vendor exited during startup" }); },
      onMessage: () => undefined,
      onClose: ({ listener }) => { onClose = listener; },
      close: () => undefined,
    };
  };
  const { logger } = collectingLogger();
  const connect = createDefaultConnect({ resolver: { resolve: () => resolved } }, { spawnChannel: closingChannel, logger });
  await assert.rejects(connect({ config: { ...CONFIG, connectionId: "closing-vendor" }, launch: { command: "vendor-mcp", args: ["--stdio"], env: {} } }));
  assert.deepEqual(spawned, [resolved], "the resolver's launch, not the raw spec, is what gets spawned");
});

test("attachFederatedMcpTools without a logger reports through the console with the agent-daemon prefix", async (t) => {
  const { attachFederatedMcpTools } = await import("../mcp-federation/bootstrap.js");
  const logged: string[] = [];
  const warned: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logged.push(args.map(String).join(" ")); });
  t.mock.method(console, "warn", (...args: unknown[]) => { warned.push(args.map(String).join(" ")); });
  const deps = { authorize: async () => ({ allowed: true, reason: "matched" }), workspaceId: WORKSPACE_ID };

  const ok = await attachFederatedMcpTools({
    registry: fakeRegistry(), deps, connections: [], extraConnections: [{ config: { ...CONFIG, allowedToolNames: ["ping"] }, launch: HTTP_LAUNCH }],
    connect: async () => ({
      listTools: async () => [{ name: "ping", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }],
      callTool: async () => ({ content: [] }),
      close: async () => undefined,
    }),
  });
  const failed = await attachFederatedMcpTools({
    registry: fakeRegistry(), deps, connections: [], extraConnections: [HTTP_CONNECTION],
    connect: async () => { throw new Error("vendor unreachable"); },
  });

  assert.equal(ok.connectFailures.length, 0);
  assert.equal(failed.connectFailures.length, 1);
  assert.ok(logged.length + warned.length > 0, "the default logger wrote something");
  for (const line of [...logged, ...warned]) assert.match(line, /^\[agent-daemon\] /);
  assert.ok(warned.some((line) => line.includes("hosted-vendor")), `the failed connection is named in a warning; got ${JSON.stringify(warned)}`);
});

test("the console logger preserves message prefixes and original causes on both levels", async t => {
  const { createFederationConsoleLogger } = await import("../mcp-federation/bootstrap.js");
  const logged = t.mock.method(console, "log", () => {});
  const warned = t.mock.method(console, "warn", () => {});
  const logger = createFederationConsoleLogger({ prefix: "[host-log]" });
  const failure = new Error("transport unavailable");
  logger.info({ message: "ready" });
  logger.info({ message: "recovered" }, { error: failure });
  logger.warn({ message: "refused" });
  logger.warn({ message: "offline" }, { error: failure });
  assert.deepEqual(logged.mock.calls.map(call => call.arguments), [
    ["[host-log] ready"], ["[host-log] recovered", failure],
  ]);
  assert.deepEqual(warned.mock.calls.map(call => call.arguments), [
    ["[host-log] refused"], ["[host-log] offline", failure],
  ]);
});

test("createDefaultConnect forwards a resolver warning once across successful stdio sessions", async t => {
  const { createDefaultConnect, createFederationConsoleLogger } = await import("../mcp-federation/bootstrap.js");
  const warning = "The configured toolchain is incomplete; using the explicitly permitted PATH fallback.";
  const resolved: ResolvedStdioLaunch = { command: "vendor-mcp", args: ["--stdio"], env: {}, launchEnv: {}, warning };
  const warnings: unknown[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args); });
  const channels: ScriptedMcpStdioChannel[] = [];
  const launches: ResolvedStdioLaunch[] = [];
  const connect = createDefaultConnect({ resolver: { resolve: ({ spec }) => {
    assert.deepEqual(spec, { command: "raw-vendor", args: [], env: {} });
    return resolved;
  } } }, {
    logger: createFederationConsoleLogger({ prefix: "[resolver-policy]" }),
    spawnChannel: launch => {
      launches.push(launch);
      const channel = new ScriptedMcpStdioChannel({ respond: message => {
        if (message.method === "initialize") return { jsonrpc: "2.0", id: message.id, result: {
          protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fixture", version: "1" },
        } };
        assert.equal(message.method, "notifications/initialized");
        assert.equal(message.id, undefined);
        return undefined;
      } });
      channels.push(channel);
      return channel;
    },
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const session = await connect({ config: CONFIG, launch: { command: "raw-vendor", args: [], env: {} } });
    await session.close({});
  }
  assert.deepEqual(warnings, [[`[resolver-policy] ${warning}`]]);
  assert.deepEqual(launches, [resolved, resolved]);
  assert.deepEqual(channels.map(channel => channel.closedReason), ["closed by Tovu", "closed by Tovu"]);
  assert.deepEqual(channels.map(channel => channel.sent[0]?.params?.clientInfo), [
    { name: "tovu-assistant", version: "0.1.0" }, { name: "tovu-assistant", version: "0.1.0" },
  ]);
});
