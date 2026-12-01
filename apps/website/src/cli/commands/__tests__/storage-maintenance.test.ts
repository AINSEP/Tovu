import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
/**
 * @file P11 ST-16 (clean half): `tovu storage clean <dir> [--dry-run] [--json]` and
 * `tovu storage capabilities [--json]`. Clean runs the serving root's retention policies on a STOPPED
 * site under a maintenance lease — never a normal boot, never a migration — and refuses a running site.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import Database from "better-sqlite3";
import { Command } from "commander";
import type { DirectoryRunningRecord } from "@jini-ai/platform/fs";
import type { RetentionPolicy } from "@jini-ai/platform/retention";

import { claimSiteRunning, readSiteRunning } from "#src/platform/site-dir/site-running";
import { createSitesWorkspace } from "#src/platform/site-dir/sites-home";
import {
  runStorageCapabilitiesCommand, runStorageCleanCli, runStorageCleanCommand, runStorageCompactCommand, storageCleanPorts,
  type StorageCleanRequired, type StorageCompactionBinding, type StoppedSiteHandles,
} from "../storage-maintenance.js";
import { registerStorageCommands } from "../storage-program.js";
import { SiteShareRegistry, type SiteShareRecord } from "#src/features/site-backup/share-registry";

async function site(t: TestContext): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "storage-clean-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function capture() {
  const chunks: string[] = [];
  return { stdout: { write: (chunk: string) => { chunks.push(chunk); return true; } }, text: () => chunks.join("") };
}

const record = (purpose?: "serve" | "maintenance"): DirectoryRunningRecord => ({
  pid: 4242, port: purpose === "maintenance" ? 0 : 3000, app: "Web", started: "2026-11-25T00:00:00.000Z", token: "t", scheme: "http",
  ...(purpose === undefined ? {} : { purpose }),
});

/** Every port records into one trace, so the order claim → open → run → drain → close → release is observable. */
function traced(dir: string, { attached = null as DirectoryRunningRecord | null, policies = [] as RetentionPolicy[] } = {}) {
  const trace: string[] = [];
  const out = capture();
  const handles: StoppedSiteHandles = { close: async () => { trace.push("close"); } };
  const required: StorageCleanRequired<StoppedSiteHandles> = {
    dir,
    stdout: out.stdout,
    claim: ({ dir: claimed }) => { trace.push(`claim:${claimed === dir}`); return { attached, release: () => trace.push("release") }; },
    openExisting: async (_required, { writable }) => { trace.push(`open:${writable ? "writable" : "read-only"}`); return handles; },
    policyFactory: ({ handles: given }) => { trace.push(`policies:${given === handles}`); return policies; },
    createRunner: () => ({
      runOnce: async ({ dryRun }) => {
        trace.push(`run:${dryRun}`);
        const outcomes = [];
        for (const policy of policies) {
          try { outcomes.push(dryRun
            ? { id: policy.id, kind: policy.kind, status: "measured" as const, measurement: await policy.measure() }
            : { id: policy.id, kind: policy.kind, status: "swept" as const, result: await policy.sweep({ now: 0 }) }); }
          catch (error) { outcomes.push({ id: policy.id, kind: policy.kind, status: "failed" as const, message: (error as Error).message }); }
        }
        return { status: "completed" as const, dryRun, startedAt: 0, finishedAt: 0, policies: outcomes };
      },
      stop: async () => { trace.push("drain"); },
    }),
    reportError: ({ error }) => { trace.push(`error:${error.message}`); return { errorId: "ERR-AAAA-BBBB-CCCC-DDDD" }; },
  };
  return { required, trace, text: out.text };
}

test("running site → \"This website is running; clean it from its Storage screen.\"", async t => {
  const dir = await site(t);
  const run = traced(dir, { attached: record("serve") });
  const result = await runStorageCleanCommand(run.required, { dryRun: false });
  assert.equal(result.exitCode, 3);
  assert.equal(run.text(), "This website is running; clean it from its Storage screen.\n");
  // An attachment owns nothing: no handle is opened and the other process's lease is not released.
  assert.deepEqual(run.trace, ["claim:true"]);
});

