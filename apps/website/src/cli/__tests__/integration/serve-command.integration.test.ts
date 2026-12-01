import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { resolveSiteDatabasePaths } from "../../../platform/site-dir/site-databases.js";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import Database from "better-sqlite3";

import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";
import { loginAsOwner } from "#src/server/__tests__/helpers/http-test-server";
import { initSite } from "#src/server/runtime/composition/site-dir";
import { removeFixtureTree } from "../helpers/remove-fixture-tree.js";
import { observeServeProcess, serveLoadFactor as loadFactor, serveProcessDetails, waitForServeHttp } from "../helpers/serve-readiness.js";

const require = createRequire(import.meta.url);

/**
 * @file SPEC-003 C-002 (`CLI_SERVE`) — TDD certification, integration (process-spawn) tier.
 *
 * Traces: REQ-04, REQ-05, REQ-06, REQ-07, BR-02, BR-04, BR-05, BR-06, BR-07, AC-05, AC-06, AC-08,
 * AC-09, AC-11, EC-04, EC-08, api.spec.md §5/§6, errors.spec.md.
 *
 * `src/cli/main.ts`/`src/cli/commands/serve.ts` do not exist yet, and `commander` is not yet a
 * dependency — every spawn below is expected to fail until Programmer implements `src/cli/*`
 * (tasks.md T020) and adds the `commander` dependency (tasks.md T019). Correct TDD state.
 *
 * Readiness is detected by POLLING THE HTTP PORT (not by pattern-matching the boot-line's exact
 * wording), per this project's guardrail to prefer behavior-level assertions over implementation
 * internals — api.spec.md §5 only requires that ONE line include dir/port/schemaVersion/workspace
 * id, not any exact phrasing.
 *
 * AC-08's full "edit content via the admin API, restart, edits persist" round trip is exercised
 * once already, at the `site-dir` layer, by `boot-site-dir.integration.test.ts` (direct
 * `bootSiteDir` round trip) — re-driving SPEC-001/SPEC-002's unchanged, already-tested admin CRUD
 * routes through a spawned CLI process here would duplicate coverage without adding signal. This
 * file's own AC-08 slice instead proves the CLI-specific wiring: a real HTTP request against the
 * spawned `tovu serve` process actually reaches the seeded content.
 *
 * REQ-07/AC-11's port precedence "PORT env, then 3000" default tier is deliberately NOT exercised
 * via a live bind to the literal port 3000 in this suite, to avoid a false failure/flake if a real
 * dev server (or another test run) already holds that port on the CI/dev machine. The `--port`-
 * flag and `config.json.port` tiers below prove the PRECEDENCE MECHANISM directly with fully
 * controlled ephemeral ports; the "…else 3000" final fallback is the one untested tier — a
 * disclosed, low-risk gap (see certification record).
 */

const CLI_MAIN = path.resolve(import.meta.dirname, "../../main.ts");

/**
 * Resolved to an absolute path (not the bare specifier "tsx") so every spawn below still finds
 * the loader when a test spawns the CLI with a `cwd` outside this repo — `node --import tsx`
 * resolves a bare specifier relative to the CHILD's cwd, which fails (`ERR_MODULE_NOT_FOUND`)
 * once cwd has no `node_modules/tsx` above it. This only matters for this dev/test-mode
 * invocation; the real distributed `tovu` binary is plain compiled JS with no loader at all.
 */
const TSX_LOADER = require.resolve("tsx");

function mkTempParent(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-serve-"));
}

/** See `export-command.integration.test.ts`'s identical constant for why this exists and why one
 * shared directory for the whole file is safe. */
