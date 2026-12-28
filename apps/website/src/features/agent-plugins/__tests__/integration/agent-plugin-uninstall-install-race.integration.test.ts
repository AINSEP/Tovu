import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as filesystem from "node:fs/promises";
import { mkdtemp, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { deferredTestAgentPluginLayout } from "#src/__tests__/fixtures/site-layout-context";
import { resolveSiteRoot } from "#src/platform/site-dir/index";
import { bundledAgentPluginsDir } from "#src/server/runtime/composition/site-paths";
import { resolveAgentPluginLayout } from "../../layout.js";
import { createTovuAgentPluginLifecycle, type AgentPluginArchiveEntry, type AgentPluginArchiveReaderPort } from "../../lifecycle.js";
import { forceRemove } from "../fixtures/force-remove.js";

/**
 * @file An Agent Plugin archive installed for an id while that id is being uninstalled. The uninstall
 * stages every package tree aside, deletes the activation record, then removes the staged trees. An
 * install for the same id that slipped in between those steps would be listed as installed with no
 * activation record (which reads as "active"), or be swept away half-written. The lifecycle owner must
 * make the install wait for the uninstall instead. The injected filesystem only pauses the first
 * staging rename; every other disk operation stays real.
 */

const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const PLUGIN_ID = "raced-plugin";

let armed = false;
let staged!: () => void;
let resume!: () => void;
const stagingStarted = new Promise<void>((resolve) => { staged = resolve; });
const stagingMayContinue = new Promise<void>((resolve) => { resume = resolve; });

const lifecycle = createTovuAgentPluginLifecycle({ layout: deferredTestAgentPluginLayout }, { bundledSourceRoot: bundledAgentPluginsDir(), filesystem: {
  ...filesystem,
  async rename(source, destination) {
    // Staging renames a package root to a dot-named sibling; hold the first one while the lock is held.
    if (armed && path.basename(String(destination)).startsWith(".uninstalling-")) {
      armed = false;
      staged();
      await stagingMayContinue;
    }
    return filesystem.rename(source, destination);
  },
} });

function fileEntry(entryPath: string, content: string): AgentPluginArchiveEntry {
  const bytes = Buffer.from(content, "utf8");
  return { kind: "file", entryPath, declaredSize: bytes.byteLength, executable: false, async *openReadStream() { yield bytes; } } as AgentPluginArchiveEntry;
}

function reader(entries: readonly AgentPluginArchiveEntry[]): AgentPluginArchiveReaderPort {
  return { async *entries() { yield* entries; } };
}

function installArchive(layout: ReturnType<typeof resolveAgentPluginLayout>, archiveLabel: string) {
  const manifest = JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: PLUGIN_ID, version: "1.0.0", extensions: { jini: { id: `test/${PLUGIN_ID}`, provides: [] } } });
  const archive = new Uint8Array(Buffer.from(archiveLabel));
  return lifecycle.installAgentPlugin({
    archive, expectedSha256: createHash("sha256").update(archive).digest("hex"), layout, workspaceId: WORKSPACE_ID,
    archiveReader: reader([fileEntry("plugin.json", manifest), fileEntry(`skills/${PLUGIN_ID}/SKILL.md`, `# ${PLUGIN_ID}\n`)]),
  });
}

test("an archive installed for an id mid-uninstall waits for it, then lands whole with nothing of the old one left", async () => {
  const siteDir = await mkdtemp(path.join(tmpdir(), "tovu-agent-plugin-uninstall-race-"));
  try {
    const layout = resolveAgentPluginLayout({ siteDir: resolveSiteRoot({ env: {}, cwd: siteDir }) }, { env: {} });
    const workspace = layout.forWorkspace({ workspaceId: WORKSPACE_ID });
    const packagesDir = workspace.pluginPackagesDir({ pluginId: PLUGIN_ID });
    const first = await installArchive(layout, "archive-race-a");

    armed = true;
    const uninstall = lifecycle.uninstallAgentPlugin({ layout, workspaceId: WORKSPACE_ID, pluginId: PLUGIN_ID });
    await stagingStarted;
    let installSettled = false;
    const install = installArchive(layout, "archive-race-b").finally(() => { installSettled = true; });
    // Give the install ample time to act if nothing made it wait.
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(installSettled, false, "the install must wait while the uninstall holds the plugin");

    resume();
    const removed = await uninstall;
    const second = await install;

    assert.deepEqual(removed.removedDigests, [first.archiveDigest], "only the archive the uninstall saw is removed");
    assert.notEqual(second.archiveDigest, first.archiveDigest, "the raced install is a different archive");
    await assert.rejects(stat(first.packageRoot), { code: "ENOENT" });
    assert.equal((await stat(second.packageRoot)).isDirectory(), true, "the archive installed mid-uninstall is installed in full");
    assert.deepEqual(await readdir(packagesDir), [second.archiveDigest], "no staged `.uninstalling-` tree or old digest is left beside it");
  } finally {
    armed = false;
    await forceRemove(siteDir);
  }
});
