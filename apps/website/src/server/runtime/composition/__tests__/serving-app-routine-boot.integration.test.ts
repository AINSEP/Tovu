import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { createSiteRouteDeps } from "../deps.js";
import { createServingApp } from "../serving-app.js";
import type { SiteStore } from "../open-site-store.js";
import { bootSiteDir, initSite } from "../site-dir.js";
import { closeSiteDirBoot } from "#src/platform/site-dir/boot-site-dir";
import { resolveSiteDatabasePaths } from "#src/platform/site-dir/site-databases";
import { routinesPaths } from "#src/features/routines/routines-paths";
import { drainBootReadiness } from "#src/server/__tests__/helpers/unrun-site-boot";
import { bootAuthenticated } from "#src/server/__tests__/helpers/http-test-server";
import { claimSiteRunning } from "#src/platform/site-dir/site-running";
import { STORAGE_ROUTE_PATHS } from "../modules/storage-routes.js";
import { createRouteDeps } from "../app.js";

/**
 * @file The serving app's chat-repair barrier on routines (P3-T2.T), over a real SQLite site: when
 * routines can run, interrupted chat turns are repaired only after this boot's routine host is up
 * and has finished its own boot repair, so chat repair sees a settled routine side. The routine
 * host writes its desktop beacon as the last step before its handle is ready; the test reads the
 * beacon's presence at the moment chat repair asks the real ledger for interrupted turns.
 */

async function bootSqliteSite(t: TestContext) {
  const parent = mkdtempSync(path.join(tmpdir(), "serving-routine-boot-"));
  const siteDir = path.join(parent, "site");
  await initSite({ dir: siteDir, name: "Routine boot site", storage: { kind: "sqlite" } });
  const boot = await bootSiteDir({ dir: siteDir });
  let composed: SiteStore | undefined;
  const contentDbPath = resolveSiteDatabasePaths({ dir: siteDir }).contentDbPath;
  const deps = await createSiteRouteDeps({}, { dbPath: contentDbPath, overrides: {
    db: boot.db, store: boot.store, workspaceId: boot.workspaceId,
    onStoreOpened: ({ store }, _optional = {}) => (composed = store),
    uploadsDir: path.join(siteDir, "uploads"), themesDir: path.join(siteDir, "themes"),
    siteBinding: { dir: siteDir, name: path.basename(siteDir), dirOverridden: true, switcherCompatible: false },
  } });
  await drainBootReadiness(deps);
  t.after(async () => {
    try { await drainBootReadiness(deps).catch(() => undefined); await closeSiteDirBoot(boot, { composed }); }
    finally { rmSync(parent, { recursive: true, force: true }); }
  });
  return { deps, contentDbPath };
}

test("with routines able to run, chat repair asks for interrupted turns only after the routine host finished its boot", { timeout: 60_000 }, async (t) => {
  const { deps, contentDbPath } = await bootSqliteSite(t);
  const beacon = routinesPaths({ contentDbPath }).beacon;
  const beaconAtRepair: boolean[] = [];
  const reconcile = deps.chatRunLedger.reconcileInterrupted.bind(deps.chatRunLedger);
  t.mock.method(deps.chatRunLedger, "reconcileInterrupted", (...args: Parameters<typeof reconcile>) => {
    beaconAtRepair.push(existsSync(beacon));
    return reconcile(...args);
  });
  assert.equal(existsSync(beacon), false, "no routine host has run on this fresh site");

  const serving = createServingApp(deps, { routines: { desktopEligible: true, releaseEnabled: true, runStarter: async () => assert.fail("no routine run is due at boot") } });
  t.after(async () => {
    for (const handle of [serving.outboxDrainer, { stop: () => serving.trashSweeper.stop({}) }, serving.themeWatcher, serving.formPullTrigger, serving.postGoLiveSweep, serving.webhookDeliveryWorker, serving.domainBindingSweeper, serving.siteSearchMaintenance, serving.routines]) {
      await handle.stop();
    }
    await Promise.allSettled(serving.bootWork);
  });
  const handle = await serving.routines.ready;
  assert.equal(handle.availability(), "ready");
  assert.equal(handle.bootInterruption.isLeaseOwner(), true, "this boot owns the routine lease");
  await Promise.all(serving.bootWork);

  assert.deepEqual(beaconAtRepair, [true], "chat repair ran once, after the routine host wrote its beacon");
  assert.equal((JSON.parse(readFileSync(beacon, "utf8")) as { enabled: number }).enabled, 0);
});

