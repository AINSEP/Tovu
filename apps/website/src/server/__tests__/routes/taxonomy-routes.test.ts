import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";

import { bootAuthenticated, createCapturingResponse, extractRouteHandler } from "../helpers/http-test-server.js";
import { createRouteDeps } from "../../runtime/composition/app.js";
import { registerAuthRoutes, requireAdminSession } from "../../inbound/admin-http/dev-auth.js";
import { registerAdminTaxonomyListRoute } from "../../runtime/composition/modules/taxonomy.js";
import { registerAdminTaxonomyCreateRoute } from "../../runtime/composition/modules/taxonomy.js";
import { registerAdminTaxonomyCreateTermRoute } from "../../runtime/composition/modules/taxonomy.js";
import { registerAdminTaxonomyDeleteRoute } from "../../runtime/composition/modules/taxonomy.js";
import { registerAdminTaxonomyDeleteTermRoute } from "../../runtime/composition/modules/taxonomy.js";
import { registerAdminTaxonomyRenameTermRoute } from "../../runtime/composition/modules/taxonomy.js";
import {
  registerAdminTaxonomyAssignedTermsRoute,
  registerAdminTaxonomyAssignTermsRoute,
  registerAdminTaxonomyUnassignTermsRoute,
} from "../../runtime/composition/modules/taxonomy.js";
import type { RouteDeps } from "../../routes/types.js";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";

/**
 * @file design-spec.md §2.8 backend-gap closure — route-level tests for the Categories & Tags
 * HTTP surface (ADR-044), this dispatch.
 *
 * `delete-taxonomy`/`delete-term` tests below are a separate backend-gap closure, dispatched
 * after the fact when the owner found dummy categories/tags created to prove `createTaxonomy`/
 * `createTerm` work with no way to remove them — see those two route files' headers.
 */
function buildTestApp(): { app: express.Express; deps: RouteDeps } {
  const deps: RouteDeps = createRouteDeps();
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));

  registerAdminTaxonomyListRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminTaxonomyCreateRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminTaxonomyCreateTermRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminTaxonomyRenameTermRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminTaxonomyAssignTermsRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminTaxonomyUnassignTermsRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminTaxonomyAssignedTermsRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminTaxonomyDeleteRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminTaxonomyDeleteTermRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  return { app, deps };
}

test("taxonomy routes: create taxonomy -> create term -> rename -> list golden path (AC-01/AC-03/AC-15/AC-26)", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const taxRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category", hierarchical: true }),
  });
  assert.equal(taxRes.status, 201);
  const tax = (await taxRes.json()) as { taxonomy: { id: string } };

  const termRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tax.taxonomy.id}/terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "Breakfast" }),
  });
  assert.equal(termRes.status, 201);
  const term = (await termRes.json()) as { term: { id: string; name: string } };
  assert.equal(term.term.name, "Breakfast");

  const renameRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/terms/${term.term.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ newName: "Brunch" }),
  });
  assert.equal(renameRes.status, 200);
  const renamed = (await renameRes.json()) as { term: { name: string; version: number } };
  assert.equal(renamed.term.name, "Brunch");
  assert.equal(renamed.term.version, 2);

  const listRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, { headers: { cookie } });
  assert.equal(listRes.status, 200);
  const listed = (await listRes.json()) as { items: Array<{ taxonomy: { id: string }; terms: Array<{ name: string }> }> };
  const categoryEntry = listed.items.find((i) => i.taxonomy.id === tax.taxonomy.id);
  assert.deepEqual(
    categoryEntry?.terms.map((t) => t.name),
    ["Brunch"]
  );
});