const WORKER_COVERAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-serve-worker-coverage-"));
after(() => fs.rmSync(WORKER_COVERAGE_DIR, { recursive: true, force: true }));

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, () => {
      // listen(0)'s listening callback has a bound TCP address, never a pipe name or null.
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

/**
 * `timeoutMs` is a safety net, not an expectation: every caller below drives the CLI down a path
 * that terminates on its own. It exists so that a regression which leaves `tovu serve` running
 * cannot wedge this synchronous spawn — and with it the whole file — indefinitely. Defaults to
 * `30_000 * loadFactor()` rather than a flat value or `undefined` (which `spawnSync` treats as "no
 * timeout" — a hard, synchronous `waitpid` on the whole test process that nothing else can
 * preempt): `tovu init`, this function's most common caller, normally finishes in well under a
 * second, so 30s is generous at rest, but a FLAT 30s is not safe on this shared, contended
 * machine — the 2026-09-07 verification run measured a 1-minute load average of 139 on 8 cores
 * (~17x, from other concurrently active agents mid-run) and that alone killed a healthy `tovu
 * init` via this timeout at ~30.1s with a null status and empty stderr, a false failure
 * indistinguishable in its symptoms from a real one. `loadFactor()` already scales every HTTP wait
 * in this file for exactly this reason — DO NOT flatten this back to a bare number, it reintroduces
 * that false failure. The one call site that already passes `60_000` explicitly is a real boot, not
 * a fast-exit validation path — it deliberately stays unscaled, since it already carries more room
 * than the scaled default at rest and needs a stable ceiling more than proportional headroom.
 */
function runCliSync(args: string[], env: NodeJS.ProcessEnv = {}, timeoutMs = 30_000 * loadFactor()): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ["--import", TSX_LOADER, CLI_MAIN, ...args], {
    encoding: "utf8",
    env: { ...childProcessCoverageEnv(WORKER_COVERAGE_DIR), ...env },
    // `loadFactor()` is fractional under load, and `spawnSync` throws ERR_OUT_OF_RANGE on a non-integer.
    timeout: Math.ceil(timeoutMs),
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * Keep real boots: CR-R04/CR-R01's foreign-cwd defect was invisible to repo-root-only tests.
 * The shared helper retains the 20 s idle budget and sixfold cap, but adds grace BEFORE load
 * exceeds core count. The old max(load/cores, 1) gave 1.00x during the reported four-core CI
 * failures at load 3–4; a one-minute average also lags fresh test-worker/tsx spawns.
 * Both pipes are drained from spawn and their redacted tails accompany readiness failures.
 */
function spawnServe(args: string[], env: NodeJS.ProcessEnv = {}, cwd?: string): ChildProcessWithoutNullStreams {
  const serveEnv = { ...childProcessCoverageEnv(WORKER_COVERAGE_DIR), ...env };
  // npm test supplies a relative TSX_TSCONFIG_PATH. Like the loader path above, it must resolve
  // in the parent's cwd before a foreign-cwd child starts; otherwise tsx fails before CLI boot.
  if (serveEnv.TSX_TSCONFIG_PATH) serveEnv.TSX_TSCONFIG_PATH = path.resolve(serveEnv.TSX_TSCONFIG_PATH);
  const child = spawn(process.execPath, ["--import", TSX_LOADER, CLI_MAIN, "serve", ...args], { env: serveEnv, cwd });
  return observeServeProcess({ child, env: serveEnv });
}

/**
 * Per-attempt cap for the polling loops below (`waitForHttpReady`, and the daemon-readiness loop
 * later in this file): a server that accepts the TCP connection but never answers otherwise wedges
 * a single bare `fetch()` forever, which starves the loop's own `Date.now() < deadline` re-check.
 * Flat rather than `loadFactor()`-scaled — the outer deadline already accounts for machine load, so
 * this only needs to be short enough that the loop actually gets to retry on schedule.
 */
const FETCH_POLL_TIMEOUT_MS = 2000;

/**
 * Bounds a single, non-retried fetch (an assertion made after `waitForHttpReady` already proved
 * the server is up) the same way `FETCH_POLL_TIMEOUT_MS` bounds a polling attempt — scaled by
 * {@link loadFactor} like every other post-boot timing assumption in this file, so a busier machine
 * gets proportionally more room instead of a false failure.
 */
function fetchTimeoutSignal(baseMs = 10000): AbortSignal {
  // `AbortSignal.timeout` throws ERR_OUT_OF_RANGE on the fractional value `loadFactor()` gives under load.
  return AbortSignal.timeout(Math.ceil(baseMs * loadFactor()));
}

async function waitForHttpReady(port: number, child: ChildProcessWithoutNullStreams, timeoutMs = 20000): Promise<void> {
  await waitForServeHttp({ port, child }, { timeoutMs });
}

/**
 * SIGTERM shutdown is scaled by the same {@link loadFactor} as boot: a graceful stop has to drain
 * in-flight work and close listeners, which is exactly as CPU-starvable as coming up. BR-07 asserts
 * a graceful exit code, so a starved-machine timeout here would misreport as "SIGTERM handling is
 * broken" -- the same false signal the boot wait produced on 2026-08-19.
 */
async function stopGracefully(child: ChildProcessWithoutNullStreams, timeoutMs = 10000): Promise<number | null> {
  // An exit observed before readiness must not turn cleanup into a second, misleading timeout.
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return child.exitCode;
  const scaled = timeoutMs * loadFactor();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`server did not exit within ${Math.round(scaled / 1000)}s after SIGTERM (1-min load average ${os.loadavg()[0].toFixed(2)})\n${serveProcessDetails({ child })}`)),
      scaled
    );
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    child.kill("SIGTERM");
  });
}

async function initFixture(name = "Serve Fixture"): Promise<{ parent: string; dir: string }> {
  const parent = mkTempParent();
  const dir = path.join(parent, "site");
  await initSite({ dir, name }, { withSampleContent: true });
  return { parent, dir };
}

test("behavior.spec.md §4: --port outside 1..65535, or non-integer, is rejected as VALIDATION (exit 2) rather than falling through to a default — boundary-value coverage of the documented range", async () => {
  const { parent, dir } = await initFixture();
  try {
    for (const badPort of ["0", "-1", "65536", "999999", "not-a-number", "3.14"]) {
      const result = runCliSync(["serve", dir, "--port", badPort]);
      assert.equal(result.status, 2, `--port ${badPort} must be rejected as VALIDATION (got status ${result.status}, stderr: ${result.stderr})`);
      assert.match(result.stderr, /^tovu: VALIDATION:/m, `--port ${badPort}`);
    }
  } finally {
    removeFixtureTree(parent);
  }
});

