import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";

test("SIGTERM aborts an import read from default stdin before owner completion or a success reply", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(path.join(tmpdir(), "tovu-import-signal-"));
  await mkdir(path.join(home, "Documents"));
  const loader = createRequire(import.meta.url).resolve("tsx");
  const child = spawn(process.execPath, ["--import", loader, path.resolve(import.meta.dirname, "../fixtures/import-local-signal.ts"), home], {
    env: childProcessCoverageEnv(path.join(home, "child-coverage")), stdio: "pipe",
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "close");
      child.kill("SIGKILL");
      await closed;
    }
    await rm(home, { recursive: true, force: true });
  });
  let stdout = "", stderr = "", signalled = false;
  child.stdout.on("data", chunk => { stdout += String(chunk); });
  child.stderr.on("data", chunk => {
    stderr += String(chunk);
    if (!signalled && stderr.includes("import-started\n")) {
      signalled = true;
      child.kill("SIGTERM");
    }
  });
  const exited = once(child, "close");
  child.stdin.write('{"url":"https://share.fixture.test/site.tovu.zip"}\n');
  assert.deepEqual(await exited, [0, null], stderr);
  assert.equal(signalled, true);
  assert.equal(child.stdin.writableEnded, false, "stdin stayed open, so EOF did not cause the abort");
  assert.equal(stdout, "");
  const result = stderr.split("\n").find(line => line.startsWith("result:"));
  assert.ok(result, stderr);
  assert.deepEqual(JSON.parse(result.slice("result:".length)), { name: "ValidationError",
    message: "The import was stopped. No website was created.", aborted: true, sites: [],
  });
});
