import test from "node:test";
import assert from "node:assert/strict";
import { planBundle, runBundle, type BundlePorts } from "../theme-bundle.js";
import { themeRequirements } from "../theme-requirements.js";

const theme = { id: "studio", version: "1.0.0", ...themeRequirements(["forms", "gallery"].map(id => ({ id, range: "^1" }))) };

function fixture(initial: string[], missing = "") {
  const state = new Map(initial.map(id => [id, { version: "1.2.0", enabled: true }]));
  let active = "before";
  const installed: string[] = [];
  const ports: BundlePorts = {
    installed: async id => state.get(id),
    preview: async id => id === missing ? undefined : { id, version: "1.2.0", digest: id },
    install: async (id, digest) => {
      assert.equal(id, digest);
      assert.equal(state.has(id), false);
      installed.push(id);
      state.set(id, { version: "1.2.0", enabled: false });
    },
    enable: async id => { state.set(id, { version: "1.2.0", enabled: true }); },
    restore: async (id, version, added) => {
      if (added) state.delete(id);
      else state.set(id, { version, enabled: false });
    },
  };
  const plan = () => planBundle(theme, ports);
  const run = async () => {
    const current = await plan();
    return runBundle(current, current.planId, ports, async () => { active = theme.id; });
  };
  return { state, installed, ports, plan, run, active: () => active };
}

test("all present skips plugin writes", async () => {
  const site = fixture(["forms", "gallery"]);
  await site.run();
  assert.deepEqual(site.installed, []);
  assert.equal(site.active(), theme.id);
});

test("partial installation reports the plan before adding only the missing plugin", async () => {
  const site = fixture(["forms"]);
  assert.deepEqual((await site.plan()).steps.map(s => s.action), ["present", "install"]);
  assert.deepEqual(site.installed, []);
  await site.run();
  assert.deepEqual(site.installed, ["gallery"]);
});

test("one missing source blocks all writes", async () => {
  const site = fixture([], "gallery");
  assert.equal((await site.plan()).steps[1]?.action, "missing");
  await assert.rejects(site.run(), /unresolved/);
  assert.equal(site.state.size, 0);
});

test("a newer incompatible plugin is never replaced", async () => {
  const site = fixture([]);
  site.state.set("forms", { version: "2.0.0", enabled: true });
  assert.equal((await site.plan()).steps[0]?.action, "conflict");
  await assert.rejects(site.run(), /unresolved/);
  assert.equal(site.state.get("forms")?.version, "2.0.0");
  assert.deepEqual(site.installed, []);
});

test("failure halfway restores a previously disabled plugin and removes new packages", async () => {
  const site = fixture([]);
  site.state.set("forms", { version: "1.2.0", enabled: false });
  const enable = site.ports.enable;
  site.ports.enable = async id => {
    if (id === "gallery") throw new Error("activation failed");
    await enable(id);
  };
  await assert.rejects(site.run(), /activation failed/);
  assert.deepEqual([...site.state], [["forms", { version: "1.2.0", enabled: false }]]);
  assert.equal(site.active(), "before");
});

test("install twice does not reinstall", async () => {
  const site = fixture([]);
  await site.run();
  await site.run();
  assert.deepEqual(site.installed, ["forms", "gallery"]);
});

test("a changed package requires another preview", async () => {
  const site = fixture([]);
  const reviewed = await site.plan();
  site.ports.preview = async id => ({ id, digest: "changed", version: "1.2.0" });
  await assert.rejects(runBundle(await site.plan(), reviewed.planId, site.ports, async () => {}), /changed/);
  assert.deepEqual(site.installed, []);
});