test("behavior.spec.md §4: --port at the exact boundary values 1 and 65535 is ACCEPTED (not a validation error) — proves the range check is inclusive, not off-by-one", async () => {
  const { parent, dir } = await initFixture();
  try {
    for (const boundaryPort of [1, 65535]) {
      // Hold the boundary port from THIS process first, so the assertion never depends on booting
      // a real, long-running server (a successful bind on port 1 does not terminate on its own,
      // and squatting a system port poisons later runs). Holding it makes the child fail fast with
      // PORT_IN_USE — which is itself the stronger proof, since reaching a bind at all means the
      // value already cleared the 1..65535 range check. Where the OS refuses this process the port
      // (port 1 is privileged on most POSIX hosts), require the matching bind error from the child.
      // Match the child's IPv4 loopback bind: an implicit IPv6 listener may neither block IPv4
      // nor encounter the same privileged-port restriction on this host.
      const blocker = net.createServer();
      let bindError: NodeJS.ErrnoException | undefined;
      const held = await new Promise<boolean>((resolve) => {
        blocker.once("error", (error: NodeJS.ErrnoException) => { bindError = error; resolve(false); });
        blocker.listen(boundaryPort, "127.0.0.1", () => resolve(true));
      });
      try {
        const result = runCliSync(["serve", dir, "--port", String(boundaryPort), "--host", "127.0.0.1"], {}, 60_000);
        assert.notEqual(result.status, 2, `--port ${boundaryPort} is IN the valid 1..65535 range and must not be rejected as VALIDATION (stderr: ${result.stderr})`);
        assert.doesNotMatch(result.stderr, /^tovu: VALIDATION:/m, `--port ${boundaryPort} must not produce a VALIDATION line`);
        if (held) {
          assert.equal(result.status, 1, `--port ${boundaryPort}: with the port already held, the child must get past the range check all the way to the bind and report PORT_IN_USE (stderr: ${result.stderr})`);
          assert.match(result.stderr, /^tovu: PORT_IN_USE:/m, `--port ${boundaryPort}`);
        } else {
          assert.ok(bindError?.code === "EADDRINUSE" || bindError?.code === "EACCES", `unexpected blocker error: ${bindError}`);
          if (bindError.code === "EADDRINUSE") {
            assert.equal(result.status, 1, result.stderr);
            assert.match(result.stderr, /^tovu: PORT_IN_USE:/m);
          } else {
            assert.equal(result.status, 1, result.stderr);
            assert.match(result.stderr, /listen EACCES/);
          }
        }
        assert.match(result.stderr, new RegExp(String(boundaryPort)), "the bind error must identify the requested port");
      } finally {
        if (held) await new Promise<void>((resolve) => blocker.close(() => resolve()));
      }
    }
  } finally {
    removeFixtureTree(parent);
  }
});

test("AC-05: serve against a dir missing .site-meta.json (crashed init) exits 3 with SITE_DIR_INVALID", () => {
  const parent = mkTempParent();
  const dir = path.join(parent, "crashed-init");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name: "X", domain: null, port: null }));
  try {
    const result = runCliSync(["serve", dir]);
    assert.equal(result.status, 3);
    assert.match(result.stderr, /^tovu: SITE_DIR_INVALID:/m);
  } finally {
    removeFixtureTree(parent);
  }
});

test("AC-06: serve against a site with a newer schemaVersion than the runtime exits 4 with SITE_NEWER_THAN_RUNTIME", async () => {
  const { parent, dir } = await initFixture();
  try {
    const metaPath = path.join(dir, ".site-meta.json");
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    meta.schemaVersion = meta.schemaVersion + 1000;
    meta.schemaTag = "a-future-tag-not-yet-bundled";
    fs.writeFileSync(metaPath, JSON.stringify(meta));

    const result = runCliSync(["serve", dir]);
    assert.equal(result.status, 4);
    assert.match(result.stderr, /^tovu: SITE_NEWER_THAN_RUNTIME:/m);
  } finally {
    removeFixtureTree(parent);
  }
});

test("AC-09: serve against a site whose content.db has zero workspace rows exits 5 with SITE_CORRUPT", async () => {
  const { parent, dir } = await initFixture();
  try {
    const dbPath = resolveSiteDatabasePaths({ dir }).contentDbPath;
    const db = new Database(dbPath);
    db.exec("DELETE FROM workspaces");
    db.close();

    const result = runCliSync(["serve", dir]);
    assert.equal(result.status, 5);
    assert.match(result.stderr, /^tovu: SITE_CORRUPT:/m);
  } finally {
    removeFixtureTree(parent);
  }
});

