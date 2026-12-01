import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { resolveMcpJsonInjection, type BridgeRuntime } from "../mcp-injection.js";

// Located independently of the code under test: walk from this file to the repo's own
// node_modules link rather than going through `require.resolve`.
const SERVE_JS = realpathSync(
  fileURLToPath(new URL("../../../../../node_modules/@jini-ai/mcp/dist/bin/serve.js", import.meta.url)),
);
const DAEMON_URL = "http://127.0.0.1:4242";
const mintStub = (runId: string): string => `minted-for-${runId}`;

// Inside the packaged app `execPath` is the Tovu Electron binary. Without
// ELECTRON_RUN_AS_NODE it boots as a GUI app, never speaks MCP, and every run gets zero Tovu tools.
test("under Electron, launches the bridge with the app binary and ELECTRON_RUN_AS_NODE=1", () => {
  const injection = resolveMcpJsonInjection({ daemonUrl: DAEMON_URL, mintRunCredential: mintStub }, { runtime: {
    execPath: "/Applications/Tovu.app/Contents/MacOS/Tovu",
    electronVersion: "33.2.0",
    env: {},
  } });

  assert.equal(injection.command, "/Applications/Tovu.app/Contents/MacOS/Tovu");
  assert.deepEqual(injection.args, [SERVE_JS]);
  assert.deepEqual(injection.env, { ELECTRON_RUN_AS_NODE: "1" });
  assert.equal(injection.daemonUrl, DAEMON_URL);
});

test("treats an inherited ELECTRON_RUN_AS_NODE as Electron even without process.versions.electron", () => {
  const injection = resolveMcpJsonInjection({ daemonUrl: DAEMON_URL, mintRunCredential: mintStub }, { runtime: {
    execPath: "/Applications/Tovu.app/Contents/MacOS/Tovu",
    electronVersion: undefined,
    env: { ELECTRON_RUN_AS_NODE: "1" },
  } });

  assert.deepEqual(injection.env, { ELECTRON_RUN_AS_NODE: "1" });
});

test("under plain Node, launches the bridge with node and adds no env", () => {
  const injection = resolveMcpJsonInjection({ daemonUrl: DAEMON_URL, mintRunCredential: mintStub }, { runtime: {
    execPath: "/usr/local/bin/node",
    electronVersion: undefined,
    env: { PATH: "/usr/bin" },
  } });

  assert.equal(injection.command, "/usr/local/bin/node");
  assert.deepEqual(injection.args, [SERVE_JS]);
  assert.equal(injection.env, undefined);
  assert.equal("env" in injection, false);
});

test("defaults to this process's own runtime", () => {
  const injection = resolveMcpJsonInjection({ daemonUrl: DAEMON_URL, mintRunCredential: mintStub });

  assert.equal(injection.command, process.execPath);
  // The test runner is plain Node.
  assert.equal("env" in injection, false);
});

// Bridge credentials must resolve to the run's principal; a boot-wide proxy token cannot bind a run.
test("hands the bridge the per-run credential minted for that run, never the proxy's boot-wide token", async () => {
  const minted: string[] = [];
  const bootToken = "b".repeat(64);
  const savedEnv = process.env;
  process.env = { ...savedEnv, TOVU_AGENT_DAEMON_TOKEN: bootToken };
  try {
    const injection = resolveMcpJsonInjection({ daemonUrl: DAEMON_URL, mintRunCredential: (runId) => {
      minted.push(runId);
      return `run-token-${runId}`;
    } });
    assert.ok(injection.credential, "stdio injection must expose a per-run credential provider");
    const credential = await injection.credential({ runId: "run-42" });

    assert.equal(credential, "run-token-run-42");
    assert.notEqual(credential, bootToken);
    assert.deepEqual(minted, ["run-42"]);
  } finally {
    process.env = savedEnv;
  }
});


type HttpModule = Awaited<ReturnType<NonNullable<BridgeRuntime["loadHttpMcp"]>>>;

function httpFixture({ capability }: { capability: boolean | undefined }, _optional: Record<string, never> = {}) {
  const assembled: unknown[] = [];
  const hosted: unknown[] = [];
  const sessionModes: unknown[] = [];
  const minted: string[] = [];
  const closed: string[] = [];
  const module: HttpModule = {
    ...(capability === undefined ? {} : { MCP_HTTP_SESSION_MODE_SUPPORTED: capability }),
    assembleRunToolHost: async (input, options) => {
      assembled.push({ runId: input.runId, url: await input.resolveBaseUrl(), options });
      return { required: { name: "test", version: "1", tools: [], resolveBaseUrl: input.resolveBaseUrl }, options: {} };
    },
    startMcpHttpToolServer: async (input, options) => {
      const index = hosted.length;
      hosted.push({ input, options });
      assert.ok(options, "the listener must receive session and warning options");
      sessionModes.push(options.sessionMode);
      assert.ok(options.warn, "the host must wire listener warnings");
      options.warn("test listener closed");
      return { url: `http://127.0.0.1:${9000 + index}/mcp`, token: `listener-only-${index}`,
        close: async () => { closed.push(`listener-${index}`); } };
    },
  };
  return { module, assembled, hosted, sessionModes, minted, closed, mintRunCredential: (runId: string) => {
    minted.push(runId);
    return `minted-for-${runId}`;
  } };
}