test("a site another clean holds is busy, not running, and is left alone", async t => {
  const dir = await site(t);
  const run = traced(dir, { attached: record("maintenance") });
  const result = await runStorageCleanCommand(run.required, { dryRun: false });
  assert.equal(result.exitCode, 3);
  assert.equal(run.text(), "This website's storage is already being cleaned; try again when that finishes.\n");
  assert.deepEqual(run.trace, ["claim:true"]);
});

test("clean takes the lease before any writable handle, then drains, closes and releases in that order", async t => {
  const dir = await site(t);
  const policy: RetentionPolicy = { id: "share-files", kind: "old-copy", measure: async () => ({ bytes: 10 }), sweep: async () => ({ freedBytes: 10, removed: 1 }) };
  const run = traced(dir, { policies: [policy] });
  const result = await runStorageCleanCommand(run.required, { dryRun: false });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(run.trace, ["claim:true", "open:writable", "policies:true", "run:false", "drain", "close", "release"]);
  assert.match(run.text(), /share-files: freed 10 B, removed 1/);
});

test("--dry-run never deletes", async t => {
  const dir = await site(t);
  const victim = path.join(dir, "expired.zip");
  await writeFile(victim, Buffer.alloc(64));
  let swept = 0;
  const policy: RetentionPolicy = {
    id: "share-files", kind: "old-copy",
    measure: async () => ({ bytes: 64, items: 1 }),
    sweep: async () => { swept += 1; await unlink(victim); return { freedBytes: 64, removed: 1 }; },
  };
  const run = traced(dir, { policies: [policy] });
  const result = await runStorageCleanCommand(run.required, { dryRun: true });
  assert.equal(result.exitCode, 0);
  assert.equal(swept, 0, "a dry run only measures");
  assert.equal(existsSync(victim), true, "a dry run deletes nothing");
  assert.ok(run.trace.includes("open:read-only"), "a dry run never opens a writable handle");
  assert.ok(!run.trace.includes("open:writable"));
  assert.match(run.text(), /Nothing was deleted \(dry run\)/);
});

test("a policy that keeps its items makes the run partial (exit 2)", async t => {
  const dir = await site(t);
  const policy: RetentionPolicy = { id: "share-files", kind: "old-copy", measure: async () => ({ bytes: null }), sweep: async () => { throw new Error("A share is busy; it was kept."); } };
  const run = traced(dir, { policies: [policy] });
  const result = await runStorageCleanCommand(run.required, { json: true, dryRun: false });
  assert.equal(result.exitCode, 2);
  const printed = JSON.parse(run.text());
  assert.equal(printed.status, "partial");
  assert.equal(printed.policies[0].message, "A share is busy; it was kept.");
});

test("an unexpected failure prints its ERR- id, exits 1, and still closes then releases", async t => {
  const dir = await site(t);
  const run = traced(dir);
  run.required.policyFactory = () => { throw new Error("disk unavailable"); };
  const result = await runStorageCleanCommand(run.required, { dryRun: false });
  assert.equal(result.exitCode, 1);
  assert.match(run.text(), /ERR-AAAA-BBBB-CCCC-DDDD/);
  assert.deepEqual(run.trace, ["claim:true", "open:writable", "close", "error:disk unavailable", "release"]);
});

test("clean does not migrate", async t => {
  const dir = await site(t);
  for (const name of ["content.db", "chat.db"]) {
    const db = new Database(path.join(dir, name));
    db.exec("CREATE TABLE t (x TEXT); INSERT INTO t VALUES ('old schema'); PRAGMA user_version = 1;");
    db.close();
  }
  await mkdir(path.join(dir, "ops", "shares"), { recursive: true });
  const hash = async (name: string) => createHash("sha256").update(await readFile(path.join(dir, name))).digest("hex");
  const before = [await hash("content.db"), await hash("chat.db")];
  let released = 0;
  const out = capture();
  const ports = storageCleanPorts({
    claim: () => ({ attached: null, release: () => { released += 1; } }),
    resolvePaths: () => ({ contentDbPath: path.join(dir, "content.db"), chatDbPath: path.join(dir, "chat.db") }),
  });
  const result = await runStorageCleanCommand({ dir, stdout: out.stdout, ...ports });
  assert.equal(result.exitCode, 0, out.text());
  assert.deepEqual([await hash("content.db"), await hash("chat.db")], before, "no database is opened, so nothing migrates");
  for (const name of ["content.db-wal", "content.db-shm", "chat.db-wal", "chat.db-shm"]) assert.equal(existsSync(path.join(dir, name)), false, name);
  assert.equal(released, 1);
  assert.match(out.text(), /share-files/, "the serving root's own share policy ran");
});

