import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import * as path from "node:path";
import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";

import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";
import { ensureToolExecToken } from "#src/assistant/daemon-access";
import { bootSite } from "#src/server/__tests__/helpers/unrun-site-boot";
import { preserveDaemonBootCoverage } from "./daemon-boot-coverage.js";

const require = createRequire(import.meta.url);

/**
 * @file The agent daemon actually boots — integration (process-spawn) tier.
 *
 * REGRESSION COVER for a live outage on 2026-08-15: the daemon died on every boot with
 *
 *     TypeError: Cannot read properties of undefined (reading 'createInMemoryChatStoreFactory')
 *         at createRouteDeps (src/server/runtime/composition/app.ts)
 *
 * caused by an import cycle:
 *
 *     server/app.ts -> ... -> export/index.ts -> export/site-exporter.ts -> server/app.ts
 *
 * `site-exporter.ts` imports `createApp` on purpose (exporting drives the real app rather than
 * re-implementing rendering), and `server/runtime/composition/app.ts` runs its whole boot graph as a side effect of
 * being loaded — so re-entering it mid-initialisation hands out half-built module exports.
 *
 * WHY NOTHING CAUGHT IT. Every existing suite either imports `createApp` directly or boots through
 * `src/index.ts`, and on those entry points the cycle is benign. It only bites when the entry point
 * is *inside* `src/assistant/`, which is exactly and only the daemon. The API server stayed
 * perfectly healthy throughout, so the sole visible symptom was "the AI assistant no longer works"
 * — with nothing anywhere naming an import cycle.
 *
 * It also reproduced TWICE within an hour from two different callers (the export route, then the
 * publish adapter), each re-closing the same loop through a new path. So this asserts the property
 * that matters — the daemon starts — rather than the absence of any one import edge, which the next
 * caller would route around.
 *
 * Spawns the real daemon entry point the same way `cli/__tests__/integration/*` spawn the real CLI,
 * through `tsx`'s dev-mode transform, so no prior `npm run build` is required.
 */

const DAEMON_ENTRY = path.resolve(import.meta.dirname, "../../agent-daemon-server.ts");
const TSX_LOADER = require.resolve("tsx");

/** See `cli/__tests__/integration/export-command.integration.test.ts`'s identical constant for why
 * this exists: the real daemon child process must not dump its own V8 coverage profile into this
 * runner's aggregation directory. Opt-in TOVU_DAEMON_BOOT_COVERAGE_DIR preserves each scenario's
 * images separately before this temporary tree is removed. */
const WORKER_COVERAGE_DIR = mkdtempSync(path.join(os.tmpdir(), "tovu-daemon-boots-worker-coverage-"));
after(() => rmSync(WORKER_COVERAGE_DIR, { recursive: true, force: true }));

function registerDaemonBootCleanup({ t, child, coverageDir, scenario }: {
  t: TestContext; child: ChildProcess; coverageDir: string;
  scenario: "invalid-port" | "stdin-eof" | "stdin-eof-ignored";
}, _optional = {}): void {
  // `exit` can precede stdio closure and V8's last writes. Subscribe immediately after spawn
  // so even the fast invalid-port exit is observed before evidence is copied.
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  t.after(async () => {
    const deadline = setTimeout(() => child.kill("SIGKILL"), 6_000);
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await closed;
      assert.notEqual(child.signalCode, "SIGKILL", "daemon cleanup exceeded the graceful shutdown deadline");
      const destination = preserveDaemonBootCoverage({
        coverageDir, scenario, pid: child.pid, entryPath: DAEMON_ENTRY,
        exitCode: child.exitCode, signalCode: child.signalCode,
      });
      if (destination) t.diagnostic(`Daemon child coverage (${scenario}): ${destination}`);
    } finally {
      clearTimeout(deadline);
    }
  });
}

/** A port nothing else holds, so a bind failure here can never be mistaken for the cycle crash. */
async function reserveFreePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, resolve);
  });
  const address = probe.address();
  assert.ok(address !== null && typeof address === "object", "expected an AddressInfo");
  const { port } = address;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

