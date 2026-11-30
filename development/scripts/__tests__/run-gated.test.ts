import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const gateUrl = new URL("../run-gated.mjs", import.meta.url);
const gate = await import(gateUrl.href);

function fixture({ t }: { t: TestContext }, _optional = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portable-test-gate-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GATE_SLOT_ROOT: root, GATE_MIN_FREE_GB: "0", GATE_MAX_LOAD: "999999" };
  const options = gate.gateOptions({ args: [process.execPath, "-e", "process.exit(0)"], env });
  return { root, env, options, signal: new AbortController().signal };
}

test("portable gate retains admission defaults and rejects invalid inputs", () => {
  const options = gate.gateOptions({ args: ["node", "test.js"], env: {} });
  assert.equal(options.timeout, 600);
  assert.equal(options.minFree, 2.5);
  assert.equal(options.maxLoad, 50);
  assert.equal(options.root, path.join(os.tmpdir(), "tovu-test-slots"));
  for (const args of [[], ["--timeout", "0", "node"], ["--timeout", "NaN", "node"], ["--timeout", "2147484", "node"]]) {
    assert.throws(() => gate.gateOptions({ args, env: {} }), /gate/);
  }
  assert.throws(() => gate.gateOptions({ args: ["node"], env: { GATE_MIN_FREE_GB: "NaN" } }), /memory/);
  assert.throws(() => gate.gateOptions({ args: ["node"], env: { GATE_MAX_LOAD: "0" } }), /load/);
});

test("portable gate reads Linux available memory and macOS free, inactive and speculative pages", () => {
  assert.equal(gate.linuxFreeGb({ text: "MemAvailable: 3145728 kB\nMemFree: 1024 kB\n" }), 3);
  assert.equal(gate.linuxFreeGb({ text: "MemFree: 1048576 kB\nBuffers: 524288 kB\nCached: 524288 kB\n" }), 2);
  for (const pageSize of [4096, 16384]) {
    const text = `Mach Virtual Memory Statistics: (page size of ${pageSize} bytes)\nPages free: 100.\nPages inactive: 200.\nPages speculative: 300.\n`;
    assert.equal(gate.darwinFreeGb({ text }), 600 * pageSize / 1073741824);
  }
  assert.throws(() => gate.linuxFreeGb({ text: "unavailable" }), /memory/);
  assert.throws(() => gate.darwinFreeGb({ text: "unavailable" }), /memory/);
});

test("portable gate releases rejected slots and waits for both memory and load admission", async (t) => {
  const h = fixture({ t });
  const readings = [{ freeGb: 1, load: 0 }, { freeGb: 3, load: 50 }, { freeGb: 2.5, load: 49 }];
  let pauses = 0;
  const directory = await gate.acquireSlot({ options: { ...h.options, minFree: 2.5, maxLoad: 50 }, signal: h.signal }, {
    readResources: () => readings.shift(),
    pause: async () => { pauses++; assert.deepEqual(fs.readdirSync(h.root), []); },
  });
  assert.equal(pauses, 2);
  assert.equal(directory, path.join(h.root, "slot1"));
  assert.deepEqual(fs.readdirSync(h.root), ["slot1"]);
});

test("portable gate waits at three slots and never removes another invocation's slot", async (t) => {
  const h = fixture({ t });
  for (const slot of ["slot1", "slot2", "slot3"]) fs.mkdirSync(path.join(h.root, slot));
  let pauses = 0;
  const directory = await gate.acquireSlot({ options: h.options, signal: h.signal }, {
    readResources: () => ({ freeGb: 3, load: 0 }),
    pause: async () => {
      pauses++;
      assert.deepEqual(fs.readdirSync(h.root).sort(), ["slot1", "slot2", "slot3"]);
      fs.rmdirSync(path.join(h.root, "slot2"));
    },
  });
  assert.equal(pauses, 1);
  assert.equal(directory, path.join(h.root, "slot2"));
  assert.deepEqual(fs.readdirSync(h.root).sort(), ["slot1", "slot2", "slot3"]);
});

test("portable gate releases its slot when resource measurement fails", async (t) => {
  const h = fixture({ t });
  await assert.rejects(gate.acquireSlot({ options: h.options, signal: h.signal }, {
    readResources: () => { throw new Error("resource unavailable"); },
  }), /resource unavailable/);
  assert.deepEqual(fs.readdirSync(h.root), []);
});

test("portable gate interrupts admission without removing occupied slots", async (t) => {
  const h = fixture({ t });
  for (const slot of ["slot1", "slot2", "slot3"]) fs.mkdirSync(path.join(h.root, slot));
  const controller = new AbortController();
  await assert.rejects(gate.acquireSlot({ options: h.options, signal: controller.signal }, {
    pause: async () => { controller.abort(); },
  }), /interrupted/);
  assert.deepEqual(fs.readdirSync(h.root).sort(), ["slot1", "slot2", "slot3"]);
});

test("versioned gate runs from another cwd, caps the heap, preserves exits and releases slots", (t) => {
  const h = fixture({ t });
  for (const code of [0, 7]) {
    const childCode = `console.log(process.env.NODE_OPTIONS); process.exit(${code});`;
    const result = spawnSync(process.execPath, [fileURLToPath(gateUrl), process.execPath, "-e", childCode], {
      cwd: os.tmpdir(), env: { ...h.env, NODE_OPTIONS: "--max-old-space-size=4096" }, encoding: "utf8", timeout: 10000,
    });
    assert.equal(result.status, code, result.stderr);
    assert.match(result.stdout, /--max-old-space-size=4096 --max-old-space-size=1536/);
    assert.match(result.stdout, new RegExp(`rc=${code}`));
    assert.deepEqual(fs.readdirSync(h.root), []);
  }
});

test("versioned gate exits 124 and releases its slot on timeout", (t) => {
  const h = fixture({ t });
  const result = spawnSync(process.execPath, [fileURLToPath(gateUrl), "--timeout", "1",
    process.execPath, "-e", "setInterval(() => {}, 1000)"], {
    cwd: os.tmpdir(), env: h.env, encoding: "utf8", timeout: 10000,
  });
  assert.equal(result.status, 124, result.stderr);
  assert.match(result.stderr, /timeout after 1s, killed process group/);
  assert.match(result.stdout, /rc=124/);
  assert.deepEqual(fs.readdirSync(h.root), []);
});

test("portable gate reports signal death as failure and kills descendants on timeout", async (t) => {
  const h = fixture({ t });
  const signalled = await gate.runCommand({ options: {
    ...h.options, command: [process.execPath, "-e", "process.kill(process.pid, 'SIGTERM')"],
  }, env: h.env, signal: h.signal });
  assert.equal(signalled, 143);
  const marker = path.join(h.root, "descendant-survived");
  const started = path.join(h.root, "descendant-started");
  const descendant = `require('node:fs').writeFileSync(${JSON.stringify(started)}, 'started'); setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'alive'), 3000)`;
  const parent = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], {stdio:'ignore'}); setInterval(() => {}, 1000);`;
  const code = await gate.runCommand({ options: {
    ...h.options, timeout: 2, command: [process.execPath, "-e", parent],
  }, env: h.env, signal: h.signal });
  assert.equal(code, 124);
  assert.equal(fs.existsSync(started), true, "the descendant must start so process-group cleanup is exercised");
  await delay(3500);
  assert.equal(fs.existsSync(marker), false, "the timed-out process group must include descendants");
});