test("claimSiteRunning takes a maintenance lease with no address only when asked; serve stays the default", async t => {
  const dir = await site(t);
  const home = await site(t);
  const workspace = createSitesWorkspace({}, { homeDir: home, env: {} });
  const maintenance = claimSiteRunning({ dir, app: "Web", purpose: "maintenance" }, { workspace, log: () => {} });
  assert.equal(maintenance.attached, null);
  assert.equal(readSiteRunning({ dir }, { workspace })?.purpose, "maintenance");
  assert.equal(readSiteRunning({ dir }, { workspace })?.port, 0);
  maintenance.release();
  const serve = claimSiteRunning({ dir, app: "Web" }, { workspace, log: () => {} });
  assert.notEqual(readSiteRunning({ dir }, { workspace })?.purpose, "maintenance");
  serve.release();
});

test("capabilities --json advertises only connected operations", () => {
  const without = capture();
  runStorageCapabilitiesCommand({ stdout: without.stdout, compactStoppedSite: undefined }, { json: true });
  assert.deepEqual(JSON.parse(without.text()), { operations: ["report", "move", "clean"] });
  const withCompact = capture();
  runStorageCapabilitiesCommand({ stdout: withCompact.stdout, compactStoppedSite: async () => ({ status: "done" }) }, { json: true });
  assert.deepEqual(JSON.parse(withCompact.text()).operations, ["report", "move", "clean", "compact"]);
});

// Codex FIX 6 — mutation `M storage-clean-default-live` (dryRun defaulting to false) must fail this test:
// owner data is only ever deleted on an explicit opt-in, never by an unadorned `storage clean`.
test("an unadorned storage clean is a preview: read-only handles, measured only, nothing swept", async t => {
  const swept: string[] = [];
  const policy: RetentionPolicy = { id: "share-files", kind: "old-copy", measure: async () => ({ bytes: 9, items: 1 }), sweep: async () => { swept.push("share-files"); return { removed: 1, freedBytes: 9 }; } };
  const run = traced(await site(t), { policies: [policy] });
  const result = await runStorageCleanCommand(run.required);
  assert.equal(result.dryRun, true);
  assert.deepEqual(swept, []);
  assert.ok(run.trace.includes("open:read-only") && run.trace.includes("run:true"), run.trace.join(","));
  assert.ok(!run.trace.includes("open:writable"));
  assert.match(run.text(), /Nothing was deleted \(dry run\)\./);
});

// Codex FIX 7: the server log keeps the incident id and a redacted diagnostic, never the raw error text.
test("storage-clean error log carries the incident id and no raw error message", t => {
  const logged = t.mock.method(console, "error", () => {});
  const ports = storageCleanPorts({ claim: () => { throw new Error("unused"); }, resolvePaths: () => { throw new Error("unused"); } } as unknown as Parameters<typeof storageCleanPorts>[0]);
  const raw = "EACCES open /home/owner/private/shares/sk-ant-api03-AAAABBBBCCCCDDDDEEEE.zip";
  const { errorId } = ports.reportError({ error: Object.assign(new Error(raw), { code: "EACCES" }), policyId: "share-files" }, {});
  assert.match(errorId, /^ERR-/);
  const text = JSON.stringify(logged.mock.calls.map(call => call.arguments));
  assert.ok(text.includes(errorId), text);
  assert.ok(text.includes("EACCES"), text);
  assert.ok(!text.includes("sk-ant-api03") && !text.includes("/home/owner"), text);
});

// ST-7b.T (T4c): `compact` exists only when the compaction binding is supplied. The binding is withheld from the
// real program until G1–G3 clear, so an unbound build must not register, advertise or run compaction.
// Mutation `M7b-register-compact-unbound` (registering `compact` without a binding) must fail the first test.
function storageProgram(binding?: StorageCompactionBinding) {
  const out = capture();
  const exits: number[] = [];
  const program = new Command("tovu").exitOverride().configureOutput({ writeErr: () => {} });
  registerStorageCommands({ program, stdout: out.stdout, env: {}, setExitCode: code => { exits.push(code); } }, binding ? { compaction: binding } : {});
  const storage = program.commands.find(command => command.name() === "storage");
  return { program, out, exits, subcommands: () => storage?.commands.map(command => command.name()) ?? [] };
}