async function stopServing({ serving }: { serving: ReturnType<typeof createServingApp> }, _optional = {}) {
  await serving.siteRetention?.stop();
  for (const handle of [serving.outboxDrainer, serving.themeWatcher, serving.formPullTrigger, serving.postGoLiveSweep,
    serving.webhookDeliveryWorker, serving.domainBindingSweeper, serving.siteSearchMaintenance, serving.routines]) await handle.stop();
  await serving.trashSweeper.stop({});
  await serving.releaseOnShutdown();
  await Promise.allSettled(serving.bootWork);
}

test("the owning serve binds measured storage, media reports and distinct cleanup preview grants", { timeout: 60_000 }, async t => {
  const { deps } = await bootSqliteSite(t);
  const lease = claimSiteRunning({ dir: deps.siteBinding.dir, app: "Web" });
  t.after(() => lease.release());
  let reclaimSignal!: AbortSignal;
  const serving = createServingApp(deps, { runningLease: lease, dbFreePages: signal => { reclaimSignal = signal; return undefined; } });
  try {
    assert.equal(lease.attached, null);
    assert.equal(reclaimSignal.aborted, false);
    assert.ok(serving.siteRetention, "the owning process must expose its retention handle");
    const pass = await serving.siteRetention.runOnce({ dryRun: true });
    assert.equal(pass.status, "completed");
    if (pass.status !== "completed") assert.fail("the serving storage pass must complete");
    assert.deepEqual(pass.policies.filter(policy => policy.id === "media-bytes"), [
      { id: "media-bytes", kind: "old-copy", status: "measured", measurement: { bytes: 0, items: 0 } },
    ]);
    mkdirSync(deps.siteStoragePaths.mediaUploadsDir, { recursive: true });
    writeFileSync(path.join(deps.siteStoragePaths.mediaUploadsDir, "storage-probe.txt"), "1234567");
    const { baseUrl, cookie } = await bootAuthenticated(serving.app, t);
    const response = await fetch(baseUrl + STORAGE_ROUTE_PATHS.report, { headers: { cookie } });
    assert.equal(response.status, 200);
    const report = await response.json();
    assert.equal(report.categories.uploads.bytes, 7);
    assert.equal(report.lastPass.status, "completed");
    assert.equal(report.lastPass.dryRun, true);
    const tokens: string[] = [];
    for (let index = 0; index < 2; index++) {
      const preview = await fetch(baseUrl + STORAGE_ROUTE_PATHS.cleanup, { method: "POST",
        headers: { cookie, origin: baseUrl, "content-type": "application/json" }, body: JSON.stringify({ dryRun: true }) });
      assert.equal(preview.status, 200);
      const body = await preview.json();
      assert.equal(body.dryRun, true);
      assert.equal(body.status, "completed");
      assert.match(body.previewToken, /^[A-Za-z0-9_-]+$/);
      tokens.push(body.previewToken);
    }
    assert.notEqual(tokens[0], tokens[1], "each preview must receive its own grant");
  } finally { await stopServing({ serving }); }
  assert.equal(reclaimSignal.aborted, true);
});

test("an attached serve exposes no retention handle and refuses storage reporting", { timeout: 60_000 }, async t => {
  const { deps } = await bootSqliteSite(t);
  const owner = claimSiteRunning({ dir: deps.siteBinding.dir, app: "Web" });
  const attached = claimSiteRunning({ dir: deps.siteBinding.dir, app: "Web" });
  t.after(() => owner.release());
  const serving = createServingApp(deps, { runningLease: attached,
    dbFreePages: () => assert.fail("an attached process must not compose reclamation") });
  try {
    assert.notEqual(attached.attached, null);
    assert.equal(serving.siteRetention, undefined);
    const { baseUrl, cookie } = await bootAuthenticated(serving.app, t);
    const response = await fetch(baseUrl + STORAGE_ROUTE_PATHS.report, { headers: { cookie } });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { code: "NOT_SERVING", error: "Storage cleanup runs only in the app that is serving this site. Start the site and try again." });
  } finally { await stopServing({ serving }); }
});

