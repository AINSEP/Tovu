import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import express from "express";
import { setPublicAssistantSettings } from "#src/assistant/public-assistant-settings";
import { deleteSiteAssistantCredential, setSiteAssistantCredential } from "#src/assistant/site-credential-store";
import { dispatchHttpRequest } from "#src/server/__tests__/helpers/in-process-http";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createRouteDeps } from "../../app.js";
import { createSiteAssistantModule } from "../site-assistant.js";
import type { SiteAssistantErrorLogEntry } from "#src/assistant/site/public-errors";

async function fixture({ t }: { t: TestContext }, _optional = {}) {
  const deps = createRouteDeps();
  await Promise.all([deps.identityReady, deps.siteTitleReady, deps.siteConsentReady, deps.assistantSettingsReady]);
  const callerPrincipalId = await deps.ownerPrincipalId;
  const writer = { settingsRepo: deps.settingsRepo, getEffective: deps.getEffective, set: deps.set,
    clock: deps.clock, ids: deps.idGen, principals: deps.principalRepo,
    authorize: async () => ({ allowed: true, reason: "test_grant" }) };
  const save = ({ model }: { model: string }, _options = {}) => setSiteAssistantCredential({
    repo: deps.siteAssistantCredentialRepo, sealer: deps.siteAssistantSecretSealer,
    keyring: deps.siteAssistantSecretKeyring, clock: deps.clock,
  }, { workspaceId: deps.workspaceId, apiKey: "private-key-canary", provider: "google", model, baseUrl: "https://private-endpoint.test" });
  const enable = ({ publicEnabled }: { publicEnabled: boolean }, _options = {}) => setPublicAssistantSettings(writer,
    { workspaceId: deps.workspaceId, callerPrincipalId, patch: { publicEnabled } });
  const app = express();
  const incidents: SiteAssistantErrorLogEntry[] = [];
  const module = createSiteAssistantModule({ deps: { ...deps, siteAssistantErrorLog: entry => incidents.push(entry) }, reporter: createRouteIncidentReporter().reporter },
    { env: { GEMINI_API_KEY: "private-env-key", TOVU_SITE_ASSISTANT_MODEL: "wrong-env-model" } });
  module.registerRoutes?.({ app });
  t.after(() => module.shutdown());
  const get = () => dispatchHttpRequest({ app, method: "GET", url: "/api/site-assistant/model" });
  return { deps, save, enable, get, incidents };
}

test("visitor model metadata shows only the saved model and follows later owner changes", async t => {
  const f = await fixture({ t });
  await f.save({ model: "gemini-3.8-flash" });
  await f.enable({ publicEnabled: true });
  const response = await f.get();
  assert.equal(response.status, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.deepEqual(JSON.parse(response.body), { model: "gemini-3.8-flash" });
  assert.doesNotMatch(response.body, /private-|wrong-env-model|provider|baseUrl|apiKey/);
  await f.save({ model: "owner-next-model" });
  assert.deepEqual(JSON.parse((await f.get()).body), { model: "owner-next-model" });
});

test("visitor model metadata disappears when disabled or the saved credential is removed", async t => {
  const f = await fixture({ t });
  await f.save({ model: "saved-model" });
  let response = await f.get();
  assert.equal(response.status, 404);
  assert.deepEqual(JSON.parse(response.body), { model: null });
  await f.enable({ publicEnabled: true });
  assert.equal((await f.get()).status, 200);
  await f.enable({ publicEnabled: false });
  assert.deepEqual(JSON.parse((await f.get()).body), { model: null });
  await f.enable({ publicEnabled: true });
  await deleteSiteAssistantCredential({ deps: { repo: f.deps.siteAssistantCredentialRepo, clock: f.deps.clock }, workspaceId: f.deps.workspaceId });
  response = await f.get();
  assert.equal(response.status, 404);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.deepEqual(JSON.parse(response.body), { model: null });
});

for (const missing of ['model', 'readable-key'] as const) {
  test(`visitor model metadata hides stale enabled state with no ${missing}`, async t => {
    const f = await fixture({ t });
    await f.save({ model: 'saved-model' });
    await f.enable({ publicEnabled: true });
    if (missing === 'model') await f.save({ model: ' ' });
    else {
      const row = await f.deps.siteAssistantCredentialRepo.findByWorkspaceId(f.deps.workspaceId);
      assert.ok(row?.sealed);
      await f.deps.siteAssistantCredentialRepo.upsert({ ...row, sealed: { ...row.sealed, keyId: 'missing-key' } });
    }
    const response = await f.get();
    assert.equal(response.status, 404);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(response.body), { model: null });
    assert.equal(f.incidents.length, missing === 'readable-key' ? 1 : 0);
  });
}

test('model metadata storage failures keep diagnostic details out of the response', async t => {
  const f = await fixture({ t });
  await f.save({ model: 'saved-model' });
  await f.enable({ publicEnabled: true });
  // A real repository boundary failure, leaving the settings/readiness code under test intact.
  f.deps.settingsRepo.getWorkspaceValue = async () => { throw new Error('private-storage-canary'); };
  const response = await f.get();
  assert.equal(response.status, 503);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(response.body), { model: null });
  assert.equal(f.incidents.length, 1);
  assert.match(f.incidents[0]!.diagnostic, /private-storage-canary/);
});
