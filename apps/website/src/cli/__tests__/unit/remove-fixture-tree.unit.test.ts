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

function removalFixture({ t }: { t: TestContext }, _optional = {}) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "remove-fixture-retry-"));
  const root = path.join(parent, "fixture");
  fs.mkdirSync(root);
  const realRemove = fs.rmSync;
  const writableDirectories = [root];
  t.after(() => {
    t.mock.restoreAll();
    for (const dir of writableDirectories) {
      if (fs.existsSync(dir)) fs.chmodSync(dir, 0o750);
    }
    realRemove(parent, { recursive: true, force: true });
  });
  // Keep retry tests independent of elapsed wall time and avoid blocking the runner.
  t.mock.method(Date, "now", () => 1_000);
  const wait = t.mock.method(Atomics, "wait", () => "timed-out" as const);
  const stderr = t.mock.method(process.stderr, "write", () => true);
  return { root, parent, realRemove, wait, stderr, writableDirectories };
}

for (const code of ["EACCES", "EPERM", "ENOTEMPTY"]) {
  test(`${code} restores owner permissions before retrying, without following symlinks`, t => {
    const f = removalFixture({ t });
    const nested = path.join(f.root, "nested");
    const file = path.join(nested, "payload");
    const outside = path.join(f.parent, "outside");
    fs.mkdirSync(nested);
    fs.mkdirSync(outside);
    f.writableDirectories.push(nested, outside);
    fs.writeFileSync(file, "fixture contents");
    fs.writeFileSync(path.join(outside, "keep"), "external contents");
    fs.symlinkSync(outside, path.join(f.root, "external"), "dir");
    fs.chmodSync(file, 0o440);
    fs.chmodSync(nested, 0o550);
    fs.chmodSync(f.root, 0o550);
    fs.chmodSync(outside, 0o550);
    const before = [fs.statSync(f.root).mode & 0o777, fs.statSync(nested).mode & 0o777, fs.statSync(file).mode & 0o777];
    let restored: number[] = [];
    let attempts = 0;
    const removal = t.mock.method(fs, "rmSync", (target: fs.PathLike, options?: fs.RmOptions) => {
      if (++attempts === 1) throw Object.assign(new Error("fixture busy"), { code });
      restored = [fs.statSync(f.root).mode & 0o777, fs.statSync(nested).mode & 0o777, fs.statSync(file).mode & 0o777];
      f.realRemove(target, options);
    });

    removeFixtureTree(f.root);

    assert.deepEqual(before, [0o550, 0o550, 0o440]);
    assert.deepEqual(restored, [0o750, 0o750, 0o640]);
    assert.equal(fs.existsSync(f.root), false);
    assert.equal(fs.statSync(outside).mode & 0o777, 0o550);
    assert.equal(fs.readFileSync(path.join(outside, "keep"), "utf8"), "external contents");
    assert.deepEqual(removal.mock.calls.map(call => call.arguments), [
      [f.root, { recursive: true, force: true }], [f.root, { recursive: true, force: true }],
    ]);
    assert.equal(f.wait.mock.callCount(), code === "ENOTEMPTY" ? 1 : 0);
    assert.equal(f.stderr.mock.callCount(), 0);
    fs.chmodSync(outside, 0o750);
  });
}

for (const code of ["EACCES", "EPERM"]) {
  test(`a second ${code} is rethrown without another permission recovery`, t => {
    const f = removalFixture({ t });
    fs.writeFileSync(path.join(f.root, "keep"), "still present");
    const first = Object.assign(new Error("initial permission failure"), { code });
    const second = Object.assign(new Error("permission restore did not help"), { code });
    const chmod = t.mock.method(fs, "chmodSync");
    let attempts = 0;
    const removal = t.mock.method(fs, "rmSync", () => {
      throw ++attempts === 1 ? first : second;
    });

    assert.throws(() => removeFixtureTree(f.root), error => {
      assert.equal(error, second);
      return true;
    });
    assert.equal(removal.mock.callCount(), 2);
    assert.equal(chmod.mock.callCount(), 2, "one recovery visits the root and its file");
    assert.equal(fs.readFileSync(path.join(f.root, "keep"), "utf8"), "still present");
    assert.equal(f.wait.mock.callCount(), 0);
    assert.equal(f.stderr.mock.callCount(), 0);
  });
}

for (const [name, failure] of [
  ["an unrelated filesystem error", Object.assign(new Error("I/O failed"), { code: "EIO" })],
  ["a non-Error failure", "unexpected removal failure"],
] as const) {
  test(`${name} propagates unchanged without recovery or retries`, t => {
    const f = removalFixture({ t });
    const chmod = t.mock.method(fs, "chmodSync");
    const removal = t.mock.method(fs, "rmSync", () => { throw failure; });

    assert.throws(() => removeFixtureTree(f.root), error => {
      assert.equal(error, failure);
      return true;
    });
    assert.equal(removal.mock.callCount(), 1);
    assert.equal(chmod.mock.callCount(), 0);
    assert.equal(fs.existsSync(f.root), true);
    assert.equal(f.wait.mock.callCount(), 0);
    assert.equal(f.stderr.mock.callCount(), 0);
  });
}

