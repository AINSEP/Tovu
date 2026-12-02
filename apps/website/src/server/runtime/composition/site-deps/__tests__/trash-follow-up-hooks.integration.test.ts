import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import { createHash } from "node:crypto";
import { uploadMedia } from "@jini-ai/cms/media";
import { buildWidgetInstanceFieldsJson, createWidgetInstance, parseWidgetInstancePayload } from "@jini-ai/cms/widgets";
import { buildWidgetsDeps } from "#src/features/widgets/deps";
import { bootSite, isolateSiteEnvironment, outboxRows, removeSiteDir, type FixtureSite } from "../../__tests__/form-delivery-vertical-slice.fixture.js";

/**
 * @file The follow-up hooks `composeTrashFollowUpHooks` (`site-deps/trash-follow-up-hooks.ts`) binds
 * to the assembled SQLite composition, driven through its own `deps.trash`: a widget the old delete
 * ladder left as `trash` is adopted into the Trash on the next boot, and restoring it runs the
 * widget `afterUnhide` hook, which puts its payload back to `active`; a form submission whose
 * attachment row is already gone purges cleanly (the removal skips a missing asset).
 * Sibling coverage: `composition/__tests__/form-file-cleanup.integration.test.ts` (private/public attachment purge).
 */

const AT = "2030-01-01T00:00:00.000Z";
let site: FixtureSite;
let dir: string;
let home: string;
let restoreEnv: () => void;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-trash-follow-ups-"));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-trash-follow-ups-home-"));
  restoreEnv = isolateSiteEnvironment({ home });
  site = await bootSite({ dir });
});

after(async () => {
  await site?.close();
  restoreEnv();
  await removeSiteDir({ dir });
  fs.rmSync(home, { recursive: true, force: true });
});

async function trashItemId(required: { entityType: string; entityId: string }): Promise<string> {
  const page = await site.deps.trash.list({ workspaceId: site.deps.workspaceId, now: AT, limit: 50 }, { entityTypes: [required.entityType] });
  const item = page.items.find(row => row.entityId === required.entityId);
  assert.ok(item, `${required.entityType} ${required.entityId} is in Trash`);
  return item.id;
}

test("an adopted legacy-trash widget comes back from Trash with its payload status set to active", async () => {
  const workspaceId = site.deps.workspaceId;
  const { instance } = await createWidgetInstance({ deps: buildWidgetsDeps(site.deps),
    input: { workspaceId, actor: { principalId: await site.deps.ownerPrincipalId, kind: "user" }, widgetType: "text", title: "Old note", config: { body: "old body" } } });
  const legacy = JSON.stringify(buildWidgetInstanceFieldsJson({ payload: { widgetType: "text", config: { body: "old body" }, status: "trash" } }));
  await site.kernel.run(db => sql`UPDATE entries SET fields_json = ${legacy} WHERE id = ${instance.id}`.execute(db));
  // The next boot's one-time adoption moves the legacy widget into the Trash (prior marker "active").
  await site.close();
  site = await bootSite({ dir });
  const readStatus = async () => {
    const [row] = (await site.kernel.run(db => sql<{ fields_json: string }>`SELECT fields_json FROM entries WHERE id = ${instance.id}`.execute(db))).rows;
    assert.ok(row);
    return parseWidgetInstancePayload({ fieldsJson: JSON.parse(row.fields_json) }).status;
  };
  assert.equal(await readStatus(), "trash", "adoption leaves the payload untouched");
  assert.equal(await site.deps.trash.restore({ workspaceId, entityType: "widget", entityId: instance.id, at: AT }), "restored");
  assert.equal(await readStatus(), "active");
});

test("a form submission whose attachment row is already gone is purged: the removal skips the missing asset", async () => {
  const { deps } = site;
  const workspaceId = deps.workspaceId;
  await deps.formDefinitionRepo.create({ id: "gone-form", workspaceId, name: "Files", slug: "gone-files", status: "active", version: 1,
    createdAt: AT, updatedAt: AT, fields: [], notify: { enabled: false, recipients: [] } });
  await deps.formSubmissionRepo.create({ workspaceId, id: "gone-submission", formDefinitionId: "gone-form",
    data: { photo: { mediaId: "no-such-media", filename: "photo.png", contentType: "image/png", byteSize: 8 } }, sourceIp: null, submittedAt: AT });
  const hidden = await deps.trash.trash({ workspaceId, entityType: "form_submission", entityId: "gone-submission", actor: { principalId: "owner" }, display: { title: "Files" }, at: AT, expectedVersion: null });
  assert.equal(hidden.ok, true);
  const rows = async () => Number((await site.kernel.run(db => sql<{ n: number }>`SELECT count(*) AS n FROM form_submissions WHERE id = 'gone-submission'`.execute(db))).rows[0]!.n);
  assert.equal(await rows(), 1, "the trashed submission row is still there before purge");
  const report = await deps.trash.purgeSelected({ workspaceId, ids: [await trashItemId({ entityType: "form_submission", entityId: "gone-submission" })], actor: { principalId: "owner" }, authorizeItem: async () => true });
  assert.deepEqual(report.results.map(row => row.outcome), ["purged"]);
  assert.equal(await rows(), 0);
});

