import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import { bootAuthenticated } from "../helpers/http-test-server.js";

import express from "express";

import { createRouteDeps } from "../../runtime/composition/app.js";
import { registerAuthRoutes, requireAdminSession } from "../../inbound/admin-http/dev-auth.js";
import { registerAdminFormsCreateRoute } from "#src/server/runtime/composition/modules/forms-admin";
import { registerAdminFormsDeleteSubmissionRoute } from "#src/server/runtime/composition/modules/forms-admin";
import { registerAdminFormsGetSubmissionRoute } from "../../runtime/composition/modules/forms-admin.js";
import { registerAdminFormsListSubmissionsRoute } from "../../runtime/composition/modules/forms-admin.js";
import { createTrashModule } from "../../runtime/composition/modules/trash.js";
import type { RouteDeps } from "../../routes/types.js";

/**
 * @file Route-level tests for the admin `forms` submissions surface (SPEC-010 REQ-13/14, AC-19/20,
 * EC-08, behavior.spec.md §2.1). Submissions list is newest-first, get returns full field values,
 * delete permanently removes a submission (404s + disappears from list), empty-list state.
 */
function buildTestApp(): { app: express.Express; deps: RouteDeps } {
  const deps: RouteDeps = createRouteDeps();
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));

  registerAdminFormsCreateRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminFormsListSubmissionsRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminFormsGetSubmissionRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminFormsDeleteSubmissionRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  createTrashModule(deps).registerRoutes?.({ errors: createRouteIncidentReporter().errors, app });
  return { app, deps };
}

async function createDefinition(baseUrl: string, cookie: string, slug: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/forms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "Contact", slug, fields: [{ id: "name", label: "Name", type: "text", required: true }] }),
  });
  const { data } = (await res.json()) as { data: { id: string } };
  return data.id;
}

test("admin forms submissions: EC-08 — an empty list is a valid 200, not an error", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const formId = await createDefinition(baseUrl, cookie, "empty-form");

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${formId}/submissions`, {
    headers: { cookie },
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { data: unknown[]; nextCursor: string | null };
  assert.deepEqual(body.data, []);
  assert.equal(body.nextCursor, null);
  void deps;
});

test("admin forms submissions: AC-19/behavior.spec.md §2.1 — list is newest-first", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const formId = await createDefinition(baseUrl, cookie, "ordered-form");

  await deps.formSubmissionRepo.create({
    id: "sub-old",
    workspaceId: deps.workspaceId,
    formDefinitionId: formId,
    data: { name: "Old" },
    sourceIp: "1.1.1.1",
    submittedAt: "2026-07-13T00:00:00.000Z",
  });
  await deps.formSubmissionRepo.create({
    id: "sub-new",
    workspaceId: deps.workspaceId,
    formDefinitionId: formId,
    data: { name: "New" },
    sourceIp: "1.1.1.1",
    submittedAt: "2026-07-13T00:05:00.000Z",
  });

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${formId}/submissions`, {
    headers: { cookie },
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { data: Array<{ id: string }> };
  assert.deepEqual(body.data.map((s) => s.id), ["sub-new", "sub-old"]);
});

test("admin forms submissions: AC-15 — get returns full field values, form definition id, source IP, and timestamp", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const formId = await createDefinition(baseUrl, cookie, "get-form");

  await deps.formSubmissionRepo.create({
    id: "sub-1",
    workspaceId: deps.workspaceId,
    formDefinitionId: formId,
    data: { name: "Ada" },
    sourceIp: "9.9.9.9",
    submittedAt: "2026-07-13T00:00:00.000Z",
  });

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${formId}/submissions/sub-1`, {
    headers: { cookie },
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { data: { formDefinitionId: string; data: unknown; sourceIp: string; submittedAt: string } };
  assert.equal(body.data.formDefinitionId, formId);
  assert.deepEqual(body.data.data, { name: "Ada" });
  assert.equal(body.data.sourceIp, "9.9.9.9");
  assert.equal(body.data.submittedAt, "2026-07-13T00:00:00.000Z");
});

test("admin forms submissions: unknown submission id returns FORMS_SUBMISSION_NOT_FOUND", async (t) => {
  const { app, deps: _deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const formId = await createDefinition(baseUrl, cookie, "notfound-form");

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${formId}/submissions/nope`, {
    headers: { cookie },
  });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "FORMS_SUBMISSION_NOT_FOUND");
});

