import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { applySiteHttpBaseline } from "../site-http-baseline.js";

test("applies baseline headers and shares the request quota across routes", async (t) => {
  const app = express();
  let now = 0;
  applySiteHttpBaseline({ app, clock: { nowMs: () => now } }, { maxRequests: 1 });
  app.get("/", (_req, res) => { res.sendStatus(200); });
  app.get("/admin", (_req, res) => { res.sendStatus(200); });

  const baseUrl = await startTestServer(app, t);
  const first = await fetch(baseUrl);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("x-powered-by"), null);
  assert.equal(first.headers.get("x-content-type-options"), "nosniff");
  assert.equal(first.headers.get("referrer-policy"), "strict-origin-when-cross-origin");

  const limited = await fetch(`${baseUrl}/admin`, { headers: { "X-Forwarded-For": "192.0.2.1" } });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(limited.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await limited.json()).code, "RATE_LIMIT_EXCEEDED");

  now += 60_000;
  assert.equal((await fetch(`${baseUrl}/admin`)).status, 200);
});
