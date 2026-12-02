import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createApp, createRouteDeps } from "../runtime/composition/app.js";
import { createInMemoryApp } from "../runtime/composition/memory-route-deps.js";
import type { RouteDeps } from "../routes/types.js";
import { extractRouteHandler, createCapturingResponse, loginAsBarePrincipal } from "./helpers/http-test-server.js";
import { assertAdminResponse } from "../inbound/admin-http/http/__tests__/assert-admin-response.js";

/**
 * @file The human-facing half of the delete feature: `DELETE /posts/:postId` and
 * `DELETE /pages/:pageId`, exercised through a real HTTP server against the real composition root
 * — the same harness `packet-one-routes.test.ts` uses, no mocking of the route stack.
 *
 * These are the routes the `content_post_delete` agent-tool mirrors, so what is certified here is
 * that a human clicking Delete and an agent's human-confirmed delete reach identical domain code.
 */

const WS = "workspace-local";

async function startServer(t: { after: (fn: () => Promise<void>) => void }) {
  const server = createServer(createInMemoryApp());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const login = await fetch(`${baseUrl}/api/admin/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "tovu-dev" }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";

  return { baseUrl, cookie };
}

/** Same as {@link startServer}, but also hands back the real `RouteDeps` the app was built from --
 *  needed by the coverage-gap tests below that monkey-patch `authorize`/`changeSets.insert` to
 *  force the `pages/delete.ts` route's ForbiddenError/rollback/500 branches, which no fixture data
 *  alone can reach. */
async function startServerWithDeps(t: { after: (fn: () => Promise<void>) => void }): Promise<{ baseUrl: string; cookie: string; deps: RouteDeps }> {
  const deps = createRouteDeps();
  const server = createServer(createApp(deps));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const login = await fetch(`${baseUrl}/api/admin/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "tovu-dev" }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";

  return { baseUrl, cookie, deps };
}

async function createRow(
  baseUrl: string,
  cookie: string,
  surface: "posts" | "pages",
  body: Record<string, unknown>
): Promise<{ id: string }> {
  const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/${surface}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  });
  // Read the body ONCE — `assert`'s message argument is evaluated eagerly, so `await
  // response.text()` inline would consume the stream before `response.json()` could.
  const raw = await response.text();
  assert.equal(response.status, 201, `creating a ${surface} fixture failed: ${raw}`);
  return { id: (JSON.parse(raw) as { post: { id: string } }).post.id };
}

test("POST post: reusing an Idempotency-Key returns DUPLICATE_COMMAND", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const request = {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie,
      "Idempotency-Key": "post-create-idempotency-retry",
    },
    body: JSON.stringify({ title: "Idempotent post" }),
  };

  const first = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts`, request);
  assert.equal(first.status, 201);

  const second = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts`, request);
  assert.equal(second.status, 409);
  const body = (await second.json()) as { code: string; changeSetId: string };
  assert.equal(body.code, "DUPLICATE_COMMAND");
  assert.ok(body.changeSetId);
});

test("POST page: reusing an Idempotency-Key returns DUPLICATE_COMMAND", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const request = {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie,
      "Idempotency-Key": "page-create-idempotency-retry",
    },
    body: JSON.stringify({ title: "Idempotent page" }),
  };

  const first = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/pages`, request);
  assert.equal(first.status, 201);

  const second = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/pages`, request);
  assert.equal(second.status, 409);
  const body = (await second.json()) as { code: string; changeSetId: string };
  assert.equal(body.code, "DUPLICATE_COMMAND");
  assert.ok(body.changeSetId);
});

test("DELETE post: trashes the row, which then 404s and vanishes from the list", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const { id } = await createRow(baseUrl, cookie, "posts", { title: "Doomed Post", status: "published" });

  const deleted = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${id}`, { method: "DELETE", headers: { cookie } });
  const deletedRaw = await deleted.text();
  assert.equal(deleted.status, 200, deletedRaw);
  const body = JSON.parse(deletedRaw) as { post: { id: string; version: number } };
  assert.equal(body.post.id, id);
  assert.equal(body.post.version, 2, "a trash advances the version");

  const fetched = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${id}`, { headers: { cookie } });
  assert.equal(fetched.status, 404, "a trashed post must 404 on read");

  const listed = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts`, { headers: { cookie } });
  const { posts } = (await listed.json()) as { posts: Array<{ id: string }> };
  assert.equal(posts.some((p) => p.id === id), false, "a trashed post must not appear in the admin list");
});

test("DELETE post: a trashed PUBLISHED post disappears from the public content route too", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const { id } = await createRow(baseUrl, cookie, "posts", { title: "Public Post", slug: "public-post", status: "published" });

  const before = await fetch(`${baseUrl}/api/content/v1/workspaces/${WS}/posts/public-post`);
  assert.equal(before.status, 200, "sanity: the fixture is publicly visible before the delete");

  await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${id}`, { method: "DELETE", headers: { cookie } });

  const after = await fetch(`${baseUrl}/api/content/v1/workspaces/${WS}/posts/public-post`);
  assert.equal(after.status, 404, "a trashed post must leave the public site immediately");
});

