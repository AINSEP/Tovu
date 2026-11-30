import assert from "node:assert/strict";
import test from "node:test";
import { createDockerFullSiteRuntime } from "../../e2e/support/full-site-container-docker.js";

function fixture({ failRemoval = false }: { failRemoval?: boolean } = {}, _optional = {}) {
  const calls: string[][] = [];
  const docker = async ({ args }: { args: string[] }) => {
    calls.push(args);
    if (failRemoval && args[0] === "rm") throw new Error("fixture cleanup failure");
    if (args[0] === "image") return `sha256:${"a".repeat(64)}`;
    if (args[0] === "port") return "127.0.0.1:45123";
    if (args[0] === "container" && args[1] === "ls") return ["seed", "fresh", "repeat", "restart"].map(phase => `tovu-proof-unit-proof-${phase}`).join("\n");
    if (args[0] === "volume" && args[1] === "ls") return "tovu-proof-unit-proof-sites\ntovu-proof-unit-proof-stock";
    if (args[0] === "run" && args.includes("--detach")) return "b".repeat(64);
    return "";
  };
  const result = createDockerFullSiteRuntime({ image: "tovu:proof", runId: "unit-proof", fixturePath: "/tmp/fixture.mjs" }, { docker });
  return { ...result, calls };
}

test("Docker proof pins the image and mounts stock separately from persistent sites", async () => {
  const f = fixture();
  await f.runtime.prepare({ freshMarker: "fresh", repeatMarker: "repeat" });
  const started = await f.runtime.start({ phase: "fresh" });
  const seed = f.calls.find(args => args[0] === "run" && args.at(-2) === "seed");
  assert.ok(seed, "seed preparation must run once before boot");
  const boot = f.calls.find(args => args.includes("--detach"));
  assert.ok(boot);
  assert.ok(boot.includes(`type=volume,source=${f.resources.volumes[0]},target=/workspace/Tovu/sites`));
  assert.ok(boot.includes(`type=volume,source=${f.resources.volumes[1]},target=/proof/stock,readonly`));
  assert.ok(boot.includes("127.0.0.1::3000"));
  assert.ok(boot.includes("TOVU_RUNTIME_MODE=production"));
  assert.ok(boot.includes(`sha256:${"a".repeat(64)}`));
  assert.equal(started.imageId, `sha256:${"a".repeat(64)}`);
  assert.equal(f.calls.filter(args => args.includes("seed")).length, 1);
});

test("Docker proof cleanup attempts every owned container and volume after a removal failure", async () => {
  const f = fixture({ failRemoval: true });
  await assert.rejects(f.runtime.cleanup(), /cleanup.*container/);
  assert.deepEqual(f.calls.filter(args => args[0] === "rm").map(args => args.at(-1)), f.resources.containers);
  assert.deepEqual(f.calls.filter(args => args[0] === "volume" && args[1] === "rm").map(args => args.at(-1)), f.resources.volumes);
  assert.equal(f.resources.cleanup.containers, false);
  assert.equal(f.resources.cleanup.volumes, true);
});

test("Docker proof preserves successful HTTP evidence when the database observer fails", async () => {
  let tick = 0;
  const result = createDockerFullSiteRuntime({ image: "tovu:proof", runId: "observe", fixturePath: "/tmp/fixture.mjs" }, {
    docker: async () => { throw new Error("private-driver-error"); },
    request: { get: async () => ({ status: () => 200, headers: () => ({ "content-type": "text/html" }),
      text: async () => "repeat-marker" }) },
    now: () => tick++, pause: async () => {},
  });
  const observation = await result.runtime.observe({ marker: "repeat-marker", previousMarker: "fresh-marker" });
  assert.equal(observation.page.ready, true);
  assert.equal(observation.databaseOk, false);
  assert.equal(observation.dataReadFailed, true);
  assert.equal(JSON.stringify(observation).includes("private-driver-error"), false);
});

test("Docker proof bounds stale HTTP polling and never runs a database write during observation", async () => {
  const calls: string[][] = [];
  let tick = 0, reads = 0;
  const result = createDockerFullSiteRuntime({ image: "tovu:proof", runId: "stale", fixturePath: "/tmp/fixture.mjs" }, {
    docker: async ({ args }) => { calls.push(args); return ""; },
    request: { get: async () => { reads++; return { status: () => 200,
      headers: () => ({ "content-type": "text/html" }), text: async () => "fresh-marker" }; } },
    now: () => (tick++) * 60_000, pause: async () => {},
  });
  const observation = await result.runtime.observe({ marker: "repeat-marker", previousMarker: "fresh-marker" });
  assert.equal(observation.page.ready, false);
  assert.equal(reads, 2);
  assert.deepEqual(calls, []);
});

test("Docker proof refuses unsafe names and option-like image references before invoking Docker", () => {
  for (const input of [{ image: "--privileged", runId: "safe" }, { image: "tovu:proof", runId: "../owner" }]) {
    assert.throws(() => createDockerFullSiteRuntime({ ...input, fixturePath: "/tmp/fixture.mjs" }), /image|run ID/);
  }
});