test("taxonomy routes: delete-term/delete-taxonomy move a live row to the Trash", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const taxRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category", hierarchical: true }),
  });
  assert.equal(taxRes.status, 201);
  const tax = (await taxRes.json()) as { taxonomy: { id: string } };

  const termRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tax.taxonomy.id}/terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "Breakfast" }),
  });
  assert.equal(termRes.status, 201);
  const term = (await termRes.json()) as { term: { id: string } };

  const deleteTermRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/terms/${term.term.id}`, {
    method: "DELETE",
    headers: { cookie },
  });
  assert.equal(deleteTermRes.status, 200);
  const deletedTerm = (await deleteTermRes.json()) as { trashed: boolean };
  assert.equal(deletedTerm.trashed, true);

  const listRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, { headers: { cookie } });
  assert.equal(listRes.status, 200);
  const listed = (await listRes.json()) as { items: Array<{ taxonomy: { id: string }; terms: Array<{ id: string }> }> };
  const categoryEntry = listed.items.find((item) => item.taxonomy.id === tax.taxonomy.id);
  assert.equal(categoryEntry?.terms.some((item) => item.id === term.term.id), false);

  const deleteTaxonomyRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tax.taxonomy.id}`, {
    method: "DELETE",
    headers: { cookie },
  });
  assert.equal(deleteTaxonomyRes.status, 200);
});

test("taxonomy routes: purging a trashed term removes its entry-term assignments", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  await deps.postRepo.save({
    id: "post-purge-term",
    workspaceId: deps.workspaceId,
    title: "Purge Term Post",
    slug: "purge-term-post",
    bodyJson: {},
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind: "post",
    updatedAt: deps.clock.nowIso(),
    version: 1,
  });
  const taxRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category", hierarchical: true }),
  });
  const tax = (await taxRes.json()) as { taxonomy: { id: string } };
  const termRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tax.taxonomy.id}/terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "Assigned" }),
  });
  const term = (await termRes.json()) as { term: { id: string } };
  const assignRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/assign-terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ contentType: "post", contentId: "post-purge-term", termIds: [term.term.id] }),
  });
  assert.equal(assignRes.status, 204, await assignRes.clone().text());
  assert.equal(await deps.entryTermRepo.countByTerm({ termId: term.term.id }), 1);

  const deleteRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/terms/${term.term.id}`, {
    method: "DELETE",
    headers: { cookie },
  });
  assert.equal(deleteRes.status, 200, await deleteRes.clone().text());
  const page = await deps.trash.list({
    workspaceId: deps.workspaceId,
    now: deps.clock.nowIso(),
    limit: 100,
  }, { entityTypes: ["term"] });
  const trashItem = page.items.find((item) => item.entityId === term.term.id);
  assert.ok(trashItem);
  await deps.trash.purgeSelected({
    workspaceId: deps.workspaceId,
    ids: [trashItem.id],
    actor: { principalId: "test-admin" },
    authorizeItem: async () => true,
  });

  assert.equal(await deps.entryTermRepo.countByTerm({ termId: term.term.id }), 0);
});

test("taxonomy routes: restoring a trashed term makes it visible in the list again", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const taxRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category", hierarchical: true }),
  });
  const tax = (await taxRes.json()) as { taxonomy: { id: string } };
  const termRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tax.taxonomy.id}/terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "Restorable" }),
  });
  const term = (await termRes.json()) as { term: { id: string } };
  const deleteRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/terms/${term.term.id}`, {
    method: "DELETE",
    headers: { cookie },
  });
  assert.equal(deleteRes.status, 200, await deleteRes.clone().text());

  assert.equal(
    await deps.trash.restore({
      workspaceId: deps.workspaceId,
      entityType: "term",
      entityId: term.term.id,
      at: deps.clock.nowIso(),
    }),
    "restored"
  );
  const listRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, { headers: { cookie } });
  assert.equal(listRes.status, 200);
  const listed = (await listRes.json()) as { items: Array<{ taxonomy: { id: string }; terms: Array<{ id: string }> }> };
  const categoryEntry = listed.items.find((item) => item.taxonomy.id === tax.taxonomy.id);
  assert.equal(categoryEntry?.terms.some((item) => item.id === term.term.id), true);
});

