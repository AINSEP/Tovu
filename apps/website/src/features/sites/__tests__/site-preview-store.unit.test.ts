import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createSitePreviewStore, sitePreviewRoot } from "../site-preview/site-preview-store.js";
import type { PreviewFs } from "../../../platform/site-previews/index.js";

/**
 * @file `site-preview-store.ts` — the admin Sites card preview cache. A real temp directory for the
 * happy path; an injected `fs` for each failure branch (no module mocks).
 */

function tempRoot(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "site-preview-store-")), "site-previews");
}

test("sitePreviewRoot is sites/.tovu/site-previews for a switcher binding and null for an install dir", () => {
  assert.equal(sitePreviewRoot({ binding: { dir: "/repo/sites/alpha", switcherCompatible: true } }), "/repo/sites/.tovu/site-previews");
  assert.equal(sitePreviewRoot({ binding: { dir: "/srv/site", switcherCompatible: false } }), null);
});

test("write then read and version round-trip through an atomic rename, creating the directory", () => {
  const root = tempRoot();
  const store = createSitePreviewStore({ root });
  assert.equal(store.version({ name: "alpha" }), null);
  assert.equal(store.read({ name: "alpha" }), null);
  const version = store.write({ name: "alpha", bytes: Buffer.from("jpeg-bytes") });
  assert.equal(typeof version, "number");
  assert.equal(store.version({ name: "alpha" }), version);
  assert.equal(store.read({ name: "alpha" })?.toString(), "jpeg-bytes");
  assert.deepEqual(fs.readdirSync(root), ["alpha.jpg"]);
});

test("a name that is not a site folder name never becomes a path", () => {
  const root = tempRoot();
  const touched: string[] = [];
  const spy = Object.fromEntries(["statSync", "lstatSync", "readFileSync", "openSync", "writeFileSync", "renameSync", "mkdirSync", "rmSync"]
    .map((key) => [key, () => { touched.push(key); throw new Error("touched"); }])) as unknown as PreviewFs;
  const store = createSitePreviewStore({ root }, { fs: spy });
  for (const name of ["../alpha", "Alpha", "", "a/b"]) {
    assert.equal(store.version({ name }), null);
    assert.equal(store.read({ name }), null);
    assert.equal(store.write({ name, bytes: Buffer.from("x") }), null);
  }
  assert.deepEqual(touched, []);
});

test("a failed write removes its temp file and reports null; a failed cleanup is swallowed", () => {
  const root = tempRoot();
  const removed: string[] = [];
  const failing: PreviewFs = {
    ...fs,
    renameSync: () => { throw new Error("EXDEV"); },
    rmSync: ((file: string) => { removed.push(file); throw new Error("EPERM"); }) as PreviewFs["rmSync"],
  };
  const store = createSitePreviewStore({ root }, { fs: failing });
  assert.equal(store.write({ name: "alpha", bytes: Buffer.from("x") }), null);
  assert.deepEqual(removed, fs.readdirSync(root).map((entry) => path.join(root, entry)), "the temp file is the one it tried to remove");
  assert.equal(removed.length, 1);
  assert.equal(store.version({ name: "alpha" }), null);
});
