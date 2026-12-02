import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { buildWidgetHostPorts } from "#src/features/widgets/deps";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";

import { bootAuthenticated, createCapturingResponse, extractRouteHandler } from "../helpers/http-test-server.js";
import { createRouteDeps } from "../../runtime/composition/app.js";
import { registerAuthRoutes, requireAdminSession } from "../../inbound/admin-http/dev-auth.js";
import { registerAdminContentTypeRegisterRoute } from "../../runtime/composition/modules/content-types.js";
import { registerAdminContentTypeLifecycleRoute } from "../../runtime/composition/modules/content-types.js";
import { registerAdminEntryListRoute } from "../../runtime/composition/modules/content-types.js";
import { registerAdminEntryCreateRoute } from "../../runtime/composition/modules/content-types.js";
import { registerAdminEntryUpdateRoute } from "../../runtime/composition/modules/content-types.js";
import { registerAdminEntryLifecycleRoute } from "../../runtime/composition/modules/content-types.js";
import type { RouteDeps } from "../../routes/types.js";
import { ensureWidgetContentTypesRegistered } from "@jini-ai/cms/widgets";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";

/**
 * @file design-spec.md §1.9 backend-gap closure — route-level tests for the Collections entries
 * HTTP surface (ADR-022/ADR-043), this dispatch.
 */
function buildTestApp(): { app: express.Express; deps: RouteDeps } {
  const deps: RouteDeps = createRouteDeps();
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));

  registerAdminContentTypeRegisterRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminContentTypeLifecycleRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminEntryListRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminEntryCreateRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminEntryUpdateRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminEntryLifecycleRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  return { app, deps };
}