test("taxonomy routes: trashing a parent term with a child returns 409 TERM_HAS_CHILDREN", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const taxRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category", hierarchical: true }),
  });
  const tax = (await taxRes.json()) as { taxonomy: { id: string } };
  const parentRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tax.taxonomy.id}/terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "Parent" }),
  });
  const parent = (await parentRes.json()) as { term: { id: string } };
  const childRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tax.taxonomy.id}/terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "Child", parentId: parent.term.id }),
  });
  assert.equal(childRes.status, 201, await childRes.clone().text());

  const deleteRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/terms/${parent.term.id}`, {
    method: "DELETE",
    headers: { cookie },
  });
  assert.equal(deleteRes.status, 409, await deleteRes.clone().text());
  const body = (await deleteRes.json()) as { code: string };
  assert.equal(body.code, "TERM_HAS_CHILDREN");
});

test("taxonomy routes: assigning a parentId to a term in a non-hierarchical ('tag') taxonomy is rejected VALIDATION_ERROR (ADR-044 §4)", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const tagRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "tag", hierarchical: false }),
  });
  const tag = (await tagRes.json()) as { taxonomy: { id: string } };

  const parentRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tag.taxonomy.id}/terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "existing" }),
  });
  const parent = (await parentRes.json()) as { term: { id: string } };

  const res = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tag.taxonomy.id}/terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "child", parentId: parent.term.id }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "VALIDATION_ERROR");
});

test("taxonomy routes: assign-terms is idempotent per call and returns 204 (AC-17/AC-20/INV-05)", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  // Finding 1 fix (TM-adr041-043-044-045-audit-001): assign-terms now validates the target
  // content actually exists via `postRepo` — seed a real post rather than an arbitrary id.
  await deps.postRepo.save({
    id: "post-1",
    workspaceId: deps.workspaceId,
    title: "Test Post",
    slug: "test-post-assign-terms",
    bodyJson: {},
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind: "post",
    updatedAt: deps.clock.nowIso(),
    version: 1,
  });

  const taxRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category", hierarchical: true }),
  });
  const tax = (await taxRes.json()) as { taxonomy: { id: string } };
  const termRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tax.taxonomy.id}/terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "Breakfast" }),
  });
  const term = (await termRes.json()) as { term: { id: string } };

  const res = await fetch(`${baseUrl}/api/admin/v1/taxonomy/assign-terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ contentType: "post", contentId: "post-1", termIds: [term.term.id, term.term.id] }),
  });
  assert.equal(res.status, 204);
  const readAssigned = async () => {
    const read = await fetch(`${baseUrl}/api/admin/v1/taxonomy/assigned-terms?contentType=post&contentId=post-1`, { headers: { cookie } });
    assert.equal(read.status, 200);
    assert.deepEqual(await read.json(), { termIds: [term.term.id] });
  };
  await readAssigned();
  const repeat = await fetch(`${baseUrl}/api/admin/v1/taxonomy/assign-terms`, {
    method: "POST", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ contentType: "post", contentId: "post-1", termIds: [term.term.id, term.term.id] }),
  });
  assert.equal(repeat.status, 204);
  await readAssigned();
});

test("taxonomy routes: assign-terms rejects a nonexistent contentId with 404 (Finding 1 fix, TM-adr041-043-044-045-audit-001)", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const taxRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category", hierarchical: true }),
  });
  const tax = (await taxRes.json()) as { taxonomy: { id: string } };
  const termRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tax.taxonomy.id}/terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "Breakfast" }),
  });
  const term = (await termRes.json()) as { term: { id: string } };

  const res = await fetch(`${baseUrl}/api/admin/v1/taxonomy/assign-terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ contentType: "post", contentId: "does-not-exist", termIds: [term.term.id] }),
  });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "CONTENT_NOT_FOUND");
});

test("taxonomy routes: assign-terms rejects a nonexistent termId (Finding 1 fix)", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  await deps.postRepo.save({
    id: "post-2",
    workspaceId: deps.workspaceId,
    title: "Test Post 2",
    slug: "test-post-assign-terms-2",
    bodyJson: {},
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind: "post",
    updatedAt: deps.clock.nowIso(),
    version: 1,
  });

  const res = await fetch(`${baseUrl}/api/admin/v1/taxonomy/assign-terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ contentType: "post", contentId: "post-2", termIds: ["does-not-exist"] }),
  });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "TERM_NOT_FOUND");
});

