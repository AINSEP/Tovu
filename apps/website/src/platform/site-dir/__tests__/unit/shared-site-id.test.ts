import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ensureSharedSiteId, sharedSiteId } from "../../shared-site-id.js";

test("two exporters agree on one identity, retained across moves and renames", async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), "shared-site-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = join(home, "old");
  fs.mkdirSync(dir);
  const marker = ".site-meta.json";
  const original = { siteId: "local", siteKeyId: "sealed", schemaVersion: 3 };
  fs.writeFileSync(join(dir, marker), JSON.stringify(original));
  const [a,b] = await Promise.all([ensureSharedSiteId(dir), ensureSharedSiteId(dir)]);
  assert.equal(a, b);
  assert.equal(sharedSiteId(a), a);
  fs.mkdirSync(join(home, "other"));
  const moved = join(home, "other", "renamed");
  fs.renameSync(dir, moved);
  assert.equal(await ensureSharedSiteId(moved), a);
  assert.deepEqual(JSON.parse(fs.readFileSync(join(moved, marker), "utf8")), { ...original, sharedSiteId: a });
});

test("old markers are distinct from damaged identities", () => {
  assert.equal(sharedSiteId(undefined), undefined);
  for (const value of [null, "", "local", {}, 42]) assert.throws(() => sharedSiteId(value), /damaged/);
});
