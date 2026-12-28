import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";

import { waitForHttpReady } from "../helpers/spawned-serve-readiness.js";

/**
 * @file The readiness budget the site-key boot cases rely on. The booted site-key cases themselves
 * (mint, refuse, key-only meta) share servers with other cases in `serve-command.integration.test.ts`.
 */

const WORKER_COVERAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-serve-site-key-worker-coverage-"));
after(() => fs.rmSync(WORKER_COVERAGE_DIR, { recursive: true, force: true }));

test("site-key boot accepts a healthy response after 20 seconds on a busy CI runner", async t => {
  t.mock.method(os, "availableParallelism", () => 4);
  t.mock.method(os, "loadavg", () => [4, 4, 4]);
  let elapsed = 0;
  t.mock.method(Date, "now", () => elapsed);
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    if (elapsed === 0) {
      elapsed = 30_000;
      throw new Error("The site is still starting.");
    }
    return new Response("ready");
  });
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    env: childProcessCoverageEnv(WORKER_COVERAGE_DIR, { onlyWhenParentCollects: true }),
  });
  t.after(() => { child.kill(); });
  await waitForHttpReady({ port: 31234, child });
  assert.equal(fetchMock.mock.callCount(), 2);
});
