import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { resolveSiteDatabasePaths } from "../../../platform/site-dir/site-databases.js";
import { fingerprintSiteKeyHex } from "#src/features/webhooks/keyring.env";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import Database from "better-sqlite3";

import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";
import { removeFixtureTree } from "../helpers/remove-fixture-tree.js";

const require = createRequire(import.meta.url);

/**
 * @file Site-key plan (`ADS-memory/.local-artifacts/plan-site-key-2026-09-24.md`) §A3a — the boot
 * path's own integration coverage: `tovu serve` must actually call `ensureSiteKeyForBoot` (wired in
 * `cli/commands/serve.ts`), not just have the function exist and pass its unit tests in isolation.
 *
 * Two cases, matching the plan's own A3a acceptance text verbatim:
 * 1. A fresh site, no key anywhere → the per-site file is minted during boot.
 * 2. A site with sealed key-dependent data and no key anywhere → boot still succeeds (this must
 *    never block boot — `ensureSiteKey`'s own `"refuse"` action semantics), but no file is created.
 *
 * Scoped to a filesystem assertion (the per-site file's presence/absence under a temp `HOME`), not
 * an authenticated HTTP round trip against the admin site key route — that route needs a
 * login/cookie flow this suite has no existing pattern for, and A3b's own route tests will cover
 * that surface directly. See the historical Stage A3 dispatch dated 2026-09-24 for the reasoning this file was modeled from.
 *
 * `HOME` is explicitly overridden to a fresh temp directory per test, and
 * The primary and deprecated site-key environment variables are explicitly blanked in the child's env — never
 * relying on merely inheriting `process.env` (via `childProcessCoverageEnv`, which copies the FULL
 * parent env): the owner's shell may already export a real site key. Blank string is this
 * codebase's own established "treat as absent" convention (`development/scripts/start.mjs`'s
 * `clearBlankSiteKeyEnv`).
 */

const CLI_MAIN = path.resolve(import.meta.dirname, "../../main.ts");
const TSX_LOADER = require.resolve("tsx");

const WORKER_COVERAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-serve-site-key-worker-coverage-"));
after(() => fs.rmSync(WORKER_COVERAGE_DIR, { recursive: true, force: true }));

function mkTempParent(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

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

/** See `serve-command.integration.test.ts`'s identical helper for the full "why" — a shared, load-
 *  scaled deadline so a busy CI/dev machine does not turn a healthy boot into a false failure. */
function loadFactor(): number {
  // The repository requires Node >=24, where availableParallelism is always present.
  const cores = os.availableParallelism();
  const ratio = os.loadavg()[0] / Math.max(cores, 1);
  return Math.min(Math.max(ratio, 1), 6);
}

function runCliSync(args: string[], env: NodeJS.ProcessEnv = {}, timeoutMs = Math.round(30_000 * loadFactor())): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ["--import", TSX_LOADER, CLI_MAIN, ...args], { encoding: "utf8", env: { ...childProcessCoverageEnv(WORKER_COVERAGE_DIR), ...env }, timeout: timeoutMs });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function spawnServe(args: string[], env: NodeJS.ProcessEnv = {}): ChildProcessWithoutNullStreams {
  return spawn(process.execPath, ["--import", TSX_LOADER, CLI_MAIN, "serve", ...args], { env: { ...childProcessCoverageEnv(WORKER_COVERAGE_DIR), ...env } }) as ChildProcessWithoutNullStreams;
}

const FETCH_POLL_TIMEOUT_MS = 2000;

async function waitForHttpReady(port: number, child: ChildProcessWithoutNullStreams, timeoutMs = 20000): Promise<void> {
  const factor = loadFactor();
  const deadline = Date.now() + timeoutMs * factor;
  let exited = false;
  let exitCode: number | null = null;
  let stderrBuf = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString();
  });
  child.on("exit", (code) => {
    exited = true;
    exitCode = code;
  });
  while (Date.now() < deadline) {
    if (exited) throw new Error(`server process exited early (code ${exitCode}) before becoming ready; stderr:\n${stderrBuf}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(FETCH_POLL_TIMEOUT_MS) });
      void res.text();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  throw new Error(
    `timed out waiting for http://127.0.0.1:${port}/ to respond after ${Math.round((timeoutMs * factor) / 1000)}s; stderr so far:\n${stderrBuf}`
  );
}

