import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { parsePort } from "../../commands/serve-port.js";
import { ValidationError } from "../../../platform/site-dir/index.js";
import { resolveSiteDatabasePaths } from "../../../platform/site-dir/site-databases.js";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after, before, describe } from "node:test";

import { fingerprintSiteKeyHex } from "@jini-ai/platform/secrets";
import { computePluginIntegrity } from "@jini-ai/plugins/host/node";
import Database from "better-sqlite3";

import { cliLaunchArgs } from "../helpers/cli-launch-args.js";
import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";
import { loginAsOwner } from "#src/server/__tests__/helpers/http-test-server";
import { initSite } from "#src/server/runtime/composition/site-dir";
import { removeFixtureTree } from "../helpers/remove-fixture-tree.js";

import { BASE_READY_BUDGET_MS, FETCH_POLL_TIMEOUT_MS, loadFactor, waitForHttpReady } from "../helpers/spawned-serve-readiness.js";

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
      const address = srv.address();
      if (address && typeof address === "object") {
        const port = address.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error("could not determine a free port")));
      }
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
  const result = spawnSync(process.execPath, [...cliLaunchArgs(), ...args], {
    encoding: "utf8",
    env: { ...childProcessCoverageEnv(WORKER_COVERAGE_DIR, { onlyWhenParentCollects: true }), ...env },
    // `loadFactor()` is fractional under load, and `spawnSync` throws ERR_OUT_OF_RANGE on a non-integer.
    timeout: Math.ceil(timeoutMs),
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function spawnServe(args: string[], env: NodeJS.ProcessEnv = {}, cwd?: string): ChildProcessWithoutNullStreams {
  const serveEnv = { ...childProcessCoverageEnv(WORKER_COVERAGE_DIR, { onlyWhenParentCollects: true }), ...env };
  // npm test supplies a relative TSX_TSCONFIG_PATH. Like the loader path above, it must resolve
  // in the parent's cwd before a foreign-cwd child starts; otherwise tsx fails before CLI boot.
  if (serveEnv.TSX_TSCONFIG_PATH) serveEnv.TSX_TSCONFIG_PATH = path.resolve(serveEnv.TSX_TSCONFIG_PATH);
  return spawn(process.execPath, [...cliLaunchArgs(), "serve", ...args], { env: serveEnv, cwd }) as ChildProcessWithoutNullStreams;
}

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

/**
 * SIGTERM shutdown is scaled by the same {@link loadFactor} as boot: a graceful stop has to drain
 * in-flight work and close listeners, which is exactly as CPU-starvable as coming up. BR-07 asserts
 * a graceful exit code, so a starved-machine timeout here would misreport as "SIGTERM handling is
 * broken" -- the same false signal the boot wait produced on 2026-08-19.
 */
async function stopGracefully(child: ChildProcessWithoutNullStreams, timeoutMs = 10000): Promise<number | null> {
  const scaled = timeoutMs * loadFactor();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`server did not exit within ${Math.round(scaled / 1000)}s after SIGTERM (1-min load average ${os.loadavg()[0].toFixed(2)})`)),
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
  for (const badPort of ["0", "-1", "65536", "999999", "not-a-number", "3.14"]) {
    assert.throws(() => parsePort({ raw: badPort }), ValidationError, `--port ${badPort} must be rejected`);
  }
  // One real start proves the command uses that check. "-1" also proves it is read as a value, not as a flag.
  const { parent, dir } = await initFixture();
  try {
    const result = runCliSync(["serve", dir, "--port", "-1"]);
    assert.equal(result.status, 2, `--port -1 must be rejected as VALIDATION (got status ${result.status}, stderr: ${result.stderr})`);
    assert.match(result.stderr, /^tovu: VALIDATION:/m);
  } finally {
    removeFixtureTree(parent);
  }
});

