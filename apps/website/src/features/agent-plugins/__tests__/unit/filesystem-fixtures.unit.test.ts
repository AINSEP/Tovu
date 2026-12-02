import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { selectedPluginSourceRoot } from "../fixtures/bundled-source-root.js";
import { forceRemove } from "../fixtures/force-remove.js";
import { installLegacyRevision } from "../fixtures/install-legacy-revision.js";
import { installSupportingFilesFixture } from "../fixtures/supporting-files.js";
import { AgentPluginInstallError } from "../../lifecycle.js";

test("selected source roots omit retired plugins even when mixed with a shipped package", async () => {
  const source = await selectedPluginSourceRoot({ pluginIds: ["deploy", "cloudflare", "formspree", "tovuize-site"] });
  try {
    assert.deepEqual(await readdir(source.root), ["cloudflare"]);
    const manifest = JSON.parse(await readFile(path.join(source.root, "cloudflare", "plugin.json"), "utf8"));
    assert.equal(manifest.name, "cloudflare");
  } finally {
    await source.dispose();
  }
  await assert.rejects(stat(source.root), { code: "ENOENT" });
});

test("forceRemove clears frozen nested trees and dangling links and permits repeated cleanup", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "plugin-cleanup-contract-"));
  try {
    const nested = path.join(root, "frozen");
    await mkdir(nested);
    await writeFile(path.join(nested, "manifest.json"), "frozen bytes");
    await symlink(path.join(root, "missing-target"), path.join(nested, "dangling"));
    await chmod(path.join(nested, "manifest.json"), 0o400);
    await chmod(nested, 0o500);
    await forceRemove(root);
    await assert.rejects(stat(root), { code: "ENOENT" });
    await forceRemove(root);
    await assert.rejects(stat(root), { code: "ENOENT" });
  } finally {
    await forceRemove(root);
  }
});

test("legacy installation starts with an absent package directory and returns the install result", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "plugin-legacy-empty-"));
  t.after(() => forceRemove(root));
  const packagesDir = path.join(root, "packages");
  const result = { archiveDigest: "new-revision" };
  const installed = await installLegacyRevision({ packagesDir, install: async () => {
    await mkdir(packagesDir);
    await writeFile(path.join(packagesDir, "new.json"), "new bytes");
    return result;
  } });
  assert.equal(installed, result);
  assert.equal(await readFile(path.join(packagesDir, "new.json"), "utf8"), "new bytes");
});

test("legacy installation restores pruned revisions without overwriting surviving or new bytes", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "plugin-legacy-retain-"));
  t.after(() => forceRemove(root));
  const packagesDir = path.join(root, "packages");
  await mkdir(path.join(packagesDir, "old"), { recursive: true });
  await writeFile(path.join(packagesDir, "old", "plugin.json"), "old frozen bytes");
  await writeFile(path.join(packagesDir, "retained.json"), "before install");
  const installed = await installLegacyRevision({ packagesDir, install: async () => {
    await rm(path.join(packagesDir, "old"), { recursive: true });
    await writeFile(path.join(packagesDir, "retained.json"), "updated by installer");
    await writeFile(path.join(packagesDir, "new.json"), "new revision");
    return "installed";
  } });
  assert.equal(installed, "installed");
  assert.deepEqual((await readdir(packagesDir)).sort(), ["new.json", "old", "retained.json"]);
  assert.equal(await readFile(path.join(packagesDir, "old", "plugin.json"), "utf8"), "old frozen bytes");
  assert.equal(await readFile(path.join(packagesDir, "retained.json"), "utf8"), "updated by installer");
  assert.equal(await readFile(path.join(packagesDir, "new.json"), "utf8"), "new revision");
});

test("legacy installation propagates directory read errors before invoking the installer", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "plugin-legacy-read-error-"));
  t.after(() => forceRemove(root));
  const packagesDir = path.join(root, "not-a-directory");
  await writeFile(packagesDir, "must survive");
  const calls: string[] = [];
  await assert.rejects(installLegacyRevision({ packagesDir, install: async () => { calls.push("install"); } }), { code: "ENOTDIR" });
  assert.deepEqual(calls, []);
  assert.equal(await readFile(packagesDir, "utf8"), "must survive");
});

test("legacy installation propagates restoration stat errors instead of treating them as absence", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "plugin-legacy-stat-error-"));
  t.after(() => forceRemove(root));
  const packagesDir = path.join(root, "packages");
  await mkdir(packagesDir);
  await writeFile(path.join(packagesDir, "old.json"), "old bytes");
  await assert.rejects(installLegacyRevision({ packagesDir, install: async () => {
    await rm(packagesDir, { recursive: true });
    await writeFile(packagesDir, "installer left a file");
    return "not returned";
  } }), { code: "ENOTDIR" });
  assert.equal(await readFile(packagesDir, "utf8"), "installer left a file");
});

test("legacy installation preserves the installer's failure identity", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "plugin-legacy-install-error-"));
  t.after(() => forceRemove(root));
  await writeFile(path.join(root, "old.json"), "unchanged");
  const failure = new Error("archive rejected by installer");
  await assert.rejects(installLegacyRevision({ packagesDir: root, install: async () => { throw failure; } }), error => {
    assert.equal(error, failure);
    return true;
  });
  assert.equal(await readFile(path.join(root, "old.json"), "utf8"), "unchanged");
});

test("supporting-file fixture removes its entire temporary root when real manifest validation fails", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "plugin-supporting-failure-"));
  const tempKeys = ["TMPDIR", "TEMP", "TMP"] as const;
  const original = tempKeys.map(key => [key, process.env[key]] as const);
  try {
    // Own the temp namespace so cleanup can be observed without scanning another test's files.
    for (const key of tempKeys) process.env[key] = root;
    await assert.rejects(installSupportingFilesFixture({}, { files: {
      "plugin.json": JSON.stringify({ name: "Not Valid!" }),
    } }), error => {
      assert.ok(error instanceof AgentPluginInstallError);
      assert.equal(error.code, "MANIFEST_INVALID");
      return true;
    });
    assert.deepEqual(await readdir(root), []);
  } finally {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await forceRemove(root);
  }
});