async function stopGracefully(child: ChildProcessWithoutNullStreams, timeoutMs = 10000): Promise<number | null> {
  const scaled = timeoutMs * loadFactor();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`server did not exit within ${Math.round(scaled / 1000)}s after SIGTERM`)),
      scaled
    );
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    child.kill("SIGTERM");
  });
}

function initFixture(parent: string, name = "Site Key Fixture"): string {
  const dir = path.join(parent, "site");
  const initResult = runCliSync(["init", dir, "--name", name]);
  assert.equal(initResult.status, 0, `fixture setup: tovu init must succeed (stderr: ${initResult.stderr})`);
  return dir;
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

test("sealed-data fixture refuses an empty workspace table before inserting credentials", (t) => {
  const parent = mkTempParent("tovu-sealed-fixture-empty-");
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const dbPath = path.join(parent, "content.db");
  const db = new Database(dbPath);
  try {
    db.exec("CREATE TABLE workspaces (id TEXT PRIMARY KEY)");
    assert.throws(() => buildSealedCiphertextDb(dbPath), {
      name: "Error",
      message: "buildSealedCiphertextDb: fixture content.db has no workspace row to attach a sealed credential set to",
    });
    assert.deepEqual(db.prepare("SELECT id FROM workspaces").all(), []);
  } finally {
    db.close();
  }
});

test("site-key plan §A3a: a fresh tovu serve boot, with no key anywhere, mints this site's own per-site key file under HOME/.tovu/site-keys/<siteId>.hex", async () => {
  const parent = mkTempParent("tovu-serve-site-key-mint-");
  const tempHome = mkTempParent("tovu-serve-site-key-mint-home-");
  const dir = initFixture(parent);
  const siteId = readSiteId(dir);
  const perSiteFilePath = path.join(tempHome, ".tovu", "site-keys", `${siteId}.hex`);

  const port = await getFreePort();
  const child = spawnServe([dir, "--port", String(port)], isolatedEnv(tempHome));
  try {
    await waitForHttpReady(port, child);

    assert.ok(fs.existsSync(perSiteFilePath), `expected ${perSiteFilePath} to exist after boot — ensureSiteKeyForBoot must mint it when nothing else resolves`);
    const written = fs.readFileSync(perSiteFilePath, "utf8").trim();
    assert.match(written, /^[0-9a-f]{64}$/, "the minted per-site file must hold a 32-byte hex site key, the same shape ensureSiteKey's own unit tests assert");
  } finally {
    if (child.exitCode === null && !child.killed) {
      await stopGracefully(child);
    }
    removeFixtureTree(parent);
    fs.rmSync(tempHome, { recursive: true, force: true });
  }
});

test("site-key plan §A3a: a site with sealed key-dependent data and no key anywhere still boots successfully (refuse must never block boot) but mints no per-site file", async () => {
  const parent = mkTempParent("tovu-serve-site-key-refuse-");
  const tempHome = mkTempParent("tovu-serve-site-key-refuse-home-");
  const dir = initFixture(parent);
  const siteId = readSiteId(dir);
  const perSiteFilePath = path.join(tempHome, ".tovu", "site-keys", `${siteId}.hex`);
  buildSealedCiphertextDb(resolveSiteDatabasePaths({ dir }).contentDbPath);

  const port = await getFreePort();
  const child = spawnServe([dir, "--port", String(port)], isolatedEnv(tempHome));
  try {
    await waitForHttpReady(port, child);

    assert.ok(!fs.existsSync(perSiteFilePath), `expected ${perSiteFilePath} to NOT exist — ensureSiteKeyForBoot must refuse to mint over pre-existing sealed data, never orphan it`);
  } finally {
    if (child.exitCode === null && !child.killed) {
      await stopGracefully(child);
    }
    removeFixtureTree(parent);
    fs.rmSync(tempHome, { recursive: true, force: true });
  }
});

test("2026-10-05: a dev site whose .site-meta.json holds only the site-key fields boots via tovu serve, keeps its siteKeyId/fingerprint, and uses the same key file", async () => {
  const parent = mkTempParent("tovu-serve-key-only-meta-");
  const tempHome = mkTempParent("tovu-serve-key-only-meta-home-");
  const dir = initFixture(parent);
  const siteKeyId = "ff81dabf-4800-4b46-8ec7-5939fc82f52e";
  const keyHex = "ab".repeat(32);
  const keyDir = path.join(tempHome, ".tovu", "site-keys");
  fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(keyDir, `${siteKeyId}.hex`), keyHex, { mode: 0o600 });
  const fingerprint = fingerprintSiteKeyHex({ hex: keyHex });
  fs.writeFileSync(path.join(dir, ".site-meta.json"), JSON.stringify({ siteKeyId, siteKeyFingerprint: fingerprint }, null, 2));

  const port = await getFreePort();
  const child = spawnServe([dir, "--port", String(port)], isolatedEnv(tempHome));
  try {
    await waitForHttpReady(port, child);

    const meta = JSON.parse(fs.readFileSync(path.join(dir, ".site-meta.json"), "utf8")) as Record<string, unknown>;
    assert.equal(meta.siteKeyId, siteKeyId);
    assert.equal(meta.siteKeyFingerprint, fingerprint);
    assert.equal(meta.siteId, siteKeyId);
    assert.equal(typeof meta.schemaTag, "string");
    assert.deepEqual(fs.readdirSync(keyDir), [`${siteKeyId}.hex`], "no second key file may be minted under another id");
    assert.equal(fs.readFileSync(path.join(keyDir, `${siteKeyId}.hex`), "utf8"), keyHex);
  } finally {
    if (child.exitCode === null && !child.killed) {
      await stopGracefully(child);
    }
    removeFixtureTree(parent);
    fs.rmSync(tempHome, { recursive: true, force: true });
  }
});

