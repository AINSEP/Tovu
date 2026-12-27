import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(new URL("../run-ci-checks.mjs", import.meta.url));

test("the CI check runner reports failures and still runs subsequent checks", () => {
  const result = spawnSync(process.execPath, [runner, 'node -e "process.exit(7)"',
    'node -e "console.log(40 + 2)"', 'node -e "process.exit(9)"'], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^42$/m);
  assert.match(result.stderr, /exit 7/);
  assert.match(result.stderr, /exit 9/);
});
