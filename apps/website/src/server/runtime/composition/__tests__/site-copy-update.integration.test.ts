import { readSiteCopyId } from "@jini-ai/devops/backup/site/share-preparation";
import assert from "node:assert/strict";
import test from "node:test";
import type { CopyImportView } from "#src/features/site-backup/site-copy";
import { readSiteDir } from "#src/platform/site-dir/read-site-dir";
import type { CopyRow } from "../site-copy-plan.js";
import { fixture } from "./site-copy.fixture.js";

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
  assert.equal(rows.get("post-3")?.label, "slug-3");
  assert.equal(rows.get("post-3")?.trash?.tool, "trash_item");
  assert.equal(rows.get("media")?.state, "there");
}

test("verified copy uses the gated publishing routes and keeps removals and local edits", async t => {
  const { h, deps, post, upload } = await fixture(t);
  const kernel = deps.contentKernel;
  assert.ok(kernel, "The fixture site must have a database");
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
  assert.ok(await read("post-3"), "An item removed from the copy must stay on this site");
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
  assert.ok(kernel, "The fixture site must have a database");
  const claimed = await readSiteCopyId({ directory: dir });
  assert.ok(claimed, "The archive must carry a shared identity");
  // Give the matching baseline to a publishing peer alone. A difference must now conflict.
  await kernel.run(db => db.updateTable("publish_content_baselines").set({ peer_principal_id: claimed })
    .where("entity_id", "=", "post-2").execute());
  const key = { workspaceId: deps.workspaceId, peerPrincipalId: claimed, entityType: "post", entityId: "post-2" };
  const peer = await deps.publishContentBaselineRepo.findOne(key);
  assert.ok(peer, "The matching baseline must exist under the claimed identity");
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
  assert.ok(interrupted, "The injected failure must interrupt one write");
  const read = (id: string) => deps.postRepo.findById({ workspaceId: deps.workspaceId, id });
  const written = await read(interrupted);
  assert.equal(written?.title, "Incoming");
  const retry = await post(route + "/plan");
  assert.equal(retry.lastRun.phase, "failed");
  const run = await deps.publishContentRunRepo.findById({ workspaceId: deps.workspaceId, id: retry.lastRun.id });
  assert.ok(run?.restorePointId, "The run must save a restore point");
  assert.ok(run.itemsJson?.includes(interrupted), "The run must record the interrupted item");
  await execute(post, bundleId, []);
  assert.equal((await read(interrupted))?.version, written?.version);
  assert.equal((await read("post-0"))?.title, "Incoming");
  assert.equal((await read("post-1"))?.title, "Incoming");
  assert.equal((await read("post-2"))?.title, "Title 2");
  assert.deepEqual(await repo.findOne(key), peer);
});

test("only the site being served is marked as the copy this session can update", async t => {
  const { upload, uploadHere, dir } = await fixture(t);
  const here: CopyImportView = await uploadHere();
  assert.deepEqual(here.choices, ["update", "new"]);
  assert.deepEqual(here.matches?.map(match => match.current), [true]);
  assert.equal(here.matches?.[0]?.siteId, readSiteDir({ dir }).meta.siteId);
  // A process serving no site, such as the desktop command, marks nothing.
  const elsewhere: CopyImportView = await upload();
  assert.equal(elsewhere.matches?.length, 1);
  assert.equal(elsewhere.matches?.[0]?.current, undefined);
});
