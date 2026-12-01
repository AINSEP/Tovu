
// activation.ts was deleted; Jini owns the lifecycle, this host binding owns its effects.
import { agentPluginActivations } from "../../activation-effects.js";
const { resolveAgentPluginActivation } = agentPluginActivations;
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { forceRemove } from "../fixtures/force-remove.js";


/**
 * @file X1-X3 — the cross-process half of the concurrency race `activation.ts`'s in-process chain
 * (`72dc4766`, `39e664ab`) never closed: two SEPARATE OS processes, not two async calls in one, both
 * writing one workspace's `activations.json` at once (t91 2026-09-16, plan
 * `agent-reports/2026-09-16-t91-plan-activations-lock.md` §5). Each test spawns real
 * `tsx`-run children against `../fixtures/activation-writer-child.ts` rather than mocking anything
 * cross-process, because the bug this closes IS the absence of any cross-process coordination.
 *
 * X1 is the RED that must fail at HEAD (before `exclusive-file-lock.ts` existed): B's small write
 * completes fully inside the window A is paused between its own read and its own rename, and A's
 * later rename silently erases B's disable the instant it lands.
 */

const FIXTURE = fileURLToPath(new URL("../fixtures/activation-writer-child.ts", import.meta.url));

interface ChildResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;
}