test("the standalone daemon rejects an invalid listener port without echoing it", async (t) => {
  const suppliedPort = "70000";
  const coverageDir = mkdtempSync(path.join(WORKER_COVERAGE_DIR, "invalid-port-"));
  const child = spawn(process.execPath, ["--import", TSX_LOADER, DAEMON_ENTRY], {
    env: {
      ...childProcessCoverageEnv(coverageDir),
      JINI_AGENT_DAEMON_PORT: suppliedPort,
      TOVU_DB: "memory",
      TOVU_DAEMON_LIFECYCLE_LOG: "on",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  registerDaemonBootCleanup({ t, child, coverageDir, scenario: "invalid-port" });

  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const [code] = await once(child, "close", { signal: AbortSignal.timeout(45_000) });
  assert.equal(code, 1, "an invalid listener port must exit with a startup failure before the deadline");
  assert.match(output, /JINI_AGENT_DAEMON_PORT/, "the startup error must name the listener port setting");
  assert.match(output, /0.*1.*65535/, "the startup error must explain the allowed listener port range");
  assert.ok(!output.includes(suppliedPort), "the startup error must not disclose the supplied port value");
  assert.doesNotMatch(output, /listening on/i, "an invalid listener port must not announce a listener");
});

async function spawnBootDaemon({ t, stopOnEnd }: { t: TestContext; stopOnEnd: boolean }, _optional = {}) {
  // ADR-070: even a memory-mode daemon binds to the serving site's real attempt authority.
  const site = await bootSite(t, "sqlite");
  const siteRpcToken = ensureToolExecToken({}, {});
  const port = await reserveFreePort();
  const scenario = stopOnEnd ? "stdin-eof" : "stdin-eof-ignored";
  const coverageDir = mkdtempSync(path.join(WORKER_COVERAGE_DIR, `${scenario}-`));

  const child = spawn(process.execPath, ["--import", TSX_LOADER, DAEMON_ENTRY], {
    env: {
      ...childProcessCoverageEnv(coverageDir),
      JINI_AGENT_DAEMON_PORT: String(port),
      TOVU_WORKSPACE: site.deps.workspaceId,
      TOVU_SITE_DIR: site.siteDir,
      TOVU_SITE_PROCESS_CWD: site.siteDir,
      TOVU_SITE_CALLBACK_ORIGIN: site.baseUrl,
      TOVU_TOOL_EXEC_TOKEN: siteRpcToken,
      // Never touch the developer's real content.db.
      TOVU_DB: "memory",
      // Readiness below consumes this line; npm start may otherwise suppress it in inherited env.
      TOVU_DAEMON_LIFECYCLE_LOG: "on",
      TOVU_AGENT_DAEMON_TOKEN: "daemon-boots-test-token",
      JINI_STOP_ON_STDIN_EOF: stopOnEnd ? "1" : "0",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  registerDaemonBootCleanup({ t, child, coverageDir, scenario });

  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  return { child, port, output: () => output };
}

function waitForBoot({ child, output }: { child: ChildProcess; output: () => string }, _optional = {}) {
  return new Promise<"listening" | "exited" | "timeout">((resolve) => {
    const deadline = setTimeout(() => {
      clearInterval(poll);
      resolve("timeout");
    }, 45_000);
    const poll = setInterval(() => {
      if (/listening on/i.test(output())) {
        clearTimeout(deadline);
        clearInterval(poll);
        resolve("listening");
      }
    }, 250);
    child.once("exit", () => {
      clearTimeout(deadline);
      clearInterval(poll);
      resolve("exited");
    });
  });
}

for (const stopOnEnd of [false, true]) {
test(stopOnEnd
  ? "the real agent daemon closes gracefully on the sidecar's stdin EOF"
  : "the agent daemon boots and listens — no import cycle on its entry path", async (t) => {
  const { child, port, output } = await spawnBootDaemon({ t, stopOnEnd });
  const outcome = await waitForBoot({ child, output });
  // The exact failure this exists for. Asserted before the generic check so a regression reports
  // the cycle by name instead of a bare "process exited".
  assert.ok(
    !/Cannot read properties of undefined/.test(output()),
    `daemon hit a partially-initialised module — almost certainly a reintroduced import cycle ` +
      `through server/app.ts. See export/site-exporter.ts's note on why createApp is required ` +
      `lazily.\n\n${output()}`,
  );

  assert.equal(outcome, "listening", `expected the daemon to start listening, got ${outcome}:\n${output()}`);
  // /api/agents also probes installed CLIs for model lists; that I/O is unrelated to boot
  // readiness and can exceed this probe's budget. The authenticated active-context route is local.
  const response = await fetch(`http://127.0.0.1:${port}/api/active`, {
    headers: { authorization: "Bearer daemon-boots-test-token" },
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, 200, await response.text());

  if (stopOnEnd) {
    const exited = once(child, "exit", { signal: AbortSignal.timeout(6_000) });
    child.stdin.end();
    assert.deepEqual(await exited, [0, null], "EOF runs the daemon's disposal before a normal exit");
  } else {
    child.stdin.end();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(child.exitCode, null, "EOF shutdown requires the sidecar's explicit opt-in");
    assert.equal(child.signalCode, null);
    const exited = once(child, "exit", { signal: AbortSignal.timeout(6_000) });
    child.kill("SIGTERM");
    assert.deepEqual(await exited, [143, null], "SIGTERM runs disposal and preserves the conventional exit code");
  }
});
}
