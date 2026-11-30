import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { packagedElectronNoticeFailures } from "./packaged-electron-notices.ts";

function fixture({ t }: { t: TestContext }, _optional = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "tovu-electron-notices-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stagedLicensesDir = path.join(root, "staging/licenses");
  const resourcesDirs = [path.join(root, "mac/Tovu.app/Contents/Resources"), path.join(root, "win-unpacked/resources")];
  for (const dir of [stagedLicensesDir, ...resourcesDirs.map(dir => path.join(dir, "licenses"))]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "LICENSE.electron.txt"), "Electron license\n");
    writeFileSync(path.join(dir, "LICENSES.chromium.html"), "<html>Chromium notices</html>\n");
  }
  return { stagedLicensesDir, resourcesDirs };
}

test("packaged Electron notices pass only when both files match staging in every bundle", t => {
  assert.deepEqual(packagedElectronNoticeFailures(fixture({ t })), []);
});

test("missing packaged notices name every affected bundle and file", t => {
  const input = fixture({ t });
  for (const dir of input.resourcesDirs) rmSync(path.join(dir, "licenses"), { recursive: true });
  assert.deepEqual(packagedElectronNoticeFailures(input), ["LICENSE.electron.txt", "LICENSES.chromium.html"].flatMap(name =>
    input.resourcesDirs.map(dir => `${path.join(dir, "licenses", name)} (missing, unreadable, or not a regular file)`),
  ));
});

test("same-size stale notices fail the byte comparison", t => {
  const input = fixture({ t });
  const stale = path.join(input.resourcesDirs[1]!, "licenses/LICENSE.electron.txt");
  writeFileSync(stale, "Obsolete license\n");
  assert.deepEqual(packagedElectronNoticeFailures(input), [`${stale} (differs from staged Electron notice)`]);
});

test("empty notices cannot pass even when staging and the package match", t => {
  const input = fixture({ t });
  for (const dir of [input.stagedLicensesDir, ...input.resourcesDirs.map(dir => path.join(dir, "licenses"))]) {
    writeFileSync(path.join(dir, "LICENSE.electron.txt"), "");
  }
  assert.deepEqual(packagedElectronNoticeFailures(input), [
    `${path.join(input.stagedLicensesDir, "LICENSE.electron.txt")} (staged Electron notice is empty)`,
  ]);
});

test("a directory at a notice path fails instead of satisfying the existence check", t => {
  const input = fixture({ t });
  const target = path.join(input.resourcesDirs[0]!, "licenses/LICENSES.chromium.html");
  rmSync(target);
  mkdirSync(target);
  assert.deepEqual(packagedElectronNoticeFailures(input), [`${target} (missing, unreadable, or not a regular file)`]);
});

test("missing staged originals fail closed instead of approving an unverified package", t => {
  const input = fixture({ t });
  rmSync(input.stagedLicensesDir, { recursive: true });
  assert.deepEqual(packagedElectronNoticeFailures(input), [
    `${path.join(input.stagedLicensesDir, "LICENSE.electron.txt")} (missing, unreadable, or not a regular file)`,
    `${path.join(input.stagedLicensesDir, "LICENSES.chromium.html")} (missing, unreadable, or not a regular file)`,
  ]);
});

test("unreadable staged notices report paths without leaking filesystem error details", () => {
  const fs = {
    lstatSync: () => ({ isFile: () => true }),
    readFileSync: (): Buffer => { throw new Error("private filesystem detail"); },
  };
  assert.deepEqual(packagedElectronNoticeFailures({ resourcesDirs: ["/bundle"], stagedLicensesDir: "/staged" }, { fs }), [
    `${path.join("/staged", "LICENSE.electron.txt")} (missing, unreadable, or not a regular file)`,
    `${path.join("/staged", "LICENSES.chromium.html")} (missing, unreadable, or not a regular file)`,
  ]);
});