test("serve-site-key shutdown helper rejects exactly at its deadline when SIGTERM is ignored", { timeout: 10_000 }, async (t) => {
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
  assert.equal(rejection.message, "server did not exit within 1s after SIGTERM");
  assert.equal(child.exitCode, null, "the timeout must report failure while the child is still alive");
  t.mock.timers.reset();
});

test("serve-site-key readiness helper rejects an exhausted budget", { timeout: 30_000 }, async (t) => {
  const child = spawn(process.execPath, ["-e", "process.exitCode = 7"]);
  const exited = once(child, "exit");
  t.after(async () => { child.kill("SIGKILL"); await exited; });
  await assert.rejects(waitForHttpReady(12345, child, 0), {
    name: "Error", message: "timed out waiting for http://127.0.0.1:12345/ to respond after 0s; stderr so far:\n",
  });
});

test("serve-site-key readiness helper reports a child exit instead of waiting out the HTTP budget", { timeout: 30_000 }, async (t) => {
  const child = spawn(process.execPath, ["-e", "process.stdin.once('data', () => process.stderr.write('boot refused', () => process.exit(7)));"]);
  // close follows the final stderr data event, so the diagnostic is deterministic.
  const exited = once(child, "close");
  t.after(async () => { child.kill("SIGKILL"); await exited; });
  const calls: Parameters<typeof fetch>[] = [];
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    calls.push(args);
    await exited;
    throw new TypeError("fetch failed");
  });
  const ready = waitForHttpReady(12345, child, 30_000);
  child.stdin.end("stop");
  await assert.rejects(ready, {
    name: "Error", message: "server process exited early (code 7) before becoming ready; stderr:\nboot refused",
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]![0], "http://127.0.0.1:12345/");
  assert.deepEqual(Object.keys(calls[0]![1]!), ["signal"]);
  assert.ok(calls[0]![1]!.signal instanceof AbortSignal);
});