test("DELETE post: deleting twice 404s the second time (a trashed row is not-found)", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const { id } = await createRow(baseUrl, cookie, "posts", { title: "Twice" });

  assert.equal((await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${id}`, { method: "DELETE", headers: { cookie } })).status, 200);
  const second = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${id}`, { method: "DELETE", headers: { cookie } });
  assert.equal(second.status, 404);
  assert.equal(((await second.json()) as { code: string }).code, "ENTRY_NOT_FOUND");
});

test("DELETE post: an unknown id 404s, and an unknown workspace 404s", async (t) => {
  const { baseUrl, cookie } = await startServer(t);

  const unknownId = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/no-such-post`, { method: "DELETE", headers: { cookie } });
  assert.equal(unknownId.status, 404);

  const unknownWs = await fetch(`${baseUrl}/api/admin/v1/workspaces/not-a-workspace/posts/post-home`, { method: "DELETE", headers: { cookie } });
  assert.equal(unknownWs.status, 404);
});

test("DELETE post: requires an admin session", async (t) => {
  const { baseUrl } = await startServer(t);
  const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/post-home`, { method: "DELETE" });
  assert.equal(response.status, 401);
  assert.equal((await response.json() as { code: string }).code, "UNAUTHENTICATED");
});

test("DELETE post denies a signed-in principal without content.write and preserves the post", async (t) => {
  const { baseUrl, cookie, deps } = await startServerWithDeps(t);
  const { id } = await createRow(baseUrl, cookie, "posts", { title: "Restricted Post", status: "published" });
  const before = await deps.postRepo.findById({ workspaceId: WS, id });
  const restricted = await loginAsBarePrincipal(deps, baseUrl);
  const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${id}`, { method: "DELETE", headers: { cookie: restricted } });
  assert.equal(response.status, 403);
  const body = await response.json() as { code: string; details: { permission: string } };
  assert.equal(body.code, "FORBIDDEN");
  assert.equal(body.details.permission, "content.write");
  assert.deepEqual(await deps.postRepo.findById({ workspaceId: WS, id }), before);
  assert.equal((await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${id}`, { headers: { cookie } })).status, 200);
});

test("DELETE page: trashes a page and removes it from the pages list", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const { id } = await createRow(baseUrl, cookie, "pages", { title: "Doomed Page" });

  const deleted = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/pages/${id}`, { method: "DELETE", headers: { cookie } });
  assert.equal(deleted.status, 200, `delete failed with ${deleted.status}`);

  const listed = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/pages`, { headers: { cookie } });
  const { posts } = (await listed.json()) as { posts: Array<{ id: string }> };
  assert.equal(posts.some((p) => p.id === id), false);
});

test("DELETE page: a kind:'post' id 404s through the /pages surface (kind guard, indistinguishable from not-found)", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const { id } = await createRow(baseUrl, cookie, "posts", { title: "A Post, Not A Page" });

  const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/pages/${id}`, { method: "DELETE", headers: { cookie } });
  assert.equal(response.status, 404);
  assert.equal(((await response.json()) as { code: string }).code, "ENTRY_NOT_FOUND");

  // And the post itself must be untouched by the refused call.
  const stillThere = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${id}`, { headers: { cookie } });
  assert.equal(stillThere.status, 200, "the refused pages-surface delete must not have trashed the post");
});

