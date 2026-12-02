import { pluginHostBinding } from "#src/features/plugin-runtime/host-binding";
/** Host ZIP review and publication use Jini's bounded archive port and Tovu's manifest policy. */
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildZipFixture } from "../../../agent-plugins/__tests__/fixtures/build-zip.js";
import { previewSitePluginInstall, installSitePlugin } from "@jini-ai/plugins/host/node";
import { InMemoryPluginActivationRepo } from "@jini-ai/plugins/host";
import { sitePluginZip } from "../fixtures/site-plugin-zip.js";

test("ZIP review and install reuse folder validation and stay off without executing code", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "site-plugin-zip-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const deps = { ...pluginHostBinding, installDir: path.join(root, "plugins"), builtInIds: [], repo: new InMemoryPluginActivationRepo(), conflicts: async () => [] };
  const archive = await sitePluginZip();
  const preview = await previewSitePluginInstall({ archive, deps });
  await assert.rejects(installSitePlugin({ archive, deps, expectedDigest: "sha256-" + "a".repeat(64) }), { code: "PLUGIN_CHANGED_SINCE_PREVIEW" });
  await installSitePlugin({ archive, deps, expectedDigest: preview.digest });
  assert.equal(await readFile(path.join(deps.installDir, "zip-test/1.0.0/server/index.mjs"), "utf8"), "throw new Error('ZIP MUST NOT EXECUTE');");
  assert.deepEqual(await deps.repo.listAll(), []);
});

test("invalid ZIP and invalid CMS manifests never publish", async () => {
  await assert.rejects(pluginHostBinding.archiveReader({ archive: Buffer.from("not a zip") }), { code: "PLUGIN_ARCHIVE_INVALID" });
  const deps = { ...pluginHostBinding, installDir: "/unused", builtInIds: [], repo: new InMemoryPluginActivationRepo(), conflicts: async () => [] };
  const archive = await buildZipFixture([{ path: "tovu.plugin.json", content: "{}" }]);
  await assert.rejects(previewSitePluginInstall({ archive, deps }), { code: "PLUGIN_MANIFEST_INVALID" });
});