test("EC-04: serve exits 1 with PORT_IN_USE when the resolved port is already bound", async () => {
  const { parent, dir } = await initFixture();
  const blocker = net.createServer();
  // Allocate and hold the child's exact address in one step: no free-port race or IPv6 mismatch.
  await new Promise<void>((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen(0, "127.0.0.1", resolve);
  });
  const { port } = blocker.address() as net.AddressInfo;
  try {
    const result = runCliSync(["serve", dir, "--port", String(port), "--host", "127.0.0.1"]);
    assert.equal(result.status, 1, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    assert.match(result.stderr, /^tovu: PORT_IN_USE:/m);
    assert.match(result.stderr, new RegExp(String(port)));
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    removeFixtureTree(parent);
  }
});

test("BR-02/AC-11: --port flag takes precedence over config.json.port", async () => {
  const { parent, dir } = await initFixture();
  const configPath = path.join(dir, "config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const configPort = await getFreePort();
  config.port = configPort;
  fs.writeFileSync(configPath, JSON.stringify(config));

  const flagPort = await getFreePort();
  const child = spawnServe([dir, "--port", String(flagPort)]);
  try {
    await waitForHttpReady(flagPort, child);
    const res = await fetch(`http://127.0.0.1:${flagPort}/`, { signal: fetchTimeoutSignal() });
    assert.equal(res.status, 200, "the --port flag's value must be the one actually bound, not config.json.port");
  } finally {
    if (child.exitCode === null && !child.killed) {
      await stopGracefully(child);
    }
    removeFixtureTree(parent);
  }
});

test("BR-02/AC-11: config.json.port is used when no --port flag is given", async () => {
  const { parent, dir } = await initFixture();
  const configPath = path.join(dir, "config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const configPort = await getFreePort();
  config.port = configPort;
  fs.writeFileSync(configPath, JSON.stringify(config));

  const child = spawnServe([dir]);
  try {
    await waitForHttpReady(configPort, child);
    const res = await fetch(`http://127.0.0.1:${configPort}/`, { signal: fetchTimeoutSignal() });
    assert.equal(res.status, 200, "config.json.port must be honored when --port is absent");
  } finally {
    if (child.exitCode === null && !child.killed) {
      await stopGracefully(child);
    }
    removeFixtureTree(parent);
  }
});

test("BR-07: SIGTERM triggers a graceful stop (exit 0), and BR-04/EC-08: an explicit dir argument overrides TOVU_CONTENT_DB with a logged warning, serving the DIR's real content rather than the (nonexistent) env-var path", async () => {
  const { parent, dir } = await initFixture("Dir Wins");
  const ignoredEnvDbPath = path.join(parent, "should-be-ignored", "content.db"); // deliberately does not exist
  const port = await getFreePort();

  const child = spawnServe([dir, "--port", String(port)], { TOVU_CONTENT_DB: ignoredEnvDbPath });
  let stderrBuf = "";
  child.stderr.on("data", (chunk) => {
    stderrBuf += chunk.toString();
  });
  try {
    await waitForHttpReady(port, child);
    const res = await fetch(`http://127.0.0.1:${port}/welcome`, { signal: fetchTimeoutSignal() });
    assert.equal(res.status, 200, "EC-08: the DIR's real seeded site must be served — if TOVU_CONTENT_DB had been mistakenly used, its nonexistent/unseeded db would not have this seeded post");

    const exitCode = await stopGracefully(child);
    assert.equal(exitCode, 0, "BR-07: SIGTERM must result in a graceful stop, exit 0");
    assert.match(stderrBuf, /TOVU_CONTENT_DB/, "EC-08: a warning naming the ignored env var must be logged");
  } finally {
    if (!child.killed) child.kill("SIGKILL");
    removeFixtureTree(parent);
  }
});

test("B1: serve against a site whose content.db has 2 workspace rows succeeds (boots + responds), defaulting to the oldest — no more boot-bricking on a legitimately multi-workspace install", async () => {
  const { parent, dir } = await initFixture();
  const dbPath = resolveSiteDatabasePaths({ dir }).contentDbPath;
  const db = new Database(dbPath);
  db.prepare("INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)").run(
    "ws-added-later",
    "Added Later",
    "added-later",
    "2099-01-01T00:00:00.000Z"
  );
  db.close();

  const port = await getFreePort();
  const child = spawnServe([dir, "--port", String(port)]);
  try {
    await waitForHttpReady(port, child);
    const res = await fetch(`http://127.0.0.1:${port}/welcome`, { signal: fetchTimeoutSignal() });
    assert.equal(res.status, 200, "B1: serving must succeed and reach the original (oldest) workspace's seeded content, not crash");
    assert.match(await res.text(), /Welcome to Tovu/);
    await stopGracefully(child);

    // Make the later-inserted workspace older, so rowid/insertion order cannot pass.
    const db = new Database(dbPath);
    db.prepare("UPDATE workspaces SET created_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", "ws-added-later");
    db.prepare("INSERT INTO posts (id, workspace_id, title, slug, body_json, status, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      "post-later-oldest", "ws-added-later", "Later Inserted Oldest", "later-oldest",
      JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "later-oldest-body-marker" }] }] }),
      "published", "2026-09-30T00:00:00.000Z", 1
    );
    db.close();
    const reordered = spawnServe([dir, "--port", String(port)]);
    try {
      await waitForHttpReady(port, reordered);
      const selected = await fetch(`http://127.0.0.1:${port}/later-oldest`, { signal: fetchTimeoutSignal() });
      assert.equal(selected.status, 200, "the later-inserted but older workspace must be served");
      assert.match(await selected.text(), /later-oldest-body-marker/);
      const unselected = await fetch(`http://127.0.0.1:${port}/welcome`, { signal: fetchTimeoutSignal() });
      assert.equal(unselected.status, 404);
    } finally {
      if (reordered.exitCode === null && !reordered.killed) await stopGracefully(reordered);
    }
  } finally {
    if (child.exitCode === null && !child.killed) {
      await stopGracefully(child);
    }
    removeFixtureTree(parent);
  }
});

