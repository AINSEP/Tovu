import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import * as path from "node:path";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { ensureToolExecToken } from "#src/assistant/daemon-access";
import { bootSite } from "#src/server/__tests__/helpers/unrun-site-boot";
import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";

const require = createRequire(import.meta.url);

/**
 * Real HTTP checks for the standalone daemon's discovery gates. A daemon bearer can reach
 * the daemon but cannot see an unscoped catalog. Live-run search and describe are covered by
 * agent-daemon-scope.behavior.integration.test.ts, which supplies a scoped site snapshot.
 */
const DAEMON_ENTRY = path.resolve(import.meta.dirname, "../../agent-daemon-server.ts");
const TSX_LOADER = require.resolve("tsx");

/** See `daemon-boots.integration.test.ts`'s identical constant: the real daemon child process must
 * not dump its own V8 coverage profile into this runner's aggregation directory. */
const WORKER_COVERAGE_DIR = mkdtempSync(path.join(os.tmpdir(), "tovu-component-catalog-worker-coverage-"));
after(() => rmSync(WORKER_COVERAGE_DIR, { recursive: true, force: true }));

const DAEMON_TOKEN = "c".repeat(64);

/** A port nothing else holds — see `daemon-boots.integration.test.ts`'s identical helper. */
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

test("the real daemon refuses discovery without a live run", async (t) => {
  const port = await reserveFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const site = await bootSite(t, "sqlite");
  const siteRpcToken = ensureToolExecToken({}, {});

  const child = spawn(process.execPath, ["--import", TSX_LOADER, DAEMON_ENTRY], {
    env: {
      ...childProcessCoverageEnv(WORKER_COVERAGE_DIR),
      JINI_AGENT_DAEMON_PORT: String(port),
      TOVU_WORKSPACE: site.deps.workspaceId,
      // ADR-070: the standalone daemon binds exactly one serving site (scope key, callback origin, tool-exec
      // token) and reads that site's tool catalog at boot, so it is pointed at a real unrun site fixture.
      TOVU_SITE_DIR: site.siteDir,
      TOVU_SITE_PROCESS_CWD: site.siteDir,
      TOVU_SITE_CALLBACK_ORIGIN: site.baseUrl,
      TOVU_TOOL_EXEC_TOKEN: siteRpcToken,
      // Never touch the developer's real content.db.
      TOVU_DB: "memory",
      TOVU_AGENT_DAEMON_TOKEN: DAEMON_TOKEN,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));

  t.after(() => {
    if (child.exitCode === null) child.kill("SIGKILL");
  });

  const outcome = await new Promise<"listening" | "exited">((resolve) => {
    const deadline = setTimeout(() => resolve(child.exitCode === null ? "listening" : "exited"), 45_000);
    const poll = setInterval(() => {
      if (/listening on/i.test(output)) {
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

  assert.equal(outcome, "listening", `expected the daemon to start listening, but it exited:\n${output}`);

  for (const route of ["/api/components/search?q=table", "/api/components/native.data-table", "/api/tools/search?q=form", "/api/tools/form"]) {
    const unauthenticated = await fetch(`${baseUrl}${route}`);
    assert.equal(unauthenticated.status, 401, `${route} must require a bearer credential`);
    await unauthenticated.text();

    // A daemon token is intentionally not a live run credential. Do not serve the site's catalog.
    const runless = await fetch(`${baseUrl}${route}`, { headers: { authorization: `Bearer ${DAEMON_TOKEN}` } });
    assert.equal(runless.status, 404, `${route} must require a live run`);
    assert.deepEqual(await runless.json(), { error: "a live run is required" });
  }
});