test("ENOTEMPTY at the retry deadline warns and leaves the occupied tree without sleeping", t => {
  const f = removalFixture({ t });
  fs.writeFileSync(path.join(f.root, "keep"), "writer still owns this");
  let now = 1_000;
  t.mock.method(Date, "now", () => { const value = now; now += 10_000; return value; });
  const removal = t.mock.method(fs, "rmSync", () => {
    throw Object.assign(new Error("writer still active"), { code: "ENOTEMPTY" });
  });

  removeFixtureTree(f.root);

  assert.equal(removal.mock.callCount(), 1);
  assert.equal(f.wait.mock.callCount(), 0);
  assert.deepEqual(f.stderr.mock.calls.map(call => call.arguments), [[
    `removeFixtureTree: gave up on ${f.root} after 10000ms — last error ENOTEMPTY (a spawned process may still be writing there)\n`,
  ]]);
  assert.equal(fs.readFileSync(path.join(f.root, "keep"), "utf8"), "writer still owns this");
});

test("ENOTEMPTY retries before the deadline and sleeps for the configured interval", t => {
  const f = removalFixture({ t });
  let now = 1_000;
  t.mock.method(Date, "now", () => { const value = now; now += 9_999; return value; });
  let attempts = 0;
  const removal = t.mock.method(fs, "rmSync", (target: fs.PathLike, options?: fs.RmOptions) => {
    if (++attempts === 1) throw Object.assign(new Error("one late write"), { code: "ENOTEMPTY" });
    f.realRemove(target, options);
  });

  removeFixtureTree(f.root);

  assert.equal(fs.existsSync(f.root), false);
  assert.equal(removal.mock.callCount(), 2);
  assert.equal(f.wait.mock.callCount(), 1);
  const [buffer, index, value, timeout] = f.wait.mock.calls[0]!.arguments;
  assert.ok(buffer instanceof Int32Array);
  assert.equal(buffer.buffer instanceof SharedArrayBuffer, true);
  assert.deepEqual([...buffer], [0]);
  assert.deepEqual([index, value, timeout], [0, 0, 100]);
  assert.equal(f.stderr.mock.callCount(), 0);
});

test("a fixture disappearing during failed removal does not prevent the next removal attempt", t => {
  const f = removalFixture({ t });
  let attempts = 0;
  const removal = t.mock.method(fs, "rmSync", (target: fs.PathLike, options?: fs.RmOptions) => {
    f.realRemove(target, options);
    if (++attempts === 1) throw Object.assign(new Error("parent changed"), { code: "ENOTEMPTY" });
  });

  removeFixtureTree(f.root);

  assert.equal(fs.existsSync(f.root), false);
  assert.equal(removal.mock.callCount(), 2);
  assert.equal(f.wait.mock.callCount(), 1);
  assert.equal(f.stderr.mock.callCount(), 0);
});

test("a symlink passed as the fixture root is unlinked without changing its target", t => {
  const f = removalFixture({ t });
  const link = path.join(f.parent, "link");
  fs.writeFileSync(path.join(f.root, "keep"), "target contents");
  fs.chmodSync(f.root, 0o550);
  fs.symlinkSync(f.root, link, "dir");
  let attempts = 0;
  const removal = t.mock.method(fs, "rmSync", (target: fs.PathLike, options?: fs.RmOptions) => {
    if (++attempts === 1) throw Object.assign(new Error("unlink raced"), { code: "ENOTEMPTY" });
    f.realRemove(target, options);
  });

  removeFixtureTree(link);

  assert.equal(fs.existsSync(link), false);
  assert.equal(fs.statSync(f.root).mode & 0o777, 0o550);
  assert.equal(fs.readFileSync(path.join(f.root, "keep"), "utf8"), "target contents");
  assert.equal(removal.mock.callCount(), 2);
  assert.equal(f.stderr.mock.callCount(), 0);
  fs.chmodSync(f.root, 0o750);
});

test("a directory listing failure during permission recovery still retries removal", t => {
  const f = removalFixture({ t });
  const listing = t.mock.method(fs, "readdirSync", () => { throw new Error("directory changed while walking"); });
  let attempts = 0;
  const removal = t.mock.method(fs, "rmSync", (target: fs.PathLike, options?: fs.RmOptions) => {
    if (++attempts === 1) throw Object.assign(new Error("permission raced"), { code: "EACCES" });
    f.realRemove(target, options);
  });

  removeFixtureTree(f.root);

  assert.deepEqual(listing.mock.calls.map(call => call.arguments), [[f.root]]);
  assert.equal(removal.mock.callCount(), 2);
  assert.equal(fs.existsSync(f.root), false);
  assert.equal(f.wait.mock.callCount(), 0);
  assert.equal(f.stderr.mock.callCount(), 0);
});

test("a chmod failure during permission recovery defers to the retried removal's error", t => {
  const f = removalFixture({ t });
  const permission = Object.assign(new Error("initial failure"), { code: "EPERM" });
  const retryFailure = Object.assign(new Error("still not owned by this process"), { code: "EACCES" });
  const chmod = t.mock.method(fs, "chmodSync", () => { throw new Error("ownership changed"); });
  let attempts = 0;
  const removal = t.mock.method(fs, "rmSync", () => {
    throw ++attempts === 1 ? permission : retryFailure;
  });

  assert.throws(() => removeFixtureTree(f.root), error => {
    assert.equal(error, retryFailure);
    return true;
  });
  assert.equal(chmod.mock.callCount(), 1);
  assert.equal(removal.mock.callCount(), 2);
  assert.equal(fs.existsSync(f.root), true);
  assert.equal(f.wait.mock.callCount(), 0);
  assert.equal(f.stderr.mock.callCount(), 0);
});
