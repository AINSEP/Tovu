import { readSiteCopyId } from "@jini-ai/devops/backup/site/share-preparation";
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
import type { CopyRow } from "../site-copy-plan.js";

async function fixture(t: test.TestContext) {
  const h = await importFixture(t);
  const { workspace } = h;
  const host = { workspaceId: readTemplate({ templateId: "starter" }).seed.workspace.id, workspace, savedKeys: { restore: leaveSavedKeysOut }, startSite: async () => ({ adminUrl: null, status: "stopped" }) };
  const backend = composeSiteImportBackend(host);
  async function upload(principalId: string) {
    const { archive } = await h.prepareProductionShare();
    const source = await backend.upload({ principalId, archive });
    return backend.importBackup({ principalId, source });
  }
  const first = await upload("local");
  const ready = await backend.completeOwner({ principalId: "local", importId: first.importId, adminPassword: OWNER_PASSWORD });
  const dir = workspace.registry({}).list({}).find(row => row.id === ready.newSiteId)?.path;
  assert.ok(dir);
  let store: { close(): Promise<void> } | undefined;
  t.after(async () => { await store?.close(); });
  const dbPath = resolveSiteDatabasePaths({ dir }, { workspace }).contentDbPath;
  const deps = await createSiteRouteDeps({}, { dbPath, overrides: {
    siteBinding: { dir, name: basename(dir), dirOverridden: true, switcherCompatible: false },
    onStoreOpened: ({ store: opened }) => { store = opened; },
  } });
  await deps.identityReady;
  const principalId = await deps.ownerPrincipalId;
  const updates = composeSiteImportBackend(host, { copyUpdates: preview => copyUpdatePorts(deps, dir, preview) });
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
  return { deps, h, post, dir, upload: () => upload(principalId) };
}

async function execute(post: Awaited<ReturnType<typeof fixture>>["post"], bundleId: string, overwriteEntityKeys: string[]) {
  const root = "publish-content/import/";
  const input = { bundleId, overwriteEntityKeys };
  const { planId, planHash } = await post(root + "plan", input);
  const { confirmationToken } = await post(root + "confirm", { planId, planHash });
  return post(root + "execute", { ...input, confirmationToken });
}

function checkPlan(preview: { rows: CopyRow[] }) {
  const rows = new Map<string, CopyRow>(preview.rows.map((row: CopyRow) => [row.entityId, row]));
  assert.equal(rows.get("added")?.state, "new");
  assert.equal(rows.get("post-0")?.state, "there");
  assert.equal(rows.get("post-1")?.state, "here");
  assert.equal(rows.get("post-2")?.state, "conflict");
  assert.equal(rows.get("post-3")?.state, "removed");
  assert.equal(rows.get("post-3")?.trash?.tool, "trash_item");
  assert.equal(rows.get("media")?.state, "there");
}

test("verified copy uses the gated publishing routes and keeps removals and local edits", async t => {
  const { h, deps, post, upload } = await fixture(t);
  const kernel = deps.contentKernel;
  assert.ok(kernel);
  await kernel.run(db => db.updateTable("posts").set({ title: "Mine" }).where("id", "in", ["post-1", "post-2"]).execute());
  h.db.$client.exec("UPDATE posts SET title = 'Theirs' WHERE id IN ('post-0','post-2')");
  h.db.$client.exec("DELETE FROM posts WHERE id = 'post-3'");
  h.db.$client.exec("UPDATE media SET caption = 'Morning'");
  h.db.$client.exec("INSERT INTO posts (id,workspace_id,title,slug,body_json,status,kind,updated_at,version) SELECT 'added',workspace_id,'Added','added',body_json,status,kind,updated_at,1 FROM posts WHERE id='post-0'");
  const incoming = await upload();
  const route = "site-imports/" + incoming.importId + "/update";
  const preview = await post(route + "/plan");
  assert.equal(preview.bundleId, undefined);
  checkPlan(preview);
  const read = (id: string) => deps.postRepo.findById({ workspaceId: deps.workspaceId, id });
  assert.equal((await read("post-0"))?.title, "Title 0");
  const staged = await post(route);
  await execute(post, staged.bundleId, []);
  assert.equal((await read("added"))?.title, "Added");
  assert.equal((await read("post-0"))?.title, "Theirs");
  assert.equal((await read("post-1"))?.title, "Mine");
  assert.equal((await read("post-2"))?.title, "Mine");
  assert.ok(await read("post-3"));
  assert.equal((await deps.mediaRepo.findById({ workspaceId: deps.workspaceId, id: "media" }))?.caption, "Morning");
  await execute(post, staged.bundleId, ["post:post-2"]);
  assert.equal((await read("post-2"))?.title, "Theirs");
  const repeated = await execute(post, staged.bundleId, []);
  assert.deepEqual(repeated.changeSetIds, []);
  const again = await post(route + "/plan");
  assert.equal(again.rows.find((row: CopyRow) => row.entityId === "post-2").state, "unchanged");
});

