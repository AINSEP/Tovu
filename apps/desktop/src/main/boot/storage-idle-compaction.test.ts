/** P11 ST-7b.T (T4d) — the desktop idle compaction trigger stays inert unless every gate is positive. */
import assert from "node:assert/strict";
import test from "node:test";
import type { StorageOperation } from "../../storage/storage-report-cli.ts";
import { createStorageIdleCompaction, type IdleCompactionRequired } from "./storage-idle-compaction.ts";

function deps(over: Partial<IdleCompactionRequired> = {}, operations: StorageOperation[] = ["report", "move", "clean", "compact"]) {
  const spawned: string[] = [];
  const timers: number[] = [];
  const attempts = new Map<string, number>();
  const d: IdleCompactionRequired = {
    capabilities: { state: "ok", operations: new Set(operations) },
    onAcPower: () => true,
    idleSeconds: () => 900,
    trackedSites: async () => ["/sites/a"],
    windowOpenOrTransitioning: () => false,
    siteBytes: async () => 1024,
    spawnCompact: async ({ dir }) => { spawned.push(dir); },
    lastAttempt: ({ dir }) => attempts.get(dir),
    recordAttempt: ({ dir, at }) => { attempts.set(dir, at); },
    now: () => 1_000_000_000,
    setTimeout: (_run, ms) => { timers.push(ms); return timers.length; },
    clearTimeout: () => {},
    ...over,
  };
  return { d, spawned, timers };
}

test("no compact capability: nothing is constructed, no timer, no spawn", () => {
  const { d, timers } = deps({}, ["report", "move", "clean"]);
  assert.equal(createStorageIdleCompaction(d), undefined);
  assert.equal(createStorageIdleCompaction({ ...d, capabilities: { state: "unknown" } }), undefined);
  assert.deepEqual(timers, []);
});

test("open window or battery means no idle compaction", async () => {
  for (const over of [{ windowOpenOrTransitioning: () => true }, { windowOpenOrTransitioning: () => "unknown" as const }, { onAcPower: () => false }, { onAcPower: () => "unknown" as const }, { idleSeconds: () => 60 }, { idleSeconds: () => "unknown" as const }, { siteBytes: async () => 3 * 2 ** 30 }, { siteBytes: async () => null }, { trackedSites: async () => "unknown" as const }]) {
    const { d, spawned } = deps(over);
    assert.equal(await createStorageIdleCompaction(d)!.tick(), "skipped");
    assert.deepEqual(spawned, []);
  }
});

test("all gates positive spawns the bundled CLI once, then the 24-hour cooldown holds", async () => {
  const { d, spawned } = deps();
  const trigger = createStorageIdleCompaction(d)!;
  assert.equal(await trigger.tick(), "ran");
  assert.equal(await trigger.tick(), "skipped");
  assert.deepEqual(spawned, ["/sites/a"]);
  trigger.dispose();
  assert.equal(await trigger.tick(), "skipped");
});

test("one child at a time", async () => {
  let release!: () => void;
  const { d, spawned } = deps({ trackedSites: async () => ["/sites/a", "/sites/b"], spawnCompact: async ({ dir }) => { spawned.push(dir); await new Promise<void>((r) => { release = r; }); } });
  const trigger = createStorageIdleCompaction(d)!;
  const first = trigger.tick();
  await new Promise((r) => setImmediate(r));
  assert.equal(await trigger.tick(), "skipped");
  release();
  assert.equal(await first, "ran");
  assert.deepEqual(spawned, ["/sites/a"]);
});

test("the scheduled tick records a failed child once and clears its own timer on dispose", async () => {
  type Timer = { run: () => void; ms: number };
  const armed = new Set<Timer>();
  const attempts: { dir: string; at: number }[] = [];
  const spawns: { dir: string }[] = [];
  const { d } = deps({
    setTimeout: (run, ms) => { const handle = { run, ms }; armed.add(handle); return handle; },
    clearTimeout: (handle) => { assert.equal(armed.delete(handle as Timer), true); },
    recordAttempt: (input) => attempts.push(input),
    lastAttempt: ({ dir }) => attempts.find((attempt) => attempt.dir === dir)?.at,
    spawnCompact: async (input) => { spawns.push(input); throw new Error("CLI refused compaction"); },
  });
  const trigger = createStorageIdleCompaction(d, { tickMs: 73 })!;
  assert.deepEqual([...armed].map(({ ms }) => ms), [73]);
  // A fired one-shot timer is spent; only the re-armed one may remain afterwards.
  for (const timer of [...armed]) { armed.delete(timer); timer.run(); }
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual([...armed].map(({ ms }) => ms), [73], "a refused compaction still schedules the next check");
  assert.deepEqual(attempts, [{ dir: "/sites/a", at: 1_000_000_000 }]);
  assert.equal(await trigger.tick(), "skipped");
  assert.deepEqual(spawns, [{ dir: "/sites/a" }]);
  trigger.dispose();
  assert.equal(armed.size, 0);
});

test("a machine in use is not checked again before it could have been idle long enough", () => {
  for (const [idle, expected] of [[0, 600_000], [590, 60_000], [900, 60_000], ["unknown", 60_000]] as const) {
    const { d, timers } = deps({ idleSeconds: () => idle });
    createStorageIdleCompaction(d)!.dispose();
    assert.deepEqual(timers, [expected], `idle ${idle}`);
  }
});

test("overlapping site selection cannot launch two compaction children", async () => {
  let measure!: (bytes: number) => void;
  const size = new Promise<number>((resolve) => { measure = resolve; });
  let finish!: () => void;
  const child = new Promise<void>((resolve) => { finish = resolve; });
  const spawns: { dir: string }[] = [];
  const { d } = deps({
    siteBytes: () => size,
    spawnCompact: async (input) => { spawns.push(input); await child; },
  });
  const trigger = createStorageIdleCompaction(d)!;
  const first = trigger.tick(), second = trigger.tick();
  measure(1024);
  await new Promise<void>((resolve) => setImmediate(resolve));
  finish();
  assert.deepEqual(await Promise.all([first, second]), ["ran", "skipped"]);
  assert.deepEqual(spawns, [{ dir: "/sites/a" }]);
});

test("idle compaction rechecks power, idle time, windows and cooldown after site measurement", async () => {
  for (const change of ["power", "idle", "window", "cooldown"] as const) {
    let measuring!: () => void, finish!: (bytes: number) => void;
    const started = new Promise<void>((resolve) => { measuring = resolve; });
    const bytes = new Promise<number>((resolve) => { finish = resolve; });
    let changed = false;
    const attempts: string[] = [];
    const { d, spawned } = deps({
      onAcPower: () => !(changed && change === "power"),
      idleSeconds: () => changed && change === "idle" ? 0 : 900,
      windowOpenOrTransitioning: () => changed && change === "window",
      siteBytes: () => { measuring(); return bytes; },
      lastAttempt: () => changed && change === "cooldown" ? 1_000_000_000 : undefined,
      recordAttempt: ({ dir }) => { attempts.push(dir); },
    });
    const trigger = createStorageIdleCompaction(d)!;
    const tick = trigger.tick();
    await started;
    changed = true;
    finish(1024);
    assert.equal(await tick, "skipped", change);
    assert.deepEqual(spawned, [], change);
    assert.deepEqual(attempts, [], "a stale selection must not consume the cooldown");
    changed = false;
    assert.equal(await trigger.tick(), "ran", "a skipped selection releases the child slot");
    assert.deepEqual(spawned, ["/sites/a"]);
    trigger.dispose();
  }
});
