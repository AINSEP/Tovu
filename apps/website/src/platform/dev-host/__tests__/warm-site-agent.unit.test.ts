import assert from "node:assert/strict";
import test from "node:test";
import express from "express";

import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { warmSiteServerForAgent } from "../warm-site-agent.js";

test("each missing part of the dev warm channel disables the agent capability", () => {
  const configured = {
    TOVU_DEV_WARM_SITES: "1",
    TOVU_DEV_WARM_CONTROL_TOKEN: "fixture-control",
    TOVU_DEV_WARM_HOST_URL: "http://127.0.0.1:3180",
    TOVU_DISABLE_DEV_TLS: "1",
  };
  for (const env of [
    { ...configured, TOVU_DEV_WARM_SITES: "true" },
    { ...configured, TOVU_DEV_WARM_CONTROL_TOKEN: "" },
    { ...configured, TOVU_DEV_WARM_HOST_URL: "" },
  ]) {
    assert.equal(warmSiteServerForAgent({}, { env }), undefined);
  }
});

test("the agent sends an authenticated local start request and maps the host's success and refusal replies", async t => {
  const app = express();
  const requested: unknown[] = [];
  app.post("/internal/dev-warm-site", express.json(), (req, res) => {
    if (req.get("x-tovu-warm-control") !== "fixture-control") {
      res.status(403).json({ code: "BAD_FIXTURE_TOKEN" });
      return;
    }
    requested.push(req.body);
    switch (req.body?.name) {
      case "ready": res.json({ url: "http://localhost:3142/admin/" }); break;
      case "busy": res.status(409).json({ code: "SITE_LIMIT", url: "http://localhost:3143/admin/" }); break;
      case "malformed": res.json({ url: 3144, code: 7 }); break;
      default: res.status(400).json({ code: "BAD_FIXTURE_REQUEST" });
    }
  });
  const warm = warmSiteServerForAgent({}, { env: {
    TOVU_DEV_WARM_SITES: "1", TOVU_DISABLE_DEV_TLS: "1",
    TOVU_DEV_WARM_CONTROL_TOKEN: "fixture-control", TOVU_DEV_WARM_HOST_URL: await startTestServer(app, t),
  } });
  assert.ok(warm, "all required channel settings are present");
  assert.equal(await warm({ name: "ready" }), "http://localhost:3142/admin/");
  await assert.rejects(warm({ name: "busy" }), { name: "LocalSiteError", code: "SITE_LIMIT", message: "SITE_LIMIT" });
  await assert.rejects(warm({ name: "malformed" }), { name: "LocalSiteError", code: "SITE_START_FAILED", message: "SITE_START_FAILED" });
  await assert.rejects(warm({ name: "unknown" }), { name: "LocalSiteError", code: "BAD_FIXTURE_REQUEST", message: "BAD_FIXTURE_REQUEST" });
  assert.equal(await warm({ name: "ready" }), "http://localhost:3142/admin/");
  assert.deepEqual(requested, [{ name: "ready" }, { name: "busy" }, { name: "malformed" }, { name: "unknown" }, { name: "ready" }]);
});

test("the default process environment enables a configured channel and disables it when switched off", async t => {
  const keys = ["TOVU_DEV_WARM_SITES", "TOVU_DEV_WARM_CONTROL_TOKEN", "TOVU_DEV_WARM_HOST_URL", "TOVU_DISABLE_DEV_TLS"] as const;
  const previous = keys.map(key => [key, process.env[key]] as const);
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const app = express();
  const requested: unknown[] = [];
  app.post("/internal/dev-warm-site", express.json(), (req, res) => {
    assert.equal(req.get("x-tovu-warm-control"), "ambient-token");
    requested.push(req.body);
    res.json({ url: "http://localhost:3142/admin/" });
  });
  process.env.TOVU_DEV_WARM_SITES = "1";
  process.env.TOVU_DEV_WARM_CONTROL_TOKEN = "ambient-token";
  process.env.TOVU_DEV_WARM_HOST_URL = await startTestServer(app, t);
  process.env.TOVU_DISABLE_DEV_TLS = "1";
  const warm = warmSiteServerForAgent({});
  assert.ok(warm);
  assert.equal(await warm({ name: "ambient-site" }), "http://localhost:3142/admin/");
  assert.deepEqual(requested, [{ name: "ambient-site" }]);
  process.env.TOVU_DEV_WARM_SITES = "0";
  assert.equal(warmSiteServerForAgent({}), undefined);
  delete process.env.TOVU_DEV_WARM_SITES;
  assert.equal(warmSiteServerForAgent({}), undefined);
});