function spawnChild({ args }: { args: readonly string[] }, { preload }: { preload?: string } = {}): { child: ChildProcess; result: Promise<ChildResult> } {
  const imports = preload === undefined ? [] : ["--import", `data:text/javascript,${encodeURIComponent(preload)}`];
  const child = spawn(process.execPath, ["--import", "tsx", ...imports, FIXTURE, ...args], { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const result = new Promise<ChildResult>((resolve) => {
    // `close` includes stderr draining; `exit` can precede the final diagnostic chunk.
    child.on("close", (code, signal) => resolve({ code, signal, stderr }));
  });
  return { child, result };
}

/** Waits for `filePath` to exist, or rejects with the child's own stderr if it exits first — so a
 *  fixture bug reads as a real assertion failure, not an opaque 30s timeout. */
async function waitForSignal(filePath: string, result: Promise<ChildResult>, timeoutMs: number): Promise<void> {
  const start = performance.now();
  let exited: ChildResult | undefined;
  result.then((outcome) => {
    exited = outcome;
  }).catch(() => undefined);

  for (;;) {
    try {
      await readFile(filePath);
      return;
    } catch {
      // not there yet
    }
    if (exited !== undefined) {
      throw new Error(`activation-writer-child exited (code=${exited.code}, signal=${exited.signal}) before writing ${filePath}\n${exited.stderr}`);
    }
    if (performance.now() - start > timeoutMs) throw new Error(`timed out after ${timeoutMs}ms waiting for ${filePath}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

type ExitOutcome = ChildResult | "timeout";

async function waitForExit(result: Promise<ChildResult>, ms: number): Promise<ExitOutcome> {
  return Promise.race([result, new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), ms))]);
}

async function freshRoots(): Promise<{ root: string; signalDir: string }> {
  const root = await mkdtemp(path.join(tmpdir(), "tovu-activation-xproc-"));
  const signalDir = await mkdtemp(path.join(tmpdir(), "tovu-activation-xproc-signals-"));
  return { root, signalDir };
}

function killIfAlive(child: ChildProcess): void {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}

test("X1: a second process's write during a first process's paused rename is not erased once the write is locked cross-process", async () => {
  const { root, signalDir } = await freshRoots();
  let childA: ChildProcess | undefined;
  let childB: ChildProcess | undefined;
  try {
    await writeFile(path.join(root, "activations.json"), '{"schemaVersion":1,"plugins":{}}\n', "utf8");

    const a = spawnChild({ args: ["pause-before-rename", root, signalDir, "plugin-a"] });
    childA = a.child;
    await waitForSignal(path.join(signalDir, "plugin-a.paused"), a.result, 30_000);

    const b = spawnChild({ args: ["observe-lock", root, signalDir, "plugin-b"] });
    childB = b.child;
    await waitForSignal(path.join(signalDir, "plugin-b.started"), b.result, 30_000);

    await waitForSignal(path.join(signalDir, "plugin-b.contended"), b.result, 30_000);
    await assert.rejects(readFile(path.join(signalDir, "plugin-b.write-complete")), { code: "ENOENT" });

    await writeFile(path.join(signalDir, "plugin-a.release"), "1", "utf8");

    const [outcomeA, outcomeB] = await Promise.all([a.result, b.result]);

    assert.equal(outcomeA.code, 0, `process A must exit 0 — stderr: ${outcomeA.stderr}`);
    assert.equal(outcomeB.code, 0, `process B must exit 0 — stderr: ${outcomeB.stderr}`);
    assert.equal((await resolveAgentPluginActivation({ workspaceRoot: root, pluginId: "plugin-a" })).verdict, "inactive");
    assert.equal(
      (await resolveAgentPluginActivation({ workspaceRoot: root, pluginId: "plugin-b" })).verdict,
      "inactive",
      "plugin-b's disable was erased by a process that had read activations.json before plugin-b was written",
    );
    assert.deepEqual(await readdir(root), ["activations.json"], "no activations.json.lock may be left behind");
  } finally {
    if (childA) killIfAlive(childA);
    if (childB) killIfAlive(childB);
    await forceRemove(root);
    await forceRemove(signalDir);
  }
});

test("X2: an 80-write burst across two processes loses nothing and leaves no lock behind", async () => {
  const { root, signalDir } = await freshRoots();
  let childA: ChildProcess | undefined;
  let childB: ChildProcess | undefined;
  try {
    await writeFile(path.join(root, "activations.json"), '{"schemaVersion":1,"plugins":{}}\n', "utf8");

    const a = spawnChild({ args: ["burst", root, signalDir, "plugin-a", "40"] });
    childA = a.child;
    const b = spawnChild({ args: ["burst", root, signalDir, "plugin-b", "40"] });
    childB = b.child;

    await Promise.all([
      waitForSignal(path.join(signalDir, "plugin-a.ready"), a.result, 30_000),
      waitForSignal(path.join(signalDir, "plugin-b.ready"), b.result, 30_000),
    ]);
    await writeFile(path.join(signalDir, "go"), "1", "utf8");

    const [outcomeA, outcomeB] = await Promise.all([waitForExit(a.result, 60_000), waitForExit(b.result, 60_000)]);
    assert.notEqual(outcomeA, "timeout", "process A must finish its 40-write burst within 60s");
    assert.notEqual(outcomeB, "timeout", "process B must finish its 40-write burst within 60s");
    assert.equal((outcomeA as ChildResult).code, 0, `process A must exit 0 — stderr: ${(outcomeA as ChildResult).stderr}`);
    assert.equal((outcomeB as ChildResult).code, 0, `process B must exit 0 — stderr: ${(outcomeB as ChildResult).stderr}`);

    for (const prefix of ["plugin-a", "plugin-b"]) {
      for (let index = 0; index < 40; index++) {
        assert.equal((await resolveAgentPluginActivation({ workspaceRoot: root, pluginId: `${prefix}-${index}` })).verdict, "inactive", `${prefix}-${index} was lost`);
      }
    }
    assert.deepEqual(await readdir(root), ["activations.json"], "no activations.json.lock may be left behind");
  } finally {
    if (childA) killIfAlive(childA);
    if (childB) killIfAlive(childB);
    await forceRemove(root);
    await forceRemove(signalDir);
  }
});

test("X3: a lock left by a SIGKILLed holder is recovered by liveness, not by waiting out the age threshold", async () => {
  const { root, signalDir } = await freshRoots();
  let childA: ChildProcess | undefined;
  try {
    await writeFile(path.join(root, "activations.json"), '{"schemaVersion":1,"plugins":{}}\n', "utf8");

    const a = spawnChild({ args: ["pause-before-rename", root, signalDir, "plugin-a"] });
    childA = a.child;
    await waitForSignal(path.join(signalDir, "plugin-a.paused"), a.result, 30_000);

    const lockPath = path.join(root, "activations.json.lock");
    const lockRaw = JSON.parse(await readFile(lockPath, "utf8")) as { pid: number };
    assert.equal(lockRaw.pid, childA.pid);

    const exited = new Promise<void>((resolve) => childA?.on("exit", () => resolve()));
    childA.kill("SIGKILL");
    await exited;

    const start = performance.now();
    const { setAgentPluginActivation } = (await import("../../activation-effects.js")).agentPluginActivations;
    await setAgentPluginActivation({ workspaceRoot: root, pluginId: "plugin-b", enabled: false, actor: "parent" });
    const elapsed = performance.now() - start;

    assert.ok(elapsed < 5000, `recovered by lock age, not by seeing the holder's process was gone (took ${elapsed}ms)`);
    assert.equal((await resolveAgentPluginActivation({ workspaceRoot: root, pluginId: "plugin-b" })).verdict, "inactive");
    assert.equal((await resolveAgentPluginActivation({ workspaceRoot: root, pluginId: "plugin-a" })).verdict, "active", "A never committed, so its own disable must not have landed");
    await assert.rejects(readFile(lockPath), { code: "ENOENT" });
  } finally {
    if (childA) killIfAlive(childA);
    await forceRemove(root);
    await forceRemove(signalDir);
  }
});

test("the activation writer exits with a filesystem diagnostic before mutating when its signal directory is a file", { timeout: 10_000 }, async (t) => {
  const { root, signalDir } = await freshRoots();
  const blocker = path.join(signalDir, "not-a-directory");
  await writeFile(blocker, "keep this file", "utf8");
  const { child, result } = spawnChild({ args: ["plain", root, blocker, "plugin-a"] });
  t.after(async () => { killIfAlive(child); await forceRemove(root); await forceRemove(signalDir); });
  const outcome = await result;
  assert.equal(outcome.code, 1);
  assert.equal(outcome.signal, null);
  assert.match(outcome.stderr, /EEXIST: file already exists, mkdir/);
  assert.equal(outcome.stderr.includes(blocker), true, outcome.stderr);
  assert.equal(await readFile(blocker, "utf8"), "keep this file");
  assert.deepEqual(await readdir(root), []);
});

test("the activation writer reports a non-Error setup refusal and exits without a partial activation", { timeout: 10_000 }, async (t) => {
  const { root, signalDir } = await freshRoots();
  // The child owns this builtin replacement; no parent or sibling test sees it.
  // Match the exact setup path so imported modules retain real filesystem behavior.
  const preload = `
    import { createRequire, syncBuiltinESMExports } from 'node:module';
    const require = createRequire(process.cwd() + '/activation-preload.cjs');
    const files = require('node:fs/promises');
    const mkdir = files.mkdir;
    files.mkdir = async (...args) => {
      if (args[0] === process.argv[4]) throw 'signal setup refused';
      return mkdir(...args);
    };
    syncBuiltinESMExports();
  `;
  const { child, result } = spawnChild({ args: ["plain", root, signalDir, "plugin-a"] }, { preload });
  t.after(async () => { killIfAlive(child); await forceRemove(root); await forceRemove(signalDir); });
  assert.deepEqual(await result, { code: 1, signal: null, stderr: "signal setup refused\n" });
  assert.deepEqual(await readdir(root), []);
  assert.deepEqual(await readdir(signalDir), []);
});

test("the plain activation writer commits one disable and reports completion", { timeout: 10_000 }, async (t) => {
  const { root, signalDir } = await freshRoots();
  const { child, result } = spawnChild({ args: ["plain", root, signalDir, "plugin-plain"] });
  t.after(async () => { killIfAlive(child); await forceRemove(root); await forceRemove(signalDir); });
  const outcome = await result;
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.equal(outcome.signal, null);
  assert.equal((await resolveAgentPluginActivation({ workspaceRoot: root, pluginId: "plugin-plain" })).verdict, "inactive");
  assert.deepEqual((await readdir(signalDir)).sort(), ["plugin-plain.started", "plugin-plain.write-complete"]);
  assert.deepEqual(await readdir(root), ["activations.json"]);
});

test("a burst without a count defaults to zero writes after its rendezvous", { timeout: 10_000 }, async (t) => {
  const { root, signalDir } = await freshRoots();
  await writeFile(path.join(signalDir, "go"), "1", "utf8");
  const { child, result } = spawnChild({ args: ["burst", root, signalDir, "plugin-empty"] });
  t.after(async () => { killIfAlive(child); await forceRemove(root); await forceRemove(signalDir); });
  const outcome = await result;
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.equal(outcome.signal, null);
  assert.deepEqual((await readdir(signalDir)).sort(), ["go", "plugin-empty.ready"]);
  assert.deepEqual(await readdir(root), []);
  assert.equal((await resolveAgentPluginActivation({ workspaceRoot: root, pluginId: "plugin-empty-0" })).verdict, "active");
});

test("a paused activation writer times out with its missing release path and leaves the activation uncommitted", { timeout: 10_000 }, async (t) => {
  const { root, signalDir } = await freshRoots();
  // Pin only the isolated child's clock, once it reaches the actual rename barrier.
  // Two reads straddle the 30 s deadline without making CI wait 30 real seconds.
  const preload = `
    import { existsSync } from 'node:fs';
    import path from 'node:path';
    const originalNow = Date.now;
    const paused = path.join(process.argv[4], process.argv[5] + '.paused');
    let reads = 0;
    Date.now = () => existsSync(paused) ? (reads++ === 0 ? 0 : 30001) : originalNow();
  `;
  const { child, result } = spawnChild({ args: ["pause-before-rename", root, signalDir, "plugin-a"] }, { preload });
  t.after(async () => { killIfAlive(child); await forceRemove(root); await forceRemove(signalDir); });
  const outcome = await result;
  assert.equal(outcome.code, 1);
  assert.equal(outcome.signal, null);
  assert.equal(outcome.stderr.includes(`activation-writer-child: timed out waiting for ${path.join(signalDir, "plugin-a.release")}`), true, outcome.stderr);
  assert.equal(await readFile(path.join(signalDir, "plugin-a.paused"), "utf8"), "1");
  await assert.rejects(readFile(path.join(signalDir, "plugin-a.write-complete")), { code: "ENOENT" });
  await assert.rejects(readFile(path.join(root, "activations.json")), { code: "ENOENT" });
  assert.equal((await resolveAgentPluginActivation({ workspaceRoot: root, pluginId: "plugin-a" })).verdict, "active");
});

for (const { label, filename, flags, failureExpression } of [
  { label: "another filename", filename: "unrelated.lock", flags: "wx", failureExpression: "Object.assign(new Error('probe failed'), { code: 'EEXIST' })" },
  { label: "a nonexclusive open", filename: "activations.json.lock", flags: "r", failureExpression: "Object.assign(new Error('probe failed'), { code: 'EEXIST' })" },
  { label: "a non-Error rejection", filename: "activations.json.lock", flags: "wx", failureExpression: "'probe failed'" },
  { label: "an error without a code", filename: "activations.json.lock", flags: "wx", failureExpression: "new Error('probe failed')" },
  { label: "an access error", filename: "activations.json.lock", flags: "wx", failureExpression: "Object.assign(new Error('probe failed'), { code: 'EACCES' })" },
]) {
  test(`the contention observer preserves ${label} without reporting lock contention`, { timeout: 10_000 }, async (t) => {
    const { root, signalDir } = await freshRoots();
    // Inject below the fixture's open wrapper, at a separate path from the real writer's lock.
    // The started marker proves the observer is installed before we probe it.
    const preload = `
      import assert from 'node:assert/strict';
      import { existsSync } from 'node:fs';
      import { createRequire, syncBuiltinESMExports } from 'node:module';
      import path from 'node:path';
      const require = createRequire(process.cwd() + '/activation-preload.cjs');
      const files = require('node:fs/promises');
      const originalOpen = files.open;
      const probe = path.join(process.argv[4], ${JSON.stringify(filename)});
      const failure = ${failureExpression};
      files.open = (...args) => String(args[0]) === probe ? Promise.reject(failure) : originalOpen(...args);
      syncBuiltinESMExports();
      const timer = setInterval(async () => {
        if (!existsSync(path.join(process.argv[4], process.argv[5] + '.started'))) return;
        clearInterval(timer);
        await assert.rejects(files.open(probe, ${JSON.stringify(flags)}), error => error === failure);
        await files.writeFile(path.join(process.argv[4], 'probe.checked'), '1', 'utf8');
      }, 1);
    `;
    const { child, result } = spawnChild({ args: ["observe-lock", root, signalDir, "plugin-observer"] }, { preload });
    t.after(async () => { killIfAlive(child); await forceRemove(root); await forceRemove(signalDir); });
    const outcome = await result;
    assert.equal(outcome.code, 0, outcome.stderr);
    assert.equal(outcome.signal, null);
    assert.equal(await readFile(path.join(signalDir, "probe.checked"), "utf8"), "1");
    await assert.rejects(readFile(path.join(signalDir, "plugin-observer.contended")), { code: "ENOENT" });
    assert.equal((await resolveAgentPluginActivation({ workspaceRoot: root, pluginId: "plugin-observer" })).verdict, "inactive");
  });
}

test("the rename barrier lets unrelated files commit while the activation rename is paused", { timeout: 10_000 }, async (t) => {
  const { root, signalDir } = await freshRoots();
  await writeFile(path.join(signalDir, "unrelated.before"), "unrelated bytes", "utf8");
  const preload = `
    import { existsSync } from 'node:fs';
    import files from 'node:fs/promises';
    import path from 'node:path';
    const timer = setInterval(async () => {
      if (!existsSync(path.join(process.argv[4], process.argv[5] + '.paused'))) return;
      clearInterval(timer);
      await files.rename(path.join(process.argv[4], 'unrelated.before'), path.join(process.argv[4], 'unrelated.after'));
      await files.writeFile(path.join(process.argv[4], 'probe.checked'), '1', 'utf8');
    }, 1);
  `;
  const { child, result } = spawnChild({ args: ["pause-before-rename", root, signalDir, "plugin-a"] }, { preload });
  t.after(async () => { killIfAlive(child); await forceRemove(root); await forceRemove(signalDir); });
  await waitForSignal(path.join(signalDir, "probe.checked"), result, 5_000);
  assert.equal(await readFile(path.join(signalDir, "unrelated.after"), "utf8"), "unrelated bytes");
  assert.equal(await readFile(path.join(signalDir, "plugin-a.paused"), "utf8"), "1");
  await assert.rejects(readFile(path.join(signalDir, "plugin-a.write-complete")), { code: "ENOENT" });
  await assert.rejects(readFile(path.join(root, "activations.json")), { code: "ENOENT" });
  await writeFile(path.join(signalDir, "plugin-a.release"), "1", "utf8");
  const outcome = await result;
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.equal(outcome.signal, null);
  assert.equal((await resolveAgentPluginActivation({ workspaceRoot: root, pluginId: "plugin-a" })).verdict, "inactive");
});
