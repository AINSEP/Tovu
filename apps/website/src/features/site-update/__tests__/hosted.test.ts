import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostedRuntime, type HostedInputs } from "../hosted-runtime.js";
import { hostedSupervisor, type HostedPlan } from "../hosted-supervisor.js";
import { readSiteUpdateStatus, siteUpdateStatusRead } from "../read-status.js";

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "hosted-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const plan: HostedPlan = { fromVersion: "1.0.0", toVersion: "1.1.0", previous: "old", revision: "new",
    notes: "changes", notesUrl: "https://example.org/notes", migrations: [], destination: "service", restart: "site" };
  const calls: string[] = [];
  const input: HostedInputs = {
    root, check: { feed: { latestRelease: async () => ({ version: plan.toVersion, notes: plan.notes }) },
      ids: { newId: () => "opaque" }, runningVersion: async () => plan.fromVersion },
    lock: { withLock: ({ run }) => run() }, plan: async () => plan,
    capture: async () => { calls.push("backup"); return { artifactRef: "private", backupId: "copy" }; },
    rehearse: async () => ({ status: "ok" }),
    provider: { destination: plan.destination, deploy: async revision => { calls.push(revision); return true; }, healthy: async () => false },
  };
  const runtime = hostedRuntime(input);
  return { input, plan, runtime, calls, start: () => runtime.approved(plan, "owner"),
    later: () => hostedSupervisor(root, input.provider, () => Date.now() + 1000000) };
}

test("backup precedes deployment and health proves success", async t => {
  const { calls, start, runtime, input } = setup(t);
  await start();
  await runtime.tick();
  input.provider.healthy = async revision => revision === "new";
  await runtime.tick();
  assert.deepEqual(calls, ["backup", "new"]);
  assert.equal((await runtime.readLastAttempt({}))?.status, "updated");
});

test("replacement resumes verification without dispatching again", async t => {
  const { input, start, runtime, calls } = setup(t);
  await start();
  await runtime.tick();
  input.provider.healthy = async () => true;
  const next = hostedRuntime(input);
  await next.tick();
  assert.equal((await next.readLastAttempt({}))?.status, "updated");
  assert.deepEqual(calls, ["backup", "new"]);
});

test("unhealthy release rolls back and checks previous revision", async t => {
  const { input, start, runtime, calls, later } = setup(t);
  await start();
  await runtime.tick();
  await later().tick();
  assert.deepEqual(calls, ["backup", "new", "old"]);
  input.provider.healthy = async revision => revision === "old";
  await later().tick();
  assert.equal(later().read()?.phase, "rolled-back");
});

test("no automatic downgrade or restore across migrations", async t => {
  const { plan, start, runtime, calls, later } = setup(t);
  plan.migrations.push("new table");
  await start();
  await runtime.tick();
  await later().tick();
  assert.equal(later().read()?.phase, "restore-required");
  assert.deepEqual(calls, ["backup", "new"]);
});

test("failed backup records failure without a deploy", async t => {
  const { input, start, runtime, calls } = setup(t);
  input.capture = async () => { throw new Error("private"); };
  assert.equal((await start()).outcome, "failed");
  await runtime.tick();
  assert.deepEqual(calls, []);
  assert.doesNotMatch(JSON.stringify(await runtime.readLastAttempt({})), /private/);
});

test("two processes cannot start two updates", async t => {
  const { input, start, plan, calls } = setup(t);
  await start();
  await assert.rejects(hostedRuntime(input).approved(plan, "owner"), /already running/);
  assert.deepEqual(calls, ["backup"]);
});

test("unsupported host receives manual instructions", async t => {
  const { input, runtime } = setup(t);
  input.plan = async () => { throw new Error("unavailable"); };
  const result = await readSiteUpdateStatus(siteUpdateStatusRead({ runtime, reportFailure: assert.fail }));
  assert.match(JSON.stringify(result), /hosting dashboard/);
  assert.doesNotMatch(JSON.stringify(result), /site_update_apply/);
});

test("current release gives no update", async t => {
  const { runtime, plan } = setup(t);
  assert.equal(await runtime.site.checkForUpdate({ runningVersion: plan.toVersion }), null);
});

test("recovery needs both the approved restore receipt and a healthy previous build", async t => {
  const { input, plan, start, runtime, calls, later } = setup(t);
  plan.migrations.push("new column");
  await start();
  await runtime.tick();
  await later().tick();
  input.provider.healthy = async revision => revision === "old";
  await later().tick();
  assert.equal(later().read()?.phase, "restore-required");
  Object.assign(input.provider, { restored: async (id: string) => id === "copy" });
  await later().tick();
  assert.equal(later().read()?.phase, "rolled-back");
  assert.deepEqual(calls, ["backup", "new"]);
});

test("stale preparation cannot submit a later operation with the same plan", async t => {
  const { input, plan, start, later } = setup(t);
  let resume = () => {};
  const blocked = new Promise<void>(resolve => { resume = resolve; });
  input.capture = async () => { await blocked; return { backupId: "old", artifactRef: "private" }; };
  const first = start();
  await new Promise(resolve => setImmediate(resolve));
  await later().tick();
  const next = later().begin(plan);
  resume();
  await assert.rejects(first);
  assert.equal(later().read()?.id, next.id);
  assert.equal(later().read()?.phase, "backup");
});

test("manual steps retain the planning failure for support", async t => {
  const { input } = setup(t);
  const failure = new Error("feed unavailable");
  const errors: unknown[] = [];
  input.plan = async () => { throw failure; };
  const runtime = hostedRuntime({ ...input, reportError: error => errors.push(error) });
  assert.ok((await runtime.details("1", "2")).steps, "A failed plan must fall back to the manual steps");
  assert.deepEqual(errors, [failure]);
});