test("an archive claiming a peer ID cannot use its baseline, and a failed write can resume", async t => {
  const { deps, h, post, dir, upload } = await fixture(t);
  const kernel = deps.contentKernel;
  assert.ok(kernel);
  const claimed = await readSiteCopyId({ directory: dir });
  assert.ok(claimed);
  // Give the matching baseline to a publishing peer alone. A difference must now conflict.
  await kernel.run(db => db.updateTable("publish_content_baselines").set({ peer_principal_id: claimed })
    .where("entity_id", "=", "post-2").execute());
  const key = { workspaceId: deps.workspaceId, peerPrincipalId: claimed, entityType: "post", entityId: "post-2" };
  const peer = await deps.publishContentBaselineRepo.findOne(key);
  assert.ok(peer);
  h.db.$client.exec("UPDATE posts SET title = 'Incoming' WHERE id IN ('post-0','post-1','post-2')");
  const incoming = await upload();
  const route = "site-imports/" + incoming.importId + "/update";
  const { rows, bundleId } = await post(route);
  assert.equal(rows.find((row: CopyRow) => row.entityId === "post-2").state, "conflict");
  const input = { bundleId };
  const root = "publish-content/import/";
  const { planId, planHash, details } = await post(root + "plan", input);
  assert.equal(details.rows.find((row: CopyRow) => row.entityId === "post-2").outcome, "conflict");
  const { confirmationToken } = await post(root + "confirm", { planId, planHash });
  const repo = deps.publishContentBaselineRepo;
  const save = repo.upsert.bind(repo);
  let interrupted = "";
  const fault = t.mock.method(repo, "upsert", async (write: Parameters<typeof save>[0]) => {
    if (["post-0", "post-1"].includes(write.record.entityId)) {
      interrupted = write.record.entityId;
      throw new Error("Interrupted after content was saved");
    }
    return save(write);
  });
  await post(root + "execute", { ...input, confirmationToken }, 500);
  fault.mock.restore();
  assert.ok(interrupted);
  const read = (id: string) => deps.postRepo.findById({ workspaceId: deps.workspaceId, id });
  const written = await read(interrupted);
  assert.equal(written?.title, "Incoming");
  const retry = await post(route + "/plan");
  assert.equal(retry.lastRun.phase, "failed");
  const run = await deps.publishContentRunRepo.findById({ workspaceId: deps.workspaceId, id: retry.lastRun.id });
  assert.ok(run?.restorePointId);
  assert.ok(run.itemsJson?.includes(interrupted));
  await execute(post, bundleId, []);
  assert.equal((await read(interrupted))?.version, written?.version);
  assert.equal((await read("post-0"))?.title, "Incoming");
  assert.equal((await read("post-1"))?.title, "Incoming");
  assert.equal((await read("post-2"))?.title, "Title 2");
  assert.deepEqual(await repo.findOne(key), peer);
});
