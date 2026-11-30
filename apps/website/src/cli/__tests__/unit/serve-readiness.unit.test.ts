import assert from "node:assert/strict";
import { ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { PassThrough } from "node:stream";
import test from "node:test";
import { observeServeProcess, redactServeOutput, serveLoadFactor, waitForServeHttp } from "../helpers/serve-readiness.js";

/** Exercise pipe/event handling without starting a process or waiting for a real clock. */
function outputChild(_required = {}, _optional = {}) {
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
  const stdio: ChildProcessWithoutNullStreams["stdio"] = [stdin, stdout, stderr, null, null];
  return Object.assign(new ChildProcess(), { stdin, stdout, stderr, stdio });
}

test("serve budgets allow contention on four cores before the load exceeds four", () => {
  assert.equal(serveLoadFactor({ load: 0, cores: 4 }), 1);
  assert.equal(serveLoadFactor({ load: 3, cores: 4 }), 1.75);
  assert.equal(serveLoadFactor({ load: 4, cores: 4 }), 2);
  assert.equal(Number(serveLoadFactor({ load: 4.06, cores: 4 }).toFixed(3)), 2.015);
  assert.equal(serveLoadFactor({ load: 139, cores: 8 }), 6);
});

test("serve diagnostics redact inherited credentials and the boot token while keeping cause and path", () => {
  const env = { TOVU_ADMIN_PASSWORD: "unshaped owner value", TOVU_SITE_KEY: "unshaped key value" };
  const text = redactServeOutput({ env, text: "ECONNREFUSED /tmp/site\nbootToken=opaque-value\nunshaped owner value\nunshaped key value" });
  assert.match(text, /ECONNREFUSED \/tmp\/site/);
  assert.doesNotMatch(text, /opaque-value|unshaped owner value|unshaped key value/);
});

test("readiness timeout reports bounded stdout and stderr captured before polling, redacted across chunks", async () => {
  const child = outputChild(), env = { TOVU_ADMIN_PASSWORD: "split owner credential" };
  observeServeProcess({ child, env });
  child.stdout.write("oldest output\n");
  for (let i = 0; i < 45; i += 1) child.stdout.write(`boot step ${i}\n`);
  child.stdout.write("bootToken=split-");
  child.stdout.write("boot-value\n");
  child.stderr.write("split owner ");
  child.stderr.write("credential\nCannot load plugin /tmp/site\n");
  // A zero budget reaches the failure report immediately; no real timer or HTTP race is needed.
  await assert.rejects(waitForServeHttp({ port: 12345, child }, { timeoutMs: 0 }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /base 0ms, budget 0ms/);
    assert.match(error.message, /exitCode=none, signal=none/);
    assert.match(error.message, /last stdout lines \(redacted\):/);
    assert.match(error.message, /boot step 44/);
    assert.match(error.message, /last stderr lines \(redacted\):/);
    assert.match(error.message, /Cannot load plugin \/tmp\/site/);
    assert.doesNotMatch(error.message, /oldest output|split-boot-value|split owner credential/);
    return true;
  });
});

test("a signal exit before polling is reported immediately with retained output", async () => {
  const child = outputChild();
  observeServeProcess({ child, env: {} });
  child.stderr.write("failed during settings\n");
  child.signalCode = "SIGTERM";
  await assert.rejects(waitForServeHttp({ port: 12345, child }), /signal=SIGTERM[\s\S]*failed during settings/);
});

test("private key bodies stay redacted across output lines and unfinished oversized lines stay omitted", async () => {
  const child = outputChild();
  observeServeProcess({ child, env: {} });
  // Build the fake PEM at runtime so the tracked-source credential guard still catches real keys.
  const pem = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
  child.stdout.write(`${pem}\nprivate-body-bytes\n${pem.replace("BEGIN", "END")}\nnext step\n`);
  child.stderr.write(`password=${"x".repeat(20_000)}`);
  await assert.rejects(waitForServeHttp({ port: 12345, child }, { timeoutMs: 0 }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /REDACTED:private_key/);
    assert.match(error.message, /next step/);
    assert.match(error.message, /long output line omitted/);
    assert.doesNotMatch(error.message, /private-body-bytes|x{20}/);
    return true;
  });
});

test("a spawn error before polling is handled and redacted rather than becoming an unhandled event", async () => {
  const child = outputChild();
  observeServeProcess({ child, env: { TOVU_AGENT_DAEMON_TOKEN: "opaque capability" } });
  child.emit("error", new Error("Cannot start child: opaque capability"));
  await assert.rejects(waitForServeHttp({ port: 12345, child }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /spawn error=Cannot start child: \[REDACTED\]/);
    assert.doesNotMatch(error.message, /opaque capability/);
    return true;
  });
});