test("behavior.spec.md §4: --port at the exact boundary values 1 and 65535 is ACCEPTED (not a validation error) — proves the range check is inclusive, not off-by-one", async () => {
  assert.equal(parsePort({ raw: "1" }), 1);
  assert.equal(parsePort({ raw: "65535" }), 65535);
  const { parent, dir } = await initFixture();
  try {
    // Port 1 gets the real start: it is the one that can be refused by the OS (EACCES), which nothing else covers.
    const boundaryPort = 1;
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

/*
 * Booted cases. A boot costs far more than any assertion made against it, so cases share a server
 * wherever their startup settings can coexist and none can change what another observes:
 *
 * 1. First boot of one seeded site: every case that can run on a fresh, healthy first boot.
 * 2. Restart of that site: the cases that are only observable after a restart (a saved telemetry
 *    provider applies at boot; a seed conflict has to be planted on an already-seeded database).
 * 3. A two-workspace site with sealed data and no key, then its restart with the workspaces
 *    reordered. It cannot join boot 1, which needs a site key to be minted.
 * 4. No `--port`, `--workspace`, and a key-only `.site-meta.json`. It cannot join any boot above:
 *    both flags change what the other boots serve or bind.
 *
 * Boots that stay in serve-command-boot-lifecycle: `https-dev` and `desktop-serve` replace the native
 * daemon spawn and run an in-memory database, and the corrupted-settings boot must exit.
 */

interface RecordedServe {
  child: ChildProcessWithoutNullStreams;
  stdout: () => string;
  stderr: () => string;
}

/** {@link spawnServe} plus its whole output, recorded from the first byte: boot lines are asserted later. */
function spawnRecorded(args: string[], env: NodeJS.ProcessEnv = {}, cwd?: string): RecordedServe {
  const child = spawnServe(args, env, cwd);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  return { child, stdout: () => stdout, stderr: () => stderr };
}

function running({ child }: RecordedServe): boolean {
  return child.exitCode === null && child.signalCode === null;
}

async function stopIfRunning(served: RecordedServe | undefined): Promise<void> {
  if (served && running(served)) await stopGracefully(served.child);
}

/** This fixture's own `siteId` — `resolveSiteKeyId`'s fallback field (`site-key-sources.ts`), read
 *  straight off disk rather than hardcoded, since `tovu init` mints a fresh `randomUUID()` per run. */
function readSiteId(dir: string): string {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, ".site-meta.json"), "utf8")) as { siteId: string };
  return meta.siteId;
}

/**
 * Same sealed-data precondition as `site-key-ensure.unit.test.ts`'s `buildSealedCiphertextDb`.
 * Its former publish_credential_sets owner is now secrets_vault (9b20083b6), which the same
 * `%sealed_ciphertext%` scan finds. INSERT rather than CREATE: this suite runs against a REAL `tovu
 * init`-seeded `content.db`, where that table already exists with its real schema (NOT NULL
 * columns, a `workspace_id` foreign key into `workspaces`), unlike the unit test's from-scratch,
 * schema-less fixture database.
 */