test("B1: --workspace <id> selects a non-default workspace explicitly", async () => {
  const { parent, dir } = await initFixture();
  const dbPath = resolveSiteDatabasePaths({ dir }).contentDbPath;
  const db = new Database(dbPath);
  db.prepare("INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)").run(
    "ws-second",
    "Second",
    "second",
    "2099-01-01T00:00:00.000Z"
  );
  db.prepare("INSERT INTO posts (id, workspace_id, title, slug, body_json, status, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
    "post-second", "ws-second", "Second Workspace Article", "second-article",
    JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "second-workspace-body-marker" }] }] }),
    "published", "2026-09-30T00:00:00.000Z", 1
  );
  db.close();

  const port = await getFreePort();
  const child = spawnServe([dir, "--port", String(port), "--workspace", "ws-second"]);
  try {
    await waitForHttpReady(port, child);
    const res = await fetch(`http://127.0.0.1:${port}/welcome`, { signal: fetchTimeoutSignal() });
    assert.equal(res.status, 404, "the original workspace's welcome post must be unavailable");
    const selected = await fetch(`http://127.0.0.1:${port}/second-article`, { signal: fetchTimeoutSignal() });
    assert.equal(selected.status, 200, "--workspace ws-second must serve that workspace's content");
    assert.match(await selected.text(), /second-workspace-body-marker/);
  } finally {
    if (child.exitCode === null && !child.killed) {
      await stopGracefully(child);
    }
    removeFixtureTree(parent);
  }
});

test("--workspace <id> naming no existing workspace is rejected as VALIDATION (exit 2)", async () => {
  const { parent, dir } = await initFixture();
  try {
    const result = runCliSync(["serve", dir, "--workspace", "does-not-exist"]);
    assert.equal(result.status, 2, `stderr: ${result.stderr}`);
    assert.match(result.stderr, /^tovu: VALIDATION:/m);
  } finally {
    removeFixtureTree(parent);
  }
});

test("CR-R04/CR-R01 (systemic gap): tovu serve spawned from a DIFFERENT cwd than the install dir still finds built-in themes and never leaks a themes/uploads dir into that foreign cwd — the whole suite otherwise always spawns from the repo root, which accidentally made the process.cwd()-relative bug invisible", async () => {
  const { parent, dir } = await initFixture();
  const foreignCwd = mkTempParent();
  const port = await getFreePort();
  const child = spawnServe([dir, "--port", String(port)], {}, foreignCwd);
  try {
    await waitForHttpReady(port, child);
    const res = await fetch(`http://127.0.0.1:${port}/welcome`, { signal: fetchTimeoutSignal() });
    const body = await res.text();
    assert.equal(res.status, 200);
    assert.doesNotMatch(body, /No themes installed/, "CR-R04: built-in themes must resolve package-relative, not against the foreign cwd tovu was launched from");
    assert.ok(!fs.existsSync(path.join(foreignCwd, "themes")), "no themes/ dir should ever be created in the launching cwd");
    assert.ok(!fs.existsSync(path.join(foreignCwd, "uploads")), "CR-R01: uploads must resolve against the install dir, not leak an uploads/ dir into the launching cwd");
  } finally {
    if (child.exitCode === null && !child.killed) {
      await stopGracefully(child);
    }
    removeFixtureTree(parent);
    fs.rmSync(foreignCwd, { recursive: true, force: true });
  }
});

test("AC-08 (CLI-specific slice): a real HTTP request against a spawned tovu serve process reaches the seeded content end to end", async () => {
  const { parent, dir } = await initFixture();
  const marker = `cli-content-body-${randomUUID()}`;
  const db = new Database(resolveSiteDatabasePaths({ dir }).contentDbPath);
  const row = db.prepare("SELECT body_json FROM posts WHERE slug = ?").get("welcome") as { body_json: string };
  const document = JSON.parse(row.body_json);
  document.content.push({ type: "paragraph", content: [{ type: "text", text: marker }] });
  assert.equal(db.prepare("UPDATE posts SET body_json = ? WHERE slug = ?").run(JSON.stringify(document), "welcome").changes, 1);
  db.close();
  const port = await getFreePort();
  const child = spawnServe([dir, "--port", String(port)]);
  try {
    await waitForHttpReady(port, child);
    const res = await fetch(`http://127.0.0.1:${port}/welcome`, { signal: fetchTimeoutSignal() });
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /Welcome to Tovu/);
    assert.ok(body.includes(marker), "the persisted post body must render through the spawned CLI");
  } finally {
    if (child.exitCode === null && !child.killed) {
      await stopGracefully(child);
    }
    removeFixtureTree(parent);
  }
});

interface ExportedSpan {
  name: string;
  attributes: Array<{ key: string; value: { stringValue?: string; intValue?: number | string } }>;
}

