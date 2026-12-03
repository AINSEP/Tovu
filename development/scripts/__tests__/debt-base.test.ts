import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { debtAtBase } from "../lib/debt-base.mjs";

test("debtAtBase reads the selected commit and fails on missing or malformed JSON", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "debt-base-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const commit = (name: string): void => {
    git(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", name]);
  };
  const file = "ledger.json";
  git(["init", "-q"]);
  writeFileSync(path.join(root, file), '{"base":true}');
  git(["add", file]);
  commit("base");
  const baseRef = git(["rev-parse", "HEAD"]).trim();

  writeFileSync(path.join(root, file), '{"head":true}');
  writeFileSync(path.join(root, "broken.json"), "{oops");
  git(["add", file, "broken.json"]);
  commit("head");
  writeFileSync(path.join(root, file), '{"workingTree":true}');

  assert.deepEqual(debtAtBase({ root, file }, { baseRef }), { base: true });
  assert.deepEqual(debtAtBase({ root, file }), { head: true });
  assert.throws(() => debtAtBase({ root, file: "broken.json" }, { baseRef }), /Cannot read debt file/);
  assert.throws(() => debtAtBase({ root, file: "broken.json" }), /Invalid JSON in debt file/);
  assert.throws(() => debtAtBase({ root, file }, { baseRef: "no-such-base" }), /Cannot resolve debt base/);
  assert.throws(() => debtAtBase({ root, file }, { baseRef: "0".repeat(40) }), /Cannot resolve debt base/);
});