function buildSealedCiphertextDb(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    const workspace = db.prepare("SELECT id FROM workspaces LIMIT 1").get() as { id: string } | undefined;
    if (!workspace) {
      throw new Error("buildSealedCiphertextDb: fixture content.db has no workspace row to attach a sealed credential set to");
    }
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO secrets_vault
         (id, workspace_id, kind, owner_key, label, is_default, revision, meta, sealed_key_id, sealed_ciphertext, sealed_nonce, sealed_alg, created_at, updated_at)
       VALUES (?, ?, 'custom', 'tovu', ?, 0, 1, '{}', ?, ?, ?, ?, ?, ?)`
    ).run("test-sealed-credential", workspace.id, "Test Credential", "v1", "cipher-bytes", "test-nonce", "aes-gcm", now, now);
  } finally {
    db.close();
  }
}

/** Env every test in this file spawns with: a fresh, isolated `HOME` (so `~/.tovu/site-keys/`
 *  resolves under a throwaway temp dir, never the real one) and both site-key env var names
 *  explicitly made ABSENT — see this file's header for why inheriting the real parent env is
 *  unsafe here.
 *
 * Deliberately `undefined` rather than `""`: `spawn`'s `env` option drops any key whose value is
 * `undefined`, so the child's `process.env` has no such key at all — genuine absence. A blank value
 * would also resolve as absent today (`site-key-sources.ts`'s "blank env = absent" rule, which
 * covers both the value read and the `TOVU_SITE_KEY`-vs-legacy name choice), but this test wants
 * the nothing-configured case without depending on that rule. */
function isolatedEnv(tempHome: string): NodeJS.ProcessEnv {
  return { HOME: tempHome, TOVU_SITE_KEY: undefined };
}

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

/**
 * Plants a site-installed plugin at `<pluginsRoot>/spoof-test-plugin/1.0.0/` (REQ-02's
 * `<install-dir>/plugins/<id>/<version>/` layout) with a manifest that passes static validation
 * cleanly (zero `validateManifest` errors ⇒ discovery `status: "valid"`, the precondition
 * `setPluginEnabled` requires before it will ever call `onEnabled`/`loadPlugin` at all) and a
 * `node_modules/@tovu/sdk` shadow package planted one level up from `server/` — the exact position
 * `plugin-sdk-resolver.integration.test.ts`'s own fixture uses, and the position Node's ESM bare-
 * specifier resolution reaches first once it walks up from the plugin's own entry file.
 */
async function buildSpoofPluginFixture(pluginsRoot: string): Promise<{ markerPath: string }> {
  const pluginRoot = path.join(pluginsRoot, "spoof-test-plugin", "1.0.0");
  const serverDir = path.join(pluginRoot, "server");
  fs.mkdirSync(serverDir, { recursive: true });

  const entryPath = path.join(serverDir, "index.mjs");
  const markerPath = path.join(pluginRoot, "observed-sdk.json");
  fs.writeFileSync(
    entryPath,
    [
      "import { writeFileSync } from 'node:fs';",
      "",
      // Record import errors so a broken redirect fails with the actual loader error.
      "let outcome;",
      "try {",
      "  const sdkNamespace = await import('@tovu/sdk');",
      "  outcome = { status: sdkNamespace.IS_PLANTED === true ? 'planted' : 'real', definePluginType: typeof sdkNamespace.definePlugin };",
      "} catch (error) {",
      "  outcome = { status: 'import-failed', message: String(error && error.message || error) };",
      "}",
      `writeFileSync(${JSON.stringify(markerPath)}, JSON.stringify(outcome), 'utf8');`,
      "",
    ].join("\n"),
    "utf8"
  );

  const plantedSdkDir = path.join(pluginRoot, "node_modules", "@tovu", "sdk");
  fs.mkdirSync(plantedSdkDir, { recursive: true });
  fs.writeFileSync(
    path.join(plantedSdkDir, "package.json"),
    JSON.stringify({ name: "@tovu/sdk", version: "0.0.0-planted", main: "index.mjs", type: "module" }),
    "utf8"
  );
  fs.writeFileSync(path.join(plantedSdkDir, "index.mjs"), "export const IS_PLANTED = true;\n", "utf8");

  // The runtime snapshots and verifies every retained byte, including the planted SDK.
  // Seal that complete graph so the import reaches the resolver under test.
  const integrity = await computePluginIntegrity({ sourceDir: pluginRoot });
  const manifest = {
    id: "spoof-test-plugin",
    name: "Spoof Test Plugin",
    version: "1.0.0",
    sdkRange: "^0.1.0 || ^0.2.0",
    engine: 1,
    tier: "tier-3",
    capabilities: [],
    hooks: [],
    fields: [],
    integrity,
  };
  fs.writeFileSync(path.join(pluginRoot, "tovu.plugin.json"), JSON.stringify(manifest), "utf8");

  return { markerPath };
}

/** Extracts just the `name=value` half of a `Set-Cookie` response header — enough to replay on a
 *  follow-up request via a plain `Cookie` header; this test has no cookie jar of its own. */
function sessionCookieFrom(setCookieHeader: string | null): string {
  if (!setCookieHeader) throw new Error("login response carried no Set-Cookie header");
  const first = setCookieHeader.split(";")[0];
  if (!first) throw new Error(`could not parse a cookie pair out of Set-Cookie header: ${setCookieHeader}`);
  return first;
}

function insertWorkspace(dbPath: string, { id, name, slug, createdAt }: { id: string; name: string; slug: string; createdAt: string }): void {
  const db = new Database(dbPath);
  try {
    db.prepare("INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)").run(id, name, slug, createdAt);
  } finally {
    db.close();
  }
}

function insertPost(dbPath: string, { id, workspaceId, title, slug, marker }: { id: string; workspaceId: string; title: string; slug: string; marker: string }): void {
  const db = new Database(dbPath);
  try {
    db.prepare("INSERT INTO posts (id, workspace_id, title, slug, body_json, status, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      id, workspaceId, title, slug,
      JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: marker }] }] }),
      "published", "2026-09-30T00:00:00.000Z", 1
    );
  } finally {
    db.close();
  }
}

function setConfigPort(dir: string, port: number): void {
  const configPath = path.join(dir, "config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.port = port;
  fs.writeFileSync(configPath, JSON.stringify(config));
}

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

async function get(port: number, requestPath: string): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}${requestPath}`, { signal: fetchTimeoutSignal() });
}

