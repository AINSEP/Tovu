import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createApp, createRouteDeps } from "../runtime/composition/app.js";

/** Exercise the Pages editor's handles, bookmark ids and kind guard through authenticated HTTP. */

const WS = "workspace-local";

async function startServer(t: { after: (fn: () => Promise<void>) => void }) {
  const deps = createRouteDeps();
  const server = createServer(createApp(deps));
  server.listen(0);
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

async function createRow(baseUrl: string, cookie: string, surface: "posts" | "pages", title: string) {
  const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/${surface}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ title }),
  });
  const raw = await response.text();
  assert.equal(response.status, 201, `creating a ${surface} fixture failed: ${raw}`);
  return (JSON.parse(raw) as { post: { id: string; slug: string } }).post;
}

async function getPage(baseUrl: string, cookie: string, idOrSlug: string) {
  const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/pages/${idOrSlug}`, {
    headers: { cookie },
  });
  return { status: response.status, body: await response.text() };
}

test("GET /pages/:idOrSlug resolves a Page by its slug", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const page = await createRow(baseUrl, cookie, "pages", "Pricing");

  const { status, body } = await getPage(baseUrl, cookie, page.slug);

  assert.equal(status, 200, body);
  assert.equal((JSON.parse(body) as { post: { id: string } }).post.id, page.id);
});

test("GET /pages/:idOrSlug still resolves a Page by its real id (bookmark compatibility)", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const page = await createRow(baseUrl, cookie, "pages", "Pricing");

  const { status, body } = await getPage(baseUrl, cookie, page.id);

  assert.equal(status, 200, body);
  assert.equal((JSON.parse(body) as { post: { slug: string } }).post.slug, page.slug);
});

test("GET /pages/:idOrSlug resolves the root page from an encoded \"/\" (the admin's `home` alias fetch)", async (t) => {
  const { baseUrl, cookie } = await startServer(t);

  const { status, body } = await getPage(baseUrl, cookie, encodeURIComponent("/"));

  assert.equal(status, 200, body);
  assert.equal((JSON.parse(body) as { post: { slug: string } }).post.slug, "/");
});

test("GET /pages/:idOrSlug resolves the root from the admin's `home` handle and reports a missing root", async (t) => {
  const { baseUrl, cookie, deps } = await startServer(t);

  const { status, body } = await getPage(baseUrl, cookie, "home");

  assert.equal(status, 200, body);
  assert.equal((JSON.parse(body) as { post: { slug: string } }).post.slug, "/");

  const root = await deps.postRepo.findBySlug({ workspaceId: WS, slug: "/" });
  assert.ok(root);
  await deps.postRepo.save({ ...root, deletedAt: root.updatedAt });

  const missing = await getPage(baseUrl, cookie, "home");
  assert.equal(missing.status, 404, missing.body);
  const error = JSON.parse(missing.body) as { code: string; error: string };
  assert.equal(error.code, "ENTRY_NOT_FOUND");
  assert.equal(error.error, "There is no home page yet. Give a page the address '/' to make it the home page.");
});

for (const surface of ["pages", "posts"] as const) {
  test(`GET /pages/home opens the root even when ${surface} owns the literal slug`, async (t) => {
    const { baseUrl, cookie } = await startServer(t);
    const literal = await createRow(baseUrl, cookie, surface, "Home");
    assert.equal(literal.slug, "home");

    const root = await getPage(baseUrl, cookie, "home");
    assert.equal(root.status, 200, root.body);
    assert.equal(JSON.parse(root.body).post.slug, "/");

    const handle = surface === "pages" ? literal.id : literal.slug;
    const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/${surface}/${handle}`, { headers: { cookie } });
    assert.equal(response.status, 200);
    const result = await response.json() as { post: { id: string } };
    assert.equal(result.post.id, literal.id);
  });
}

test("GET /pages/:idOrSlug 404s a Post's slug — kind mismatch, indistinguishable from not-found", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const post = await createRow(baseUrl, cookie, "posts", "A blog post");

  const { status, body } = await getPage(baseUrl, cookie, post.slug);

  assert.equal(status, 404, body);
  assert.equal((JSON.parse(body) as { code: string }).code, "ENTRY_NOT_FOUND");
});

test("GET /pages/:idOrSlug 404s a Post's id too", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const post = await createRow(baseUrl, cookie, "posts", "A blog post");

  const { status, body } = await getPage(baseUrl, cookie, post.id);

  assert.equal(status, 404, body);
  assert.equal((JSON.parse(body) as { code: string }).code, "ENTRY_NOT_FOUND");
});

test("GET /pages/:idOrSlug 404s a value that matches neither an id nor a slug", async (t) => {
  const { baseUrl, cookie } = await startServer(t);

  const { status, body } = await getPage(baseUrl, cookie, "no-such-page");

  assert.equal(status, 404, body);
  assert.equal((JSON.parse(body) as { code: string }).code, "ENTRY_NOT_FOUND");
});

test("GET /pages by id and slug requires content.read, and that grant alone suffices", async (t) => {
  const { baseUrl, cookie, deps } = await startServer(t);
  const page = await createRow(baseUrl, cookie, "pages", "Permission fixture page");
  for (const allowed of [false, true]) {
    const id = allowed ? "page-reader" : "page-no-grants";
    await deps.principalRepo.save({ id, workspaceId: WS, kind: "user", displayName: id, status: "active", createdAt: deps.clock.nowIso() });
    await deps.userRepo.save({ version: 1, principalId: id, workspaceId: WS, username: id, passwordHash: await deps.passwordHasher.hash({ password: "page-test-password" }) });
    if (allowed) {
      await deps.policyRepo.save({ version: 1, id: "page-read-policy", workspaceId: WS, name: "Read only", isBuiltin: false, isFrozen: false });
      await deps.policyPermissionRepo.save({ id: "page-read-permission", workspaceId: WS, policyId: "page-read-policy", permission: "content.read", resourceType: null, constraintJson: null });
      await deps.principalPolicyRepo.save({ id: "page-read-link", workspaceId: WS, principalId: id, policyId: "page-read-policy" });
    }
    const login = await fetch(`${baseUrl}/api/admin/v1/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: id, password: "page-test-password" }) });
    assert.equal(login.status, 200);
    const session = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    for (const identifier of [page.id, page.slug]) {
      const result = await getPage(baseUrl, session, identifier);
      assert.equal(result.status, allowed ? 200 : 403, result.body);
      if (allowed) assert.equal(JSON.parse(result.body).post.id, page.id);
      else {
        const body = JSON.parse(result.body);
        assert.equal(body.code, "FORBIDDEN");
        assert.equal(body.details.permission, "content.read");
      }
    }
  }
});
