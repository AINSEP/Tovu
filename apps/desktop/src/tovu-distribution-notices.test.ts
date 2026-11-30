import assert from "node:assert/strict";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { packagedTovuNoticeFailures, stageTovuNotices } from "./tovu-distribution-notices.ts";

const notices = [
  { source: "LICENSE", name: "LICENSE.tovu.txt", text: "Tovu Apache license\n" },
  { source: "NOTICE", name: "NOTICE.tovu.txt", text: "Tovu attribution\n" },
  { source: "apps/site-chat/public/remixicon-LICENSE.md", name: "LICENSE.remixicon.txt", text: "Remix Icon terms\n" },
];

function fixture({ t }: { t: TestContext }, _optional = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-distribution-notices-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repoRoot = path.join(root, "repo");
  const stagedLicensesDir = path.join(root, "staging/licenses");
  const resourcesDirs = [path.join(root, "mac/Tovu.app/Contents/Resources"), path.join(root, "win-unpacked/resources")];
  for (const notice of notices) {
    const source = path.join(repoRoot, notice.source);
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, notice.text);
    for (const dir of [stagedLicensesDir, ...resourcesDirs.map(dir => path.join(dir, "licenses"))]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, notice.name), notice.text);
    }
  }
  return { repoRoot, stagedLicensesDir, resourcesDirs };
}

test("Tovu notice staging replaces old bytes and preserves Electron notices and source files", t => {
  const input = fixture({ t });
  fs.writeFileSync(path.join(input.stagedLicensesDir, "LICENSE.electron.txt"), "Electron");
  fs.writeFileSync(path.join(input.stagedLicensesDir, "LICENSES.chromium.html"), "Chromium");
  for (const notice of notices) fs.writeFileSync(path.join(input.stagedLicensesDir, notice.name), "obsolete");
  stageTovuNotices(input);
  for (const notice of notices) {
    assert.equal(fs.readFileSync(path.join(input.stagedLicensesDir, notice.name), "utf8"), notice.text);
    assert.equal(fs.readFileSync(path.join(input.repoRoot, notice.source), "utf8"), notice.text);
  }
  assert.equal(fs.readFileSync(path.join(input.stagedLicensesDir, "LICENSE.electron.txt"), "utf8"), "Electron");
  assert.equal(fs.readFileSync(path.join(input.stagedLicensesDir, "LICENSES.chromium.html"), "utf8"), "Chromium");
});

for (const kind of ["missing", "empty", "directory", "symlink"] as const) {
  test(`Tovu notice staging refuses a ${kind} source before copying any notice`, t => {
    const input = fixture({ t });
    const source = path.join(input.repoRoot, notices[2]!.source);
    fs.rmSync(source);
    if (kind === "empty") fs.writeFileSync(source, "");
    if (kind === "directory") fs.mkdirSync(source);
    if (kind === "symlink") fs.symlinkSync(input.repoRoot, source, "junction");
    fs.writeFileSync(path.join(input.stagedLicensesDir, "LICENSE.tovu.txt"), "previous stage");
    assert.throws(() => stageTovuNotices(input), error => {
      assert.ok(error instanceof Error);
      assert.ok(error.message.includes(source));
      assert.match(error.message, kind === "empty" ? /empty/ : /missing, unreadable, or not a regular file/);
      return true;
    });
    assert.equal(fs.readFileSync(path.join(input.stagedLicensesDir, "LICENSE.tovu.txt"), "utf8"), "previous stage");
  });
}

test("Tovu notices pass only when source, staging and every bundle agree", t => {
  assert.deepEqual(packagedTovuNoticeFailures(fixture({ t })), []);
});

test("missing Tovu notices report every affected bundle and file", t => {
  const input = fixture({ t });
  for (const dir of input.resourcesDirs) fs.rmSync(path.join(dir, "licenses"), { recursive: true });
  assert.deepEqual(packagedTovuNoticeFailures(input), notices.flatMap(notice => input.resourcesDirs.map(dir =>
    `${path.join(dir, "licenses", notice.name)} (missing, unreadable, or not a regular file)`,
  )));
});

test("same-length changed Tovu notices fail the packaged byte comparison", t => {
  const input = fixture({ t });
  const target = path.join(input.resourcesDirs[1]!, "licenses/NOTICE.tovu.txt");
  fs.writeFileSync(target, notices[1]!.text.replace("Tovu", "Old!"));
  assert.deepEqual(packagedTovuNoticeFailures(input), [`${target} (differs from current Tovu source notice)`]);
});

test("matching stale staging and package cannot hide a changed Tovu source notice", t => {
  const input = fixture({ t });
  fs.writeFileSync(path.join(input.repoRoot, "NOTICE"), "updated attribution");
  assert.deepEqual(packagedTovuNoticeFailures(input), [input.stagedLicensesDir, ...input.resourcesDirs.map(dir => path.join(dir, "licenses"))]
    .map(dir => `${path.join(dir, "NOTICE.tovu.txt")} (differs from current Tovu source notice)`));
});

for (const location of ["source", "staging", "package"] as const) {
  test(`Tovu notices refuse a missing ${location} reference`, t => {
    const input = fixture({ t });
    const target = location === "source" ? path.join(input.repoRoot, "LICENSE")
      : path.join(location === "staging" ? input.stagedLicensesDir : path.join(input.resourcesDirs[0]!, "licenses"), "LICENSE.tovu.txt");
    fs.rmSync(target);
    assert.deepEqual(packagedTovuNoticeFailures(input), [`${target} (missing, unreadable, or not a regular file)`]);
  });
}

test("empty source notices refuse even when staging and packages have identical empty bytes", t => {
  const input = fixture({ t });
  const source = path.join(input.repoRoot, "NOTICE");
  fs.writeFileSync(source, "");
  for (const dir of [input.stagedLicensesDir, ...input.resourcesDirs.map(dir => path.join(dir, "licenses"))]) {
    fs.writeFileSync(path.join(dir, "NOTICE.tovu.txt"), "");
  }
  assert.deepEqual(packagedTovuNoticeFailures(input), [`${source} (Tovu distribution notice is empty)`]);
});

test("unreadable Tovu notices redact filesystem details during staging and verification", t => {
  const input = fixture({ t });
  const port = { ...fs, readFileSync: (): Buffer => { throw new Error("private filesystem detail"); } };
  assert.throws(() => stageTovuNotices(input, { fs: port }), error => {
    assert.ok(error instanceof Error);
    assert.ok(error.message.includes(path.join(input.repoRoot, "LICENSE")));
    assert.match(error.message, /unreadable/);
    assert.ok(!error.message.includes("private filesystem detail"));
    return true;
  });
  assert.deepEqual(packagedTovuNoticeFailures(input, { fs: port }), notices.map(notice =>
    `${path.join(input.repoRoot, notice.source)} (missing, unreadable, or not a regular file)`,
  ));
});

test("Tovu notice copy failures report the destination without filesystem details", t => {
  const input = fixture({ t });
  const port = { ...fs, cpSync: () => { throw new Error("private filesystem detail"); } };
  assert.throws(() => stageTovuNotices(input, { fs: port }), error => {
    assert.ok(error instanceof Error);
    assert.ok(error.message.includes(input.stagedLicensesDir));
    assert.match(error.message, /Check that the staging folder is writable/);
    assert.ok(!error.message.includes("private filesystem detail"));
    return true;
  });
});
