import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

test("a real uncaught exception writes one redacted incident and exits despite a hung drain", async () => {
  const fixture = fileURLToPath(new URL("../fixtures/unhandled-rejection-child.ts", import.meta.url));
  await assert.rejects(
    promisify(execFile)(process.execPath, ["--import", "tsx", fixture, "--fatal"], { timeout: 10_000 }),
    (error: Error & { code?: number; stderr?: string }) => {
      assert.equal(error.code, 1);
      assert.equal((error.stderr?.match(/\[incident\]/g) ?? []).length, 1);
      assert.match(error.stderr ?? "", /ERR-[0-9A-F-]+/);
      assert.doesNotMatch(error.stderr ?? "", /private-fatal-canary/);
      return true;
    },
  );
});