async function registerRecipeType(baseUrl: string, cookie: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/admin/v1/content-types`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ key: "recipe", label: "Recipe", fields: [] }),
  });
  assert.equal(res.status, 201);
}

/** Tombstones the `recipe` content type registered by {@link registerRecipeType} (starts at
 *  version 1). EC-09: a content type must be `deprecated` before it can be `tombstone`d, so this
 *  drives both transitions in sequence rather than jumping straight to tombstone. */
async function tombstoneRecipeType(baseUrl: string, cookie: string): Promise<void> {
  const deprecateRes = await fetch(`${baseUrl}/api/admin/v1/content-types/recipe/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "deprecate", expectedVersion: 1 }),
  });
  assert.equal(deprecateRes.status, 200);

  const tombstoneRes = await fetch(`${baseUrl}/api/admin/v1/content-types/recipe/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "tombstone", expectedVersion: 2 }),
  });
  assert.equal(tombstoneRes.status, 200);
}

async function createRecipeEntry(baseUrl: string, cookie: string, slug = "eggs"): Promise<{ id: string; version: number }> {
  const res = await fetch(`${baseUrl}/api/admin/v1/entries`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "recipe", slug, title: "Eggs" }),
  });
  assert.equal(res.status, 201);
  const created = (await res.json()) as { entry: { id: string; version: number } };
  return created.entry;
}

test("entries routes: create denied 403 FORBIDDEN without admin.collections.manage preserves existing entries", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);

  // A populated store catches a denial path that accidentally clears or changes existing data.
  const existing = await createRecipeEntry(baseUrl, cookie, "existing-recipe");
  const before = await deps.entryRepo.listByWorkspace({ workspaceId: deps.workspaceId });

  // Denies every permission from this point on — same technique taxonomy-routes.test.ts's own
  // equivalent 403 test uses, applied here to lock create.ts's pre-conversion 403 shape before
  // it moves to the shared authorizeOrRespond helper.
  const authorize = deps.authorize;
  deps.authorize = async () => ({ allowed: false, reason: "test_denied" });

  const res = await fetch(`${baseUrl}/api/admin/v1/entries`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "recipe", slug: "eggs", title: "Eggs" }),
  });
  assert.equal(res.status, 403);
  const body = (await res.json()) as { error: string; code: string; details: { permission: string; reason: string } };
  assert.equal(body.code, "FORBIDDEN");
  assert.match(body.error, /^principal '.+' is not authorized for 'admin\.collections\.manage' \(test_denied\)$/);
  assert.deepEqual(body.details, { permission: "admin.collections.manage", reason: "test_denied" });
  deps.authorize = authorize;
  const listRes = await fetch(`${baseUrl}/api/admin/v1/entries`, { headers: { cookie } });
  assert.equal(listRes.status, 200);
  const listed = await listRes.json();
  assert.deepEqual(listed.items.map((row: { id: string; title: string; status: string; version: number }) => ({ id: row.id, title: row.title, status: row.status, version: row.version })), [
    { id: existing.id, title: "Eggs", status: "draft", version: existing.version },
  ]);
  assert.deepEqual(await deps.entryRepo.listByWorkspace({ workspaceId: deps.workspaceId }), before);
});

test("entries routes: create surfaces an authorize() failure as a 500 (INTERNAL_ERROR)", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);

  deps.authorize = async () => {
    throw new Error("boom");
  };

  const res = await fetch(`${baseUrl}/api/admin/v1/entries`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "recipe", slug: "eggs", title: "Eggs" }),
  });
  assert.equal(res.status, 500);
  const body = (await res.json()) as { error: string; code: string };
  // 88f429c25: the shared envelope conceals the cause behind an incident id (whole-body equality).
  assertAdminResponse({ actual: body, expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The entry operation could not be completed.", action: "Check the result before repeating this operation. Copy details and report this problem.", step: "entry operation" } });
});

test("entries routes: create requires type, slug, and title", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  for (const missing of ["type", "slug", "title"]) {
    const body: Record<string, string> = { type: "recipe", slug: "eggs", title: "Eggs" };
    delete body[missing];
    const res = await fetch(`${baseUrl}/api/admin/v1/entries`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
    assert.equal(res.status, 400, `missing ${missing}`);
    assert.equal((await res.json()).code, "VALIDATION_ERROR");
  }
});

// REGRESSION: fails if create.ts reverts `authorize: adaptLegacyAuthorize({ authorize: deps.authorize })` to `authorize: deps.authorize`.
test("entries routes: create preserves an entry-scoped grant through the write-service re-check", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);

  deps.authorize = async (params) =>
    params.entityType === "entry" ? { allowed: true, reason: "matched" } : { allowed: false, reason: "resource_scope_mismatch" };

  const created = await createRecipeEntry(baseUrl, cookie);
  const persisted = await deps.entryRepo.findById({ workspaceId: deps.workspaceId, id: created.id });
  assert.equal(persisted?.title, "Eggs");
  assert.equal(persisted?.status, "draft");
});

test("entries routes: create -> list -> update -> publish golden path (REQ-13/14/19/28)", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const typeRes = await fetch(`${baseUrl}/api/admin/v1/content-types`, {
    method: "POST", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ key: "recipe", label: "Recipe", fields: [{ name: "servings", kind: "integer", required: false, queryable: false }] }),
  });
  assert.equal(typeRes.status, 201);
  const initialFields = { ext: { site: { servings: 2 } } };
  const updatedFields = { ext: { site: { servings: 4 } } };

  const createRes = await fetch(`${baseUrl}/api/admin/v1/entries`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "recipe", slug: "eggs", title: "Eggs", fieldsJson: initialFields }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as { entry: { id: string; status: string; version: number } };
  assert.equal(created.entry.status, "draft");
  const entryId = created.entry.id;

  const listRes = await fetch(`${baseUrl}/api/admin/v1/entries?type=recipe`, { headers: { cookie } });
  assert.equal(listRes.status, 200);
  const listed = (await listRes.json()) as { items: Array<{ id: string; fieldsJson: unknown }> };
  assert.deepEqual(
    listed.items.map((i) => i.id),
    [entryId]
  );

  assert.deepEqual(listed.items[0].fieldsJson, initialFields);

  const updateRes = await fetch(`${baseUrl}/api/admin/v1/entries/${entryId}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "Scrambled Eggs", fieldsJson: updatedFields, expectedVersion: 1 }),
  });
  assert.equal(updateRes.status, 200);
  const updated = (await updateRes.json()) as { entry: { title: string; version: number } };
  assert.equal(updated.entry.title, "Scrambled Eggs");
  assert.equal(updated.entry.version, 2);

  const relistedRes = await fetch(`${baseUrl}/api/admin/v1/entries?type=recipe`, { headers: { cookie } });
  assert.equal(relistedRes.status, 200);
  assert.deepEqual((await relistedRes.json()).items[0].fieldsJson, updatedFields);

  const publishRes = await fetch(`${baseUrl}/api/admin/v1/entries/${entryId}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish", expectedVersion: 2 }),
  });
  assert.equal(publishRes.status, 200);
  const published = (await publishRes.json()) as { entry: { status: string; publishedAt: string | null } };
  assert.equal(published.entry.status, "published");
  assert.ok(published.entry.publishedAt);
  assert.equal(typeof published.entry.publishedAt, "string");
  assert.equal(new Date(published.entry.publishedAt!).toISOString(), published.entry.publishedAt);
});

/**
 * 2026-09-03 outbox-drain audit fix — `entries/create.ts` and `entries/update.ts` previously never
 * called `processOutbox` after a successful write, so `createEntry`'s `entry.created` and
 * `updateEntry`'s `entry.updated` events sat pending in the outbox forever: no `bus.subscribe`d
 * consumer (e.g. SEO's sitemap-cache invalidation, wired at `server/runtime/composition/app.ts`)
 * ever received them, regardless of how many writes happened. Proven here against the REAL
 * `InMemoryEventBus`/`InMemoryOutbox` pair `createRouteDeps()` composes, not a stub.
 */
test("entries routes: create drains the outbox so entry.created reaches bus subscribers immediately", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);

  const delivered: unknown[] = [];
  await deps.bus.subscribe({ eventName: "entry.created", handler: async (event) => {
    delivered.push(event);
  } });

  await createRecipeEntry(baseUrl, cookie, "eggs");

  assert.equal(delivered.length, 1, "entry.created must be delivered to bus subscribers right after a successful create, not left pending in the outbox");
});

test("entries routes: update drains the outbox so entry.updated reaches bus subscribers immediately", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  const delivered: unknown[] = [];
  await deps.bus.subscribe({ eventName: "entry.updated", handler: async (event) => {
    delivered.push(event);
  } });

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "Scrambled Eggs", expectedVersion: entry.version }),
  });
  assert.equal(res.status, 200);

  assert.equal(delivered.length, 1, "entry.updated must be delivered to bus subscribers right after a successful update, not left pending in the outbox");
});

test("entries routes: creating against a nonexistent content type is rejected CONTENT_TYPE_NOT_FOUND (INV-01)", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/entries`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "does-not-exist", slug: "x", title: "X" }),
  });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "CONTENT_TYPE_NOT_FOUND");
});

test("entries routes: a duplicate (workspaceId, type, slug) is rejected ENTRY_SLUG_CONFLICT (AC-21)", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);

  await fetch(`${baseUrl}/api/admin/v1/entries`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "recipe", slug: "eggs", title: "Eggs" }),
  });
  const res = await fetch(`${baseUrl}/api/admin/v1/entries`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "recipe", slug: "eggs", title: "Eggs Again" }),
  });
  assert.equal(res.status, 409);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "ENTRY_SLUG_CONFLICT");
});