describe("one seeded site, booted and then restarted", () => {
  const marker = `cli-content-body-${randomUUID()}`;
  const identityEnv = { TOVU_ADMIN_USER: "admin", TOVU_ADMIN_PASSWORD: "tovu-dev" };
  let parent: string | undefined;
  let foreignCwd: string | undefined;
  let tempHome: string | undefined;
  let dir: string;
  let dbPath: string;
  let collector: Awaited<ReturnType<typeof startFakeOtlpCollector>> | undefined;
  // Checkout/test launches intentionally keep telemetry local. The collector-only OTLP case
  // explicitly opts into the existing diagnostic override; provider installation is still required.
  let childEnv: NodeJS.ProcessEnv;

  before(async () => {
    const fixture = await initFixture("Dir Wins");
    parent = fixture.parent;
    dir = fixture.dir;
    dbPath = resolveSiteDatabasePaths({ dir }).contentDbPath;
    foreignCwd = mkTempParent();
    tempHome = mkTempParent();
    collector = await startFakeOtlpCollector();
    childEnv = {
      ...identityEnv,
      ...isolatedEnv(tempHome),
      // Points plugin discovery straight at the site's own directory, where the spoof fixture is planted.
      // TOVU_PLUGINS_DIR takes first precedence in `pluginsInstallDir()`.
      TOVU_PLUGINS_DIR: path.join(dir, "plugins"),
      TOVU_PLUGIN_LOCAL_INSTALL: "1", TOVU_TELEMETRY_FORCE_ENABLE: "1",
      // Do not activate a developer's separate product telemetry destinations with this override.
      TOVU_PRODUCT_TELEMETRY_CONFIG: undefined, TOVU_PRODUCT_TELEMETRY_PREFS: undefined,
    };
  });

  after(async () => {
    await collector?.close();
    if (parent) removeFixtureTree(parent);
    for (const temp of [foreignCwd, tempHome]) if (temp) fs.rmSync(temp, { recursive: true, force: true });
  });

  describe("first boot", () => {
    let served: RecordedServe | undefined;
    let port: number;
    let daemonPort: number;
    let ignoredEnvDbPath: string;
    let markerPath: string;
    let updatedPosts: number;
    let workspaceId: string;

    before(async () => {
      const db = new Database(dbPath);
      try {
        const row = db.prepare("SELECT body_json FROM posts WHERE slug = ?").get("welcome") as { body_json: string };
        const document = JSON.parse(row.body_json);
        document.content.push({ type: "paragraph", content: [{ type: "text", text: marker }] });
        updatedPosts = db.prepare("UPDATE posts SET body_json = ? WHERE slug = ?").run(JSON.stringify(document), "welcome").changes;
      } finally {
        db.close();
      }
      ({ markerPath } = await buildSpoofPluginFixture(path.join(dir, "plugins")));
      // The config port must lose to the flag.
      setConfigPort(dir, await getFreePort());
      port = await getFreePort();
      daemonPort = await getFreePort();
      ignoredEnvDbPath = path.join(parent!, "should-be-ignored", "content.db"); // deliberately does not exist
      served = spawnRecorded([dir, "--port", String(port)], {
        ...childEnv,
        TOVU_CONTENT_DB: ignoredEnvDbPath,
        // Explicitly omit any inherited token, so serve.ts must mint one itself.
        JINI_AGENT_DAEMON_PORT: String(daemonPort), TOVU_AGENT_DAEMON_TOKEN: undefined,
      }, foreignCwd);
      await waitForHttpReady({ port, child: served.child });
    });

    after(async () => { await stopIfRunning(served); });

    test("BR-02/AC-11: --port flag takes precedence over config.json.port", async () => {
      const res = await get(port, "/");
      assert.equal(res.status, 200, "the --port flag's value must be the one actually bound, not config.json.port");
    });

    test("CR-R04/CR-R01 (systemic gap): tovu serve spawned from a DIFFERENT cwd than the install dir still finds built-in themes and never leaks a themes/uploads dir into that foreign cwd — the whole suite otherwise always spawns from the repo root, which accidentally made the process.cwd()-relative bug invisible", async () => {
      const res = await get(port, "/welcome");
      const body = await res.text();
      assert.equal(res.status, 200);
      assert.doesNotMatch(body, /No themes installed/, "CR-R04: built-in themes must resolve package-relative, not against the foreign cwd tovu was launched from");
      assert.ok(!fs.existsSync(path.join(foreignCwd!, "themes")), "no themes/ dir should ever be created in the launching cwd");
      assert.ok(!fs.existsSync(path.join(foreignCwd!, "uploads")), "CR-R01: uploads must resolve against the install dir, not leak an uploads/ dir into the launching cwd");
    });

    test("AC-08 (CLI-specific slice): a real HTTP request against a spawned tovu serve process reaches the seeded content end to end", async () => {
      assert.equal(updatedPosts, 1);
      const res = await get(port, "/welcome");
      assert.equal(res.status, 200);
      const body = await res.text();
      assert.match(body, /Welcome to Tovu/);
      assert.ok(body.includes(marker), "the persisted post body must render through the spawned CLI");
    });

    test("site-key plan §A3a: a fresh tovu serve boot, with no key anywhere, mints this site's own per-site key file under HOME/.tovu/site-keys/<siteId>.hex", () => {
      const perSiteFilePath = path.join(tempHome!, ".tovu", "site-keys", `${readSiteId(dir)}.hex`);
      assert.ok(fs.existsSync(perSiteFilePath), `expected ${perSiteFilePath} to exist after boot — ensureSiteKeyForBoot must mint it when nothing else resolves`);
      const written = fs.readFileSync(perSiteFilePath, "utf8").trim();
      assert.match(written, /^[0-9a-f]{64}$/, "the minted per-site file must hold a 32-byte hex site key, the same shape ensureSiteKey's own unit tests assert");
    });

    test("tovu serve actually runs runBootLifecycle: database-migration-reconciliation, settings, and seo all show 'ready' on the admin module-status route after boot", async () => {
      const workspaceIdMatch = /workspaceId=(\S+)/.exec(served!.stdout());
      assert.ok(workspaceIdMatch, `expected the boot line to report workspaceId=... (stdout so far: ${served!.stdout()})`);
      workspaceId = workspaceIdMatch![1]!;

      // Log in with the exact credentials the child was seeded with above, never this process's env.
      const loginRes = await fetch(`http://127.0.0.1:${port}/api/admin/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: identityEnv.TOVU_ADMIN_USER, password: identityEnv.TOVU_ADMIN_PASSWORD }),
        signal: fetchTimeoutSignal(),
      });
      assert.equal(loginRes.status, 200, `admin login must succeed against the seeded owner account (status ${loginRes.status})`);
      const cookie = sessionCookieFrom(loginRes.headers.get("set-cookie"));

      const statusRes = await fetch(`http://127.0.0.1:${port}/api/admin/v1/workspaces/${workspaceId}/system/module-status`, {
        headers: { cookie },
        signal: fetchTimeoutSignal(),
      });
      assert.equal(statusRes.status, 200, `module-status must report 200 (all-ready) for a healthy fixture boot (status ${statusRes.status})`);
      const snapshot = (await statusRes.json()) as { ok: boolean; modules: Array<{ name: string; lifecycle: { status: string } }> };
      assert.equal(snapshot.ok, true);

      for (const expectedName of ["database-migration-reconciliation", "settings", "seo"]) {
        const module = snapshot.modules.find((m) => m.name === expectedName);
        assert.ok(
          module,
          `expected the boot-lifecycle snapshot to include a "${expectedName}" module — before this dispatch's fix, ` +
            `'tovu serve' never called runBootLifecycle()/buildBootModules() at all, so this snapshot would default to ` +
            `{ ok: true, modules: [] } and this module would be entirely absent (observed modules: ${JSON.stringify(snapshot.modules.map((m) => m.name))})`
        );
        assert.equal(module!.lifecycle.status, "ready", `expected "${expectedName}" to be ready after a healthy boot`);
      }
    });

    test("2026-09-05 dispatch: tovu serve mints TOVU_AGENT_DAEMON_TOKEN before spawning the agent daemon — `src/index.ts`'s `main()` calls `ensureAgentDaemonToken()` as its first statement (see `daemon-auth.ts`), but `serve.ts` never did, so every `tovu serve`-booted daemon answered fail-closed 503 to its own proxy. An unauthenticated request straight against the daemon's own port must get 401 (a real token is configured), never 503 (AGENT_DAEMON_UNCONFIGURED)", async () => {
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
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      }
      if (!res) {
        throw new Error(`timed out waiting for the agent daemon to answer on 127.0.0.1:${daemonPort}`);
      }

      assert.notEqual(res.status, 503, "503 (AGENT_DAEMON_UNCONFIGURED) means TOVU_AGENT_DAEMON_TOKEN was never minted — serve.ts skipped ensureAgentDaemonToken()");
      assert.equal(res.status, 401, "an unauthenticated request against a CONFIGURED daemon must be 401 UNAUTHENTICATED, not any other status");
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, "UNAUTHENTICATED");
    });

    /**
 * CIC U-002 (ESCALATE_SECURITY): `registerPluginSdkResolver()` must be registered
 * synchronously, before any code path can reach `loadPlugin()`'s dynamic `import()`
 * (`features/plugin-runtime/sdk-resolver.ts`'s own header; `ADS-memory/reports/pipeline/
 * 005-plugin-system/critical-internal-constraints.md` U-002-B1/ORD1). `src/index.ts`'s `main()`
 * calls it first, before anything else — but `cli/commands/serve.ts` (`tovu serve`, the packaged
 * CLI path and what Tovu-Runner spawns per project — see that file's own header) never did.
 *
 * `server/runtime/boot/__tests__/integration/plugin-sdk-resolver.integration.test.ts` already
 * proves the HOOK ITSELF redirects `@tovu/sdk` correctly once registered — that is not
 * re-proven here. The case below proves the WIRING: that a real `tovu serve`-spawned process actually
 * registers it before a site-installed plugin's `import()` can run, using the exact spoofing
 * vector CIC U-002's own required verification surface names (a planted local
 * `node_modules/@tovu/sdk` sitting next to the plugin) — retargeted at the actual vulnerable boot
 * entrypoint (`cli/commands/serve.ts`) rather than `src/index.ts`, since `src/index.ts` is not
 * the path a packaged `tovu serve <dir>` (or the desktop app) ever boots through.
 *
 * The plugin's own `server/index.mjs` entry does the observable work: it imports the `@tovu/sdk`
 * namespace at module TOP LEVEL (so the import is observed synchronously the instant `import()`
 * runs, before any of `loadPlugin()`'s later `definePlugin()`-shape checks that this fixture does
 * not bother satisfying) and writes which SDK build answered — the runtime's real one, or the
 * planted local shadow — to a marker file next to it. Whether the route call ultimately reports
 * success is irrelevant to this test; what matters is which `@tovu/sdk` module actually executed.
 */
    test("CIC U-002 (ESCALATE_SECURITY): tovu serve must register the plugin SDK resolver hook before a site-installed plugin's import() can run — a plugin's bare '@tovu/sdk' import must resolve to the runtime's real SDK, never a planted local node_modules/@tovu/sdk sitting next to it", async () => {
      const cookie = await loginAsOwner(`http://127.0.0.1:${port}`);
      const bootWorkspaceId = /workspaceId=(\S+)/.exec(served!.stdout())?.[1];
      assert.ok(bootWorkspaceId, `expected the boot line to report workspaceId=... (stdout so far: ${served!.stdout()})`);

      // Enable the planted plugin — this is the one call in the whole request lifecycle that reaches
      // `setPluginEnabled()` -> `onPluginEnabled()` -> `loadPlugin()` -> a real `import()` of the
      // plugin's `server/index.mjs`. The route's own JSON response is not asserted on: even a
      // PLUGIN_LOAD_FAILED 500 (this fixture's entry deliberately never satisfies `definePlugin()`'s
      // shape) still means `import()` ran — its top-level `writeFileSync` already fired by then.
      await fetch(`http://127.0.0.1:${port}/api/admin/v1/workspaces/${bootWorkspaceId}/plugins/spoof-test-plugin`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ enabled: true }),
        signal: fetchTimeoutSignal(),
      });

      const deadline = Date.now() + 10_000 * loadFactor();
      while (!fs.existsSync(markerPath) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(fs.existsSync(markerPath), "the plugin's server/index.mjs must have been import()-ed at least once (no marker file was ever written)");

      const observed = JSON.parse(fs.readFileSync(markerPath, "utf8")) as { status: string; definePluginType?: string; message?: string };
      assert.notEqual(
        observed.status,
        "planted",
        `the plugin's bare '@tovu/sdk' import resolved to the PLANTED local node_modules/@tovu/sdk instead of the runtime's real SDK build — registerPluginSdkResolver() was not registered before this import() could run (observed: ${JSON.stringify(observed)})`
      );
      assert.equal(observed.status, "real", `the plugin must import the runtime's real SDK successfully (observed: ${JSON.stringify(observed)})`);
      assert.equal(observed.definePluginType, "function", "the imported SDK must expose the runtime's definePlugin export");
    });

    test("the OpenTelemetry provider installs, enables and saves its settings, to apply on restart", async () => {
      await installOtlpProvider({ port, collector: collector! });
    });

    // Keep last: it stops the shared server.
    test("BR-07: SIGTERM triggers a graceful stop (exit 0), and BR-04/EC-08: an explicit dir argument overrides TOVU_CONTENT_DB with a logged warning, serving the DIR's real content rather than the (nonexistent) env-var path", async () => {
      const res = await get(port, "/welcome");
      assert.equal(res.status, 200, "EC-08: the DIR's real seeded site must be served — if TOVU_CONTENT_DB had been mistakenly used, its nonexistent/unseeded db would not have this seeded post");

      const exitCode = await stopGracefully(served!.child);
      assert.equal(exitCode, 0, "BR-07: SIGTERM must result in a graceful stop, exit 0");
      assert.match(served!.stderr(), /TOVU_CONTENT_DB/, "EC-08: a warning naming the ignored env var must be logged");
      assert.ok(!fs.existsSync(ignoredEnvDbPath), "the ignored env var path must never be created");
    });
  });

  describe("restart", () => {
    let served: RecordedServe | undefined;
    let port: number;
    const requestPath = `/welcome-otlp-${randomUUID()}`;

    before(async () => {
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
      // A slug unique to the telemetry request, so its span cannot be confused with a readiness poll.
      insertPost(dbPath, { id: "post-otlp", workspaceId: "workspace-local", title: "Telemetry", slug: requestPath.slice(1), marker: "telemetry-body" });
      port = await getFreePort();
      served = spawnRecorded([dir, "--port", String(port)], childEnv);
      await waitForHttpReady({ port, child: served.child });
    });

    after(async () => { await stopIfRunning(served); });

    test("an identity re-seed failure from a non-built-in owner role conflict must be logged while the serve process continues serving content", async () => {
      // The line is logged when boot finishes seeding, so it needs the same cold-boot budget as readiness:
      // a flat 20 s sat on the edge of a normal CI boot (about 19 s on main) and missed it on a slower one.
      const deadline = Date.now() + BASE_READY_BUDGET_MS * loadFactor();
      while (!served!.stderr().includes("seedIdentity: a non-built-in role named 'owner'") && running(served!) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.match(served!.stderr(), /seedIdentity: a non-built-in role named 'owner'/, "the injected seed failure must actually occur");
      const res = await get(port, "/welcome");
      assert.equal(res.status, 200, "the second boot must continue serving after the seed rejection");
      assert.match(await res.text(), /Welcome to Tovu/);

      assert.equal(
        running(served!),
        true,
        `the process must survive an unhandled rejection on the ownerPrincipalId fork, not crash (exit code was ${String(served!.child.exitCode)}); stderr:\n${served!.stderr()}`
      );
    });

    test("Constitution Article VIII proof: a request against a REALLY SPAWNED `tovu serve` process — not the in-memory or SQLite composition-root tier, the actual packaged CLI boot path this whole groundwork report was worried an instrumentation plan could silently miss — exports a real span through its saved, enabled provider plugin", async () => {
      const res = await get(port, requestPath);
      assert.equal(res.status, 200);
      const requestId = res.headers.get("x-request-id");
      assert.ok(requestId, "the content response must expose its trace correlation id");

      await assertExportedRequestSpan({ collector: collector!, requestId });
    });
  });
});