test("admin forms submissions: a submission that belongs to a DIFFERENT form 404s with FORMS_SUBMISSION_NOT_FOUND on both get and delete — the id is real, just scoped to the wrong definition", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const ownFormId = await createDefinition(baseUrl, cookie, "cross-form-owner");
  const otherFormId = await createDefinition(baseUrl, cookie, "cross-form-other");

  await deps.formSubmissionRepo.create({
    id: "sub-cross-form",
    workspaceId: deps.workspaceId,
    formDefinitionId: otherFormId,
    data: { name: "Belongs elsewhere" },
    sourceIp: "1.1.1.1",
    submittedAt: "2026-07-13T00:00:00.000Z",
  });

  const getRes = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${ownFormId}/submissions/sub-cross-form`,
    { headers: { cookie } }
  );
  assert.equal(getRes.status, 404);
  assert.equal(((await getRes.json()) as { code: string }).code, "FORMS_SUBMISSION_NOT_FOUND");

  const deleteRes = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${ownFormId}/submissions/sub-cross-form`,
    { method: "DELETE", headers: { cookie } }
  );
  assert.equal(deleteRes.status, 404);
  assert.equal(((await deleteRes.json()) as { code: string }).code, "FORMS_SUBMISSION_NOT_FOUND");

  // Still there under its real form — delete on the wrong scope must not have touched it.
  const stillThereRes = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${otherFormId}/submissions/sub-cross-form`,
    { headers: { cookie } }
  );
  assert.equal(stillThereRes.status, 200);
});

test("admin forms submissions: list/get/delete resolve by slug — the Submissions tab URL is /admin/forms/:slug, and FormEditor.tsx passes that same route param straight through as `formId` to all three submissions calls (see use-form-submissions.hooks.ts / use-form-submission-detail.hooks.ts)", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const formId = await createDefinition(baseUrl, cookie, "slug-form");

  await deps.formSubmissionRepo.create({
    id: "sub-slug",
    workspaceId: deps.workspaceId,
    formDefinitionId: formId,
    data: { name: "Ada" },
    sourceIp: "1.1.1.1",
    submittedAt: "2026-07-13T00:00:00.000Z",
  });

  const listRes = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/slug-form/submissions`, {
    headers: { cookie },
  });
  assert.equal(listRes.status, 200);
  const listBody = (await listRes.json()) as { data: Array<{ id: string }> };
  assert.deepEqual(listBody.data.map((s) => s.id), ["sub-slug"]);

  const getRes = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/slug-form/submissions/sub-slug`, {
    headers: { cookie },
  });
  assert.equal(getRes.status, 200);
  const getBody = (await getRes.json()) as { data: { id: string } };
  assert.equal(getBody.data.id, "sub-slug");

  const deleteRes = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/slug-form/submissions/sub-slug`,
    { method: "DELETE", headers: { cookie } }
  );
  assert.equal(deleteRes.status, 204);
});

test("admin forms submissions: unknown formId (neither a real slug nor id) returns FORMS_DEFINITION_NOT_FOUND on list", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/no-such-form/submissions`, {
    headers: { cookie },
  });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "FORMS_DEFINITION_NOT_FOUND");
});

test("admin forms submissions: AC-20 — delete removes it from the Forms screen (404s + disappears from list)", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const formId = await createDefinition(baseUrl, cookie, "delete-form");

  await deps.formSubmissionRepo.create({
    id: "sub-del",
    workspaceId: deps.workspaceId,
    formDefinitionId: formId,
    data: { name: "Ada" },
    sourceIp: "1.1.1.1",
    submittedAt: "2026-07-13T00:00:00.000Z",
  });

  const deleteRes = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${formId}/submissions/sub-del`,
    { method: "DELETE", headers: { cookie } }
  );
  assert.equal(deleteRes.status, 204);

  const getRes = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${formId}/submissions/sub-del`, {
    headers: { cookie },
  });
  assert.equal(getRes.status, 404);

  const listRes = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${formId}/submissions`, {
    headers: { cookie },
  });
  const listBody = (await listRes.json()) as { data: unknown[] };
  assert.deepEqual(listBody.data, []);
});

