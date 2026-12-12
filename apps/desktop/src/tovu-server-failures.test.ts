/** Observe native process failures through startTovuServer's public handle and cleanup. */
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";

import { startTovuServer } from "./tovu-server.ts";
import { receiveNodeStartupSecrets, STARTUP_SECRETS_ENV } from '@jini-ai/sidecar/supervisor/node';

interface FakeChild extends EventEmitter {
  pid: number;
  stdout: PassThrough;
  stderr: PassThrough;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals | number): boolean;
}

function fixture({ t }: { t: TestContext }) {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-server-failures-"));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  fs.writeFileSync(path.join(repoRoot, "package.json"), JSON.stringify({ bin: { tovu: "cli.js" } }));
  fs.writeFileSync(path.join(repoRoot, "cli.js"), "");
  const child = Object.assign(new EventEmitter(), {
    pid: 424242, stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null as number | null, signalCode: null as NodeJS.Signals | null,
    kill: (_signal?: NodeJS.Signals | number) => true,
  }) satisfies FakeChild;
  const mirror = { stdout: new PassThrough(), stderr: new PassThrough() };
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.exitCode = 0;
      child.emit("exit", 0, null);
    }
    child.stdout.destroy(); child.stderr.destroy(); mirror.stdout.destroy(); mirror.stderr.destroy();
  });
  return { child, input: { repoRoot, siteDir: path.join(repoRoot, "site"), port: 4321,
    spawnFn: () => child, baseEnv: {}, mirror, readyTimeoutMs: 1000, stopGraceMs: 10_000 } };
}

function startupPeers(f: ReturnType<typeof fixture>) {
  const receiver = new EventEmitter();
  const parent = Object.assign(f.child, { connected: true,
    send: (message: unknown, callback: (error: Error | null) => void) => {
      queueMicrotask(() => receiver.emit('message', message)); callback(null); return true;
    },
  });
  const childPeer = Object.assign(receiver, { connected: true,
    send: (message: unknown, callback: (error: Error | null) => void) => {
      queueMicrotask(() => parent.emit('message', message)); callback(null); return true;
    },
  });
  return { parent, childPeer };
}

test("owned site control inherits IPC without daemon credentials in its spawn environment", async t => {
  const f = fixture({ t });
  const { childPeer } = startupPeers(f);
  let bound = false; let identity = "";
  const started = startTovuServer({ ...f.input,
    baseEnv: { TOVU_AGENT_DAEMON_TOKEN: "inherited-proxy", TOVU_TOOL_EXEC_TOKEN: "inherited-rpc" },
    spawnFn: (_command, _args, options) => {
      assert.deepEqual(options.stdio, ["ignore", "pipe", "pipe", "ipc"]);
      assert.equal(options.env?.TOVU_AGENT_DAEMON_TOKEN, undefined);
      assert.equal(options.env?.TOVU_TOOL_EXEC_TOKEN, undefined);
      assert.equal(options.env?.TOVU_DESKTOP_LAUNCH_COOKIE, undefined);
      return f.child;
    },
    agentService: { bindServer: ({ child, siteDir }) => {
      assert.equal(child, f.child); assert.equal(siteDir, f.input.siteDir); bound = true;
      return { connected: () => true, applyLocalAccess: async input => input, setIdentity: ({ siteId }) => { identity = siteId; }, dispose() {}, stopIfIdle: async () => false };
    } }, platform: "linux",
  });
  assert.equal(bound, true);
  const { TOVU_DESKTOP_LAUNCH_COOKIE: value } = await receiveNodeStartupSecrets({ peer: childPeer });
  assert.match(value!, /^[a-f0-9]{64}$/);
  f.child.stdout.write(`tovu serve: dir=${f.input.siteDir} port=4321 schemaVersion=1 workspaceId=site-a\n`);
  const handle = await started;
  assert.equal(identity, "site-a");
  assert.ok(handle.localControl);
  const saved: Electron.CookiesSetDetails[] = [];
  await handle.localControl.provision({ cookies: { set: async details => { saved.push(details); } } });
  assert.equal(saved[0]?.name, "tovu_launch_4321");
  assert.equal(saved[0]?.value, value);
  assert.equal(JSON.stringify(handle).includes(value!), false);
  f.child.stderr.write(value + "\n");
  assert.equal(handle.outputTail!().includes(value!), false);
});