test("purging a trashed form scrubs the delivery jobs planned under that form id: answers blanked, unfinished job failed", async () => {
  const { deps } = site;
  const workspaceId = deps.workspaceId;
  await deps.formDefinitionRepo.create({ id: "scrub-form", workspaceId, name: "Scrub", slug: "scrub-form", status: "active", version: 1,
    createdAt: AT, updatedAt: AT, fields: [], notify: { enabled: false, recipients: [] } });
  // The plan is keyed to a submission id that has no row of its own, so only the form-keyed scrub
  // (purged: { formId }) can reach this job; a submission-keyed scrub would miss it.
  const event = { id: "scrub-job", name: "form.delivery.job", occurredAt: AT, aggregateId: "plan-only-sub", workspaceId,
    payload: { binding: { bindingId: "b-1", adapterId: "a-1" }, snapshot: { submission: { answers: { email: "a@b.c" } } } } };
  await site.kernel.run(async db => {
    await sql`INSERT INTO form_delivery_plans (workspace_id, submission_id, form_id) VALUES (${workspaceId}, 'plan-only-sub', 'scrub-form')`.execute(db);
    // A far-future next attempt keeps the outbox worker from claiming the job during the test.
    await sql`INSERT INTO outbox_events (id, workspace_id, event_json, status, attempts, next_attempt_at, last_error, created_at)
      VALUES ('scrub-job', ${workspaceId}, ${JSON.stringify(event)}, 'pending', 0, '2999-01-01T00:00:00.000Z', NULL, ${AT})`.execute(db);
    await sql`INSERT INTO form_delivery_jobs (job_id, workspace_id, submission_id, binding_id, adapter_id) VALUES ('scrub-job', ${workspaceId}, 'plan-only-sub', 'b-1', 'a-1')`.execute(db);
  });
  const job = async () => {
    const [row] = (await site.kernel.run(db => sql<{ status: string; last_error: string | null; event_json: string }>`SELECT status, last_error, event_json FROM outbox_events WHERE id = 'scrub-job'`.execute(db))).rows;
    assert.ok(row, "the delivery job row exists");
    const parsed = JSON.parse(row.event_json) as typeof event;
    return { status: row.status, lastError: row.last_error, answers: parsed.payload.snapshot.submission.answers };
  };
  assert.deepEqual(await job(), { status: "pending", lastError: null, answers: { email: "a@b.c" } });
  const hidden = await deps.trash.trash({ workspaceId, entityType: "form", entityId: "scrub-form", actor: { principalId: "owner" }, display: { title: "Scrub" }, at: AT, expectedVersion: null });
  assert.equal(hidden.ok, true);
  const report = await deps.trash.purgeSelected({ workspaceId, ids: [await trashItemId({ entityType: "form", entityId: "scrub-form" })], actor: { principalId: "owner" }, authorizeItem: async () => true });
  assert.deepEqual(report.results.map(row => row.outcome), ["purged"]);
  assert.deepEqual(await job(), { status: "failed", lastError: "delivery-failed", answers: {} });
});

test("purging two private attachments sharing bytes removes both owners before tombstoning their shared blob", async () => {
  const { deps } = site;
  const workspaceId = deps.workspaceId;
  await deps.formDefinitionRepo.create({ id: "shared-files-form", workspaceId, name: "Shared files", slug: "shared-files",
    status: "active", version: 1, createdAt: AT, updatedAt: AT, fields: [], notify: { enabled: false, recipients: [] } });
  const uploads: Array<Awaited<ReturnType<typeof uploadMedia>>> = [];
  for (const filename of ["first-private.png", "second-private.png"]) {
    uploads.push(await uploadMedia({ deps: { mediaRepo: deps.mediaRepo, blobRepo: deps.assetBlobRepo,
      renditionRepo: deps.assetRenditionRepo, blobStore: deps.blobStore, clock: deps.clock, idGen: deps.idGen, createHash },
      input: { workspaceId, filename, contentType: "image/png", bytes: Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
        createdByPrincipal: "owner", access: "private" } }));
  }
  const [first, second] = uploads.map(upload => upload.media);
  assert.ok(first);
  assert.ok(second);
  assert.notEqual(first.id, second.id);
  assert.equal(first.source.sha256, second.source.sha256);
  const blob = () => deps.assetBlobRepo.findByHash({ workspaceId, sha256: first.source.sha256 });
  assert.equal((await blob())?.status, "active");
  await deps.formSubmissionRepo.create({ workspaceId, id: "shared-files-submission", formDefinitionId: "shared-files-form",
    data: { first: { mediaId: first.id, filename: "first.png", contentType: "image/png", byteSize: 8 },
      second: { mediaId: second.id, filename: "second.png", contentType: "image/png", byteSize: 8 } }, sourceIp: null, submittedAt: AT });
  assert.equal((await deps.trash.trash({ workspaceId, entityType: "form_submission", entityId: "shared-files-submission",
    actor: { principalId: "owner" }, display: { title: "Shared files" }, at: AT, expectedVersion: null })).ok, true);
  const report = await deps.trash.purgeSelected({ workspaceId,
    ids: [await trashItemId({ entityType: "form_submission", entityId: "shared-files-submission" })],
    actor: { principalId: "owner" }, authorizeItem: async () => true });
  assert.deepEqual(report.results.map(row => row.outcome), ["purged"]);
  assert.equal(await deps.mediaRepo.findById({ workspaceId, id: first.id }), null);
  assert.equal(await deps.mediaRepo.findById({ workspaceId, id: second.id }), null);
  assert.equal((await blob())?.status, "tombstoned");
  const cleanup = (await outboxRows({ kernel: site.kernel })).filter(row => row.event.name === "form.attachment.cleanup"
    && [first.id, second.id].includes(row.event.aggregateId ?? ""));
  assert.deepEqual(cleanup.map(row => row.event.aggregateId).sort(), [first.id, second.id].sort());
});
