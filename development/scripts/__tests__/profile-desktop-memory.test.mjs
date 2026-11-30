import assert from "node:assert/strict";
import test from "node:test";
import { profileDesktopMemory } from "../profile-desktop-memory.mjs";

const MANIFEST = { groups: [{ name: "app", rootPids: [10] }], processes: [] };
const reading = ({ server = 10, renderer = 20, metric = "physical-footprint", complete = true, withinBudgets = true } = {}, _optional = {}) => ({
  metric, complete, withinBudgets, missing: complete ? [] : ["11 physical-footprint unreadable"],
  totalPrimaryBytes: complete ? server + renderer : null,
  budgets: { families: [{ family: "server", primaryBytes: server }, { family: "site-guest", primaryBytes: renderer }] },
});

function fixture({ readings }, _optional = {}) {
  let now = 0;
  let calls = 0;
  const waits = [];
  return {
    required: { manifest: MANIFEST, workload: "chatting", sampleCount: readings.length, intervalMs: 1000,
      measureDesktop: async (input) => {
        assert.deepEqual(input, { ...MANIFEST, workload: "chatting" });
        now += 200;
        const result = readings[calls++];
        if (result instanceof Error) throw result;
        return result;
      } },
    ports: { now: () => now, sleep: async ({ ms }) => { waits.push(ms); now += ms; } },
    waits,
  };
}

test("desktop profile retains the sampled peak and family growth across natural sawtooth readings", async () => {
  const f = fixture({ readings: [reading(), reading({ server: 40 }), reading({ server: 15, renderer: 25 })] });
  const result = await profileDesktopMemory(f.required, f.ports);
  assert.equal(result.complete, true);
  assert.equal(result.withinBudgets, true);
  assert.equal(result.metric, "physical-footprint");
  assert.deepEqual(result.summary.total, { baselineBytes: 30, peakBytes: 60, finalBytes: 40, growthBytes: 10 });
  assert.deepEqual(result.summary.families, [
    { family: "server", baselineBytes: 10, peakBytes: 40, finalBytes: 15, growthBytes: 5 },
    { family: "site-guest", baselineBytes: 20, peakBytes: 25, finalBytes: 25, growthBytes: 5 },
  ]);
  assert.deepEqual(result.samples.map(row => row.startedAtMs), [0, 1200, 2400]);
  assert.deepEqual(result.samples.map(row => row.finishedAtMs), [200, 1400, 2600]);
  assert.equal(result.elapsedMs, 2600);
  assert.deepEqual(f.waits, [1000, 1000]);
});

test("an unreadable intermediate sample invalidates the summary without losing good readings", async () => {
  const f = fixture({ readings: [reading(), reading({ complete: false }), reading()] });
  const result = await profileDesktopMemory(f.required, f.ports);
  assert.equal(result.complete, false);
  assert.equal(result.summary, null);
  assert.equal(result.withinBudgets, null);
  assert.deepEqual(result.missing, ["sample 2: 11 physical-footprint unreadable"]);
  assert.equal(result.samples[0].reading.totalPrimaryBytes, 30);
  assert.equal(result.samples[2].reading.totalPrimaryBytes, 30);
});

test("a budget breach remains a failure after memory recovers", async () => {
  const f = fixture({ readings: [reading(), reading({ server: 100, withinBudgets: false }), reading()] });
  const result = await profileDesktopMemory(f.required, f.ports);
  assert.equal(result.complete, true);
  assert.equal(result.withinBudgets, false);
  assert.equal(result.summary.total.peakBytes, 120);
});

test("different primary metrics cannot be compared as growth", async () => {
  const f = fixture({ readings: [reading(), reading({ metric: "private-working-set" })] });
  const result = await profileDesktopMemory(f.required, f.ports);
  assert.equal(result.complete, false);
  assert.equal(result.metric, null);
  assert.equal(result.summary, null);
  assert.ok(result.missing.includes("sample 2: primary memory metric changed"));
});

test("a sampler exception retains prior evidence and redacts native failure details", async () => {
  const f = fixture({ readings: [reading(), new Error("secret from native process arguments"), reading()] });
  const result = await profileDesktopMemory(f.required, f.ports);
  assert.equal(result.complete, false);
  assert.equal(result.summary, null);
  assert.equal(result.samples.length, 3);
  assert.equal(result.samples[1].reading, null);
  assert.match(result.missing[0], /sample 2:.*process memory.*failed/);
  assert.equal(JSON.stringify(result).includes("secret"), false);
});

test("unbounded profiles are rejected before any sampling or waiting", async () => {
  for (const overrides of [{ sampleCount: 1 }, { sampleCount: 361 }, { sampleCount: 2.5 },
    { intervalMs: 0 }, { intervalMs: 60_001 }, { intervalMs: NaN }, { sampleCount: 360, intervalMs: 60_000 }]) {
    await assert.rejects(profileDesktopMemory({ ...fixture({ readings: [reading(), reading()] }).required,
      ...overrides, measureDesktop: () => assert.fail("invalid profile sampled") },
    { sleep: () => assert.fail("invalid profile waited") }), /samples|interval|hour/);
  }
});