test("taxonomy routes: assign-terms rejects a content type not on the taxonomy allow-list (Finding 1 fix)", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const taxRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category", hierarchical: true }),
  });
  const tax = (await taxRes.json()) as { taxonomy: { id: string } };
  const termRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tax.taxonomy.id}/terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "Breakfast" }),
  });
  const term = (await termRes.json()) as { term: { id: string } };

  const res = await fetch(`${baseUrl}/api/admin/v1/taxonomy/assign-terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ contentType: "product", contentId: "anything", termIds: [term.term.id] }),
  });
  assert.equal(res.status, 400);
  const allowListBody = (await res.json()) as { code: string };
  assert.equal(allowListBody.code, "VALIDATION_ERROR");
});

/** Seeds a live `recipe` collection with one entry, a taxonomy and two terms. */
async function seedTaggableEntry(deps: RouteDeps, baseUrl: string, cookie: string) {
  const now = deps.clock.nowIso();
  await deps.contentTypeRepo.save({ workspaceId: deps.workspaceId, key: "recipe", label: "Recipes", fields: [], status: "active", version: 1, tombstonedAt: null });
  await deps.entryRepo.save({
    id: "entry-1",
    workspaceId: deps.workspaceId,
    type: "recipe",
    slug: "soup",
    status: "draft",
    title: "Soup",
    bodyJson: null,
    fieldsJson: {},
    publishedAt: null,
    createdAt: now,
    updatedAt: now,
    version: 1,
  });
  const taxRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "tag", hierarchical: false }),
  });
  const tax = (await taxRes.json()) as { taxonomy: { id: string } };
  const termIds: string[] = [];
  for (const name of ["Quick", "Vegan"]) {
    const termRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tax.taxonomy.id}/terms`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name }),
    });
    termIds.push(((await termRes.json()) as { term: { id: string } }).term.id);
  }
  return termIds.sort();
}

async function postTerms(baseUrl: string, cookie: string, path: string, termIds: string[], contentType = "recipe") {
  return fetch(`${baseUrl}/api/admin/v1/taxonomy/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ contentType, contentId: "entry-1", termIds }),
  });
}

async function assignedTerms(baseUrl: string, cookie: string) {
  const res = await fetch(`${baseUrl}/api/admin/v1/taxonomy/assigned-terms?contentType=recipe&contentId=entry-1`, { headers: { cookie } });
  return { status: res.status, body: (await res.json()) as { termIds?: string[]; code?: string } };
}

test("taxonomy routes: a collection entry is tagged, read back and untagged", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const [quick, vegan] = await seedTaggableEntry(deps, baseUrl, cookie);

  assert.deepEqual(await assignedTerms(baseUrl, cookie), { status: 200, body: { termIds: [] } });
  assert.equal((await postTerms(baseUrl, cookie, "assign-terms", [quick!, vegan!])).status, 204);
  assert.deepEqual((await assignedTerms(baseUrl, cookie)).body, { termIds: [quick, vegan] });
  assert.equal((await postTerms(baseUrl, cookie, "unassign-terms", [quick!])).status, 204);
  assert.deepEqual((await assignedTerms(baseUrl, cookie)).body, { termIds: [vegan] });
});

test("taxonomy routes: denying collections permission still permits taxonomy creation, but tagging needs permission and a live collection", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const [quick] = await seedTaggableEntry(deps, baseUrl, cookie);

  const realAuthorize = deps.authorize;
  deps.authorize = async (params) => (params.permission === "admin.collections.manage" ? { allowed: false, reason: "test_denied" } : realAuthorize(params));
  // A collection-specific refusal must still delegate other permissions to the real authorizer.
  const created = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "collection-independent", hierarchical: false }),
  });
  assert.equal(created.status, 201);
  const { taxonomy } = await created.json() as { taxonomy: { id: string } };
  const listed = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, { headers: { cookie } });
  assert.equal(listed.status, 200);
  const { items } = await listed.json() as { items: Array<{ taxonomy: { id: string; name: string; hierarchical: boolean } }> };
  const persisted = items.find((item) => item.taxonomy.id === taxonomy.id);
  assert.equal(persisted?.taxonomy.name, "collection-independent");
  assert.equal(persisted?.taxonomy.hierarchical, false);
  for (const path of ["assign-terms", "unassign-terms"]) {
    const res = await postTerms(baseUrl, cookie, path, [quick!]);
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { code: string }).code, "FORBIDDEN");
  }
  assert.equal((await assignedTerms(baseUrl, cookie)).status, 403);
  deps.authorize = realAuthorize;

  const collection = await deps.contentTypeRepo.findByKey({ workspaceId: deps.workspaceId, key: "recipe" });
  await deps.contentTypeRepo.save({ ...collection!, status: "tombstone", tombstonedAt: deps.clock.nowIso() });
  const res = await postTerms(baseUrl, cookie, "assign-terms", [quick!]);
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { code: string }).code, "VALIDATION_ERROR");
});

/** Seeds one post and one page (the post/page editors' Categories & Tags box targets). */
async function seedPostAndPage(deps: RouteDeps) {
  for (const kind of ["post", "page"] as const) {
    await deps.postRepo.save({
      id: `${kind}-1`,
      workspaceId: deps.workspaceId,
      title: `Test ${kind}`,
      slug: `test-${kind}-tagging`,
      bodyJson: {},
      bodyFormat: "doc",
      bodyHtml: null,
      status: "draft",
      kind,
      updatedAt: deps.clock.nowIso(),
      version: 1,
    });
  }
}

async function contentTerms(baseUrl: string, cookie: string, contentType: string, contentId: string, path?: string, termIds?: string[]) {
  if (path) {
    return fetch(`${baseUrl}/api/admin/v1/taxonomy/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ contentType, contentId, termIds }),
    });
  }
  return fetch(`${baseUrl}/api/admin/v1/taxonomy/assigned-terms?contentType=${contentType}&contentId=${contentId}`, { headers: { cookie } });
}