test('the site server receives launch credentials over IPC, with no private keys in its spawn environment', async t => {
  const f = fixture({ t });
  const { parent, childPeer } = startupPeers(f);
  let launchEnv: NodeJS.ProcessEnv = {};
  const started = startTovuServer({ ...f.input, baseEnv: {
    TOVU_AGENT_DAEMON_TOKEN: 'daemon-secret', TOVU_TOOL_EXEC_TOKEN: 'tool-secret',
  }, desktopCredential: { username: 'admin', password: 'launch-password-fixture' }, desktopMcpEnv: {
    TOVU_DESKTOP_MCP_URL: 'http://127.0.0.1:4568/mcp',
    TOVU_DESKTOP_MCP_TOKEN: 'b'.repeat(64), TOVU_DESKTOP_MCP_HANDOFF_TOKEN: 'c'.repeat(64),
  }, nodeToolchainEnv: {
    JINI_DESKTOP_RENDER_URL: 'http://127.0.0.1:4567/capture', JINI_DESKTOP_RENDER_TOKEN: 'a'.repeat(64),
  }, spawnFn: (_command, _args, options) => {
    launchEnv = options.env!;
    assert.equal(options.env?.[STARTUP_SECRETS_ENV], '1');
    assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe', 'ipc']);
    return parent;
  }, platform: 'linux' });
  const secrets = await receiveNodeStartupSecrets({ peer: childPeer });
  f.child.stdout.write(`tovu serve: dir=${f.input.siteDir} port=4321 schemaVersion=1 workspaceId=site-a\n`);
  await started;
  for (const key of ['TOVU_AGENT_DAEMON_TOKEN', 'TOVU_TOOL_EXEC_TOKEN', 'JINI_DESKTOP_RENDER_TOKEN',
    'TOVU_ADMIN_PASSWORD', 'TOVU_DESKTOP_MCP_TOKEN', 'TOVU_DESKTOP_MCP_HANDOFF_TOKEN']) {
    assert.equal(key in launchEnv, false, key);
  }
  assert.equal(secrets.TOVU_AGENT_DAEMON_TOKEN, 'daemon-secret');
  assert.equal(secrets.JINI_DESKTOP_RENDER_TOKEN, 'a'.repeat(64));
  assert.equal(secrets.TOVU_ADMIN_PASSWORD, 'launch-password-fixture');
  assert.equal(secrets.TOVU_DESKTOP_MCP_TOKEN, 'b'.repeat(64));
  assert.equal(secrets.TOVU_DESKTOP_MCP_HANDOFF_TOKEN, 'c'.repeat(64));
});

test("T5: a boot failure after long startup logs reports the final CLI error", async (t) => {
  const f = fixture({ t });
  const started = startTovuServer(f.input);
  f.child.stdout.write("Startup diagnostics\n".repeat(1200)); // More than 2000 characters before the error.
  f.child.stderr.write("tovu: PORT_IN_USE: Port 4321 is already in use.\n");
  f.child.exitCode = 4;
  f.child.emit("exit", 4, null);

  await assert.rejects(started, {
    name: "Error",
    message: "tovu serve failed: PORT_IN_USE: Port 4321 is already in use.",
  });
});

test("a native spawn error preserves its cause and rejects only after child cleanup", { timeout: 2000 }, async (t) => {
  const f = fixture({ t });
  const error = Object.assign(new Error("spawn fixture EACCES"), { code: "EACCES" });
  const killed: unknown[] = [];
  f.child.kill = (signal) => { killed.push(signal); return true; };
  let rejected = false;
  const started = startTovuServer({ ...f.input, platform: "linux" });
  const checked = assert.rejects(started, (actual) => {
    rejected = true;
    assert.equal(actual, error, "the caller needs the native failure, not a generic boot timeout");
    return true;
  });
  f.child.emit("error", error);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(killed, ["SIGTERM"]);
  assert.equal(rejected, false, "cleanup must finish before startup rejection becomes visible");
  f.child.signalCode = "SIGTERM";
  f.child.emit("exit", null, "SIGTERM");
  await checked;
  assert.equal(rejected, true);
});

test("an error after readiness cannot replace the handle, and the supervisor still receives exit", async (t) => {
  const f = fixture({ t });
  const started = startTovuServer(f.input);
  f.child.stdout.write("tovu serve: dir=/fixture port=4321 schemaVersion=58 workspaceId=fixture\n");
  const handle = await started;
  const seen: unknown[] = [];
  handle.onExit({ listener: (exit) => { seen.push(exit); } });
  f.child.emit("error", new Error("late child error"));
  f.child.exitCode = 7;
  f.child.emit("exit", 7, null);
  assert.equal(await started, handle);
  assert.equal(handle.adminUrl, "http://127.0.0.1:4321/admin/");
  assert.deepEqual(seen, [{ code: 7, signal: null }]);
});

