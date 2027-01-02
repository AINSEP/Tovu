import { readTemplate } from "#src/platform/site-dir/read-template";
import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import { basename } from "node:path";
import { leaveSavedKeysOut } from "@jini-ai/devops/backup/site/saved-keys";
import { importFixture, OWNER_PASSWORD } from "#src/features/site-backup/__tests__/import.fixture";
import { resolveSiteDatabasePaths } from "#src/platform/site-dir/site-databases";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { routeApp } from "#src/server/inbound/admin-http/routes/publish-content/__tests__/route-fixture";
import { registerAdminSiteImportRoutes } from "../http-app/mount-admin-system.js";
import { registerPublishContentImportRoutes } from "../modules/publish-content-import.js";
import { composeSiteImportBackend } from "../site-import-backend.js";
import { copyUpdatePorts } from "../site-copy-update.js";
import { createSiteRouteDeps } from "../deps.js";

export async function fixture(t: test.TestContext) {
  const h = await importFixture(t);
  const { workspace } = h;
  const host = { workspaceId: readTemplate({ templateId: "starter" }).seed.workspace.id, workspace, savedKeys: { restore: leaveSavedKeysOut }, startSite: async () => ({ adminUrl: null, status: "stopped" }) };
  const backend = composeSiteImportBackend(host);
  async function upload(principalId: string, target = backend) {
    const { archive } = await h.prepareProductionShare();
    const source = await target.upload({ principalId, archive });
    return target.importBackup({ principalId, source });
  }
  const first = await upload("local");
  const ready = await backend.completeOwner({ principalId: "local", importId: first.importId, adminPassword: OWNER_PASSWORD });
  const dir = workspace.registry({}).list({}).find(row => row.id === ready.newSiteId)?.path;
  assert.ok(dir, "The fixture must have a site folder");
  let store: { close(): Promise<void> } | undefined;
  t.after(async () => { await store?.close(); });
  const dbPath = resolveSiteDatabasePaths({ dir }, { workspace }).contentDbPath;
  const deps = await createSiteRouteDeps({}, { dbPath, overrides: {
    siteBinding: { dir, name: basename(dir), dirOverridden: true, switcherCompatible: false },
    onStoreOpened: ({ store: opened }) => { store = opened; },
  } });
  await deps.identityReady;
  const principalId = await deps.ownerPrincipalId;
  const updates = composeSiteImportBackend(host, { servedDir: dir, copyUpdates: preview => copyUpdatePorts(deps, dir, preview) });
  deps.siteImportBackend = updates;
  const app = routeApp(({ app, errors }) => {
    registerAdminSiteImportRoutes({ app, errors, deps });
    registerPublishContentImportRoutes({ app, errors, deps });
  }, deps);
  const base = await startTestServer(app, t);
  async function post(route: string, data = {}, expected?: number) {
    const response = await fetch(base + "/api/admin/v1/workspaces/" + deps.workspaceId + "/" + route, {
      method: "POST", headers: { origin: base, "content-type": "application/json", "x-principal": principalId },
      body: JSON.stringify(data),
    });
    const body = await response.json();
    if (expected) assert.equal(response.status, expected, JSON.stringify(body));
    else assert.ok(response.ok, route + " " + JSON.stringify(body));
    return body;
  }
  return { deps, h, post, dir, upload: () => upload(principalId), uploadHere: () => upload(principalId, updates) };
}
