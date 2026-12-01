/**
 * Launches the jini MCP bridge the way a desktop run really does and requires it to answer MCP
 * `initialize`. This is the check that would have caught the 2026-10-01 incident, where
 * the packaged app's bridge never answered and every run had zero Tovu tools.
 *
 * The real chain: `resolveMcpJsonInjection` (this host) → Jini's `buildMcpJsonServerEntry` (the
 * `.mcp.json` entry) → Claude Code spawns `command args` with ITS env plus the entry's `env`. Claude
 * Code's env is Jini's deny-by-default baseline, so an `ELECTRON_RUN_AS_NODE` this process has never
 * reaches the bridge unless the entry carries it. The bridge env below is built the same way.
 *
 * The packaged-app stand-in is a simulation, said plainly: a packaged Electron app ignores a script
 * argument and boots its own GUI unless `ELECTRON_RUN_AS_NODE` is set. The dev `electron` binary in
 * `apps/desktop/node_modules` cannot show that, because with no bundled app it runs the script
 * argument as its main process, which happens to answer MCP. So the stand-in reproduces the packaged
 * dispatch (flag set: run as Node; flag unset: Chromium-style startup noise, never reads stdin), and
 * a second test runs the real Electron binary with the entry's env to confirm the flag-set half.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { buildMcpJsonServerEntry } from "@jini-ai/daemon";

import { resolveMcpJsonInjection } from "../mcp-injection.js";

// The injection, entry builder and bridge server define no 5 s startup contract. This checks a
// reply, not startup latency: allow 60 s for cold Electron/module loading under shared test load.
// Keep a finite watchdog so the original GUI-mode/no-stdin regression still fails instead of hanging.
const INIT_WATCHDOG_MS = 60_000;
// Jini's BASELINE_AGENT_ENV_KEYS subset that exists on this machine: what Claude Code itself runs with.
const CLI_BASELINE_KEYS = ["PATH", "HOME", "TMPDIR", "SHELL", "LANG", "USER"] as const;

function cliBaselineEnv({ source }: { source: Readonly<Record<string, string | undefined>> }, _options = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of CLI_BASELINE_KEYS) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

interface BridgeProbeChild {
  stdout: { on(event: "data", listener: (chunk: Buffer) => void): unknown };
  stdin: { write(message: string): unknown };
  on(event: "error", listener: () => void): unknown;
  once(event: "close", listener: () => void): unknown;
  kill(signal: "SIGKILL"): unknown;
}

interface BridgeProbeLaunch { command: string; args: readonly string[]; env: Record<string, string> }

function spawnBridgeProcess({ command, args, env }: BridgeProbeLaunch, _options = {}): BridgeProbeChild {
  return spawn(command, [...args], { env, stdio: ["pipe", "pipe", "pipe"] });
}

/** Spawns the bridge as Claude Code would; resolves with its first stdout line, or null on close/error/watchdog. */
async function initializeReply(
  { command, args, entryEnv }: { command: string; args: readonly string[]; entryEnv: Record<string, string> },
  { spawnBridge = spawnBridgeProcess, baselineEnv = cliBaselineEnv({ source: process.env }) }:
    { spawnBridge?: (required: BridgeProbeLaunch) => BridgeProbeChild; baselineEnv?: Record<string, string> } = {},
): Promise<string | null> {
  const child = spawnBridge({ command, args, env: { ...baselineEnv, ...entryEnv } });
  try {
    return await new Promise<string | null>((resolve) => {
      let out = "";
      const timer = setTimeout(() => resolve(null), INIT_WATCHDOG_MS);
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
        const newline = out.indexOf("\n");
        if (newline !== -1) {
          clearTimeout(timer);
          resolve(out.slice(0, newline));
        }
      });
      child.on("error", () => {
        clearTimeout(timer);
        resolve(null);
      });
      child.once("close", () => {
        clearTimeout(timer);
        resolve(null);
      });
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "bridge-smoke", version: "0" } },
        })}\n`,
      );
    });
  } finally {
    child.kill("SIGKILL");
  }
}

function assertJiniInitializeReply(line: string | null): void {
  assert.notEqual(line, null, `the bridge closed without answering initialize or exceeded the ${INIT_WATCHDOG_MS} ms smoke-test watchdog`);
  const reply = JSON.parse(line as string) as { id?: unknown; result?: { serverInfo?: { name?: unknown } } };
  assert.equal(reply.id, 1);
  assert.equal(reply.result?.serverInfo?.name, "jini-mcp");
}

/** Writes the packaged-app stand-in described in the module doc into `dir`. */
function writePackagedAppStandIn(dir: string): string {
  const path = join(dir, "Tovu");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      'if [ -n "$ELECTRON_RUN_AS_NODE" ]; then',
      `  exec ${JSON.stringify(process.execPath)} "$@"`,
      "fi",
      'echo "[0:0/000000.000000:ERROR:net/cert/internal/trust_store_mac.cc:807] Error parsing certificate" >&2',
      "exec sleep 30",
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

test("a packaged desktop app's bridge answers initialize", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-bridge-smoke-"));
  try {
    const injection = resolveMcpJsonInjection({ daemonUrl: "http://127.0.0.1:9", mintRunCredential: () => "smoke-token" }, { runtime: {
      execPath: writePackagedAppStandIn(dir),
      electronVersion: "43.6.0",
      env: { ELECTRON_RUN_AS_NODE: "1" },
    } });
    const entry = buildMcpJsonServerEntry({ runId: "bridge-smoke", options: injection }, { credential: "smoke-token" });

    assertJiniInitializeReply(await initializeReply({ command: entry.command, args: entry.args, entryEnv: entry.env }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the real Electron binary, given the entry's env, runs the bridge as Node and answers initialize", async (t) => {
  let electronBinary: string;
  try {
    electronBinary = createRequire(new URL("../../../../desktop/package.json", import.meta.url))("electron") as string;
  } catch {
    t.skip("no electron package installed under apps/desktop");
    return;
  }
  const injection = resolveMcpJsonInjection({ daemonUrl: "http://127.0.0.1:9", mintRunCredential: () => "smoke-token" }, { runtime: { execPath: electronBinary, electronVersion: "43.6.0", env: {} } });
  const entry = buildMcpJsonServerEntry({ runId: "bridge-smoke", options: injection }, { credential: "smoke-token" });

  // Dev Electron can also answer as an app main process; require the entry's Node-mode flag too.
  assert.equal(entry.env.ELECTRON_RUN_AS_NODE, "1");
  assertJiniInitializeReply(await initializeReply({ command: entry.command, args: entry.args, entryEnv: entry.env }));
});

function createBridgeProbeChild(_required: Record<string, never>, _options = {}) {
  const events = new EventEmitter();
  const stdout = new EventEmitter();
  const writes: string[] = [];
  const signals: string[] = [];
  const child: BridgeProbeChild = {
    stdout, stdin: { write: message => writes.push(message) },
    on: events.on.bind(events), once: events.once.bind(events), kill: signal => signals.push(signal),
  };
  return { child, events, stdout, writes, signals };
}

test("the bridge probe environment copies only present CLI baseline keys", () => {
  const source = { PATH: "/test/bin", HOME: "/test/home", LANG: "", ELECTRON_RUN_AS_NODE: "1", API_SECRET: "must-not-inherit" };
  assert.deepEqual(cliBaselineEnv({ source }), { PATH: "/test/bin", HOME: "/test/home", LANG: "" });
  assert.deepEqual(source, { PATH: "/test/bin", HOME: "/test/home", LANG: "", ELECTRON_RUN_AS_NODE: "1", API_SECRET: "must-not-inherit" });
});

test("the bridge probe joins fragmented stdout and returns only the first complete line", { timeout: 10_000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const probe = createBridgeProbeChild({});
  const launches: BridgeProbeLaunch[] = [];
  const pending = initializeReply({ command: "test-bridge", args: ["serve.js"], entryEnv: { ELECTRON_RUN_AS_NODE: "1", PATH: "/entry/bin" } }, {
    baselineEnv: { PATH: "/cli/bin", HOME: "/test/home" },
    spawnBridge: required => { launches.push(required); return probe.child; },
  });
  assert.deepEqual(launches, [{ command: "test-bridge", args: ["serve.js"], env: { PATH: "/entry/bin", HOME: "/test/home", ELECTRON_RUN_AS_NODE: "1" } }]);
  assert.equal(probe.writes.length, 1);
  assert.equal(probe.writes[0]!.endsWith("\n"), true);
  assert.deepEqual(JSON.parse(probe.writes[0]!), {
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "bridge-smoke", version: "0" } },
  });
  let settled = false;
  const observed = pending.then(reply => { settled = true; return reply; });
  probe.stdout.emit("data", Buffer.from('{"id":'));
  await Promise.resolve();
  assert.equal(settled, false, "a partial JSON line must not pass the readiness check");
  probe.stdout.emit("data", Buffer.from('1}\nignored second line\n'));
  assert.equal(await observed, '{"id":1}');
  assert.deepEqual(probe.signals, ["SIGKILL"]);
});

test("the bridge probe returns null and kills the child on error, early close and watchdog expiry", { timeout: 10_000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const ending of ["error", "close", "watchdog"] as const) {
    const probe = createBridgeProbeChild({});
    const pending = initializeReply({ command: "test-bridge", args: [], entryEnv: {} }, {
      baselineEnv: {}, spawnBridge: () => probe.child,
    });
    if (ending === "watchdog") {
      t.mock.timers.tick(INIT_WATCHDOG_MS - 1);
      await Promise.resolve();
      assert.deepEqual(probe.signals, [], "the watchdog must not kill the child before its deadline");
      t.mock.timers.tick(1);
    } else {
      probe.events.emit(ending);
    }
    assert.equal(await pending, null, ending);
    assert.deepEqual(probe.signals, ["SIGKILL"], ending);
  }
});

test("the initialize assertion rejects absent replies and missing or mismatched MCP identity fields", () => {
  for (const line of [null, '{"result":{"serverInfo":{"name":"jini-mcp"}}}', '{"id":2,"result":{"serverInfo":{"name":"jini-mcp"}}}', '{"id":1}', '{"id":1,"result":{}}', '{"id":1,"result":{"serverInfo":{"name":"gui-noise"}}}']) {
    assert.throws(() => assertJiniInitializeReply(line), { name: "AssertionError", code: "ERR_ASSERTION" });
  }
});