test("HTTP preparation requires sessions and receives only run-scoped inputs", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  const fixture = httpFixture({ capability: true });
  const injection = resolveMcpJsonInjection({ daemonUrl: DAEMON_URL, mintRunCredential: fixture.mintRunCredential }, { runtime: {
    execPath: "/node", electronVersion: undefined, env: { TOVU_AGENT_DAEMON_TOKEN: "boot-secret" },
    loadHttpMcp: async () => fixture.module,
  } });
  const endpoint = await injection.prepareHttp!({ runId: "run-42" }, { messageRelayNonce: "a".repeat(48), startupToolIds: ['site_guide'], diagnosticToolIds: ['registered'] });
  assert.equal(endpoint.token, "listener-only-0");
  assert.equal(endpoint.url, "http://127.0.0.1:9000/mcp");
  assert.deepEqual(fixture.assembled, [{ runId: "run-42", url: DAEMON_URL, options: {
    credential: "minted-for-run-42", messageRelayNonce: "a".repeat(48), startupToolIds: ['site_guide'], diagnosticToolIds: ['registered'],
  } }]);
  assert.deepEqual(fixture.sessionModes, [true]);
  assert.deepEqual(fixture.minted, ["run-42"]);
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [["[assistant-mcp] test listener closed"]]);
  assert.equal(JSON.stringify(fixture.hosted).includes("boot-secret"), false);
  assert.equal(JSON.stringify(endpoint).includes("minted-for"), false);
  assert.deepEqual(fixture.closed, []);
  await endpoint.close({});
  assert.deepEqual(fixture.closed, ["listener-0"]);
});

test("unavailable HTTP support preserves stdio delivery", async () => {
  const injection = resolveMcpJsonInjection({ daemonUrl: DAEMON_URL, mintRunCredential: mintStub }, { runtime: {
    execPath: "/node", electronVersion: undefined, env: {},
    loadHttpMcp: async () => { throw new Error("module unavailable"); },
  } });
  await assert.rejects(injection.prepareHttp!({ runId: "run-42" }), /module unavailable/);
  assert.equal(injection.command, "/node");
  assert.deepEqual(injection.args, [SERVE_JS]);
  assert.equal(await injection.credential!({ runId: "run-42" }), "minted-for-run-42");
});

for (const capability of [undefined, false]) {
  test(`HTTP session capability ${String(capability)} refuses preparation before minting, assembly or hosting`, async () => {
    const fixture = httpFixture({ capability });
    const injection = resolveMcpJsonInjection({ daemonUrl: DAEMON_URL, mintRunCredential: fixture.mintRunCredential }, { runtime: {
      execPath: "/node", electronVersion: undefined, env: {}, loadHttpMcp: async () => fixture.module,
    } });
    await assert.rejects(injection.prepareHttp!({ runId: "run-42" }), { message: "MCP HTTP session support unavailable" });
    assert.deepEqual(fixture.minted, []);
    assert.deepEqual(fixture.assembled, []);
    assert.deepEqual(fixture.hosted, []);
    assert.equal(injection.command, "/node");
    assert.deepEqual(injection.args, [SERVE_JS]);
  });
}

test("HTTP preparation without options mints independently for each run and returns each listener's cleanup", async t => {
  t.mock.method(console, "warn", () => {});
  const fixture = httpFixture({ capability: true });
  const injection = resolveMcpJsonInjection({ daemonUrl: DAEMON_URL, mintRunCredential: fixture.mintRunCredential }, { runtime: {
    execPath: "/node", electronVersion: undefined, env: {}, loadHttpMcp: async () => fixture.module,
  } });
  const first = await injection.prepareHttp!({ runId: "run-a" });
  const second = await injection.prepareHttp!({ runId: "run-b" });
  assert.deepEqual([first.url, second.url], ["http://127.0.0.1:9000/mcp", "http://127.0.0.1:9001/mcp"]);
  assert.deepEqual([first.token, second.token], ["listener-only-0", "listener-only-1"]);
  assert.deepEqual(fixture.minted, ["run-a", "run-b"]);
  assert.deepEqual(fixture.assembled, [
    { runId: "run-a", url: DAEMON_URL, options: { credential: "minted-for-run-a" } },
    { runId: "run-b", url: DAEMON_URL, options: { credential: "minted-for-run-b" } },
  ]);
  assert.deepEqual(fixture.sessionModes, [true, true]);
  assert.deepEqual(fixture.closed, []);
  await first.close({});
  assert.deepEqual(fixture.closed, ["listener-0"]);
  await second.close({});
  assert.deepEqual(fixture.closed, ["listener-0", "listener-1"]);
});
