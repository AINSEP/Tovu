/**
 * @file Tovu's binding of the publisher-ID upgrade (`bundled-id-upgrade.ts`): its rename map and held-reason
 * wording. The upgrade's generic decisions are pinned in `@jini-ai/agent-plugins`
 * (`src/site/__tests__/bundled-id-upgrade.test.ts`); the real-package path is proven in
 * `installed-plugin-id-upgrade.unit.test.ts`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { BundledIdUpgradePort, InstalledRevision } from "@jini-ai/agent-plugins/site/bundled-id-upgrade";
import { MEASURED_RENAMES_0_7_2 } from "../../../plugins/__tests__/fixtures/measured-renames-0-7-2.js";
import { readRenamedBundledIds, renamedBundledPlugins, seedWithTovuRenamedBundledPlugins } from "../../bundled-id-upgrade.js";

const REVISION: InstalledRevision = { pluginId: "cloudflare", id: "tovu/cloudflare", archiveDigest: "a".repeat(64), packageRoot: "/ws/cloudflare/package/sha256/aaa" };

function mismatchedLedger() {
  const renames: string[][] = [];
  const port: BundledIdUpgradePort = {
    listInstalledPlugins: async () => [REVISION],
    readBundledAgentPluginDigests: async () => new Map([["cloudflare", "b".repeat(64)]]),
    packAgentPluginDirectory: async () => ({ sha256: REVISION.archiveDigest }),
    readBundledSourceManifest: async () => JSON.stringify({ extensions: { jini: { id: "jini/cloudflare" } } }),
    filesystem: {
      stat: (async () => ({ mode: 0o40555 })) as unknown as BundledIdUpgradePort["filesystem"]["stat"],
      mkdir: (async () => undefined) as BundledIdUpgradePort["filesystem"]["mkdir"],
      chmod: async () => undefined,
      rename: async (from, to) => { renames.push([String(from), String(to)]); },
    },
  };
  return { port, renames };
}

test("a revision the ledger does not name is held with Tovu's wording, never moved, using Tovu's rename map", async () => {
  const { port, renames } = mismatchedLedger();
  const result = await seedWithTovuRenamedBundledPlugins({
    workspaceRoot: "/ws", port,
    withWorkspaceLock: async ({ run }) => run({ ownership: { workspaceRoot: "/ws", lockPath: "/ws/lock", isHeld: () => true } }),
    seed: async ({ heldPluginIds }) => {
      assert.equal(heldPluginIds.has("cloudflare"), true);
      return { outcomes: [] };
    },
  });
  assert.deepEqual(result.idUpgrades,
    [{ status: "held", pluginId: "cloudflare", to: "jini/cloudflare", reason: "its installed copy is not the one Tovu installed from its own build" }]);
  assert.deepEqual(renames, []);
});

test("the rename map covers every bundled package 0.7.2 shipped as tovu/<id>", () => {
  const renamed = renamedBundledPlugins({});
  const missing = MEASURED_RENAMES_0_7_2.filter(id => renamed.get(id)?.from !== `tovu/${id}` || renamed.get(id)?.to !== `jini/${id}`);
  assert.deepEqual(missing, [], "a site holding one of these pre-rename copies would keep it and log a seed conflict on every boot");
  assert.deepEqual([...renamed.keys()].sort(), [...MEASURED_RENAMES_0_7_2].sort(), "upgrades must not move packages outside the measured rename cohort");
});

test("startup seeding receives the blocked legacy ID and reason inside the workspace lock", async () => {
  const { port, renames } = mismatchedLedger();
  const events: string[] = [];
  let held = false;
  const ownership = { workspaceRoot: "/ws", lockPath: "/ws/.agent-plugin-layout-migrated.lock", isHeld: () => held };
  const reason = "its installed copy is not the one Tovu installed from its own build";
  const seeded = { outcomes: [{ pluginId: "another-plugin", status: "seeded" }] };
  const result = await seedWithTovuRenamedBundledPlugins({
    workspaceRoot: "/ws", port,
    withWorkspaceLock: async ({ workspaceRoot, run }) => {
      assert.equal(workspaceRoot, "/ws");
      held = true;
      events.push("lock");
      try { return await run({ ownership }); } finally { held = false; events.push("unlock"); }
    },
    seed: async ({ ownership: passed, heldPluginIds }) => {
      assert.equal(passed, ownership);
      assert.equal(passed.isHeld(), true);
      assert.deepEqual([...heldPluginIds], [["cloudflare", reason]]);
      events.push("seed");
      return seeded;
    },
  });
  assert.deepEqual(result, { seeded, idUpgrades: [{ status: "held", pluginId: "cloudflare", to: "jini/cloudflare", reason }] });
  assert.deepEqual(renames, []);
  assert.deepEqual(events, ["lock", "seed", "unlock"]);
});

function renameListFile(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tovu-renamed-ids-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "renamed-bundled-ids.json");
}

test("a missing or damaged rename list is reported by name and plugins still seed", async (t) => {
  const file = renameListFile(t);
  const seeded = { outcomes: [{ pluginId: "another-plugin", status: "seeded" }] };
  for (const content of [undefined, "{", JSON.stringify({ schemaVersion: 1, ids: [] })]) {
    if (content !== undefined) writeFileSync(file, content);
    const { port, renames } = mismatchedLedger();
    const reports: string[] = [];
    const result = await seedWithTovuRenamedBundledPlugins({
      workspaceRoot: "/ws", port,
      withWorkspaceLock: async ({ run }) => run({ ownership: { workspaceRoot: "/ws", lockPath: "/ws/lock", isHeld: () => true } }),
      seed: async () => seeded,
    }, { file, console: { error: (...parts: unknown[]) => { reports.push(parts.map(String).join(" ")); } } });
    assert.deepEqual(result, { seeded, idUpgrades: [] });
    assert.deepEqual(renames, []);
    assert.equal(reports.length, 1);
    assert.match(reports[0]!, /renamed plugin list .*renamed-bundled-ids\.json could not be read/);
  }
});

test("a damaged rename list is refused by name instead of upgrading nothing", (t) => {
  const file = renameListFile(t);
  const damaged = [null, { ids: ["fly"] }, { schemaVersion: 1, ids: [] }, { schemaVersion: 1, ids: ["fly", "fly"] }, { schemaVersion: 1, ids: ["fly", " "] }, { schemaVersion: 1, ids: "fly" }];
  for (const content of damaged) {
    writeFileSync(file, JSON.stringify(content));
    assert.throws(() => readRenamedBundledIds({ file }), /Renamed plugin id list .*renamed-bundled-ids\.json/, JSON.stringify(content));
  }
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, ids: ["fly"] }));
  assert.deepEqual(readRenamedBundledIds({ file }), ["fly"]);
});
