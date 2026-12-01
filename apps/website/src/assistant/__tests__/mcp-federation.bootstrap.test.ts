import assert from "node:assert/strict";
import test from "node:test";

import { createToolRegistry, type ToolRegistration, type ToolRegistry } from "@jini-ai/core";

import type { FederationDeps } from "../mcp-federation/registrations.js";
import { FEDERATED_CONNECTION_DEFAULTS, type ResolvedFederatedConnection } from "@jini-ai/mcp/federation";
import { InMemoryMcpSession, ScriptedMcpStdioChannel } from "../mcp-federation/adapter.memory.js";
import { McpLaunchUnavailableError, type McpStdioLaunchResolver, type ResolvedStdioLaunch } from "@jini-ai/mcp/federation/stdio";
import type {
  FederatedCallTarget,
  FederatedMcpConnectionConfig,
  McpHttpLaunchSpec,
  McpStdioChannel,
  McpStdioLaunchSpec,
} from "@jini-ai/mcp/federation";

/**
 * Host bootstrap contracts: preset origin, isolated connection failures, launch resolution before
 * spawn, and console error identity. Canonical transport timeout policy is tested in Jini.
 * These tests inject session/channel ports; no module under test is replaced.
 */

const WORKSPACE_ID = "ws-timeouts";
const authorize: FederationDeps["authorize"] = async () => ({ allowed: true, reason: "matched" });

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


function fakeRegistry(): ToolRegistry & { registered: ToolRegistration[] } {
  const registry = createToolRegistry({});
  const registered: ToolRegistration[] = [];
  const register = registry.register;
  // Keep the original registry identity: Jini stores registration scopes in a WeakMap.
  return Object.assign(registry, { registered, register(registration: ToolRegistration) {
    register(registration);
    registered.push(registration);
  } });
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
      authorize,
      workspaceId: WORKSPACE_ID,
      assertConnectionUsable: (_connectionId: string, call: FederatedCallTarget) => {
        seenOrigins.push(call.origin);
      },
    },
    connections: [{ config, launch: HTTP_LAUNCH }],
    connect: async () => new InMemoryMcpSession({
      tools: [{ name: "ping", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }],
    }),
  });

  assert.equal(registry.registered.length, 1, "the fixture's one allowlisted tool should have registered");
  const registration = registry.registered[0]!;
  await registration.handler({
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

  const okSession = new InMemoryMcpSession({
    tools: [{ name: "ping", inputSchema: { type: "object", properties: {} } }],
  });

  const { messages, errors, logger } = collectingLogger();
  const registry = fakeRegistry();

  const result = await attachFederatedMcpTools({
    registry,
    deps: { authorize, workspaceId: WORKSPACE_ID },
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
    deps: { authorize, workspaceId: WORKSPACE_ID },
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
    const channel = new ScriptedMcpStdioChannel({ respond: () => {
      channel.fail({ reason: "vendor exited during startup" });
    } });
    return channel;
  };
  const { logger } = collectingLogger();
  const connect = createDefaultConnect({ resolver: { resolve: () => resolved } }, { spawnChannel: closingChannel, logger });
  await assert.rejects(connect({ config: { ...CONFIG, connectionId: "closing-vendor" }, launch: { command: "vendor-mcp", args: ["--stdio"], env: {} } }), /vendor exited during startup/);
  assert.deepEqual(spawned, [resolved], "the resolver's launch, not the raw spec, is what gets spawned");
});

test("attachFederatedMcpTools without a logger reports through the console with the agent-daemon prefix", async (t) => {
  const { attachFederatedMcpTools } = await import("../mcp-federation/bootstrap.js");
  const logged: string[] = [];
  const warned: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logged.push(args.map(String).join(" ")); });
  t.mock.method(console, "warn", (...args: unknown[]) => { warned.push(args.map(String).join(" ")); });
  const deps = { authorize, workspaceId: WORKSPACE_ID };

  const ok = await attachFederatedMcpTools({
    registry: fakeRegistry(), deps, connections: [], extraConnections: [{ config: { ...CONFIG, allowedToolNames: ["ping"] }, launch: HTTP_LAUNCH }],
    connect: async () => new InMemoryMcpSession({
      tools: [{ name: "ping", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }],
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