test("a storage read failure is reported and retained as a failed media measurement", { timeout: 60_000 }, async t => {
  const { deps } = await bootSqliteSite(t);
  const lease = claimSiteRunning({ dir: deps.siteBinding.dir, app: "Web" });
  t.after(() => lease.release());
  const failure = new Error("journal read failed");
  const kernel = deps.contentKernel!;
  // Only the read port handed to storage fails; the site's already-bound repositories stay live.
  deps.contentKernel = Object.assign(Object.create(kernel) as typeof kernel, { run: async () => { throw failure; } });
  const errors = t.mock.fn<typeof deps.tracker.error>(() => {});
  deps.tracker = { ...deps.tracker, error: errors };
  const serving = createServingApp(deps, { runningLease: lease });
  try {
    assert.ok(serving.siteRetention, "an owning serve has a storage runner");
    const pass = await serving.siteRetention.runOnce({ dryRun: true });
    assert.equal(pass.status, "completed");
    if (pass.status !== "completed") assert.fail("a failed measurement must not cancel the pass");
    assert.deepEqual(pass.policies.filter(policy => policy.id === "media-bytes"), [
      { id: "media-bytes", kind: "old-copy", status: "failed", message: "This storage report could not be measured." },
    ]);
    const reported = errors.mock.calls.filter(call => call.arguments[1]?.context?.operation === "storage.retention");
    assert.equal(reported.length, 1);
    const [{ error }, options] = reported[0]!.arguments;
    assert.equal(error.message, "Storage report for media-bytes could not be measured.");
    assert.equal(options?.context?.attributes?.retentionPolicy, "media-bytes");
    assert.match(String(options?.context?.attributes?.incidentId), /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
  } finally { await stopServing({ serving }); }
});

test("the serving go-live sweep reports an injected repository failure for this workspace and instant", async t => {
  const deps = createRouteDeps();
  const now = "2026-11-25T12:00:00.000Z";
  deps.clock = { nowMs: () => Date.parse(now), nowIso: () => now };
  const failure = new Error("scheduled pages unavailable");
  const reads: unknown[][] = [];
  deps.postGoLiveCandidates = { listGoLiveCandidates: async (...args) => { reads.push(args); throw failure; } };
  const errors = t.mock.fn<typeof deps.tracker.error>(() => {});
  deps.tracker = { ...deps.tracker, error: errors };
  const serving = createServingApp(deps);
  try {
    // stop drains the immediate boot pass; no observation window or periodic timer is needed.
    await serving.postGoLiveSweep.stop();
    assert.deepEqual(reads, [[{ workspaceId: deps.workspaceId, nowIso: now }, {}]]);
    const reported = errors.mock.calls.filter(call => call.arguments[1]?.context?.operation === "post.go_live.sweep");
    assert.equal(reported.length, 1);
    const [{ error }, options] = reported[0]!.arguments;
    assert.equal(error.message, failure.message);
    assert.equal(options?.context?.attributes?.postId, undefined);
    assert.match(String(options?.context?.attributes?.incidentId), /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
  } finally { await stopServing({ serving }); }
});

test("a serve without scheduled-post candidates has an idle go-live handle", async () => {
  const deps = createRouteDeps();
  deps.postGoLiveCandidates = undefined;
  const names: string[] = [];
  deps.tracker = { ...deps.tracker, async trace({ name, run }) { names.push(name); return run({ setOutcome() {} }); } };
  const serving = createServingApp(deps);
  try {
    await serving.postGoLiveSweep.stop();
    assert.deepEqual(names.filter(name => name === "post.go_live.sweep"), []);
    assert.equal(serving.siteRetention, undefined);
  } finally { await stopServing({ serving }); }
});

test("a theme written after serving boot reaches the app's live theme roster", { timeout: 15_000 }, async t => {
  const themesDir = mkdtempSync(path.join(tmpdir(), "serving-theme-watch-"));
  t.after(() => rmSync(themesDir, { recursive: true, force: true }));
  const deps = createRouteDeps();
  deps.themesDir = themesDir;
  deps.themes = [];
  const serving = createServingApp(deps);
  try {
    assert.equal(deps.themes.length, 0);
    const added = path.join(themesDir, "static", "watch-added");
    mkdirSync(path.join(added, "templates"), { recursive: true });
    writeFileSync(path.join(added, "theme.json"), JSON.stringify({ id: "watch-added", name: "Watch added", version: "1.0.0", tier: "declarative", engine: 1 }));
    writeFileSync(path.join(added, "tokens.json"), JSON.stringify({ "--ink": "#abc" }));
    writeFileSync(path.join(added, "styles.css"), "body{margin:0}");
    for (const name of ["home", "entry"]) writeFileSync(path.join(added, "templates", `${name}.json`), '{"type":"doc","content":[]}');
    // Wait for the roster change itself, with a deadline; no guessed delay can make this pass.
    const deadline = Date.now() + 10_000;
    while (!deps.themes.some(theme => theme.manifest.id === "watch-added") && Date.now() < deadline) {
      await new Promise<void>(resolve => setTimeout(resolve, 25));
    }
    assert.deepEqual(deps.themes.map(theme => theme.manifest.id), ["watch-added"]);
    assert.equal(deps.themes[0]!.tokens["--ink"], "#abc");
  } finally { await stopServing({ serving }); }
});
