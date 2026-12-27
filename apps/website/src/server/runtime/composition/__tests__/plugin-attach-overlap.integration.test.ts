import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRouteDeps } from "#src/server/runtime/composition/app";

const PLUGIN_ID = "overlap-plugin";

/** A plugin whose setup waits on a gate the test holds, so two attaches overlap without timing. */
async function writeGatedPlugin(installDir: string) {
  const dir = path.join(installDir, PLUGIN_ID, "1.0.0");
  await mkdir(path.join(dir, "server"), { recursive: true });
  const entry = "export default { definition: { async setup() { await globalThis.__attachGate(); } } };\n";
  await writeFile(path.join(dir, "server", "index.mjs"), entry);
  await writeFile(path.join(dir, "tovu.plugin.json"), JSON.stringify({
    id: PLUGIN_ID, name: PLUGIN_ID, version: "1.0.0", sdkRange: "^0.1.0 || ^0.2.0", engine: 1, tier: "tier-3",
    capabilities: [], hooks: [], fields: [],
    integrity: { "server/index.mjs": `sha256-${createHash("sha256").update(entry).digest("hex")}` },
  }));
}

test("a second attach while the plugin is still loading does not fail the first one", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "plugin-overlap-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const installDir = path.join(root, "plugins");
  await writeGatedPlugin(installDir);
  const host = globalThis as typeof globalThis & { __attachGate?: () => Promise<void> };
  let entered!: () => void; const inSetup = new Promise<void>(resolve => { entered = resolve; });
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let setups = 0;
  host.__attachGate = () => { setups += 1; entered(); return gate; };
  t.after(() => { delete host.__attachGate; });
  const deps = createRouteDeps({ installDir });
  await deps.pluginRuntimeReady;
  const enable = deps.onPluginEnabled(PLUGIN_ID);
  await inSetup;
  const poll = deps.onPluginEnabled(PLUGIN_ID);
  release();
  await Promise.all([enable, poll]);
  assert.equal(setups, 1);
});
