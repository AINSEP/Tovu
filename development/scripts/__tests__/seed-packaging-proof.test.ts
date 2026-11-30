import assert from "node:assert/strict";
import test from "node:test";
import { runSeedPackagingProof } from "../../e2e/support/seed-packaging-proof.js";
import type { SeedInventory } from "../../e2e/support/seed-packaging-inventory.mjs";

const imageId = `sha256:${"a".repeat(64)}`;
const expected: SeedInventory = { siteCount: 1, files: [
  { path: "demo/content.seed.db", size: 12, sha256: "b".repeat(64) },
  { path: "demo/uploads/blob", size: 8, sha256: "c".repeat(64) },
] };

function fixture({ outputs = [], failRun = false, failCleanup = false }: {
  outputs?: string[]; failRun?: boolean; failCleanup?: boolean;
} = {}, _optional = {}) {
  const calls: string[][] = [], records: Record<string, unknown>[] = [];
  let runs = 0;
  const docker = async ({ args }: { args: string[] }) => {
    calls.push(args);
    if (args[0] === "image") return imageId;
    if (args[0] === "run") {
      if (failRun) throw new Error("private-docker-error");
      return outputs[runs++] ?? JSON.stringify({ sitesEmpty: true, inventory: expected });
    }
    if (args[0] === "container") return "tovu-seed-proof-unit-image\ntovu-seed-proof-unit-masked\nforeign-container";
    if (args[0] === "rm" && failCleanup) throw new Error("private-cleanup-error");
    return "";
  };
  const args = { image: "tovu:proof", runId: "unit", expected, inspectorSource: "// read-only test inspector",
    record: async (data: Record<string, unknown>) => { records.push(data); } };
  return { calls, records, run: () => runSeedPackagingProof(args, { docker }), args, docker };
}

test("seed packaging proof pins one image and observes stock with ordinary and masked sites mounts", async () => {
  const f = fixture();
  const result = await f.run();
  assert.equal(result.passed, true);
  assert.equal(result.cleanupOk, true);
  assert.equal(result.imageId, imageId);
  const runs = f.calls.filter(args => args[0] === "run");
  assert.equal(runs.length, 2);
  for (const args of runs) {
    assert.ok(args.includes(imageId));
    assert.equal(args.includes("tovu:proof"), false);
    assert.ok(args.includes("--read-only"));
    assert.equal(args[args.indexOf("--network") + 1], "none");
    assert.equal(args[args.indexOf("--entrypoint") + 1], "node");
    assert.equal(args[args.indexOf("--pull") + 1], "never");
    assert.equal(args.includes("--publish"), false);
    assert.equal(args.some(arg => arg.includes("type=bind")), false);
  }
  assert.equal(runs[0].includes("--mount"), false);
  assert.ok(runs[1].includes("type=tmpfs,destination=/workspace/Tovu/sites,readonly"));
  assert.deepEqual(f.records.map(record => record.phase), ["image", "masked", "result"]);
  const removals = f.calls.filter(args => args[0] === "rm").map(args => args.at(-1));
  assert.deepEqual(removals, result.containers);
  assert.equal(JSON.stringify(f.records).includes("demo/"), false);
});

for (const [name, inventory] of [
  ["missing upload", { ...expected, files: expected.files.slice(0, 1) }],
  ["changed seed", { ...expected, files: [{ ...expected.files[0], sha256: "d".repeat(64) }, expected.files[1]] }],
  ["extra site", { ...expected, siteCount: 2 }],
] as const) {
  test(`seed packaging proof retains both phase verdicts when masked stock has ${name}`, async () => {
    const f = fixture({ outputs: [JSON.stringify({ sitesEmpty: true, inventory: expected }), JSON.stringify({ sitesEmpty: true, inventory })] });
    const result = await f.run();
    assert.equal(result.passed, false);
    assert.equal(result.failureStage, "masked");
    assert.equal(result.cleanupOk, true);
    assert.equal(f.records[0].matches, true);
    assert.equal(f.records[1].matches, false);
    assert.equal(f.calls.filter(args => args[0] === "run").length, 2);
  });
}

test("seed packaging proof fails on nonempty image sites and redacts malformed observation output", async () => {
  for (const output of [JSON.stringify({ sitesEmpty: false, inventory: expected }), "private-observer-output"]) {
    const f = fixture({ outputs: [output] });
    const result = await f.run();
    assert.equal(result.passed, false);
    assert.equal(result.failureStage, "image");
    assert.equal(result.cleanupOk, true);
    assert.equal(f.calls.filter(args => args[0] === "run").length, 1);
    assert.equal(JSON.stringify(f.records).includes("private-observer-output"), false);
  }
});

test("seed packaging proof attempts all owned removals after inspector and cleanup failures", async () => {
  const f = fixture({ failRun: true, failCleanup: true });
  const result = await f.run();
  assert.equal(result.passed, false);
  assert.equal(result.failureStage, "image");
  assert.equal(result.cleanupOk, false);
  assert.deepEqual(f.calls.filter(args => args[0] === "rm").map(args => args.at(-1)), result.containers);
  assert.equal(JSON.stringify(f.records).includes("private-"), false);
  assert.equal(f.calls.filter(args => args[0] === "run").length, 1);
});

test("seed packaging proof refuses a pass after successful inspections but failed cleanup", async () => {
  const f = fixture({ failCleanup: true });
  const result = await f.run();
  assert.equal(result.passed, false);
  assert.equal(result.failureStage, "cleanup");
  assert.equal(result.cleanupOk, false);
  assert.deepEqual(f.records.slice(0, 2).map(record => record.matches), [true, true]);
});

test("seed packaging proof refuses option-like images, unsafe run IDs and absent expected stock before Docker", async () => {
  const f = fixture();
  for (const override of [{ image: "--privileged" }, { runId: "../owner" }, { expected: { siteCount: 0, files: [] } }]) {
    await assert.rejects(runSeedPackagingProof({ ...f.args, ...override }, { docker: f.docker }), /image|run ID|seed/i);
  }
  assert.deepEqual(f.calls, []);
});

test("seed packaging proof writes cleanup status after an evidence writer fails", async () => {
  const f = fixture();
  const phases: unknown[] = [];
  const result = await runSeedPackagingProof({ ...f.args, record: async data => {
    phases.push(data.phase);
    if (data.phase === "image") throw new Error("private-evidence-error");
  } }, { docker: f.docker });
  assert.equal(result.passed, false);
  assert.equal(result.cleanupOk, true);
  assert.deepEqual(phases, ["image", "result"]);
});

test("seed packaging proof redacts invalid image IDs and fails if owned resources cannot be listed", async () => {
  const f = fixture();
  const result = await runSeedPackagingProof(f.args, { docker: async ({ args }) => {
    if (args[0] === "image") return "private-inspect-output";
    throw new Error("private-list-error");
  } });
  assert.equal(result.passed, false);
  assert.equal(result.failureStage, "image-inspect");
  assert.equal(result.imageId, "");
  assert.equal(result.cleanupOk, false);
  assert.equal(JSON.stringify(f.records).includes("private-"), false);
});