test("entries routes: a body edit on an existing entry actually persists (REQ-28)", async (t) => {
  // The CRITICAL finding from the 2026-08-01 audit sweep, reproduced end-to-end
  // by two independent auditors: the route never read `bodyJson`, so editing an
  // existing entry's rich text returned 200 while the stored body kept its
  // pre-edit value. Silent data loss on the primary content surface, reported as
  // success. `features/entries/write-service.ts` always supported the field —
  // only this route and the admin client failed to carry it.
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);

  const before = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "before" }] }] };
  const after = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "AFTER" }] }] };

  const createRes = await fetch(`${baseUrl}/api/admin/v1/entries`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "recipe", slug: "body-edit", title: "Body edit", bodyJson: before }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as { entry: { id: string; version: number } };

  const updateRes = await fetch(`${baseUrl}/api/admin/v1/entries/${created.entry.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "Body edit", bodyJson: after, expectedVersion: created.entry.version }),
  });
  assert.equal(updateRes.status, 200);
  const updated = (await updateRes.json()) as { entry: { bodyJson: unknown; version: number } };
  assert.deepEqual(updated.entry.bodyJson, after, "the edited body must be what was saved, not the pre-edit one");

  // And it must be durable, not just echoed back in the response.
  const listRes = await fetch(`${baseUrl}/api/admin/v1/entries?type=recipe`, { headers: { cookie } });
  const listed = (await listRes.json()) as { items: Array<{ id: string; bodyJson: unknown }> };
  assert.deepEqual(listed.items.find((i) => i.id === created.entry.id)?.bodyJson, after);
});

test("entries routes: an update that omits bodyJson leaves the existing body alone (REQ-28)", async (t) => {
  // The other half of the contract, and why `undefined`-when-absent is
  // load-bearing: a title-only PUT must not clear the body.
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);

  const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "keep me" }] }] };
  const createRes = await fetch(`${baseUrl}/api/admin/v1/entries`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "recipe", slug: "title-only", title: "Title only", bodyJson: body }),
  });
  const created = (await createRes.json()) as { entry: { id: string; version: number } };

  const updateRes = await fetch(`${baseUrl}/api/admin/v1/entries/${created.entry.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "Renamed", expectedVersion: created.entry.version }),
  });
  assert.equal(updateRes.status, 200);
  const updated = (await updateRes.json()) as { entry: { title: string; bodyJson: unknown } };
  assert.equal(updated.entry.title, "Renamed");
  assert.deepEqual(updated.entry.bodyJson, body, "omitting bodyJson must preserve it, not clear it");
});

// --- Coverage gap fill (2026-09-03): update.ts / lifecycle.ts / list.ts branch coverage ---

test("entries routes: update denied 403 FORBIDDEN without admin.collections.manage", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  const authorize = deps.authorize;
  deps.authorize = async () => ({ allowed: false, reason: "test_denied" });

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "New title", expectedVersion: entry.version }),
  });
  assert.equal(res.status, 403);
  const body = (await res.json()) as { error: string; code: string; details: { permission: string; reason: string } };
  assert.equal(body.code, "FORBIDDEN");
  assert.match(body.error, /^principal '.+' is not authorized for 'admin\.collections\.manage' \(test_denied\)$/);
  assert.deepEqual(body.details, { permission: "admin.collections.manage", reason: "test_denied" });
  deps.authorize = authorize;
  const listRes = await fetch(`${baseUrl}/api/admin/v1/entries`, { headers: { cookie } });
  assert.equal(listRes.status, 200);
  const listed = await listRes.json();
  assert.deepEqual(listed.items.map((row: { id: string; title: string; status: string; version: number }) => ({ id: row.id, title: row.title, status: row.status, version: row.version })), [{ id: entry.id, title: "Eggs", status: "draft", version: entry.version }]);
});

test("entries routes: update without a numeric expectedVersion is rejected 400 VALIDATION_ERROR", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "New title" }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: string; code: string };
  assert.equal(body.code, "VALIDATION_ERROR");
  assert.equal(body.error, "'expectedVersion' (number) is required");
});

test("entries routes: a fields-only update (no `title` key at all) leaves the existing title alone", async (t) => {
  // The other half of `typeof body.title === "string" ? body.title : undefined` from the
  // existing bodyJson-omission test — `title` itself must survive being omitted too.
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ fieldsJson: { ext: { site: {} } }, expectedVersion: entry.version }),
  });
  assert.equal(res.status, 200);
  const updated = (await res.json()) as { entry: { title: string } };
  assert.equal(updated.entry.title, "Eggs", "omitting `title` must preserve it, not clear it");
});