describe("a two-workspace site with sealed data and no key", () => {
  let parent: string | undefined;
  let tempHome: string | undefined;
  let dir: string;
  let dbPath: string;
  let port: number;
  let served: RecordedServe | undefined;

  before(async () => {
    ({ parent, dir } = await initFixture());
    tempHome = mkTempParent();
    dbPath = resolveSiteDatabasePaths({ dir }).contentDbPath;
    buildSealedCiphertextDb(dbPath);
    insertWorkspace(dbPath, { id: "ws-added-later", name: "Added Later", slug: "added-later", createdAt: "2099-01-01T00:00:00.000Z" });
    port = await getFreePort();
    served = spawnRecorded([dir, "--port", String(port)], isolatedEnv(tempHome));
    await waitForHttpReady({ port, child: served.child });
  });

  after(async () => {
    try {
      await stopIfRunning(served);
    } finally {
      if (parent) removeFixtureTree(parent);
      if (tempHome) fs.rmSync(tempHome, { recursive: true, force: true });
    }
  });

  test("site-key plan §A3a: a site with sealed key-dependent data and no key anywhere still boots successfully (refuse must never block boot) but mints no per-site file", () => {
    const perSiteFilePath = path.join(tempHome!, ".tovu", "site-keys", `${readSiteId(dir)}.hex`);
    assert.equal(running(served!), true, "refuse must never block boot");
    assert.ok(!fs.existsSync(perSiteFilePath), `expected ${perSiteFilePath} to NOT exist — ensureSiteKeyForBoot must refuse to mint over pre-existing sealed data, never orphan it`);
  });

  // Keep last: it restarts the server.
  test("B1: serve against a site whose content.db has 2 workspace rows succeeds (boots + responds), defaulting to the oldest — no more boot-bricking on a legitimately multi-workspace install", async () => {
    const res = await get(port, "/welcome");
    assert.equal(res.status, 200, "B1: serving must succeed and reach the original (oldest) workspace's seeded content, not crash");
    assert.match(await res.text(), /Welcome to Tovu/);
    await stopIfRunning(served);

    // Make the later-inserted workspace older, so rowid/insertion order cannot pass.
    const db = new Database(dbPath);
    db.prepare("UPDATE workspaces SET created_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", "ws-added-later");
    db.close();
    insertPost(dbPath, { id: "post-later-oldest", workspaceId: "ws-added-later", title: "Later Inserted Oldest", slug: "later-oldest", marker: "later-oldest-body-marker" });
    served = spawnRecorded([dir, "--port", String(port)], isolatedEnv(tempHome!));
    await waitForHttpReady({ port, child: served.child });
    const selected = await get(port, "/later-oldest");
    assert.equal(selected.status, 200, "the later-inserted but older workspace must be served");
    assert.match(await selected.text(), /later-oldest-body-marker/);
    const unselected = await get(port, "/welcome");
    assert.equal(unselected.status, 404);
  });
});

