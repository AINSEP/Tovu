import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runSeedPackagingCommand } from "../prove-seed-packaging.js";

async function fixture({ t }: { t: test.TestContext }, _optional = {}) {
  const root = await mkdtemp(join(tmpdir(), "tovu-seed-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sites = join(root, "sites"), evidence = join(root, "evidence");
  await mkdir(sites);
  const readResult = async () => {
    const runs = await readdir(evidence);
    assert.equal(runs.length, 1);
    return JSON.parse(await readFile(join(evidence, runs[0], "result.json"), "utf8")) as Record<string, unknown>;
  };
  return { root, sites, evidence, readResult };
}

test("seed packaging CLI records missing stock as source failure without entering Docker proof", async t => {
  const f = await fixture({ t });
  let called = false;
  await assert.rejects(runSeedPackagingCommand({ args: ["tovu:proof", f.evidence, f.sites] }, { prove: async () => {
    called = true;
    throw new Error("proof must not start");
  } }), /stock seed inputs/);
  assert.equal(called, false);
  const result = await f.readResult();
  assert.equal(result.passed, false);
  assert.equal(result.failureStage, "source-inputs");
  assert.equal(result.cleanupOk, true);
  assert.deepEqual(result.containers, []);
});

test("seed packaging CLI preserves a failed result when proof input validation rejects the image", async t => {
  const f = await fixture({ t });
  await mkdir(join(f.sites, "demo"));
  await writeFile(join(f.sites, "demo", "content.seed.db"), "synthetic");
  await assert.rejects(runSeedPackagingCommand({ args: ["--privileged", f.evidence, f.sites] }), /evidence/);
  const result = await f.readResult();
  assert.equal(result.passed, false);
  assert.equal(result.failureStage, "proof-setup-or-evidence");
});