/** Records and decodes the JSON OTLP/HTTP exports used by OTLPTraceExporter. */
async function startFakeOtlpCollector(): Promise<{ url: string; receivedCount: () => number; spans: () => ExportedSpan[]; close: () => Promise<void> }> {
  let receivedCount = 0;
  const spans: ExportedSpan[] = [];
  const server = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      if (req.url === "/v1/traces" && body.length > 0) {
        receivedCount += 1;
        const exported = JSON.parse(body.toString("utf8")) as { resourceSpans: Array<{ scopeSpans: Array<{ spans: ExportedSpan[] }> }> };
        for (const resource of exported.resourceSpans) {
          for (const scope of resource.scopeSpans) spans.push(...scope.spans);
        }
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  const port = await getFreePort();
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${port}`,
    receivedCount: () => receivedCount,
    spans: () => spans,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("OTLP fixture retains spans across resources and ignores unrelated or empty requests", async (t) => {
  const collector = await startFakeOtlpCollector();
  t.after(() => collector.close());
  const body = JSON.stringify({ resourceSpans: [
    { scopeSpans: [{ spans: [{ name: "first", attributes: [{ key: "http.method", value: { stringValue: "GET" } }] }] }] },
    { scopeSpans: [{ spans: [{ name: "second", attributes: [] }] }, { spans: [{ name: "third", attributes: [] }] }] },
  ] });
  const accepted = await fetch(`${collector.url}/v1/traces`, {
    method: "POST", body, signal: fetchTimeoutSignal(),
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), {});
  assert.equal(collector.receivedCount(), 1);
  assert.deepEqual(collector.spans(), [
    { name: "first", attributes: [{ key: "http.method", value: { stringValue: "GET" } }] },
    { name: "second", attributes: [] },
    { name: "third", attributes: [] },
  ]);

  // Vary only one guard at a time: a full envelope on the wrong route, then an empty trace body.
  const unrelated = await fetch(`${collector.url}/health`, { method: "POST", body, signal: fetchTimeoutSignal() });
  assert.equal(unrelated.status, 200);
  assert.deepEqual(await unrelated.json(), {});
  const empty = await fetch(`${collector.url}/v1/traces`, { method: "POST", body: "", signal: fetchTimeoutSignal() });
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), {});
  assert.equal(collector.receivedCount(), 1);
  assert.deepEqual(collector.spans().map(span => span.name), ["first", "second", "third"]);
});

async function seedAndConflictOwnerRole({ dir, dbPath, identityEnv }: { dir: string; dbPath: string; identityEnv: { TOVU_ADMIN_USER: string; TOVU_ADMIN_PASSWORD: string } }) {
  // First boot seeds identity fully (owner user + the 4 built-in roles/policies) and shuts down
  // cleanly — this is the ONE code path allowed to seed identity, so a real boot is required before
  // the corruption step below can mean anything.
  const firstBootPort = await getFreePort();
  const firstBoot = spawnServe([dir, "--port", String(firstBootPort)], identityEnv);
  try {
    await waitForHttpReady(firstBootPort, firstBoot);
    const login = await fetch(`http://127.0.0.1:${firstBootPort}/api/admin/v1/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: identityEnv.TOVU_ADMIN_USER, password: identityEnv.TOVU_ADMIN_PASSWORD }),
      signal: fetchTimeoutSignal(),
    });
    assert.equal(login.status, 200, "the controlled owner must have finished seeding");
  } finally {
    if (firstBoot.exitCode === null && !firstBoot.killed) {
      await stopGracefully(firstBoot);
    }
  }

  // Built-in rows now resume safely. A same-named non-built-in role is a real
  // conflict the current seeder refuses to adopt; force that reachable rejection.
  const db = new Database(dbPath);
  try {
    const roles = db.prepare("SELECT id, name FROM roles WHERE workspace_id = ? ORDER BY name").all("workspace-local");
    assert.equal(roles.length, 4);
    assert.equal(db.prepare("DELETE FROM identity_users WHERE username = ?").run(identityEnv.TOVU_ADMIN_USER).changes, 1);
    const remainingOwner = db.prepare("SELECT count(*) AS n FROM identity_users WHERE username = ?").get(identityEnv.TOVU_ADMIN_USER) as { n: number };
    assert.equal(remainingOwner.n, 0);
    assert.deepEqual(db.prepare("SELECT id, name FROM roles WHERE workspace_id = ? ORDER BY name").all("workspace-local"), roles);
    assert.equal(db.prepare("UPDATE roles SET is_builtin = 0 WHERE workspace_id = ? AND name = ?").run("workspace-local", "owner").changes, 1);
  } finally {
    db.close();
  }
}

test("an identity re-seed failure from a non-built-in owner role conflict must be logged while the serve process continues serving content", async () => {
  const { parent, dir } = await initFixture();
  const dbPath = resolveSiteDatabasePaths({ dir }).contentDbPath;
  const identityEnv = { TOVU_ADMIN_USER: "reseed-owner", TOVU_ADMIN_PASSWORD: "reseed-test-password" };

  await seedAndConflictOwnerRole({ dir, dbPath, identityEnv });

  const secondBootPort = await getFreePort();
  const secondBoot = spawnServe([dir, "--port", String(secondBootPort)], identityEnv);
  let stderrBuf = "";
  secondBoot.stderr.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString();
  });
  let exited = false;
  let exitCode: number | null = null;
  secondBoot.on("exit", (code) => {
    exited = true;
    exitCode = code;
  });

  try {
    const deadline = Date.now() + 20_000 * loadFactor();
    while (!stderrBuf.includes("seedIdentity: a non-built-in role named 'owner'") && !exited && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.match(stderrBuf, /seedIdentity: a non-built-in role named 'owner'/, "the injected seed failure must actually occur");
    await waitForHttpReady(secondBootPort, secondBoot);
    const res = await fetch(`http://127.0.0.1:${secondBootPort}/welcome`, { signal: fetchTimeoutSignal() });
    assert.equal(res.status, 200, "the second boot must continue serving after the seed rejection");
    assert.match(await res.text(), /Welcome to Tovu/);

    assert.equal(
      exited,
      false,
      `the process must survive an unhandled rejection on the ownerPrincipalId fork, not crash (exit code was ${String(exitCode)}); stderr:\n${stderrBuf}`
    );
  } finally {
    if (!exited) await stopGracefully(secondBoot);
    removeFixtureTree(parent);
  }
});