test("the default Windows stop invokes taskkill for the whole tree and waits for child exit", { timeout: 2000 }, async (t) => {
  const f = fixture({ t });
  // Default resolution uses the real host platform even when Stop exercises win32.
  const command = path.join(f.input.repoRoot, process.platform === "win32" ? "taskkill.EXE" : "taskkill");
  fs.writeFileSync(command, "", { mode: 0o755 });
  const previousPath = process.env.PATH;
  const previousPathExt = process.env.PATHEXT;
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    if (previousPathExt === undefined) delete process.env.PATHEXT;
    else process.env.PATHEXT = previousPathExt;
  });
  process.env.PATH = f.input.repoRoot;
  process.env.PATHEXT = ".EXE";
  const taskkills: unknown[] = [];
  const patched = t.mock.method(childProcess, "execFileSync", (...args: unknown[]) => { taskkills.push(args); return Buffer.alloc(0); });
  syncBuiltinESMExports();
  t.after(() => { patched.mock.restore(); syncBuiltinESMExports(); });
  const directKills: unknown[] = [];
  f.child.kill = (signal) => { directKills.push(signal); return true; };
  const started = startTovuServer({ ...f.input, platform: "win32" });
  f.child.stdout.write("tovu serve: dir=/fixture port=4321 schemaVersion=58 workspaceId=fixture\n");
  const handle = await started;
  let stopped = false;
  const stopping = handle.stop().then(() => { stopped = true; });
  assert.deepEqual(taskkills, [[command, ["/pid", String(f.child.pid), "/T", "/F"], { stdio: "ignore" }]]);
  assert.deepEqual(directKills, [], "direct termination would orphan the agent daemon");
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(stopped, false, "tree-kill acceptance must wait for observed exit");
  f.child.signalCode = "SIGKILL";
  f.child.emit("exit", null, "SIGKILL");
  await stopping;
  assert.equal(stopped, true);
  await handle.stop();
  assert.equal(taskkills.length, 1, "an already exited tree is not killed again");
});

test("the default Windows stop falls back to the direct child when taskkill is not on PATH", { timeout: 2000 }, async (t) => {
  const f = fixture({ t });
  const emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-no-taskkill-"));
  const previousPath = process.env.PATH;
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    fs.rmSync(emptyBin, { recursive: true, force: true });
  });
  process.env.PATH = emptyBin;
  const taskkills: unknown[] = [];
  const patched = t.mock.method(childProcess, "execFileSync", (...args: unknown[]) => { taskkills.push(args); return Buffer.alloc(0); });
  syncBuiltinESMExports();
  t.after(() => { patched.mock.restore(); syncBuiltinESMExports(); });
  const directKills: unknown[] = [];
  f.child.kill = (signal) => {
    directKills.push(signal);
    queueMicrotask(() => { f.child.signalCode = "SIGTERM"; f.child.emit("exit", null, "SIGTERM"); });
    return true;
  };
  const started = startTovuServer({ ...f.input, platform: "win32" });
  f.child.stdout.write("tovu serve: dir=/fixture port=4321 schemaVersion=58 workspaceId=fixture\n");
  const handle = await started;
  await handle.stop();
  assert.deepEqual(taskkills, [], "no taskkill to run");
  assert.deepEqual(directKills, ["SIGTERM"], "the direct child is terminated instead, and Stop still waits for its exit");
});

test("an inherited secret-named variable with no value neither breaks boot nor mangles the redacted output", async t => {
  const f = fixture({ t });
  const started = startTovuServer({ ...f.input, baseEnv: { EXTRA_API_TOKEN: undefined, SITE_SECRET: "kept-fixture-value" },
    spawnFn: (_command, _args, options) => {
      assert.equal("EXTRA_API_TOKEN" in options.env!, true);
      return f.child;
    }, platform: "linux" });
  f.child.stdout.write("plugin loaded with kept-fixture-value\n");
  f.child.stdout.write(`tovu serve: dir=${f.input.siteDir} port=4321 schemaVersion=1 workspaceId=site-a\n`);
  const handle = await started;
  assert.ok(handle.outputTail, "a started handle exposes its redacted output tail");
  const tail = handle.outputTail();
  assert.match(tail, /plugin loaded with \S+\n/);
  assert.equal(tail.includes("kept-fixture-value"), false);
  assert.match(tail, /tovu serve: dir=.* port=4321 schemaVersion=1 workspaceId=site-a/);
});
