import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { removeFixtureTree } from "../helpers/remove-fixture-tree.js";

/**
 * @file `removeFixtureTree` must remove a fixture whose served site wrote a read-only subtree.
 *
 * The agent-plugin package store (`agent-plugins/…/packages/sha256/<digest>`) is written read-only
 * on purpose — immutability — so a plain recursive rm hits `EACCES` inside it and, before this fix,
 * the helper reported "a spawned process is still writing there" and leaked the temp dir.
 */

/** Builds `<root>/site/packages/sha256/<digest>/{file, nested/file}` with every dir and file read-only. */
function buildReadOnlyPackageStore(root: string): string {
  const digest = path.join(root, "site", "packages", "sha256", "abc123");
  fs.mkdirSync(path.join(digest, "nested"), { recursive: true });
  fs.writeFileSync(path.join(digest, "manifest.json"), "{}");
  fs.writeFileSync(path.join(digest, "nested", "index.js"), "");
  fs.chmodSync(path.join(digest, "nested", "index.js"), 0o444);
  fs.chmodSync(path.join(digest, "manifest.json"), 0o444);
  fs.chmodSync(path.join(digest, "nested"), 0o555);
  fs.chmodSync(digest, 0o555);
  fs.chmodSync(path.dirname(digest), 0o555);
  return digest;
}

/** Capture the real helper's diagnostics in both successful and exhausted cleanup scenarios. */
function captureFixtureWarnings({ t }: { t: TestContext }, _optional = {}): string[] {
  const writes: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: string | Uint8Array) => {
    writes.push(String(chunk));
    return true;
  });
  return writes;
}

test("removes a fixture tree containing read-only nested directories", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "remove-fixture-tree-"));
  buildReadOnlyPackageStore(root);
  const stderrWrites = captureFixtureWarnings({ t });
  try {
    removeFixtureTree(root);
    assert.equal(fs.existsSync(root), false, "subject must remove the tree before fallback cleanup");
  } finally {
    t.mock.restoreAll();
    if (fs.existsSync(root)) {
      fs.chmodSync(path.join(root, "site", "packages", "sha256"), 0o755);
      fs.chmodSync(path.join(root, "site", "packages", "sha256", "abc123"), 0o755);
      fs.chmodSync(path.join(root, "site", "packages", "sha256", "abc123", "nested"), 0o755);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  assert.deepEqual(stderrWrites, []);
  assert.equal(fs.existsSync(root), false);
});

test("an occupied fixture at the cleanup deadline is preserved with one precise warning", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "remove-fixture-tree-occupied-"));
  const stderrWrites = captureFixtureWarnings({ t });
  const occupied = Object.assign(new Error("fixture writer is still active"), { code: "ENOTEMPTY" });
  let attempts = 0;
  let clockReads = 0;
  t.mock.method(fs, "rmSync", (target: fs.PathLike, options?: fs.RmOptions) => {
    assert.equal(target, root);
    assert.deepEqual(options, { recursive: true, force: true });
    attempts++;
    throw occupied;
  });
  // The first failure lands exactly on the 10-second deadline: no real wait or writer is needed.
  t.mock.method(Date, "now", () => 1_000 + clockReads++ * 10_000);
  try {
    removeFixtureTree(root);
    assert.equal(attempts, 1, "the deadline ends cleanup before another removal attempt");
    assert.deepEqual(stderrWrites, [
      `removeFixtureTree: gave up on ${root} after 10000ms — last error ENOTEMPTY (a spawned process may still be writing there)\n`,
    ]);
    assert.equal(fs.existsSync(root), true, "giving up must leave the occupied directory in place");
  } finally {
    t.mock.restoreAll();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a missing fixture tree is a no-op", () => {
  const root = path.join(os.tmpdir(), `remove-fixture-tree-missing-${process.pid}-${Date.now()}`);
  removeFixtureTree(root);
  assert.equal(fs.existsSync(root), false);
});
