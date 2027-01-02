import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { registerAutomaticBackups } from "#src/server/inbound/admin-http/routes/system/automatic-backups";
import type { RouteDeps } from "#src/server/routes/types";
import { temporary } from "../archive.js";

test("workspace routes require authorization, persist a valid rule and expose no live restore", async t => {
  await temporary(async siteDir => {
    let allowed = false;
    const deps = { workspaceId: "ws", authorize: async () => ({ allowed, reason: "test" }), siteBackupSources: { siteDir } } as unknown as RouteDeps;
    const app = express();
    app.use(express.json());
    app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; res.locals.authCredentialKind = "session"; next(); });
    registerAutomaticBackups({ app, deps, errors: createRouteIncidentReporter().errors });
    const base = await startTestServer(app, t);
    const url = base + "/api/admin/v1/workspaces/ws/site-backups/automatic";
    const put = (input: unknown) => fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
    const rule = { frequency: "daily", hourly: 1, daily: 2, monthly: 1, secondCopy: false };
    assert.equal((await put(rule)).status, 403);
    allowed = true;
    assert.equal((await (await fetch(url)).json()).state, "off");
    assert.equal((await put({})).status, 400);
    assert.equal((await put(rule)).status, 200);
    assert.deepEqual((await (await fetch(url)).json()).policy, rule);
    assert.equal((await (await fetch(url + "/verify", { method: "POST" })).json()).state, "empty");
    assert.equal((await fetch(url + "/restore", { method: "POST" })).status, 404);
  });
});
