import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import express from "express";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import test from "node:test";
import assert from "node:assert/strict";
import { createContributionRegistry } from "@jini-ai/core";
import { SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { createAdminCommandSurface } from "#src/assistant/admin-command-surface";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";
import type { ToolContributor, DerivedToolContributor } from "#src/assistant/index";
import { createRouteDeps } from "../../app.js";
import { installFirstPartyToolContributors } from "../../tool-catalog-manifest.js";
import { registerUpdateCard, requestUpdateCard } from "#src/server/inbound/admin-http/routes/system/update-card";
import { hostedRuntime } from "#src/features/site-update/hosted-runtime";
import { temporary } from "#src/features/site-backup/automatic/archive";
import { setTimeout as delay } from "node:timers/promises";

test("the admin executor parks the hosted update until the owner redeems its actual card", async t => {
  await temporary(async root => {
    const contributions = {
      contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor }) => contribution.domain }),
      derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor }) => contribution.domain }),
    };
    installFirstPartyToolContributors({ contributions });
    const deps = createRouteDeps();
    let backups = 0;
    const runtime = hostedRuntime({
      root, check: { runningVersion: async () => "1.0.0", feed: { latestRelease: async () => ({ version: "1.1.0", notes: "Release" }) }, ids: deps.idGen },
      lock: { withLock: ({ run }) => run() },
      provider: { destination: "host", healthy: async () => false, deploy: async () => true },
      plan: async (fromVersion, toVersion, notes) => ({ fromVersion, toVersion, notes, revision: "new", previous: "old", migrations: [], notesUrl: "https://example.org", restart: "site", destination: "host" }),
      capture: async () => { backups++; return { backupId: "copy", artifactRef: "private" }; },
      rehearse: async () => ({ status: "ok" }),
    });
    const surface = createAdminCommandSurface(Object.assign(deps, { reporter: testToolReporter(), ownerPrincipalId: Promise.resolve("owner"),
      siteUpdateRuntime: runtime, authorize: async () => ({ allowed: true, reason: "matched" }) }), { contributions });
    const app = express();
    app.use(express.json());
    app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; res.locals.authCredentialKind = "session"; next(); });
    registerUpdateCard({ app, errors: createRouteIncidentReporter().errors, deps: { ...deps, adminAssistantEnabled: true },
      execute: (call, options) => surface.executor.execute(call, options) });
    const base = await startTestServer(app, t);
    const request = (body: object) => fetch(base + "/api/admin/v1/workspaces/" + deps.workspaceId + "/system/site-update/request", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    assert.equal((await request({ toVersion: "1.1.0", approved: true })).status, 400);
    const response = await (await request({ toVersion: "1.1.0" })).json();
    assert.equal(backups, 0);
    assert.equal((response as { state: string }).state, "approval");
    const html = (response as { surface: { payload: { resource: { resource: { text: string } } } } }).surface.payload.resource.resource.text;
    const match = html.match(/var PLAN = (.+);/);
    assert.ok(match, "The card must carry its plan");
    const params = JSON.parse(match[1]).confirm.params;
    const exchangeId = params[SURFACE_EXCHANGE_ID_PARAM];
    const deliver = (principalId: string) => surface.surfaceExchanges.deliver({ exchangeId, principalId, params }, { toolId: "site_update_apply" });
    assert.equal(deliver("other").ok, false);
    assert.equal(backups, 0);
    assert.equal(deliver("owner").ok, true);
    for (let n = 0; n < 100 && !(await runtime.readLastAttempt({})); n++) await delay(10);
    assert.equal(backups, 1);
    assert.equal((await runtime.readLastAttempt({}))?.status, "updating");
  });
});

test("failed card requests report the cause alongside manual steps", async () => {
  const failure = new Error("executor unavailable");
  const errors: unknown[] = [];
  const result = await requestUpdateCard(async () => { throw failure; }, "owner", "2", error => errors.push(error));
  assert.ok("steps" in result && result.steps, "A failed card request must give manual steps");
  assert.deepEqual(errors, [failure]);
});
