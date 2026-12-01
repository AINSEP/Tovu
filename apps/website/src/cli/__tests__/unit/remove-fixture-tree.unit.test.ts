import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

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

test("removes a fixture tree containing read-only nested directories", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "remove-fixture-tree-"));
  buildReadOnlyPackageStore(root);
  const stderrWrites: string[] = [];
  const originalWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderrWrites.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    removeFixtureTree(root);
    assert.equal(fs.existsSync(root), false, "subject must remove the tree before fallback cleanup");
  } finally {
    process.stderr.write = originalWrite;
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

test("a missing fixture tree is a no-op", () => {
  const root = path.join(os.tmpdir(), `remove-fixture-tree-missing-${process.pid}-${Date.now()}`);
  removeFixtureTree(root);
  assert.equal(fs.existsSync(root), false);
});

for (const code of ["EACCES", "EPERM", "ENOTEMPTY"]) {
  test(`${code} restores fixture permissions, skips external symlinks and retries removal`, t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "remove-fixture-retry-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "remove-fixture-outside-"));
    t.after(() => { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); });
    const file = path.join(root, "locked.txt"), external = path.join(outside, "private.txt");
    fs.writeFileSync(file, "fixture"); fs.chmodSync(file, 0o400);
    fs.writeFileSync(external, "external"); fs.chmodSync(external, 0o400);
    fs.symlinkSync(outside, path.join(root, "external"));
    fs.chmodSync(root, 0o500);
    const rm = fs.rmSync, requests: unknown[] = [];
    t.mock.method(Date, "now", () => 0);
    const wait = t.mock.method(Atomics, "wait", (): 'timed-out' => "timed-out");
    t.mock.method(fs, "rmSync", (...args: Parameters<typeof fs.rmSync>) => {
      requests.push(args);
      if (requests.length === 1) throw Object.assign(new Error("fixture busy"), { code });
      assert.equal(fs.statSync(root).mode & 0o700, 0o700);
      assert.equal(fs.statSync(file).mode & 0o600, 0o600);
      assert.equal(fs.statSync(external).mode & 0o777, 0o400);
      return rm(...args);
    });
    removeFixtureTree(root);
    assert.equal(fs.existsSync(root), false);
    assert.equal(fs.readFileSync(external, "utf8"), "external");
    assert.deepEqual(requests, [[root, { recursive: true, force: true }], [root, { recursive: true, force: true }]]);
    assert.equal(wait.mock.callCount(), code === 'ENOTEMPTY' ? 1 : 0);
    if (code === 'ENOTEMPTY') {
      const [buffer, index, expected, timeout] = wait.mock.calls[0]!.arguments;
      assert.equal(buffer instanceof Int32Array, true);
      assert.equal(buffer.byteLength, 4);
      assert.deepEqual([index, expected, timeout], [0, 0, 100]);
    }
  });
}

for (const code of ["EACCES", "EPERM", "EIO"]) {
  test(`persistent ${code} is rethrown without unbounded retries`, t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "remove-fixture-failure-"));
    t.after(() => { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); });
    const failure = Object.assign(new Error("fixture cannot be removed"), { code });
    const rm = t.mock.method(fs, "rmSync", () => { throw failure; });
    assert.throws(() => removeFixtureTree(root), error => error === failure);
    assert.equal(rm.mock.callCount(), code === "EIO" ? 1 : 2);
    assert.equal(fs.existsSync(root), true);
  });
}

test("an occupied tree at the deadline is retained and warns with its path and last error", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "remove-fixture-deadline-"));
  t.after(() => { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); });
  const writes: unknown[] = [];
  const rm = t.mock.method(fs, "rmSync", () => { throw Object.assign(new Error("still writing"), { code: "ENOTEMPTY" }); });
  let reads = 0;
  t.mock.method(Date, "now", () => reads++ === 0 ? 0 : 10_000);
  const wait = t.mock.method(Atomics, "wait");
  t.mock.method(process.stderr, "write", (chunk: unknown) => { writes.push(chunk); return true; });
  removeFixtureTree(root);
  assert.equal(fs.existsSync(root), true);
  assert.equal(rm.mock.callCount(), 1);
  assert.equal(wait.mock.callCount(), 0);
  assert.deepEqual(writes, [`removeFixtureTree: gave up on ${root} after 10000ms — last error ENOTEMPTY (a spawned process may still be writing there)\n`]);
});

for (const operation of ["lstatSync", "readdirSync", "chmodSync"] as const) {
  test(`a concurrent ${operation} failure during permission repair does not prevent the next removal`, t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "remove-fixture-vanished-"));
    t.after(() => { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); });
    const rm = fs.rmSync;
    let attempts = 0;
    const repair = t.mock.method(fs, operation, () => { throw Object.assign(new Error("entry vanished"), { code: "ENOENT" }); });
    t.mock.method(fs, "rmSync", (...args: Parameters<typeof fs.rmSync>) => {
      if (++attempts === 1) throw Object.assign(new Error("repair needed"), { code: "EACCES" });
      repair.mock.restore();
      return rm(...args);
    });
    removeFixtureTree(root);
    assert.equal(attempts, 2);
    assert.equal(fs.existsSync(root), false);
  });
}
