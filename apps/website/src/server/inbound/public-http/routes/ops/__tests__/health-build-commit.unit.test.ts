import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";

import { startTestServer } from "../../../../../__tests__/helpers/http-test-server.js";
import { registerReadyzRoute } from "../health.js";

test("readiness reports the full packaged commit when one is available", async (t) => {
  const productRoot = mkdtempSync(path.join(tmpdir(), "ready-build-"));
  t.after(() => rmSync(productRoot, { recursive: true, force: true }));
  const commit = "0abcdef1".repeat(5);
  const manifest = path.join(productRoot, "runtime-manifest.json");

  for (const [value, expected] of [[null, null], ["invalid", null], ["abc1234", null], [commit + "0", null], [commit, commit], ["A".repeat(64), "a".repeat(64)]]) {
    writeFileSync(manifest, JSON.stringify({ tovuSha: value }));
    const app = express();
    registerReadyzRoute({ app }, { productRoot });
    const response = await fetch(`${await startTestServer(app, t)}/readyz`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Build-Commit"), expected);
    assert.deepEqual(await response.json(), { ready: true });
  }
});

test("disk space is advisory even when full or unavailable", async t => {
  for (const bytes of [0, 123456, null]) {
    const app = express();
    registerReadyzRoute({ app }, { freeDiskBytes: async () => {
      if (bytes === null) throw new Error("volume unavailable");
      return bytes;
    } });
    const response = await fetch(`${await startTestServer(app, t)}/readyz`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Disk-Free-Bytes"), bytes === null ? null : String(bytes));
    assert.deepEqual(await response.json(), { ready: true });
  }
});