test("DELETE post: the delete is REVERSIBLE — reverting its change set restores the row", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const { id } = await createRow(baseUrl, cookie, "posts", { title: "Recoverable", slug: "recoverable", status: "published" });

  await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${id}`, { method: "DELETE", headers: { cookie } });
  assert.equal((await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${id}`, { headers: { cookie } })).status, 404);

  // Find the change set the delete recorded.
  const listed = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/change-sets`, { headers: { cookie } });
  const listedRaw = await listed.text();
  assert.equal(listed.status, 200, listedRaw);
  const { changeSets } = JSON.parse(listedRaw) as { changeSets: Array<{ id: string; summary: string }> };
  const deleteChangeSet = changeSets.find((c) => c.summary === `Delete post ${id}`);
  assert.ok(deleteChangeSet, `no change set recorded the delete; saw ${JSON.stringify(changeSets.map((c) => c.summary))}`);

  const reverted = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/change-sets/${deleteChangeSet.id}/revert`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
  });
  assert.equal(reverted.status, 200, `revert failed with ${reverted.status}`);

  // The whole point of choosing a SOFT delete: the row comes back, intact.
  const restored = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${id}`, { headers: { cookie } });
  const restoredRaw = await restored.text();
  assert.equal(restored.status, 200, `reverting the delete change set must restore the post; got ${restoredRaw}`);
  const payload = JSON.parse(restoredRaw) as { post: { title: string; slug: string; status: string } };
  assert.equal(payload.post.title, "Recoverable", "the restore must be lossless");
  assert.equal(payload.post.slug, "recoverable");
  assert.equal(payload.post.status, "published");
});

test("DELETE page: a workspace id that is not this site's is 404, before any command runs", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const { id } = await createRow(baseUrl, cookie, "pages", { title: "Wrong Workspace Target" });

  const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/not-a-workspace/pages/${id}`, {
    method: "DELETE",
    headers: { cookie },
  });
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, "workspace was not found");

  // And the page itself must be untouched.
  const stillThere = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/pages/${id}`, { headers: { cookie } });
  assert.equal(stillThere.status, 200, "a mismatched-workspace delete must not have trashed the page");
});

test("DELETE page: reusing an Idempotency-Key on the delete route itself returns DUPLICATE_COMMAND", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const { id } = await createRow(baseUrl, cookie, "pages", { title: "Delete Twice Same Key" });

  const request = { method: "DELETE" as const, headers: { cookie, "Idempotency-Key": "page-delete-idempotency-retry" } };
  const first = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/pages/${id}`, request);
  assert.equal(first.status, 200, await first.text());

  const second = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/pages/${id}`, request);
  assert.equal(second.status, 409);
  const body = (await second.json()) as { code: string; changeSetId: string };
  assert.equal(body.code, "DUPLICATE_COMMAND");
  assert.ok(body.changeSetId);
});

test("DELETE page: denies 403 FORBIDDEN when authorize() rejects content.write", async (t) => {
  const { baseUrl, cookie, deps } = await startServerWithDeps(t);
  const { id } = await createRow(baseUrl, cookie, "pages", { title: "Forbidden Target" });

  const originalAuthorize = deps.authorize;
  deps.authorize = async () => ({ allowed: false, reason: "test_denied" });
  try {
    const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/pages/${id}`, { method: "DELETE", headers: { cookie } });
    assert.equal(response.status, 403);
    const body = (await response.json()) as { code: string; details: { permission: string; reason: string } };
    assert.equal(body.code, "FORBIDDEN");
    assert.deepEqual(body.details, { permission: "content.write", reason: "test_denied" });
  } finally {
    deps.authorize = originalAuthorize;
  }

  // The refused call must not have trashed the page.
  const stillThere = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/pages/${id}`, { headers: { cookie } });
  assert.equal(stillThere.status, 200);
});

test("DELETE page: a change-set record failure AFTER the mutation applied is rolled back (the page is NOT left trashed) and surfaces as a 500", async (t) => {
  const { baseUrl, cookie, deps } = await startServerWithDeps(t);
  const { id } = await createRow(baseUrl, cookie, "pages", { title: "Rollback Target", status: "published" });
  const prior = await deps.postRepo.findById({ workspaceId: WS, id });
  assert.ok(prior);
  const statusEvents: string[] = [];
  const originalEnqueue = deps.outbox.enqueue.bind(deps.outbox);
  deps.outbox.enqueue = async (event) => {
    if (event.name.startsWith("entry.")) statusEvents.push(event.name);
    await originalEnqueue(event);
  };

  const originalInsert = deps.changeSets.insert.bind(deps.changeSets);
  deps.changeSets.insert = async () => {
    throw new Error("simulated change-set persistence failure");
  };
  try {
    const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/pages/${id}`, { method: "DELETE", headers: { cookie } });
    assert.equal(response.status, 500);
    // Shared admin failure envelope: a correlatable id, never the change-set store's cause.
    const failureBody = await response.json();
    assertAdminResponse({ actual: failureBody, expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The page removal could not be confirmed.", action: "Check the list before repeating the removal. Copy details and report this problem.", step: "Remove page" } });
    assert.doesNotMatch(JSON.stringify(failureBody), /simulated change-set persistence failure/);
  } finally {
    deps.changeSets.insert = originalInsert;
    deps.outbox.enqueue = originalEnqueue;
  }

  // INV-01 (no mutation without a record): the compensating rollback must have restored the page,
  // not left it trashed with no audit trail.
  const afterRollback = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/pages/${id}`, { headers: { cookie } });
  assert.equal(afterRollback.status, 200, "a failed change-set record must roll the delete back, not leave the page trashed");
  const restored = (await afterRollback.json()) as { post: { status: string } };
  assert.equal(restored.post.status, "published", "the rollback must restore the exact pre-delete row");
  const current = await deps.postRepo.findById({ workspaceId: WS, id });
  assert.ok(current);
  for (const field of ["title", "slug", "status", "bodyFormat", "bodyHtml", "bodyJson", "deletedAt"] as const) {
    assert.deepEqual(current[field], prior[field], `${field} survives the rollback`);
  }
  const trash = await deps.trash.list({ workspaceId: WS, now: deps.clock.nowIso(), limit: 100 });
  assert.equal(trash.items.some((item) => item.entityId === id), false, "a restored page must not remain in the Trash index");
  const revisions = await deps.postRepo.listRevisions({ workspaceId: WS, postId: id });
  assert.equal(revisions.filter((revision) => revision.seq > current.version).length, 0);
  const latest = revisions.at(-1);
  assert.ok(latest);
  assert.equal(latest.seq, current.version);
  assert.equal(latest.stateJson.title, current.title);
  assert.equal(latest.stateJson.status, current.status);
  assert.deepEqual(statusEvents, ["entry.unpublished", "entry.published"], "the restored published page must compensate the delete's visibility event");
});

test("DELETE page: req.params.pageId is always populated by Express for a matched route (defensive ?? \"\" fallback is unreachable through real HTTP)", async () => {
  const deps = createRouteDeps();
  const app = createApp(deps);
  await deps.identityReady;
  // `getAuthedPrincipal` normally runs behind `requireAdminSession`, which `extractRouteHandler`
  // bypasses -- stand in with the REAL seeded owner principal (not a made-up id) so `authorize()`
  // actually grants `content.write` and the handler proceeds past auth into the command, the same
  // way it would for a real authenticated request.
  const ownerUser = await deps.userRepo.findByUsername({ workspaceId: deps.workspaceId, username: "admin" });
  assert.ok(ownerUser, "expected the seeded admin user");
  const ownerPrincipal = await deps.principalRepo.findById({ workspaceId: deps.workspaceId, id: ownerUser.principalId });
  assert.ok(ownerPrincipal, "expected the seeded admin principal");

  const handler = extractRouteHandler(app, "delete", "/api/admin/v1/workspaces/:workspaceId/pages/:pageId");
  const { res, capture } = createCapturingResponse();
  res.locals.principal = ownerPrincipal;

  // A hand-built req that violates Express's own routing contract on purpose (see
  // `extractRouteHandler`'s doc) -- `params.pageId` omitted -- so the `?? ""` fallback actually
  // executes, resolving to an id no page has -- `deletePost`'s ordinary not-found 404.
  await handler({ params: { workspaceId: WS }, get: () => undefined }, res);

  assert.equal(capture.statusCode, 404);
  assert.equal((capture.jsonBody as { code: string }).code, "ENTRY_NOT_FOUND");
});

test("DELETE page: req.params.workspaceId is likewise always populated by Express (its own ?? \"\" fallback is equally unreachable through real HTTP)", async () => {
  const app = createInMemoryApp();
  const handler = extractRouteHandler(app, "delete", "/api/admin/v1/workspaces/:workspaceId/pages/:pageId");
  const { res, capture } = createCapturingResponse();

  await handler({ params: {}, get: () => undefined }, res);

  assert.equal(capture.statusCode, 404);
  assert.deepEqual(capture.jsonBody, { error: "workspace was not found" });
});

test("DELETE post: req.params.workspaceId / postId fallbacks (direct invoke past Express's routing contract) 404 the workspace, then 404 ENTRY_NOT_FOUND for the empty id", async () => {
  const deps = createRouteDeps();
  const app = createApp(deps);
  await deps.identityReady;
  const ownerUser = await deps.userRepo.findByUsername({ workspaceId: deps.workspaceId, username: "admin" });
  assert.ok(ownerUser, "expected the seeded admin user");
  const ownerPrincipal = await deps.principalRepo.findById({ workspaceId: deps.workspaceId, id: ownerUser.principalId });
  assert.ok(ownerPrincipal, "expected the seeded admin principal");
  const handler = extractRouteHandler(app, "delete", "/api/admin/v1/workspaces/:workspaceId/posts/:postId");

  const noWorkspace = createCapturingResponse();
  await handler({ params: {}, get: () => undefined }, noWorkspace.res);
  assert.equal(noWorkspace.capture.statusCode, 404);
  assert.deepEqual(noWorkspace.capture.jsonBody, { error: "workspace was not found" });

  const noPostId = createCapturingResponse();
  noPostId.res.locals.principal = ownerPrincipal;
  await handler({ params: { workspaceId: WS }, get: () => undefined }, noPostId.res);
  assert.equal(noPostId.capture.statusCode, 404);
  assert.equal((noPostId.capture.jsonBody as { code: string }).code, "ENTRY_NOT_FOUND");
});

test("DELETE post: reusing an Idempotency-Key on the delete route itself returns DUPLICATE_COMMAND", async (t) => {
  const { baseUrl, cookie } = await startServerWithDeps(t);
  const first = await createRow(baseUrl, cookie, "posts", { title: "Delete once" });
  const second = await createRow(baseUrl, cookie, "posts", { title: "Delete twice" });
  const headers = { cookie, "Idempotency-Key": "post-delete-idempotency-retry" };

  const ok = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${first.id}`, { method: "DELETE", headers });
  assert.equal(ok.status, 200);
  const replay = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${second.id}`, { method: "DELETE", headers });
  assert.equal(replay.status, 409);
  const body = (await replay.json()) as { code: string; changeSetId: string };
  assert.equal(body.code, "DUPLICATE_COMMAND");
  assert.ok(body.changeSetId);
  const untouched = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${second.id}`, { headers: { cookie } });
  assert.equal(untouched.status, 200, "the replayed key must not have trashed the second post");
});

