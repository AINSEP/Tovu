import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createPreviewFiles, type PreviewFs } from "../index.js";

function tempDirectory(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "preview-files-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return path.join(root, "previews");
}

test("binary bytes survive the atomic write, and images saved by earlier versions are still found", t => {
  const directory = tempDirectory(t);
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, "old.png"), "saved before");
  const files = createPreviewFiles({ directory, extension: ".png" });
  assert.equal(files.read({ stem: "old" })?.toString(), "saved before");
  const bytes = Buffer.from([0x89, 0x50, 0xff, 0x00, 0xfe]);
  assert.equal(files.write({ stem: "old", bytes }), files.version({ stem: "old" }));
  assert.deepEqual(files.read({ stem: "old" }), bytes);
  assert.deepEqual(fs.readdirSync(directory), ["old.png"]);
});

test("a failed replacement keeps the old image, removes its temp file and reports why", t => {
  const directory = tempDirectory(t);
  createPreviewFiles({ directory, extension: ".png" }).write({ stem: "a", bytes: Buffer.from("good") });
  const errors: unknown[] = [];
  const failure = new Error("EXDEV");
  const failing: PreviewFs = { ...fs, renameSync: () => { throw failure; } };
  const files = createPreviewFiles({ directory, extension: ".png" }, { fs: failing, onWriteError: ({ error }) => { errors.push(error); } });
  assert.equal(files.write({ stem: "a", bytes: Buffer.from("new") }), null);
  assert.deepEqual(errors, [failure]);
  assert.equal(files.read({ stem: "a" })?.toString(), "good");
  assert.deepEqual(fs.readdirSync(directory), ["a.png"]);
});

test("sweep removes unclaimed images and leftover temp files, and remove is silent when there is none", t => {
  const directory = tempDirectory(t);
  const files = createPreviewFiles({ directory, extension: ".png" });
  files.sweep({ keep: [] });
  assert.equal(fs.existsSync(directory), false);
  for (const stem of ["kept", "orphan"]) files.write({ stem, bytes: Buffer.from(stem) });
  fs.writeFileSync(path.join(directory, "kept.png.42.tmp"), "");
  files.sweep({ keep: ["kept"] });
  assert.deepEqual(fs.readdirSync(directory), ["kept.png"]);
  files.remove({ stem: "kept" });
  files.remove({ stem: "kept" });
  assert.deepEqual(fs.readdirSync(directory), []);
});