test("taxonomy routes: a post and a page are each tagged, read back and untagged", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const [quick, vegan] = await seedTaggableEntry(deps, baseUrl, cookie);
  await seedPostAndPage(deps);

  for (const kind of ["post", "page"]) {
    const id = `${kind}-1`;
    assert.deepEqual(await (await contentTerms(baseUrl, cookie, kind, id)).json(), { termIds: [] });
    assert.equal((await contentTerms(baseUrl, cookie, kind, id, "assign-terms", [quick!, vegan!])).status, 204);
    assert.deepEqual(await (await contentTerms(baseUrl, cookie, kind, id)).json(), { termIds: [quick, vegan] });
    assert.equal((await contentTerms(baseUrl, cookie, kind, id, "unassign-terms", [vegan!])).status, 204);
    assert.deepEqual(await (await contentTerms(baseUrl, cookie, kind, id)).json(), { termIds: [quick] });
  }
  // Each post/page holds its own set; the entry was never touched.
  assert.deepEqual((await assignedTerms(baseUrl, cookie)).body, { termIds: [] });
});

test("taxonomy routes: tagging a post or page needs content.write too", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const [quick] = await seedTaggableEntry(deps, baseUrl, cookie);
  await seedPostAndPage(deps);

  const realAuthorize = deps.authorize;
  deps.authorize = async (params) => (params.permission === "content.write" ? { allowed: false, reason: "test_denied" } : realAuthorize(params));
  for (const kind of ["post", "page"]) {
    for (const path of ["assign-terms", "unassign-terms", undefined]) {
      const res = await contentTerms(baseUrl, cookie, kind, `${kind}-1`, path, [quick!]);
      assert.equal(res.status, 403, `${kind} ${path ?? "assigned-terms"}`);
      const body = (await res.json()) as { code: string; error: string };
      assert.equal(body.code, "FORBIDDEN");
      assert.match(body.error, /'content\.write'/);
    }
  }
  // A collection entry does not need content.write — its own permission is the collections one.
  assert.equal((await postTerms(baseUrl, cookie, "assign-terms", [quick!])).status, 204);
  deps.authorize = realAuthorize;
});

