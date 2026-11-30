import assert from "node:assert/strict";
import test from "node:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { collectSeedInventory, inspectSeedImage } from "../../e2e/support/seed-packaging-inventory.mjs";

function fixture({ t }: { t: test.TestContext }, _optional = {}) {
  const root = mkdtempSync(join(tmpdir(), "tovu-seed-packaging-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "source"), packaged = join(root, "stock"), sites = join(root, "sites");
  mkdirSync(join(source, "demo", "uploads", "ab"), { recursive: true });
  writeFileSync(join(source, "demo", "content.seed.db"), "synthetic-seed-bytes");
  writeFileSync(join(source, "demo", "uploads", "ab", "blob"), "synthetic-upload-bytes");
  writeFileSync(join(source, "demo", "content.db"), "private-live-database");
  mkdirSync(join(source, "unseeded", "uploads"), { recursive: true });
  writeFileSync(join(source, "unseeded", "uploads", "ignored"), "not-stock");
  writeFileSync(join(source, "README.md"), "not-a-site");
  mkdirSync(join(packaged, "demo"), { recursive: true });
  cpSync(join(source, "demo", "content.seed.db"), join(packaged, "demo", "content.seed.db"));
  cpSync(join(source, "demo", "uploads"), join(packaged, "demo", "uploads"), { recursive: true });
  mkdirSync(sites);
  return { root, source, packaged, sites };
}

test("seed inventory compares real source seed and upload bytes while excluding live site state", async t => {
  const f = fixture({ t });
  const expected = await collectSeedInventory({ directory: f.source });
  const image = await inspectSeedImage({ stockDirectory: f.packaged, sitesDirectory: f.sites });
  assert.equal(image.sitesEmpty, true);
  assert.deepEqual(image.inventory, expected);
  assert.equal(expected.siteCount, 1);
  assert.deepEqual(expected.files.map(file => file.path), ["demo/content.seed.db", "demo/uploads/ab/blob"]);
  assert.equal(JSON.stringify(image).includes("private-live-database"), false);
  writeFileSync(join(f.packaged, "demo", "uploads", "ab", "blob"), "corrupt");
  assert.notDeepEqual((await inspectSeedImage({ stockDirectory: f.packaged, sitesDirectory: f.sites })).inventory, expected);
  rmSync(join(f.packaged, "demo", "uploads", "ab", "blob"));
  assert.notDeepEqual((await collectSeedInventory({ directory: f.packaged, packaged: true })).files, expected.files);
});

test("seed image inspection rejects extra packaged site state and detects a nonempty sites mount", async t => {
  const f = fixture({ t });
  writeFileSync(join(f.sites, "content.db"), "live");
  assert.equal((await inspectSeedImage({ stockDirectory: f.packaged, sitesDirectory: f.sites })).sitesEmpty, false);
  writeFileSync(join(f.packaged, "demo", "content.db"), "must-not-ship");
  await assert.rejects(collectSeedInventory({ directory: f.packaged, packaged: true }), /unexpected.*stock/i);
});

test("seed inventory refuses absent or empty seeds instead of accepting a vacuous proof", async t => {
  const f = fixture({ t });
  await assert.rejects(collectSeedInventory({ directory: f.sites }), /no.*seed/i);
  await assert.rejects(collectSeedInventory({ directory: join(f.root, "absent") }), /seed.*directory/i);
  writeFileSync(join(f.source, "demo", "content.seed.db"), "");
  await assert.rejects(collectSeedInventory({ directory: f.source }), /empty.*seed/i);
});

test("seed inventory refuses symlinked seeds, uploads and site directories", async t => {
  const f = fixture({ t });
  const seed = join(f.source, "demo", "content.seed.db"), blob = join(f.source, "demo", "uploads", "ab", "blob");
  rmSync(seed);
  symlinkSync(blob, seed);
  await assert.rejects(collectSeedInventory({ directory: f.source }), /symbolic|symlink/i);
  rmSync(seed);
  writeFileSync(seed, "seed");
  symlinkSync(seed, join(f.source, "demo", "uploads", "link"));
  await assert.rejects(collectSeedInventory({ directory: f.source }), /symbolic|symlink/i);
  rmSync(join(f.source, "demo", "uploads", "link"));
  symlinkSync(join(f.source, "demo"), join(f.source, "linked-site"));
  await assert.rejects(collectSeedInventory({ directory: f.source }), /symbolic|symlink/i);
});

test("seed inventory includes every seeded site and permits a seed without uploads", async t => {
  const f = fixture({ t });
  mkdirSync(join(f.source, "second"));
  writeFileSync(join(f.source, "second", "content.seed.db"), "second-seed");
  const inventory = await collectSeedInventory({ directory: f.source });
  assert.equal(inventory.siteCount, 2);
  assert.equal(inventory.files.length, 3);
  assert.equal(inventory.files.at(-1)?.path, "second/content.seed.db");
});