test("admin forms submissions: delete moves the submission to the Trash (form name + time, never the visitor's data), and restore brings only the selected submission back", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const formId = await createDefinition(baseUrl, cookie, "trash-form");

  await deps.formSubmissionRepo.create({
    id: "sub-trash",
    workspaceId: deps.workspaceId,
    formDefinitionId: formId,
    data: { name: "Ada Lovelace" },
    sourceIp: "1.1.1.1",
    submittedAt: "2026-07-13T00:00:00.000Z",
  });

  const beforeRes = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${formId}/submissions/sub-trash`, {
    headers: { cookie },
  });
  assert.equal(beforeRes.status, 200);
  const before = await beforeRes.json();

  const deleteRes = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${formId}/submissions/sub-trash`,
    { method: "DELETE", headers: { cookie } }
  );
  assert.equal(deleteRes.status, 204);

  // Keep another deleted submission to detect an over-broad restore or Trash index deletion.
  await deps.formSubmissionRepo.create({
    id: "sub-trash-unselected",
    workspaceId: deps.workspaceId,
    formDefinitionId: formId,
    data: { name: "Grace Hopper" },
    sourceIp: "2.2.2.2",
    submittedAt: "2026-07-13T00:01:00.000Z",
  });
  const otherDelete = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${formId}/submissions/sub-trash-unselected`,
    { method: "DELETE", headers: { cookie } }
  );
  assert.equal(otherDelete.status, 204);

  const page = await deps.trash.list({ workspaceId: deps.workspaceId, now: "2026-07-14T00:00:00.000Z", limit: 50 });
  assert.deepEqual(page.items.map((row) => row.entityId).sort(), ["sub-trash", "sub-trash-unselected"]);
  const item = page.items.find((row) => row.entityId === "sub-trash");
  assert.ok(item, "the deleted submission must be listed in the Trash");
  assert.equal(item.entityType, "form_submission");
  assert.equal(item.displayTitle, "Contact");
  assert.equal(item.displaySubtitle, "2026-07-13T00:00:00.000Z");
  assert.ok(!JSON.stringify(item).includes("Ada Lovelace"), "the Trash row must not carry the visitor's data");
  const unselected = page.items.find((row) => row.entityId === "sub-trash-unselected");
  assert.ok(unselected, "both submissions must be in the Trash before restoring one");

  const restored = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/trash/restore`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ items: [{ entityType: "form_submission", entityId: "sub-trash" }] }),
  });
  assert.equal(restored.status, 200);
  assert.deepEqual(await restored.json(), {
    restored: 1,
    results: [{ entityType: "form_submission", entityId: "sub-trash", outcome: "restored" }],
  });
  const getRes = await fetch(`${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${formId}/submissions/sub-trash`, {
    headers: { cookie },
  });
  assert.equal(getRes.status, 200);
  assert.deepEqual(await getRes.json(), before);
  const after = await deps.trash.list({ workspaceId: deps.workspaceId, now: "2026-07-14T00:00:00.000Z", limit: 50 });
  assert.ok(!after.items.some((row) => row.entityType === "form_submission" && row.entityId === "sub-trash"));
  assert.deepEqual(after.items, [unselected], "restoring one submission must preserve the other Trash row");
  const otherGet = await fetch(
    `${baseUrl}/api/admin/v1/workspaces/workspace-local/forms/${formId}/submissions/sub-trash-unselected`,
    { headers: { cookie } }
  );
  assert.equal(otherGet.status, 404);
  assert.equal((await otherGet.json()).code, "FORMS_SUBMISSION_NOT_FOUND");
});