test("entries routes: updating a nonexistent entry is rejected 404 ENTRY_NOT_FOUND", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/does-not-exist`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "X", expectedVersion: 1 }),
  });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "ENTRY_NOT_FOUND");
});

test("entries routes: updating an entry whose content type has been tombstoned is rejected 409 CONTENT_TYPE_NOT_ACTIVE (REQ-28/AC-45)", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);
  await tombstoneRecipeType(baseUrl, cookie);

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "New title", expectedVersion: entry.version }),
  });
  assert.equal(res.status, 409);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "CONTENT_TYPE_NOT_ACTIVE");
});

test("entries routes: updating with a stale expectedVersion is rejected 409 VERSION_CONFLICT", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "New title", expectedVersion: 999 }),
  });
  assert.equal(res.status, 409);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "VERSION_CONFLICT");
});

test("entries routes: updating with an un-enveloped fieldsJson is rejected 400 VALIDATION_ERROR", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ fieldsJson: { notEnveloped: true }, expectedVersion: entry.version }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "VALIDATION_ERROR");
});

/** Seeds the `widget`/`widget_area` content types exactly the way the widgets feature does on its first write. */
async function seedWidgetTypes(deps: RouteDeps): Promise<void> {
  await ensureWidgetContentTypesRegistered({
    deps: { host: buildWidgetHostPorts({ postWrites: deps.widgetPostWrites }, {}), contentTypeRepo: deps.contentTypeRepo, clock: deps.clock, ids: deps.idGen, outbox: deps.outbox },
    workspaceId: deps.workspaceId,
  });
}

test("entries routes: a widget-type entry with its payload under ext.site is rejected 400 VALIDATION_ERROR (the 2026-08-03 probe rows)", async (t) => {
  // The generic route passes no envelope owner. Before 2026-10-04 the chokepoint defaulted that to
  // "site", so this exact request validated against the `widget` type, returned 201, and wrote a
  // row the widgets reader can never parse — how two probe rows reached production. The owner now
  // comes from the content type itself.
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await seedWidgetTypes(deps);

  const res = await fetch(`${baseUrl}/api/admin/v1/entries`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "widget", slug: "probe", title: "Probe", fieldsJson: { ext: { site: { payload: "probe" } } } }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "VALIDATION_ERROR");
});

test("entries routes: the generic create and update routes write a widget envelope under ext.widget", async (t) => {
  // The other half of the same defect: with a caller-chosen owner defaulting to "site", the generic
  // `PUT /entries/:id` could never write a widget envelope at all.
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await seedWidgetTypes(deps);

  const createRes = await fetch(`${baseUrl}/api/admin/v1/entries`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "widget", slug: "real", title: "Real", fieldsJson: { ext: { widget: { payload: "{}" } } } }),
  });
  assert.equal(createRes.status, 201);
  const { entry } = (await createRes.json()) as { entry: { id: string; version: number } };

  const updateRes = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ fieldsJson: { ext: { widget: { payload: "{\"a\":1}" } } }, expectedVersion: entry.version }),
  });
  assert.equal(updateRes.status, 200);
});

test("entries routes: update's write-service chokepoint re-check no longer diverges from the route's own pre-check (2026-09-03 RBAC audit fix)", async (t) => {
  // FIXED 2026-09-03 (was a bug, not a spec): `update.ts`'s own pre-check calls `deps.authorize`
  // with `entityType: "entry"`; `features/entries/write-service.ts`'s
  // `resolveExistingEntryForTransition` (the chokepoint `updateEntry` shares with
  // `publishEntry`/`unpublishEntry`) used to call the SAME `deps.authorize` a second time WITHOUT
  // `entityType`. A real RBAC policy scoped to `resourceType: "entry"` passed the route's own
  // check and was then wrongly denied by the chokepoint's re-check with `resource_scope_mismatch`
  // — a spurious 403 for a correctly-scoped principal (owner/unscoped grants never hit this,
  // which is why it went unnoticed). The chokepoint now passes `entityType: "entry"` too, matching
  // the route exactly — this test (previously named "...enforces FORBIDDEN even though the
  // route's own pre-check passed", which enshrined the divergence as expected behavior) now
  // proves the SAME `entityType`-gated mock allows the request all the way through, since both
  // layers agree.
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  deps.authorize = async (params) =>
    params.entityType === "entry" ? { allowed: true, reason: "matched" } : { allowed: false, reason: "resource_scope_mismatch" };

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "New title", expectedVersion: entry.version }),
  });
  assert.equal(res.status, 200, "an entry-scoped grant must be allowed by both the route pre-check AND the chokepoint re-check");
  const body = (await res.json()) as { entry: { title: string } };
  assert.equal(body.entry.title, "New title");
});

test("entries routes: update surfaces an authorize() Error as 500 (INTERNAL_ERROR) behind the concealed incident envelope", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  deps.authorize = async () => {
    throw new Error("boom");
  };

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "New title", expectedVersion: entry.version }),
  });
  assert.equal(res.status, 500);
  const body = (await res.json()) as { error: string; code: string };
  // 88f429c25: the shared envelope conceals the cause behind an incident id (whole-body equality).
  assertAdminResponse({ actual: body, expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The entry save could not be completed.", action: "Check whether your changes were saved before repeating the save. Copy details and report this problem.", step: "Save entry" } });
});

test("entries routes: update surfaces a non-Error throw as 500 (INTERNAL_ERROR) with a generic message", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  deps.authorize = async () => {
    // eslint-disable-next-line @typescript-eslint/no-throw-literal
    throw "boom";
  };

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "New title", expectedVersion: entry.version }),
  });
  assert.equal(res.status, 500);
  const body = (await res.json()) as { error: string; code: string };
  // 88f429c25: the shared envelope conceals the cause behind an incident id (whole-body equality).
  assertAdminResponse({ actual: body, expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The entry save could not be completed.", action: "Check whether your changes were saved before repeating the save. Copy details and report this problem.", step: "Save entry" } });
});

test("entries routes: lifecycle denied 403 FORBIDDEN without admin.collections.manage", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  const authorize = deps.authorize;
  deps.authorize = async () => ({ allowed: false, reason: "test_denied" });

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish", expectedVersion: entry.version }),
  });
  assert.equal(res.status, 403);
  const body = (await res.json()) as { error: string; code: string; details: { permission: string; reason: string } };
  assert.equal(body.code, "FORBIDDEN");
  assert.match(body.error, /^principal '.+' is not authorized for 'admin\.collections\.manage' \(test_denied\)$/);
  assert.deepEqual(body.details, { permission: "admin.collections.manage", reason: "test_denied" });
  deps.authorize = authorize;
  const listRes = await fetch(`${baseUrl}/api/admin/v1/entries`, { headers: { cookie } });
  assert.equal(listRes.status, 200);
  const listed = await listRes.json();
  assert.deepEqual(listed.items.map((row: { id: string; title: string; status: string; version: number }) => ({ id: row.id, title: row.title, status: row.status, version: row.version })), [{ id: entry.id, title: "Eggs", status: "draft", version: entry.version }]);
});

test("entries routes: lifecycle with an unrecognized op is rejected 400 VALIDATION_ERROR", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "archive", expectedVersion: entry.version }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: string; code: string };
  assert.equal(body.code, "VALIDATION_ERROR");
  assert.equal(body.error, "'op' must be one of 'publish', 'unpublish'");
});

test("entries routes: lifecycle without a numeric expectedVersion is rejected 400 VALIDATION_ERROR", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish" }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: string; code: string };
  assert.equal(body.code, "VALIDATION_ERROR");
  assert.equal(body.error, "'expectedVersion' (number) is required");
});

test("entries routes: lifecycle on a nonexistent entry is rejected 404 ENTRY_NOT_FOUND", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/does-not-exist/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish", expectedVersion: 1 }),
  });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "ENTRY_NOT_FOUND");
});

test("entries routes: lifecycle on an entry whose content type has been tombstoned is rejected 409 CONTENT_TYPE_NOT_ACTIVE (REQ-28/AC-45)", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);
  await tombstoneRecipeType(baseUrl, cookie);

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish", expectedVersion: entry.version }),
  });
  assert.equal(res.status, 409);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "CONTENT_TYPE_NOT_ACTIVE");
});

test("entries routes: lifecycle with a stale expectedVersion is rejected 409 VERSION_CONFLICT", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish", expectedVersion: 999 }),
  });
  assert.equal(res.status, 409);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "VERSION_CONFLICT");
});

test("entries routes: lifecycle's write-service chokepoint re-check no longer diverges from the route's own pre-check (2026-09-03 RBAC audit fix)", async (t) => {
  // Same fix as update.ts's equivalent test above — `publishEntry`/`unpublishEntry` share
  // `resolveExistingEntryForTransition`, which now passes `entityType: "entry"` to `deps.authorize`
  // the same way the route's own pre-check always has.
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  deps.authorize = async (params) =>
    params.entityType === "entry" ? { allowed: true, reason: "matched" } : { allowed: false, reason: "resource_scope_mismatch" };

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish", expectedVersion: entry.version }),
  });
  assert.equal(res.status, 200, "an entry-scoped grant must be allowed by both the route pre-check AND the chokepoint re-check");
  const body = (await res.json()) as { entry: { status: string } };
  assert.equal(body.entry.status, "published");
});

// REGRESSION: fails if lifecycle.ts reverts `authorize: adaptLegacyAuthorize({ authorize: deps.authorize })` to `authorize: deps.authorize`.
test("entries routes: unpublish preserves an entry-scoped grant through the write-service re-check", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);
  const publish = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish", expectedVersion: entry.version }),
  });
  assert.equal(publish.status, 200);
  const published = await publish.json();

  deps.authorize = async (params) =>
    params.entityType === "entry" ? { allowed: true, reason: "matched" } : { allowed: false, reason: "resource_scope_mismatch" };

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "unpublish", expectedVersion: published.entry.version }),
  });
  assert.equal(res.status, 200);
  // Unpublish lands on "unpublished", not "draft" — the same contract the unpublish tests below pin.
  assert.equal((await res.json()).entry.status, "unpublished");
  assert.equal((await deps.entryRepo.findById({ workspaceId: deps.workspaceId, id: entry.id }))?.status, "unpublished");
});

test("entries routes: lifecycle surfaces an authorize() Error as 500 (INTERNAL_ERROR) behind the concealed incident envelope", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  deps.authorize = async () => {
    throw new Error("boom");
  };

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish", expectedVersion: entry.version }),
  });
  assert.equal(res.status, 500);
  const body = (await res.json()) as { error: string; code: string };
  // 88f429c25: the shared envelope conceals the cause behind an incident id (whole-body equality).
  assertAdminResponse({ actual: body, expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The entry operation could not be completed.", action: "Check the result before repeating this operation. Copy details and report this problem.", step: "entry operation" } });
});

test("entries routes: lifecycle surfaces a non-Error throw as 500 (INTERNAL_ERROR) with a generic message", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  deps.authorize = async () => {
    // eslint-disable-next-line @typescript-eslint/no-throw-literal
    throw "boom";
  };

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish", expectedVersion: entry.version }),
  });
  assert.equal(res.status, 500);
  const body = (await res.json()) as { error: string; code: string };
  // 88f429c25: the shared envelope conceals the cause behind an incident id (whole-body equality).
  assertAdminResponse({ actual: body, expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The entry operation could not be completed.", action: "Check the result before repeating this operation. Copy details and report this problem.", step: "entry operation" } });
});

test("entries routes: list denied 403 FORBIDDEN without admin.collections.read", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  deps.authorize = async () => ({ allowed: false, reason: "test_denied" });

  const res = await fetch(`${baseUrl}/api/admin/v1/entries`, { headers: { cookie } });
  assert.equal(res.status, 403);
  const body = (await res.json()) as { error: string; code: string; details: { permission: string; reason: string } };
  assert.equal(body.code, "FORBIDDEN");
  assert.match(body.error, /^principal '.+' is not authorized for 'admin\.collections\.read' \(test_denied\)$/);
  assert.deepEqual(body.details, { permission: "admin.collections.read", reason: "test_denied" });
});

test("entries routes: list without a `type` filter returns every content type's entries", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);

  const typeRes = await fetch(`${baseUrl}/api/admin/v1/content-types`, {
    method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ key: "article", label: "Article", fields: [] }),
  });
  assert.equal(typeRes.status, 201);
  const createRes = await fetch(`${baseUrl}/api/admin/v1/entries`, {
    method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ type: "article", slug: "news", title: "News" }),
  });
  assert.equal(createRes.status, 201);
  const article = (await createRes.json()).entry;

  const res = await fetch(`${baseUrl}/api/admin/v1/entries`, { headers: { cookie } });
  assert.equal(res.status, 200);
  const listed = (await res.json()) as { items: Array<{ id: string }> };
  assert.deepEqual(
    listed.items.map((i) => i.id).sort(),
    [entry.id, article.id].sort()
  );
  for (const [type, id] of [["recipe", entry.id], ["article", article.id]]) {
    const filteredRes = await fetch(`${baseUrl}/api/admin/v1/entries?type=${type}`, { headers: { cookie } });
    assert.equal(filteredRes.status, 200);
    assert.deepEqual((await filteredRes.json()).items.map((row: { id: string }) => row.id), [id]);
  }
});

test("entries routes: list surfaces an authorize() Error as 500 (INTERNAL_ERROR) behind the concealed incident envelope", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  deps.authorize = async () => {
    throw new Error("boom");
  };

  const res = await fetch(`${baseUrl}/api/admin/v1/entries`, { headers: { cookie } });
  assert.equal(res.status, 500);
  const body = (await res.json()) as { error: string; code: string };
  // 88f429c25: the shared envelope conceals the cause behind an incident id (whole-body equality).
  assertAdminResponse({ actual: body, expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The entries could not be loaded.", action: "Try loading them again. If it still fails, copy details and report this problem.", step: "Load entries" } });
});

test("entries routes: list surfaces a non-Error throw as 500 (INTERNAL_ERROR) with a generic message", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  deps.authorize = async () => {
    // eslint-disable-next-line @typescript-eslint/no-throw-literal
    throw "boom";
  };

  const res = await fetch(`${baseUrl}/api/admin/v1/entries`, { headers: { cookie } });
  assert.equal(res.status, 500);
  const body = (await res.json()) as { error: string; code: string };
  // 88f429c25: the shared envelope conceals the cause behind an incident id (whole-body equality).
  assertAdminResponse({ actual: body, expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The entries could not be loaded.", action: "Try loading them again. If it still fails, copy details and report this problem.", step: "Load entries" } });
});

// --- Publish/unpublish idempotency (2026-09-03 owner ruling on SPEC-020-state.spec.md vs
// AC-45/api.spec.md): PUBLISH_ENTRY/UNPUBLISH_ENTRY are idempotent state assertions, not a strict
// FSM — `write-service.ts`'s `transitionEntryStatus` has no `current.status === target.status`
// guard, so every call (first or repeat) re-runs the full write: version bump, `publishedAt`
// (re)stamp, a new `EntryRevision`, and a fresh outbox event. These tests pin that behavior so it
// isn't "fixed" into a rejecting guard later, and so propagation isn't silently dropped on a
// repeat call. See the amended precondition/failure-handling cells at SPEC-020-state.spec.md's
// `PUBLISH_ENTRY`/`UNPUBLISH_ENTRY` rows for the governing contract. ---

/** Counts pending `entry.published`/`entry.unpublished` outbox rows for one entry, using the real
 *  `OutboxPort.claimPending` surface (`@jini-ai/cms/core`) rather than reaching into the in-memory
 *  outbox's private storage — the same surface `processOutbox` itself uses to drain the queue. */
async function countPendingEntryEvents(deps: RouteDeps, entryId: string, eventName: string): Promise<number> {
  const farFuture = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
  const claimed = await deps.outbox.claimPending({ batchSize: 1000, nowIso: farFuture });
  return claimed.filter((row) => row.event.name === eventName && (row.event.payload as { entryId?: string }).entryId === entryId).length;
}

test("entries routes: republishing an already-published, unchanged entry re-fires its publish effects independently of another entry", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);
  const otherEntry = await createRecipeEntry(baseUrl, cookie, "other-recipe");

  // 2026-09-03 outbox-drain audit fix: `entries/lifecycle.ts` now calls `processOutbox` after
  // every successful write, so a delivered `entry.published` event is no longer observable as a
  // pending outbox row (see `countPendingEntryEvents`'s doc below) — it must be observed at the
  // bus, the same way a real `bus.subscribe`d consumer (SEO's sitemap-cache invalidation) would.
  const deliveredPublishedEvents: Array<{ payload: { entryId?: string } }> = [];
  const publishedEntryIds: Array<string | undefined> = [];
  await deps.bus.subscribe({ eventName: "entry.published", handler: async (event) => {
    publishedEntryIds.push((event.payload as { entryId?: string }).entryId);
    if ((event.payload as { entryId?: string }).entryId === entry.id) {
      deliveredPublishedEvents.push(event as { payload: { entryId?: string } });
    }
  } });

  const firstTime = deps.clock.nowIso();
  const secondTime = new Date(Date.parse(firstTime) + 1000).toISOString();
  let now = firstTime;
  deps.clock.nowIso = () => now;
  deps.clock.nowMs = () => Date.parse(now);

  // An unrelated publication must keep its own identity and never count as this entry's repeat.
  const otherPublish = await fetch(`${baseUrl}/api/admin/v1/entries/${otherEntry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish", expectedVersion: otherEntry.version }),
  });
  assert.equal(otherPublish.status, 200);
  const otherStored = await deps.entryRepo.findById({ workspaceId: deps.workspaceId, id: otherEntry.id });
  assert.ok(otherStored);
  assert.equal(otherStored.status, "published");
  const targetBefore = await deps.entryRepo.findById({ workspaceId: deps.workspaceId, id: entry.id });
  assert.ok(targetBefore);
  assert.equal(targetBefore.status, "draft");
  assert.equal(targetBefore.version, 1);
  assert.deepEqual(publishedEntryIds, [otherEntry.id]);
  assert.deepEqual(deliveredPublishedEvents, []);

  const firstPublish = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish", expectedVersion: entry.version }),
  });
  assert.equal(firstPublish.status, 200);
  const first = (await firstPublish.json()) as { entry: { status: string; version: number; publishedAt: string | null } };
  assert.equal(first.entry.status, "published");
  assert.equal(first.entry.version, 2);
  assert.ok(first.entry.publishedAt);
  assert.equal(first.entry.publishedAt, firstTime);

  now = secondTime;
  const secondPublish = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish", expectedVersion: first.entry.version }),
  });
  // AC-45/api.spec.md govern: no "already published" error code exists in the error table, so this
  // must succeed (200), not reject — the owner's 2026-09-03 ruling on the contradicting
  // SPEC-020-state.spec.md draft.
  assert.equal(secondPublish.status, 200);
  const second = (await secondPublish.json()) as { entry: { status: string; version: number; publishedAt: string | null } };
  assert.equal(second.entry.status, "published");
  // The write pipeline re-ran in full, not a no-op: version keeps advancing and publishedAt is
  // re-stamped to the new call's `now` (never null, never before the first publish's stamp).
  assert.equal(second.entry.version, 3);
  assert.ok(second.entry.publishedAt);
  assert.ok(new Date(second.entry.publishedAt as string).getTime() >= new Date(first.entry.publishedAt as string).getTime());
  assert.equal(second.entry.publishedAt, secondTime);

  // The redundant publish enqueued AND delivered its OWN outbox event rather than being skipped —
  // proves downstream propagation (SEO/search/webhook consumers, whenever wired) actually sees the
  // repeat action, not merely that a row was written and left stranded pending forever (the bug
  // the 2026-09-03 outbox-drain audit fixed: this route previously never called `processOutbox`,
  // so `bus.subscribe`d consumers never received ANY entries event, regardless of how many
  // accumulated in the outbox).
  assert.equal(deliveredPublishedEvents.length, 2, "each publish call — first and redundant — must enqueue AND deliver its own entry.published event");
  assert.deepEqual(publishedEntryIds, [otherEntry.id, entry.id, entry.id]);
  assert.deepEqual(await deps.entryRepo.findById({ workspaceId: deps.workspaceId, id: otherEntry.id }), otherStored);

  // And nothing is left stranded: a drained event must not still be claimable as pending.
  const stillPendingCount = await countPendingEntryEvents(deps, entry.id, "entry.published");
  assert.equal(stillPendingCount, 0, "a delivered event must not remain in the outbox as pending");
});

