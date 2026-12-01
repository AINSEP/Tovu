/**
 * @file Tovu's binding of the publisher-ID upgrade (`bundled-id-upgrade.ts`): its rename map and held-reason
 * wording. The upgrade's generic decisions are pinned in `@jini-ai/agent-plugins`
 * (`src/site/__tests__/bundled-id-upgrade.test.ts`); the real-package path is proven in
 * `installed-plugin-id-upgrade.unit.test.ts`.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { BundledIdUpgradePort, InstalledRevision } from "@jini-ai/agent-plugins/site/bundled-id-upgrade";
import { MEASURED_RENAMES_0_7_2 } from "../../../plugins/__tests__/fixtures/measured-renames-0-7-2.js";
import { RENAMED_BUNDLED_PLUGIN_IDS, seedWithTovuRenamedBundledPlugins, upgradeTovuRenamedBundledPlugins } from "../../bundled-id-upgrade.js";

const REVISION: InstalledRevision = { pluginId: "cloudflare", id: "tovu/cloudflare", archiveDigest: "a".repeat(64), packageRoot: "/ws/cloudflare/package/sha256/aaa" };

function upgradeFixture({ ledgerDigest }: { ledgerDigest: string }, _optional: Record<string, never> = {}) {
  const renames: string[][] = [];
  const operations: unknown[][] = [];
  const port: BundledIdUpgradePort = {
    listInstalledPlugins: async (input) => { assert.deepEqual(input, { workspaceRoot: "/ws" }); return [REVISION]; },
    readBundledAgentPluginDigests: async (input) => { assert.deepEqual(input, { workspaceRoot: "/ws" }); return new Map([["cloudflare", ledgerDigest]]); },
    packAgentPluginDirectory: async (input) => { assert.deepEqual(input, { sourceDir: REVISION.packageRoot }); return { sha256: REVISION.archiveDigest }; },
    readBundledSourceManifest: async (input) => { assert.deepEqual(input, { pluginId: "cloudflare" }); return JSON.stringify({ extensions: { jini: { id: "jini/cloudflare" } } }); },
    filesystem: {
      stat: (async (at: Parameters<BundledIdUpgradePort["filesystem"]["stat"]>[0]) => { operations.push(["stat", String(at)]); return { mode: 0o40555 }; }) as unknown as BundledIdUpgradePort["filesystem"]["stat"],
      mkdir: (async (at: Parameters<BundledIdUpgradePort["filesystem"]["mkdir"]>[0], options?: Parameters<BundledIdUpgradePort["filesystem"]["mkdir"]>[1]) => { operations.push(["mkdir", String(at), options]); return undefined; }) as BundledIdUpgradePort["filesystem"]["mkdir"],
      chmod: async (at, mode) => { operations.push(["chmod", String(at), mode]); },
      rename: async (from, to) => { renames.push([String(from), String(to)]); },
    },
  };
  return { port, renames, operations };
}

test("a revision the ledger does not name is held with Tovu's wording, never moved, using Tovu's rename map", async () => {
  const { port, renames } = upgradeFixture({ ledgerDigest: "b".repeat(64) });
  assert.deepEqual(await upgradeTovuRenamedBundledPlugins({ workspaceRoot: "/ws", port }),
    [{ status: "held", pluginId: "cloudflare", to: "jini/cloudflare", reason: "its installed copy is not the one Tovu installed from its own build" }]);
  assert.deepEqual(renames, []);
});

test("the rename map covers every bundled package 0.7.2 shipped as tovu/<id>", () => {
  const expected = MEASURED_RENAMES_0_7_2.map(id => [id, { from: `tovu/${id}`, to: `jini/${id}` }]);
  assert.deepEqual([...RENAMED_BUNDLED_PLUGIN_IDS].sort(), expected.sort(), "a site holding one of these pre-rename copies would keep it and log a seed conflict on every boot");
  assert.deepEqual([...RENAMED_BUNDLED_PLUGIN_IDS.keys()].sort(), [...MEASURED_RENAMES_0_7_2].sort(), "upgrades must not move packages outside the measured rename cohort");
});

test("startup seeding receives the blocked legacy ID and reason inside the workspace lock", async () => {
  const { port, renames } = upgradeFixture({ ledgerDigest: "b".repeat(64) });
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

test("a verified ledger revision moves to the saved-copy folder and restores its frozen permissions", async () => {
  const { port, renames, operations } = upgradeFixture({ ledgerDigest: REVISION.archiveDigest });
  const savedAt = `/ws/.bundled-id-upgrade/cloudflare/${"a".repeat(64)}`;
  assert.deepEqual(await upgradeTovuRenamedBundledPlugins({ workspaceRoot: "/ws", port }), [{
    status: "upgraded", pluginId: "cloudflare", to: "jini/cloudflare",
    moved: [{ packageRoot: REVISION.packageRoot, savedAt }],
  }]);
  assert.deepEqual(renames, [[REVISION.packageRoot, savedAt]]);
  assert.deepEqual(operations, [
    ["stat", REVISION.packageRoot],
    ["mkdir", "/ws/.bundled-id-upgrade/cloudflare", { recursive: true, mode: 0o700 }],
    ["chmod", REVISION.packageRoot, 0o755],
    ["chmod", savedAt, 0o555],
  ]);
});
