import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { applySiteHttpBaseline } from "../site-http-baseline.js";

test("applies baseline headers", async (t) => {
  const app = express();
  applySiteHttpBaseline({ app });
  app.get("/", (_req, res) => { res.sendStatus(200); });

  const response = await fetch(await startTestServer(app, t));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-powered-by"), null);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
});

test("does not refuse many requests in one window", async (t) => {
  const app = express();
  applySiteHttpBaseline({ app });
  app.get("/", (_req, res) => { res.sendStatus(200); });
  const baseUrl = await startTestServer(app, t);

  // More than the former site-wide ceiling of 1200 per minute, from one client.
  const statuses = new Set<number>();
  for (let batch = 0; batch < 26; batch += 1) {
    const responses = await Promise.all(Array.from({ length: 50 }, () => fetch(baseUrl)));
    for (const response of responses) {
      statuses.add(response.status);
      await response.arrayBuffer();
    }
  }
  assert.deepEqual([...statuses], [200]);
});
