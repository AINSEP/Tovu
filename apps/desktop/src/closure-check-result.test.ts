import test from "node:test";
import assert from "node:assert/strict";
import { closureCheckExitCode } from "./closure-check-result.ts";

// 0.1.34 mac-x64: the staged-closure audit hit its 120 s limit on the slow Intel runner and the build
// failed with no message at all, two minutes after "every file byte-identical to source".
test("a closure check killed by its time limit fails with a sentence naming the limit", () => {
  const lines: string[] = [];
  const code = closureCheckExitCode({ result: { status: null, signal: "SIGTERM", error: Object.assign(new Error("spawnSync node ETIMEDOUT"), { code: "ETIMEDOUT" }) }, timeoutMs: 600_000 },
    { writeError: (line) => lines.push(line) });
  assert.equal(code, 1);
  assert.deepEqual(lines, ["verify-package: the staged-closure check did not finish within 600 seconds and was stopped. Raise its limit in scripts/verify-package.ts or find what slowed it.\n"]);
});

test("a closure check killed by another signal names the signal", () => {
  const lines: string[] = [];
  assert.equal(closureCheckExitCode({ result: { status: null, signal: "SIGKILL" }, timeoutMs: 1 }, { writeError: (line) => lines.push(line) }), 1);
  assert.deepEqual(lines, ["verify-package: the staged-closure check was killed by SIGKILL.\n"]);
});

test("a finished closure check passes its own exit status through, silently", () => {
  const lines: string[] = [];
  assert.equal(closureCheckExitCode({ result: { status: 0, signal: null }, timeoutMs: 1 }, { writeError: (line) => lines.push(line) }), 0);
  assert.equal(closureCheckExitCode({ result: { status: 1, signal: null }, timeoutMs: 1 }, { writeError: (line) => lines.push(line) }), 1);
  assert.deepEqual(lines, []);
});

test("a missing child status uses the default stderr writer and names an unknown signal", (t) => {
  const lines: string[] = [];
  t.mock.method(process.stderr, "write", (line: unknown) => { lines.push(String(line)); return true; });
  assert.equal(closureCheckExitCode({ result: { status: null, signal: null }, timeoutMs: 9000 }), 1);
  assert.deepEqual(lines, ["verify-package: the staged-closure check was killed by an unknown signal.\n"]);
});