function fakeBinding() {
  const calls: string[] = [];
  const confirmations: unknown[] = [];
  const binding: StorageCompactionBinding = {
    compact: async ({ siteDir }) => { calls.push(`compact:${siteDir}`); return { status: "done" }; },
    resolve: async ({ siteDir, confirmation }) => { calls.push(`resolve:${siteDir}`); confirmations.push(confirmation); return { status: "kept-current", message: "Kept." }; },
    resume: async ({ siteDir }) => { calls.push(`resume:${siteDir}`); return { status: "nothing-pending" }; },
  };
  return { binding, calls, confirmations };
}

test("compact is absent when the binding is unavailable", async () => {
  const unbound = storageProgram();
  assert.deepEqual(unbound.subcommands(), ["report", "move", "clean", "capabilities"]);
  await unbound.program.parseAsync(["storage", "capabilities", "--json"], { from: "user" });
  assert.deepEqual(JSON.parse(unbound.out.text()), { operations: ["report", "move", "clean"] });
  await assert.rejects(unbound.program.parseAsync(["storage", "compact", "/nowhere"], { from: "user" }));
});

test("compact listed in operations when bound", async t => {
  const dir = await site(t);
  const { binding, calls } = fakeBinding();
  const bound = storageProgram(binding);
  assert.ok(bound.subcommands().includes("compact"));
  await bound.program.parseAsync(["storage", "capabilities", "--json"], { from: "user" });
  assert.deepEqual(JSON.parse(bound.out.text()), { operations: ["report", "move", "clean", "compact"] });
  await bound.program.parseAsync(["storage", "compact", dir, "--json"], { from: "user" });
  await bound.program.parseAsync(["storage", "compact", dir, "--resume", "--json"], { from: "user" });
  assert.deepEqual(calls, [`compact:${dir}`, `resume:${dir}`]);
  assert.deepEqual(bound.exits, [0, 0]);
});

test("resolve requires a confirmed action", async t => {
  const dir = await site(t);
  const { binding, calls, confirmations } = fakeBinding();
  const bound = storageProgram(binding);
  const confirm = JSON.stringify({ markerAt: 17, recoveryCopyPath: "/site/pre-compact-content-17.db", mainIdentity: "dev:ino" });
  const run = (args: string[]) => bound.program.parseAsync(["storage", "compact", dir, ...args, "--json"], { from: "user" });
  await run(["--resolve", "restore-copy", "--database", "content"]);
  await run(["--resolve", "delete-everything", "--database", "content", "--confirm", confirm]);
  await run(["--resolve", "keep-current", "--database", "content", "--confirm", "{\"markerAt\":17}"]);
  await run(["--resolve", "keep-current", "--database", "pages", "--confirm", confirm]);
  assert.deepEqual(calls, [], "no unconfirmed or malformed decision reaches the binding");
  assert.deepEqual(bound.exits, [1, 1, 1, 1]);
  await run(["--resolve", "keep-current", "--database", "chat", "--confirm", confirm]);
  assert.deepEqual(calls, [`resolve:${dir}`]);
  assert.deepEqual(confirmations, [{ action: "keep-current", database: "chat", markerAt: 17, recoveryCopyPath: "/site/pre-compact-content-17.db", mainIdentity: "dev:ino" }]);
  assert.equal(bound.exits.at(-1), 0);
});

test("a compact refusal distinguishes a busy site from an invalid recovery decision", async t => {
  const dir = await site(t);
  const calls: unknown[] = [];
  for (const [reason, code] of [["busy", 3], ["running", 3], ["stale", 1]] as const) {
    const out = capture();
    const { binding } = fakeBinding();
    const message = "No local files were changed.";
    const exit = await runStorageCompactCommand({ dir, stdout: out.stdout, binding: {
      ...binding, resume: async input => { calls.push(input); return { status: "refused", reason, message }; },
    } }, { resume: true, json: true });
    assert.equal(exit, code, reason);
    assert.deepEqual(JSON.parse(out.text()), { status: "refused", reason, message });
  }
  assert.deepEqual(calls, [{ siteDir: dir }, { siteDir: dir }, { siteDir: dir }]);
});