test("taxonomy routes: assigned-terms and unassign-terms validate their input", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const read = await fetch(`${baseUrl}/api/admin/v1/taxonomy/assigned-terms?contentType=recipe`, { headers: { cookie } });
  assert.equal(read.status, 400);
  const write = await fetch(`${baseUrl}/api/admin/v1/taxonomy/unassign-terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ contentType: "recipe" }),
  });
  assert.equal(write.status, 400);
});

test("taxonomy routes: an assignment without a body returns only the validation response", async () => {
  const { app } = buildTestApp();
  const handler = extractRouteHandler(app, "post", "/api/admin/v1/taxonomy/assign-terms");
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: "direct-invoke-principal" };

  await handler({ params: {} }, res);

  assert.equal(capture.statusCode, 400);
  assert.deepEqual(capture.jsonBody, {
    error: "'contentType', 'contentId' (strings), and 'termIds' (array) are required",
    code: "VALIDATION_ERROR",
  });
});

test("taxonomy routes: reading assigned terms requires admin.taxonomy.manage even with content edit permission", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const authorize = deps.authorize;
  deps.authorize = async (params) => params.permission === "admin.taxonomy.manage"
    ? { allowed: false, reason: "test_denied" }
    : authorize(params);

  const res = await contentTerms(baseUrl, cookie, "post", "post-1");

  assert.equal(res.status, 403);
  const body = await res.json() as { code: string; error: string };
  assert.equal(body.code, "FORBIDDEN");
  assert.match(body.error, /'admin\.taxonomy\.manage'/);
});

// ---------------------------------------------------------------------------
// delete-term / delete-taxonomy — guarded delete backend-gap closure (this dispatch, no formal
// AC ids). See `routes/admin/taxonomy/delete-term.ts`/`delete-taxonomy.ts` file headers.
//
// T6 (trash parallel plan, owner decision 5): `delete-term`/`delete-taxonomy` now move rows to
// the Trash (`trashTerm`/`trashTaxonomy`) instead of Jini's guarded hard delete — an assigned term
// or taxonomy IS trashable now, only `term`'s child-term blocker survives. The golden-path/
// TERM_HAS_ASSIGNMENTS/TERM_HAS_CHILDREN/TAXONOMY_HAS_ASSIGNMENTS cases that lived here moved to
// `taxonomy-trash-routes.test.ts` (real SQLite composition — this file's `buildTestApp()` is the
// hermetic one, whose in-memory taxonomy/term repos have no `findForTrash` yet, T6b handoff item 4,
// not done this pass; `composition/app.ts` binds an inert always-not-found stub there meanwhile).
// The 403/404-not-found cases below are untouched: neither reaches `findForTrash`.
// ---------------------------------------------------------------------------

test("taxonomy routes: delete-term rejects a nonexistent termId with 404 TERM_NOT_FOUND", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/taxonomy/terms/does-not-exist`, {
    method: "DELETE",
    headers: { cookie },
  });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "TERM_NOT_FOUND");
});