async function installOtlpProvider({ port, collector }: { port: number; collector: Awaited<ReturnType<typeof startFakeOtlpCollector>> }) {
  // Provider wave 2 retired env selection. Install the provider distribution's real artifact, enable it,
  // and save through the same settings owner the admin uses, then prove selection on restart.
  const packagePath = require.resolve("@jini-ai/provider-plugins/package.json");
  const providerPackage = JSON.parse(fs.readFileSync(packagePath, "utf8")) as { name: string; version: string };
  assert.equal(providerPackage.name, "@jini-ai/provider-plugins");
  const artifact = { id: "observability-opentelemetry", path: path.join(path.dirname(packagePath), "plugins", "observability-opentelemetry", providerPackage.version) };
  assert.ok(fs.existsSync(path.join(artifact.path, "jini.plugin.json")), "ENV: the prebuilt OpenTelemetry provider subpath is required for the CLI OTLP integration");
  const baseUrl = `http://127.0.0.1:${port}`;
  const cookie = await loginAsOwner(baseUrl);
  const headers = { cookie, "content-type": "application/json" };
  const pluginsUrl = `${baseUrl}/api/admin/v1/workspaces/workspace-local/plugins`;
  const source = { kind: "folder", path: artifact.path };
  const preview = await fetch(`${pluginsUrl}/install/preview`, { method: "POST", headers, body: JSON.stringify({ source }), signal: fetchTimeoutSignal() });
  assert.equal(preview.status, 200, await preview.clone().text());
  const { plugin } = await preview.json() as { plugin: { digest: string } };
  const installed = await fetch(`${pluginsUrl}/install`, { method: "POST", headers, body: JSON.stringify({ source, expectedDigest: plugin.digest }), signal: fetchTimeoutSignal() });
  assert.equal(installed.status, 201, await installed.text());
  const providerUrl = `${pluginsUrl}/${artifact.id}`;
  const enabled = await fetch(providerUrl, { method: "PATCH", headers, body: JSON.stringify({ enabled: true }), signal: fetchTimeoutSignal() });
  assert.equal(enabled.status, 200, await enabled.text());
  const saved = await fetch(`${providerUrl}/provider-settings`, { method: "PUT", headers, body: JSON.stringify({ values: { endpoint: collector.url, auth: "none" } }), signal: fetchTimeoutSignal() });
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal((await saved.json() as { appliesAt: string }).appliesAt, "restart");
}

