/** Concrete yauzl composition stays in Tovu; bounded policy cases live in Jini plugins. */
import assert from "node:assert/strict";
import test from "node:test";
import { buildZipFixture } from "../../../agent-plugins/__tests__/fixtures/build-zip.js";
import { pluginHostBinding } from "../../host-binding.js";

const unsafe = (message: string) => ({ name: "PluginInstallError", code: "PLUGIN_PACKAGE_UNSAFE", message });

/** Rewrites the "version made by" host byte of every central-directory record (yazl always writes Unix). */
function withHostByte(zip: Buffer, host: number): Buffer {
  const copy = Buffer.from(zip);
  for (let at = copy.indexOf("PK\x01\x02", 0, "latin1"); at !== -1; at = copy.indexOf("PK\x01\x02", at + 4, "latin1")) copy[at + 5] = host;
  return copy;
}

test("default reader returns a real archive's files and skips its directories", async () => {
  const zip = await buildZipFixture([{ path: "dir/", content: "" }, { path: "dir/a.txt", content: "A", mode: 0o100644 }]);
  assert.deepEqual([...(await pluginHostBinding.archiveReader({ archive: zip })).entries()], [["dir/a.txt", Buffer.from("A")]]);
});

test("default reader refuses a Unix symlink before the shared reader classifies it", async () => {
  const zip = await buildZipFixture([{ path: "link", content: "../outside", mode: 0o120777 }]);
  await assert.rejects(pluginHostBinding.archiveReader({ archive: zip }), unsafe("ZIP links and special entries are not allowed."));
});

test("default reader refuses a Unix device entry", async () => {
  const zip = await buildZipFixture([{ path: "device", content: "", mode: 0o020666 }]);
  await assert.rejects(pluginHostBinding.archiveReader({ archive: zip }), unsafe("ZIP links and special entries are not allowed."));
});

test("default reader accepts a Unix entry with no file-type bits", async () => {
  const zip = await buildZipFixture([{ path: "plain", content: "p", mode: 0o644 }]);
  assert.equal((await pluginHostBinding.archiveReader({ archive: zip })).get("plain")?.toString(), "p");
});

test("default reader ignores Unix mode bits on a non-Unix-authored entry", async () => {
  const zip = withHostByte(await buildZipFixture([{ path: "link", content: "target", mode: 0o120777 }]), 0);
  assert.equal((await pluginHostBinding.archiveReader({ archive: zip })).get("link")?.toString(), "target");
});

test("default reader turns bytes that are not a ZIP into PLUGIN_ARCHIVE_INVALID", async () => {
  await assert.rejects(pluginHostBinding.archiveReader({ archive: Buffer.from("not a zip") }), { code: "PLUGIN_ARCHIVE_INVALID", message: "ZIP could not be read safely." });
});