test("compact maps a partial result to exit 2 and keeps private failure details out of the output", async t => {
  const dir = await site(t);
  const { binding } = fakeBinding();
  const partial = capture();
  assert.equal(await runStorageCompactCommand({ dir, stdout: partial.stdout, binding: {
    ...binding, compact: async input => { assert.deepEqual(input, { siteDir: dir }); return { status: "partial" }; },
  } }, {}), 2);
  assert.equal(partial.text(), "Compact partial.\n");
  const failure = capture();
  assert.equal(await runStorageCompactCommand({ dir, stdout: failure.stdout, binding: {
    ...binding, compact: async () => { throw new TypeError("private path"); },
  } }, {}), 1);
  assert.equal(failure.text(), "Could not compact this website (TypeError).\n");
});

test("Commander clean defaults to preview, and --dry-run overrides --apply", async t => {
  const dir = await site(t);
  const lease = claimSiteRunning({ dir, app: "Web", purpose: "maintenance" }, { log: () => {} });
  assert.equal(lease.attached, null);
  try {
    for (const [flags, dryRun] of [
      [[], true], [["--apply"], false], [["--apply", "--dry-run"], true],
    ] as const) {
      const command = storageProgram();
      await command.program.parseAsync(["storage", "clean", dir, "--json", ...flags], { from: "user" });
      assert.deepEqual(command.exits, [3]);
      const reply = JSON.parse(command.out.text()) as { status: string; dryRun: boolean; policies: unknown[] };
      assert.equal(reply.status, "busy");
      assert.equal(reply.dryRun, dryRun);
      assert.deepEqual(reply.policies, []);
      assert.equal(readSiteRunning({ dir })?.purpose, "maintenance");
    }
  } finally {
    lease.release();
  }
});

test("an empty clean prints a completed preview with nothing to clean", async t => {
  const run = traced(await site(t));
  assert.deepEqual(await runStorageCleanCommand(run.required), {
    exitCode: 0, status: "done", dryRun: true, policies: [],
  });
  assert.equal(run.text(), "Nothing was deleted (dry run).\n  Nothing to clean.\n");
});

test("preview sizes distinguish unknown bytes, bytes below a megabyte, and megabytes", async t => {
  const policies: RetentionPolicy[] = [
    { id: "unknown", kind: "old-copy", measure: async () => ({ bytes: null }), sweep: async () => assert.fail("preview must not sweep") },
    { id: "small", kind: "old-copy", measure: async () => ({ bytes: 1048575, items: 0 }), sweep: async () => assert.fail("preview must not sweep") },
    { id: "large", kind: "old-copy", measure: async () => ({ bytes: 1048576, items: 3 }), sweep: async () => assert.fail("preview must not sweep") },
  ];
  const run = traced(await site(t), { policies });
  assert.equal((await runStorageCleanCommand(run.required)).exitCode, 0);
  assert.equal(run.text(), "Nothing was deleted (dry run).\n" +
    "  unknown: could free an unknown amount\n  small: could free 1048575 B (0 item(s))\n  large: could free 1.0 MB (3 item(s))\n");
});

for (const failedAt of [0, 1, 2]) {
  test(`a failed policy at position ${failedAt} keeps a mixed clean partial and names the retained items`, async t => {
    const policies: RetentionPolicy[] = [0, 1, 2].map(index => ({
      id: `copy-${index}`, kind: "old-copy", measure: async () => ({ bytes: 7 }),
      sweep: async () => {
        if (index === failedAt) throw new Error("Copy is in use.");
        return { freedBytes: 7, removed: 2 };
      },
    }));
    const run = traced(await site(t), { policies });
    const result = await runStorageCleanCommand(run.required, { dryRun: false });
    assert.equal(result.status, "partial");
    assert.equal(result.exitCode, 2);
    const expected = [0, 1, 2].map(index => index === failedAt
      ? `  copy-${index}: kept for now. Copy is in use.`
      : `  copy-${index}: freed 7 B, removed 2`);
    assert.equal(run.text(), ["Clean finished; some items were kept and will be retried next time.", ...expected].join("\n") + "\n");
  });
}