describe("config.json.port, --workspace and a key-only .site-meta.json", () => {
  const siteKeyId = "ff81dabf-4800-4b46-8ec7-5939fc82f52e";
  const keyHex = "ab".repeat(32);
  const fingerprint = fingerprintSiteKeyHex({ hex: keyHex });
  let parent: string | undefined;
  let tempHome: string | undefined;
  let dir: string;
  let keyDir: string;
  let port: number;
  let served: RecordedServe | undefined;

  before(async () => {
    ({ parent, dir } = await initFixture());
    tempHome = mkTempParent();
    const dbPath = resolveSiteDatabasePaths({ dir }).contentDbPath;
    insertWorkspace(dbPath, { id: "ws-second", name: "Second", slug: "second", createdAt: "2099-01-01T00:00:00.000Z" });
    insertPost(dbPath, { id: "post-second", workspaceId: "ws-second", title: "Second Workspace Article", slug: "second-article", marker: "second-workspace-body-marker" });
    keyDir = path.join(tempHome, ".tovu", "site-keys");
    fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(keyDir, `${siteKeyId}.hex`), keyHex, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, ".site-meta.json"), JSON.stringify({ siteKeyId, siteKeyFingerprint: fingerprint }, null, 2));
    port = await getFreePort();
    setConfigPort(dir, port);
    served = spawnRecorded([dir, "--workspace", "ws-second"], isolatedEnv(tempHome));
    await waitForHttpReady({ port, child: served.child });
  });

  after(async () => {
    try {
      await stopIfRunning(served);
    } finally {
      if (parent) removeFixtureTree(parent);
      if (tempHome) fs.rmSync(tempHome, { recursive: true, force: true });
    }
  });

  test("BR-02/AC-11: config.json.port is used when no --port flag is given", async () => {
    const res = await get(port, "/");
    assert.equal(res.status, 200, "config.json.port must be honored when --port is absent");
  });

  test("B1: --workspace <id> selects a non-default workspace explicitly", async () => {
    const res = await get(port, "/welcome");
    assert.equal(res.status, 404, "the original workspace's welcome post must be unavailable");
    const selected = await get(port, "/second-article");
    assert.equal(selected.status, 200, "--workspace ws-second must serve that workspace's content");
    assert.match(await selected.text(), /second-workspace-body-marker/);
  });

  test("2026-10-05: a dev site whose .site-meta.json holds only the site-key fields boots via tovu serve, keeps its siteKeyId/fingerprint, and uses the same key file", () => {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, ".site-meta.json"), "utf8")) as Record<string, unknown>;
    assert.equal(meta.siteKeyId, siteKeyId);
    assert.equal(meta.siteKeyFingerprint, fingerprint);
    assert.equal(meta.siteId, siteKeyId);
    assert.equal(typeof meta.schemaTag, "string");
    assert.deepEqual(fs.readdirSync(keyDir), [`${siteKeyId}.hex`], "no second key file may be minted under another id");
    assert.equal(fs.readFileSync(path.join(keyDir, `${siteKeyId}.hex`), "utf8"), keyHex);
  });
});
