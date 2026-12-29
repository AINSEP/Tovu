import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../diagnose-jini-typecheck-failure.mjs", import.meta.url));

test("published typecheck rejects a missing exit status even when the other check passed", () => {
  const result = spawnSync(process.execPath, [script, "", "root.log", "0", "admin.log"], { encoding: "utf8" });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /root\.log.*missing exit status/);
});

test("published typecheck accepts two explicitly successful statuses", () => {
  const result = spawnSync(process.execPath, [script, "0", "root.log", "0", "admin.log"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});