test("a stopped retention pass reports partial and preserves the interruption message", async t => {
  const run = traced(await site(t));
  run.required.createRunner = () => ({
    runOnce: async ({ dryRun }) => ({ status: "stopped", dryRun }),
    stop: async () => { run.trace.push("drain"); },
  });
  assert.deepEqual(await runStorageCleanCommand(run.required, { dryRun: false }), {
    exitCode: 2, status: "partial", dryRun: false, policies: [],
    message: "The clean stopped before it finished; nothing more was removed.",
  });
  assert.equal(run.text(), "The clean stopped before it finished; nothing more was removed.\n" +
    "Clean finished; some items were kept and will be retried next time.\n");
  assert.deepEqual(run.trace.slice(-3), ["drain", "close", "release"]);
});

for (const stage of ["open", "run", "stop", "close"] as const) {
  test(`a ${stage} failure still releases the owned lease and prints only the incident id`, async t => {
    const run = traced(await site(t));
    const failure = new Error("private/path/secret");
    const calls: unknown[] = [];
    run.required.reportError = (required, optional) => { calls.push([required, optional]); return { errorId: "ERR-TEST" }; };
    if (stage === "open") run.required.openExisting = async () => { run.trace.push("open"); throw failure; };
    else {
      run.required.openExisting = async () => ({ close: async () => { run.trace.push("close"); if (stage === "close") throw failure; } });
      run.required.createRunner = () => ({
        runOnce: async ({ dryRun }) => {
          run.trace.push("run");
          if (stage === "run") throw failure;
          return { status: "completed", dryRun, startedAt: 0, finishedAt: 0, policies: [] };
        },
        stop: async () => { run.trace.push("stop"); if (stage === "stop") throw failure; },
      });
    }
    assert.deepEqual(await runStorageCleanCommand(run.required), {
      exitCode: 1, status: "error", dryRun: true, policies: [], message: "Could not clean this website (ERR-TEST).",
    });
    assert.deepEqual(calls, [[{ error: failure }, {}]]);
    assert.equal(run.text(), "Could not clean this website (ERR-TEST).\n");
    assert.deepEqual(run.trace.filter(item => ["open", "run", "stop", "close", "release"].includes(item)),
      stage === "open" ? ["open", "release"] : ["run", "stop", "close", "release"]);
  });
}

test("runner errors retain their policy context and the policy signal is aborted after draining", async t => {
  const run = traced(await site(t));
  const errors: unknown[] = [];
  const failure = new Error("unreadable copy");
  let signal: AbortSignal | undefined;
  run.required.reportError = (required, optional) => { errors.push([required, optional]); return { errorId: "ERR-POLICY" }; };
  run.required.policyFactory = required => { signal = required.signal; return []; };
  run.required.createRunner = ({ reportError }) => ({
    runOnce: async ({ dryRun }) => {
      assert.equal(signal?.aborted, false);
      reportError(failure, {});
      reportError(failure, { policyId: "share-files" });
      return { status: "completed", dryRun, startedAt: 0, finishedAt: 0, policies: [] };
    },
    stop: async () => { assert.equal(signal?.aborted, false); },
  });
  assert.equal((await runStorageCleanCommand(run.required)).exitCode, 0);
  assert.deepEqual(errors, [[{ error: failure }, {}], [{ error: failure, policyId: "share-files" }, {}]]);
  assert.equal(signal?.aborted, true);
});

test("a non-Error clean failure is normalized for the reporter without leaking its text", async t => {
  const run = traced(await site(t));
  run.required.claim = () => { throw "private failure"; };
  const errors: unknown[] = [];
  run.required.reportError = ({ error }) => { errors.push([error.name, error.message]); return { errorId: "ERR-STRING" }; };
  assert.equal((await runStorageCleanCommand(run.required)).exitCode, 1);
  assert.deepEqual(errors, [["Error", "private failure"]]);
  assert.equal(run.text(), "Could not clean this website (ERR-STRING).\n");
  assert.deepEqual(run.trace, []);
});

test("plain capabilities return and print exactly the bound operation list", () => {
  const out = capture();
  assert.deepEqual(runStorageCapabilitiesCommand({ stdout: out.stdout, compactStoppedSite: undefined }), ["report", "move", "clean"]);
  assert.equal(out.text(), "Storage operations: report, move, clean\n");
});