async function assertExportedRequestSpan({ collector, requestId }: { collector: Awaited<ReturnType<typeof startFakeOtlpCollector>>; requestId: string }) {
  const factor = loadFactor();
  // Previously OTEL_BSP_SCHEDULE_DELAY shortened this wait. The provider now owns its 5s batch
  // interval, so the deadline allows the production batching window without env overrides.
  const deadline = Date.now() + 10_000 * factor;
  // Jini 4c712e5b6 replaces raw request paths with router templates; the echoed id still
  // identifies this exact content request without exporting an arbitrary slug or token.
  const requestedSpan = () => collector.spans().find((span) =>
    span.attributes.some((attr) => attr.key === "http.request.id" && attr.value.stringValue === requestId)
  );
  while (!requestedSpan() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  assert.ok(
    collector.receivedCount() > 0,
    `the spawned tovu serve process must export at least one span through the saved provider settings within ${Math.round((10_000 * factor) / 1000)}s`
  );
  const span = requestedSpan();
  assert.ok(span, "a readiness or startup span cannot substitute for the uniquely named content request");
  assert.ok(span.attributes.some((attr) => attr.key === "http.method" && attr.value.stringValue === "GET"));
  assert.ok(span.attributes.some((attr) => attr.key === "http.status_code" && Number(attr.value.intValue) === 200));
  assert.ok(span.attributes.some((attr) => attr.key === "http.route" && attr.value.stringValue === "/:slug"));
  assert.ok(span.attributes.some((attr) => attr.key === "http.target" && attr.value.stringValue === "/:slug"));
}

test("Constitution Article VIII proof: a request against a REALLY SPAWNED `tovu serve` process — not the in-memory or SQLite composition-root tier, the actual packaged CLI boot path this whole groundwork report was worried an instrumentation plan could silently miss — exports a real span through its saved, enabled provider plugin", async () => {
  const { parent, dir } = await initFixture();
  const requestPath = `/welcome-otlp-${randomUUID()}`;
  const db = new Database(resolveSiteDatabasePaths({ dir }).contentDbPath);
  assert.equal(db.prepare("UPDATE posts SET slug = ? WHERE slug = ?").run(requestPath.slice(1), "welcome").changes, 1);
  db.close();
  const port = await getFreePort();
  const collector = await startFakeOtlpCollector();
  // Checkout/test launches intentionally keep telemetry local. This collector-only integration
  // explicitly opts into the existing diagnostic override; provider installation is still required.
  const childEnv = {
    TOVU_ADMIN_USER: "admin", TOVU_ADMIN_PASSWORD: "tovu-dev", TOVU_PLUGIN_LOCAL_INSTALL: "1", TOVU_TELEMETRY_FORCE_ENABLE: "1",
    // Do not activate a developer's separate product telemetry destinations with this override.
    TOVU_PRODUCT_TELEMETRY_CONFIG: undefined, TOVU_PRODUCT_TELEMETRY_PREFS: undefined,
  };
  let child = spawnServe([dir, "--port", String(port)], childEnv);
  try {
    await waitForHttpReady(port, child);
    await installOtlpProvider({ port, collector });
    await stopGracefully(child);
    child = spawnServe([dir, "--port", String(port)], childEnv);
    await waitForHttpReady(port, child);
    const res = await fetch(`http://127.0.0.1:${port}${requestPath}`, { signal: fetchTimeoutSignal() });
    assert.equal(res.status, 200);
    const requestId = res.headers.get("x-request-id");
    assert.ok(requestId, "the content response must expose its trace correlation id");

    await assertExportedRequestSpan({ collector, requestId });
  } finally {
    if (child.exitCode === null && !child.killed) {
      await stopGracefully(child);
    }
    await collector.close();
    removeFixtureTree(parent);
  }
});

test("2026-09-05 dispatch: tovu serve mints TOVU_AGENT_DAEMON_TOKEN before spawning the agent daemon — `src/index.ts`'s `main()` calls `ensureAgentDaemonToken()` as its first statement (see `daemon-auth.ts`), but `serve.ts` never did, so every `tovu serve`-booted daemon answered fail-closed 503 to its own proxy. An unauthenticated request straight against the daemon's own port must get 401 (a real token is configured), never 503 (AGENT_DAEMON_UNCONFIGURED)", async () => {
  const { parent, dir } = await initFixture();
  const port = await getFreePort();
  const daemonPort = await getFreePort();
  // Explicitly omit any inherited token, so serve.ts must mint one itself.
  const child = spawnServe([dir, "--port", String(port)], { JINI_AGENT_DAEMON_PORT: String(daemonPort), TOVU_AGENT_DAEMON_TOKEN: undefined });
  try {
    await waitForHttpReady(port, child);

    // Identity/settings readiness still precedes daemon spawn, but registration is now cold.
    // Demand readiness as the signed-in owner before probing the daemon's own auth gate.
    const baseUrl = `http://127.0.0.1:${port}`;
    const cookie = await loginAsOwner(baseUrl);
    const activation = await fetch(`${baseUrl}/api/frontend-sessions/activate`, {
      method: "POST", headers: { cookie }, signal: fetchTimeoutSignal(),
    });
    assert.equal(activation.status, 204, await activation.text());

    // Keep the direct listener probe bounded instead of assuming HTTP readiness means it is up.
    const factor = loadFactor();
    const deadline = Date.now() + 20_000 * factor;
    let res: Response | undefined;
    while (Date.now() < deadline) {
      try {
        res = await fetch(`http://127.0.0.1:${daemonPort}/api/runs`, { signal: AbortSignal.timeout(FETCH_POLL_TIMEOUT_MS) });
        break;
      } catch {
        await sleep(150);
      }
    }
    if (!res) {
      throw new Error(`timed out waiting for the agent daemon to answer on 127.0.0.1:${daemonPort}`);
    }

    assert.notEqual(res.status, 503, "503 (AGENT_DAEMON_UNCONFIGURED) means TOVU_AGENT_DAEMON_TOKEN was never minted — serve.ts skipped ensureAgentDaemonToken()");
    assert.equal(res.status, 401, "an unauthenticated request against a CONFIGURED daemon must be 401 UNAUTHENTICATED, not any other status");
    const body = (await res.json()) as { code?: string };
    assert.equal(body.code, "UNAUTHENTICATED");
  } finally {
    if (child.exitCode === null && !child.killed) {
      await stopGracefully(child);
    }
    removeFixtureTree(parent);
  }
});

test("serve shutdown helper rejects exactly at its deadline when SIGTERM is ignored", { timeout: 10_000 }, async (t) => {
  const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); process.stdout.write('ready');"]);
  const exited = once(child, "exit");
  t.after(async () => { child.kill("SIGKILL"); await exited; });
  const [ready] = await once(child.stdout, "data");
  assert.equal(String(ready), "ready");
  t.mock.method(os, "loadavg", () => [0, 0, 0]);
  t.mock.method(os, "availableParallelism", () => 4);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let rejection: unknown;
  const stopped = stopGracefully(child, 1000).catch(error => { rejection = error; });
  t.mock.timers.tick(999);
  await Promise.resolve();
  assert.equal(rejection, undefined, "shutdown must retain the full deadline");
  t.mock.timers.tick(1);
  await stopped;
  assert.ok(rejection instanceof Error);
  assert.equal(rejection.message, "server did not exit within 1s after SIGTERM (1-min load average 0.00)\nchild output was not captured at spawn");
  assert.equal(child.exitCode, null, "the timeout must report failure while the child is still alive");
  t.mock.timers.reset();
  child.kill("SIGKILL");
  await exited;
  assert.equal(child.signalCode, "SIGKILL");
  assert.equal(await stopGracefully(child), null, "an already signalled child needs no second shutdown wait");
});

test("serve shutdown helper preserves an already observed exit code", { timeout: 10_000 }, async (t) => {
  const child = spawn(process.execPath, ["-e", "process.exitCode = 7"]);
  t.after(() => { child.kill("SIGKILL"); });
  await once(child, "exit");
  assert.equal(child.exitCode, 7);
  assert.equal(await stopGracefully(child), 7);
});

test("serve shutdown helper returns immediately when spawning has no pid", { timeout: 10_000 }, async () => {
  const child = spawn(path.join(WORKER_COVERAGE_DIR, "missing-executable"));
  const failed = once(child, "error");
  assert.equal(await stopGracefully(child), null);
  const [error] = await failed;
  assert.equal((error as NodeJS.ErrnoException).code, "ENOENT");
});