test("DELETE post: losing the trash compare-and-set (the row moved mid-delete) is a 409 ENTRY_CONFLICT", async (t) => {
  const { baseUrl, cookie, deps } = await startServerWithDeps(t);
  const { id } = await createRow(baseUrl, cookie, "posts", { title: "Moving target" });
  deps.removePost = async () => ({ ok: false, reason: "version-changed" });

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/${id}`, { method: "DELETE", headers: { cookie } });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: `post '${id}' changed while it was being deleted`, code: "ENTRY_CONFLICT" });
});

test("DELETE post: when the row was invisible to captureInverse but present for the delete (a create racing in between), a failed change-set record cannot compensate and surfaces as a 500", async (t) => {
  const { baseUrl, cookie, deps } = await startServerWithDeps(t);
  const created = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title: "Racing row", slug: "racing-row" }),
  });
  assert.equal(created.status, 201);
  const { post } = (await created.json()) as { post: { id: string } };

  // Addressed by SLUG, so the route's up-front resolve reads `findBySlug`; the first `findById` is
  // therefore captureInverse's own read, which this hides, and the second is deletePost's.
  const realFindById = deps.postRepo.findById.bind(deps.postRepo);
  let findByIdCalls = 0;
  deps.postRepo.findById = async (input) => (++findByIdCalls === 1 ? null : realFindById(input));
  deps.changeSets.insert = async () => {
    throw new Error("change-set store unavailable");
  };
  let restoreAttempted = false;
  const realForget = deps.forgetRemovedPost;
  deps.forgetRemovedPost = async (...args) => {
    restoreAttempted = true;
    return realForget(...args);
  };

  const res = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/posts/racing-row`, { method: "DELETE", headers: { cookie } });
  assert.equal(res.status, 500);
  // Shared admin failure envelope: a correlatable id, never the change-set store's cause.
  const failureBody = await res.json();
  assertAdminResponse({ actual: failureBody, expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The post removal could not be confirmed.", action: "Check the list before repeating the removal. Copy details and report this problem.", step: "Remove post" } });
  assert.doesNotMatch(JSON.stringify(failureBody), /change-set store unavailable/);
  assert.equal(restoreAttempted, false, "with no captured prior row, rollback must not fabricate a restore");
  const stored = await realFindById({ workspaceId: WS, id: post.id });
  assert.ok(stored?.deletedAt, "the uncompensated trash marker is left in place, not silently undone");
});