test("the clean CLI refuses an owned maintenance lease without printing the attachment log or releasing it", async t => {
  const dir = await site(t);
  const lease = claimSiteRunning({ dir, app: "Web", purpose: "maintenance" }, { log: () => {} });
  t.after(() => lease.release());
  const before = readSiteRunning({ dir });
  assert.equal(before?.purpose, "maintenance");
  const logged: unknown[][] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logged.push(args); });
  const out = capture();
  const result = await runStorageCleanCli({ dir, stdout: out.stdout }, { json: true });
  assert.deepEqual(result, { exitCode: 3, status: "busy", dryRun: true, policies: [],
    message: "This website's storage is already being cleaned; try again when that finishes." });
  assert.equal(out.text(), `${JSON.stringify(result)}\n`);
  assert.deepEqual(logged, []);
  assert.deepEqual(readSiteRunning({ dir }), before);
});

test("real clean ports forward a share deletion error with policy context and retain the expired artifact", async t => {
  const dir = await site(t);
  const directory = path.join(dir, "ops", "shares");
  await mkdir(directory, { recursive: true });
  const now = Date.parse("2026-11-25T12:00:00Z");
  t.mock.method(Date, "now", () => now);
  const registry = new SiteShareRegistry({ directory, now: () => now });
  const row: SiteShareRecord = {
    shareId: "0b0c4d1e-2f3a-4b5c-8d9e-0f1a2b3c4d5e", token: "AbCdEfGhIjKlMnOp", site: "ws",
    file: "site.tovu.zip", bytes: 7, sha256: "0".repeat(64), url: null, status: "active",
    createdAt: "2026-11-24T00:00:00Z", revokedAt: null, expiresAt: "2026-11-25T00:00:00Z",
    storage: { provider: "tovu-server", key: "_share/AbCdEfGhIjKlMnOp/site.tovu.zip", binding: directory },
  };
  await registry.put({ record: row });
  const artifact = registry.artifactPath({ shareId: row.shareId });
  // unlink of a directory fails on both Linux and macOS, even when CI runs as root.
  await mkdir(artifact);
  const ports = storageCleanPorts({ claim: () => ({ attached: null, release: () => {} }),
    resolvePaths: () => ({ contentDbPath: path.join(dir, "content.db"), chatDbPath: path.join(dir, "chat.db") }) });
  const errors: Array<{ error: Error; policyId?: string }> = [];
  const options: unknown[] = [];
  const out = capture();
  const result = await runStorageCleanCommand({ ...ports, dir, stdout: out.stdout,
    // The share policy owns this fixture; the separate temp-root policy scans process-wide directories.
    policyFactory: required => ports.policyFactory(required).filter(policy => policy.id === "share-files"),
    reportError: (required, optional) => { errors.push(required); options.push(optional); return { errorId: "ERR-TEST" }; },
  }, { dryRun: false });
  assert.equal(result.exitCode, 0);
  assert.equal(errors.length, 1);
  assert.equal(errors[0]!.policyId, "share-files");
  assert.equal(errors[0]!.error instanceof Error, true);
  assert.equal(["EISDIR", "EPERM"].includes((errors[0]!.error as NodeJS.ErrnoException).code ?? ""), true);
  assert.deepEqual(options, [{}]);
  assert.equal((await registry.get({ shareId: row.shareId }))?.status, "expired");
  assert.equal(existsSync(artifact), true);
  assert.match(out.text(), /share-files: freed 0 B, removed 0/);
});

const validMarker = { markerAt: 17, recoveryCopyPath: "/site/recovery.db", mainIdentity: "dev:ino" };
for (const confirm of ["{", "null", "7", "true", '"marker"', "[]", "{}",
  JSON.stringify({ ...validMarker, markerAt: "17" }),
  '{"markerAt":1e400,"recoveryCopyPath":"/site/recovery.db","mainIdentity":"dev:ino"}',
  JSON.stringify({ ...validMarker, recoveryCopyPath: null }),
  JSON.stringify({ ...validMarker, mainIdentity: 5 }),
]) {
  test(`compact refuses malformed confirmation ${confirm} before calling the binding`, async t => {
    const dir = await site(t);
    const out = capture();
    const { binding, calls } = fakeBinding();
    assert.equal(await runStorageCompactCommand({ dir, stdout: out.stdout, binding }, {
      resolve: "restore-copy", database: "content", confirm, json: true,
    }), 1);
    assert.deepEqual(calls, []);
    assert.deepEqual(JSON.parse(out.text()), { status: "refused",
      message: "A decision needs --database content|chat and --confirm with the marker the storage panel showed; nothing was changed.",
    });
  });
}