test("entries routes: an entry's content edit while it is already published is visible immediately, and republishing afterward does not lose or revert it", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);

  const before = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "before" }] }] };
  const after = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "AFTER" }] }] };

  const createRes = await fetch(`${baseUrl}/api/admin/v1/entries`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ type: "recipe", slug: "republish-edit", title: "Eggs", bodyJson: before }),
  });
  const created = (await createRes.json()) as { entry: { id: string; version: number } };

  const publishRes = await fetch(`${baseUrl}/api/admin/v1/entries/${created.entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish", expectedVersion: created.entry.version }),
  });
  assert.equal(publishRes.status, 200);
  const published = (await publishRes.json()) as { entry: { version: number } };

  // Entries have no separate draft/live copy — `updateEntry` mutates the SAME row `publishEntry`
  // flips `status` on, regardless of current status (REQ-28: only a tombstoned owning type blocks
  // it). So an edit made while an entry is already published is live immediately, with no
  // republish required to propagate it.
  const updateRes = await fetch(`${baseUrl}/api/admin/v1/entries/${created.entry.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "Scrambled Eggs", bodyJson: after, expectedVersion: published.entry.version }),
  });
  assert.equal(updateRes.status, 200);
  const updated = (await updateRes.json()) as { entry: { version: number; status: string } };
  assert.equal(updated.entry.status, "published", "editing a published entry's content must not change its status");

  const listAfterEditRes = await fetch(`${baseUrl}/api/admin/v1/entries?type=recipe`, { headers: { cookie } });
  const listedAfterEdit = (await listAfterEditRes.json()) as { items: Array<{ id: string; title: string; bodyJson: unknown }> };
  const rowAfterEdit = listedAfterEdit.items.find((i) => i.id === created.entry.id);
  assert.equal(rowAfterEdit?.title, "Scrambled Eggs", "the edit must be visible before any republish call");
  assert.deepEqual(rowAfterEdit?.bodyJson, after, "the edit must be visible before any republish call");

  const republishRes = await fetch(`${baseUrl}/api/admin/v1/entries/${created.entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "publish", expectedVersion: updated.entry.version }),
  });
  assert.equal(republishRes.status, 200);

  const listAfterRepublishRes = await fetch(`${baseUrl}/api/admin/v1/entries?type=recipe`, { headers: { cookie } });
  const listedAfterRepublish = (await listAfterRepublishRes.json()) as { items: Array<{ id: string; title: string; bodyJson: unknown }> };
  const rowAfterRepublish = listedAfterRepublish.items.find((i) => i.id === created.entry.id);
  assert.equal(rowAfterRepublish?.title, "Scrambled Eggs", "republishing must not revert the edited content");
  assert.deepEqual(rowAfterRepublish?.bodyJson, after, "republishing must not revert the edited content");
});

test("entries routes: unpublishing a published entry persists the takedown and delivers entry.unpublished", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);
  const publishRes = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ op: "publish", expectedVersion: entry.version }),
  });
  assert.equal(publishRes.status, 200);
  const published = (await publishRes.json()).entry;
  assert.equal(published.status, "published");
  const delivered: Array<{ entryId?: string }> = [];
  await deps.bus.subscribe({ eventName: "entry.unpublished", handler: async (event) => { delivered.push(event.payload as { entryId?: string }); } });
  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ op: "unpublish", expectedVersion: published.version }),
  });
  assert.equal(res.status, 200);
  const listRes = await fetch(`${baseUrl}/api/admin/v1/entries?type=recipe`, { headers: { cookie } });
  assert.equal(listRes.status, 200);
  const persisted = (await listRes.json()).items.find((row: { id: string }) => row.id === entry.id);
  assert.equal(persisted?.status, "unpublished");
  assert.equal(persisted?.version, published.version + 1);
  assert.deepEqual(delivered.map((event) => event.entryId), [entry.id]);
});

test("entries routes: unpublishing a draft entry that was never published succeeds — unpublish asserts 'not publicly visible', not a status-in-{published} FSM guard", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const entry = await createRecipeEntry(baseUrl, cookie);
  assert.equal(entry.version, 1);

  const res = await fetch(`${baseUrl}/api/admin/v1/entries/${entry.id}/lifecycle`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ op: "unpublish", expectedVersion: entry.version }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { entry: { status: string; version: number; publishedAt: string | null } };
  assert.equal(body.entry.status, "unpublished");
  assert.equal(body.entry.version, 2);
  // A draft's `publishedAt` was already null; unpublish only sets `publishedAt = now` when the
  // TARGET is `published` (`write-service.ts`'s `transitionEntryStatus`) — for an unpublish target
  // it's left untouched, so it stays null here rather than being back-filled.
  assert.equal(body.entry.publishedAt, null);
});

/**
 * `req.body ?? {}` (extractRouteHandler's own doc, `helpers/http-test-server.ts`): real
 * `body-parser` always assigns `req.body` (as `{}` at worst) before any handler runs, so the right
 * side of this `??` is unreachable through any real HTTP request. Restored 2026-09-03 after being
 * wrongly deleted as "unreachable dead code" -- the repo's established answer is to KEEP the guard
 * and exercise it with a hand-built `req` that deliberately violates that contract, the same way a
 * `default: throw` exhaustiveness guard is tested.
 */
test("entries update: `req.body ?? {}` fallback, forced via a direct handler call past auth with a real seeded principal", async () => {
  const { app, deps } = buildTestApp();
  await deps.identityReady;
  const ownerUser = await deps.userRepo.findByUsername({ workspaceId: deps.workspaceId, username: "admin" });
  assert.ok(ownerUser, "expected the seeded admin user");
  const ownerPrincipal = await deps.principalRepo.findById({ workspaceId: deps.workspaceId, id: ownerUser.principalId });
  assert.ok(ownerPrincipal, "expected the seeded admin principal");

  const handler = extractRouteHandler(app, "put", "/api/admin/v1/entries/:id");
  const { res, capture } = createCapturingResponse();
  res.locals.principal = ownerPrincipal;

  await handler({ params: { id: "entry-does-not-exist" } }, res); // no `body` key at all -> `req.body ?? {}` fallback

  assert.equal(capture.statusCode, 400);
  assert.equal((capture.jsonBody as { code: string }).code, "VALIDATION_ERROR");
});

test("entries lifecycle: `req.body ?? {}` fallback, forced via a direct handler call past auth with a real seeded principal", async () => {
  const { app, deps } = buildTestApp();
  await deps.identityReady;
  const ownerUser = await deps.userRepo.findByUsername({ workspaceId: deps.workspaceId, username: "admin" });
  assert.ok(ownerUser, "expected the seeded admin user");
  const ownerPrincipal = await deps.principalRepo.findById({ workspaceId: deps.workspaceId, id: ownerUser.principalId });
  assert.ok(ownerPrincipal, "expected the seeded admin principal");

  const handler = extractRouteHandler(app, "post", "/api/admin/v1/entries/:id/lifecycle");
  const { res, capture } = createCapturingResponse();
  res.locals.principal = ownerPrincipal;

  await handler({ params: { id: "entry-does-not-exist" } }, res); // no `body` key at all -> `req.body ?? {}` fallback

  assert.equal(capture.statusCode, 400);
  assert.equal((capture.jsonBody as { code: string }).code, "VALIDATION_ERROR");
});

for (const body of [{ type: 1, slug: "recipe", title: "Recipe" }, { type: "recipe", slug: 1, title: "Recipe" }, { type: "recipe", slug: "recipe", title: 1 }]) {
  test(`entry create rejects an invalid required string ${JSON.stringify(body)}`, async (t) => {
    const { app, deps } = buildTestApp();
    const { baseUrl, cookie } = await bootAuthenticated(app, t);
    const write = t.mock.method(deps.entryRepo, "save");
    const response = await fetch(`${baseUrl}/api/admin/v1/entries`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "'type', 'slug', and 'title' (strings) are required", code: "VALIDATION_ERROR" });
    assert.equal(write.mock.callCount(), 0);
  });
}

for (const status of ["deprecated", "tombstone"] as const) {
  test(`entry create refuses an owning type in ${status} state without writing`, async (t) => {
    const { app, deps } = buildTestApp();
    const { baseUrl, cookie } = await bootAuthenticated(app, t);
    await registerRecipeType(baseUrl, cookie);
    const owningType = await deps.contentTypeRepo.findByKey({ workspaceId: deps.workspaceId, key: "recipe" });
    assert.ok(owningType);
    await deps.contentTypeRepo.save({ ...owningType, status });
    const response = await fetch(`${baseUrl}/api/admin/v1/entries`, {
      method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ type: "recipe", slug: "eggs", title: "Eggs" }),
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "CONTENT_TYPE_NOT_ACTIVE");
    assert.deepEqual(await deps.entryRepo.listByWorkspace({ workspaceId: deps.workspaceId }), []);
  });
}

test("entry create refuses invalid fields rather than persisting an un-enveloped object", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  await registerRecipeType(baseUrl, cookie);
  const response = await fetch(`${baseUrl}/api/admin/v1/entries`, {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ type: "recipe", slug: "eggs", title: "Eggs", fieldsJson: { unexpected: "value" } }),
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "VALIDATION_ERROR");
  assert.deepEqual(await deps.entryRepo.listByWorkspace({ workspaceId: deps.workspaceId }), []);
});