test("taxonomy routes: delete-taxonomy rejects a nonexistent taxonomyId with 404 TAXONOMY_NOT_FOUND", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/taxonomy/does-not-exist`, {
    method: "DELETE",
    headers: { cookie },
  });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "TAXONOMY_NOT_FOUND");
});

// ---------------------------------------------------------------------------
// RBAC at the HTTP layer — coordinator review requirement: the domain-level "unauthorized call is
// rejected" tests in Jini's write-service.test.ts prove `authorizeTaxonomyManage` itself; these
// prove the ROUTE correctly maps that rejection to a 403, same as every other taxonomy route's
// `statusFor` does. A mutation sweep of `delete-term.ts` (development/scripts/mutation-sweep.mjs)
// found this exact branch unproven before these two tests existed — this is the direct fix.
// ---------------------------------------------------------------------------

test("taxonomy routes: delete-term returns 403 FORBIDDEN when the caller is denied admin.taxonomy.manage", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const taxRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category", hierarchical: true }),
  });
  const tax = (await taxRes.json()) as { taxonomy: { id: string } };
  const termRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tax.taxonomy.id}/terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "Breakfast" }),
  });
  const term = (await termRes.json()) as { term: { id: string } };

  // Denies every permission from this point on — same technique `write-service.test.ts` uses at
  // the domain layer, applied here at the route's own `deps.authorize`.
  deps.authorize = async () => ({ allowed: false, reason: "test_denied" });

  const res = await fetch(`${baseUrl}/api/admin/v1/taxonomy/terms/${term.term.id}`, {
    method: "DELETE",
    headers: { cookie },
  });
  assert.equal(res.status, 403);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "FORBIDDEN");
});

test("taxonomy routes: create-taxonomy validates 'name'/'hierarchical', reports FORBIDDEN, and maps unexpected repo failures (Error and non-Error) to 500", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const missingName = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ hierarchical: true }),
  });
  assert.equal(missingName.status, 400);
  assert.equal(((await missingName.json()) as { code: string }).code, "VALIDATION_ERROR");

  const missingHierarchical = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category" }),
  });
  assert.equal(missingHierarchical.status, 400);
  assert.equal(((await missingHierarchical.json()) as { code: string }).code, "VALIDATION_ERROR");

  deps.authorize = async () => ({ allowed: false, reason: "test_denied" });
  const forbidden = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category", hierarchical: true }),
  });
  assert.equal(forbidden.status, 403);
  assert.equal(((await forbidden.json()) as { code: string }).code, "FORBIDDEN");

  deps.authorize = async () => ({ allowed: true, reason: "matched" });
  deps.taxonomyRepo.insert = async () => {
    throw new Error("db connection broken");
  };
  const errorRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category", hierarchical: true }),
  });
  assert.equal(errorRes.status, 500);
  // 88f429c25: the shared envelope conceals the cause behind an incident id (whole-body equality).
  assertAdminResponse({ actual: await errorRes.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The taxonomy operation could not be completed.", action: "Check the result before repeating this operation. Copy details and report this problem.", step: "taxonomy operation" } });

  deps.taxonomyRepo.insert = async () => {
    throw "non-error thrown value";
  };
  const nonErrorRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category", hierarchical: true }),
  });
  assert.equal(nonErrorRes.status, 500);
  assertAdminResponse({ actual: await nonErrorRes.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The taxonomy operation could not be completed.", action: "Check the result before repeating this operation. Copy details and report this problem.", step: "taxonomy operation" } });
});

test("taxonomy routes: rename-term validates 'newName', reports FORBIDDEN and TERM_NOT_FOUND, and maps unexpected repo failures (Error and non-Error) to 500", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const taxRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category", hierarchical: true }),
  });
  const tax = (await taxRes.json()) as { taxonomy: { id: string } };
  const termRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tax.taxonomy.id}/terms`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "Breakfast" }),
  });
  const term = (await termRes.json()) as { term: { id: string } };

  const missingNewName = await fetch(`${baseUrl}/api/admin/v1/taxonomy/terms/${term.term.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({}),
  });
  assert.equal(missingNewName.status, 400);
  assert.equal(((await missingNewName.json()) as { code: string }).code, "VALIDATION_ERROR");

  const notFound = await fetch(`${baseUrl}/api/admin/v1/taxonomy/terms/does-not-exist`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ newName: "Whatever" }),
  });
  assert.equal(notFound.status, 404);
  assert.equal(((await notFound.json()) as { code: string }).code, "TERM_NOT_FOUND");

  deps.authorize = async () => ({ allowed: false, reason: "test_denied" });
  const forbidden = await fetch(`${baseUrl}/api/admin/v1/taxonomy/terms/${term.term.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ newName: "Brunch" }),
  });
  assert.equal(forbidden.status, 403);
  assert.equal(((await forbidden.json()) as { code: string }).code, "FORBIDDEN");

  deps.authorize = async () => ({ allowed: true, reason: "matched" });
  deps.termRepo.update = async () => {
    throw new Error("db connection broken");
  };
  const errorRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/terms/${term.term.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ newName: "Brunch" }),
  });
  assert.equal(errorRes.status, 500);
  // 88f429c25: the shared envelope conceals the cause behind an incident id (whole-body equality).
  assertAdminResponse({ actual: await errorRes.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The taxonomy save could not be completed.", action: "Check whether your changes were saved before repeating the save. Copy details and report this problem.", step: "Save taxonomy" } });

  deps.termRepo.update = async () => {
    throw "non-error thrown value";
  };
  const nonErrorRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy/terms/${term.term.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ newName: "Brunch" }),
  });
  assert.equal(nonErrorRes.status, 500);
  assertAdminResponse({ actual: await nonErrorRes.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The taxonomy save could not be completed.", action: "Check whether your changes were saved before repeating the save. Copy details and report this problem.", step: "Save taxonomy" } });
});

