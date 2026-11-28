import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { bundledContributionSources } from "../../bundled-contribution-sources.js";
import { RETIRED_BUNDLED_AGENT_PLUGINS } from "../../bundled-catalog.js";
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "../../identity-read-policy.js";
import { forceRemove } from "../fixtures/force-remove.js";

const FILENAME = "jini-test-contribution.json";

async function writePackage(root: string, pluginId: string, files: readonly string[]): Promise<void> {
  await mkdir(path.join(root, pluginId), { recursive: true });
  for (const file of files) await writeFile(path.join(root, pluginId, file), "{}");
}

test("bundledContributionSources binds Tovu's retired catalog: retired ids never contribute, live packages come back in id order", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "tovu-bundled-sources-"));
  try {
    const [retiredId] = RETIRED_BUNDLED_AGENT_PLUGINS.keys();
    assert.ok(retiredId, "the retired catalog names at least one id");
    await writePackage(root, "zeta", ["plugin.json", FILENAME]);
    await writePackage(root, "alpha", ["plugin.json", FILENAME]);
    await writePackage(root, retiredId, ["plugin.json", FILENAME]);
    await writePackage(root, "no-contribution", ["plugin.json"]);

    assert.deepEqual(bundledContributionSources({ sourceRoot: root, filename: FILENAME }), [
      { pluginId: "alpha", packageRoot: path.join(root, "alpha") },
      { pluginId: "zeta", packageRoot: path.join(root, "zeta") },
    ]);
  } finally {
    await forceRemove(root);
  }
});

test("TOVU_AGENT_PLUGIN_IDENTITY_READ reads legacy extensions.tovu metadata with the dated deprecation warning", () => {
  assert.equal(TOVU_AGENT_PLUGIN_IDENTITY_READ.legacyIdentity.namespace, "tovu");
  assert.match(TOVU_AGENT_PLUGIN_IDENTITY_READ.legacyIdentity.warning, /^Legacy extensions\.tovu agent-plugin metadata is deprecated; compatibility is retained through at least 2027-05-06\./);
});