test("a confirmed restore-copy takes precedence over resume and drops unreviewed marker fields", async t => {
  const dir = await site(t);
  const out = capture();
  const { binding, calls, confirmations } = fakeBinding();
  assert.equal(await runStorageCompactCommand({ dir, stdout: out.stdout, binding }, {
    resolve: "restore-copy", database: "content", resume: true,
    confirm: JSON.stringify({ ...validMarker, action: "keep-current", database: "chat", extra: "unreviewed" }),
  }), 0);
  assert.deepEqual(calls, [`resolve:${dir}`]);
  assert.deepEqual(confirmations, [{ action: "restore-copy", database: "content", markerAt: 17, recoveryCopyPath: "/site/recovery.db", mainIdentity: "dev:ino" }]);
  assert.equal(out.text(), "Kept.\n");
});

test("compact hides non-Error failures and explains an empty resume", async t => {
  const dir = await site(t);
  const { binding } = fakeBinding();
  const failure = capture();
  assert.equal(await runStorageCompactCommand({ dir, stdout: failure.stdout, binding: {
    ...binding, compact: async () => { throw "private path"; },
  } }, { json: true }), 1);
  assert.deepEqual(JSON.parse(failure.text()), { status: "error", message: "Could not compact this website (Error)." });
  const resumed = capture();
  assert.equal(await runStorageCompactCommand({ dir, stdout: resumed.stdout, binding }, { resume: true }), 0);
  assert.equal(resumed.text(), "No interrupted restore to finish.\n");
});

test("Commander storage report uses the supplied environment and writes one JSON document", async t => {
  const dir = await site(t);
  await writeFile(path.join(dir, ".site-meta.json"), JSON.stringify({ siteId: "report-fixture", storage: { kind: "pglite" } }));
  await mkdir(path.join(dir, "custom-media"));
  await writeFile(path.join(dir, "custom-media", "photo.jpg"), Buffer.alloc(37));
  const out = capture();
  const exits: number[] = [];
  const program = new Command("tovu").exitOverride();
  registerStorageCommands({ program, stdout: out.stdout, env: { TOVU_MEDIA_UPLOADS_DIR: path.join(dir, "custom-media") }, setExitCode: code => { exits.push(code); } });
  await program.parseAsync(["storage", "report", dir, "--json"], { from: "user" });
  const report = JSON.parse(out.text());
  assert.equal(report.siteDir, dir);
  assert.equal(report.categories.uploads.bytes, 37);
  assert.deepEqual(report.elsewhere, []);
  assert.equal(out.text().split("\n").length, 2);
  assert.deepEqual(exits, []);
});

test("opening clean handles without a share catalog never creates one or reserves an identity", async t => {
  const dir = await site(t);
  const calls: unknown[] = [];
  const ports = storageCleanPorts({
    claim: () => assert.fail("opening handles must not claim a lease itself"),
    resolvePaths: (required, optional) => {
      calls.push([required, optional]);
      return { contentDbPath: path.join(dir, "content.db"), chatDbPath: path.join(dir, "chat.db") };
    },
  });
  const handles = await ports.openExisting({ siteDir: dir }, { writable: false });
  assert.equal(handles.registry, undefined);
  await handles.close();
  assert.deepEqual(calls, [[{ dir }, { reserveIdentity: false }]]);
  assert.equal(existsSync(path.join(dir, "ops")), false);
  assert.equal(existsSync(path.join(dir, "content.db")), false);
  assert.equal(existsSync(path.join(dir, "chat.db")), false);
});

for (const code of [undefined, 7, "EACCES /private/file", "A".repeat(33), "bad-code"]) {
  test(`clean diagnostics omit unsafe errno ${String(code)} and absent policy context`, t => {
    const calls: unknown[] = [];
    t.mock.method(console, "error", (...args: unknown[]) => { calls.push(args); });
    const ports = storageCleanPorts({ claim: () => assert.fail("unused"), resolvePaths: () => assert.fail("unused") });
    const { errorId } = ports.reportError({ error: Object.assign(new TypeError("private secret"), { code }) }, {});
    assert.match(errorId, /^ERR-/);
    assert.deepEqual(calls, [["[storage-clean]", { errorId, diagnostic: { name: "TypeError" } }]]);
  });
}