/**
 * `req.body ?? {}` (create-taxonomy.ts, rename-term.ts): real `body-parser` always assigns
 * `req.body` to an object, so the right side of this `??` is unreachable through any real HTTP
 * request. Per this repo's established convention (`extractRouteHandler`'s own doc,
 * `helpers/http-test-server.ts`, and `admin-menus-routes.test.ts`'s identical treatment), the fix
 * is to KEEP the guard and exercise it with a hand-built `req` that omits `body` entirely.
 */
test("taxonomy routes: create-taxonomy's `req.body ?? {}` fallback, forced via a direct handler call with req.body omitted entirely", async (t) => {
  const { app } = buildTestApp();
  const handler = extractRouteHandler(app, "post", "/api/admin/v1/taxonomy");
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: "direct-invoke-principal" };

  await handler({ params: {} }, res);

  assert.equal(capture.statusCode, 400);
  assert.equal((capture.jsonBody as { code: string }).code, "VALIDATION_ERROR");
});

test("taxonomy routes: rename-term's `req.body ?? {}` fallback, forced via a direct handler call with req.body omitted entirely", async (t) => {
  const { app } = buildTestApp();
  const handler = extractRouteHandler(app, "put", "/api/admin/v1/taxonomy/terms/:id");
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: "direct-invoke-principal" };

  await handler({ params: { id: "whatever" } }, res);

  assert.equal(capture.statusCode, 400);
  assert.equal((capture.jsonBody as { code: string }).code, "VALIDATION_ERROR");
});

test("taxonomy routes: delete-taxonomy returns 403 FORBIDDEN when the caller is denied admin.taxonomy.manage", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const taxRes = await fetch(`${baseUrl}/api/admin/v1/taxonomy`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "category", hierarchical: true }),
  });
  const tax = (await taxRes.json()) as { taxonomy: { id: string } };

  deps.authorize = async () => ({ allowed: false, reason: "test_denied" });

  const res = await fetch(`${baseUrl}/api/admin/v1/taxonomy/${tax.taxonomy.id}`, {
    method: "DELETE",
    headers: { cookie },
  });
  assert.equal(res.status, 403);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "FORBIDDEN");
});

test("term PUT moves and renames together and rejects a loop without changing the name", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const write = (path: string, body: object, method = "POST") => fetch(baseUrl + "/api/admin/v1/taxonomy" + path, {
    method, headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body),
  });
  const tax = await (await write("", { name: "Topics", hierarchical: true })).json() as { taxonomy: { id: string } };
  const create = async (name: string) => (await (await write("/" + tax.taxonomy.id + "/terms", { name })).json() as { term: { id: string } }).term.id;
  const parent = await create("Parent");
  const child = await create("Child");
  const put = (id: string, body: object) => write("/terms/" + id, body, "PUT");
  const saved = await (await put(child, { parentId: parent, newName: "Moved" })).json() as { term: { name: string; parentId: string } };
  assert.equal(saved.term.parentId, parent);
  assert.equal(saved.term.name, "Moved");
  const loop = await put(parent, { parentId: child, newName: "Invalid" });
  assert.equal(loop.status, 400);
  assert.match(await loop.text(), /loop/i);
  const root = await (await put(parent, { parentId: null })).json() as { term: { name: string } };
  assert.equal(root.term.name, "Parent");
});
