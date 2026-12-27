import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createApp, createRouteDeps } from "../runtime/composition/app.js";
import { loginAsBarePrincipal } from "./helpers/http-test-server.js";

/**
 * @file `GET /pages/:pageId/html-conversion`, the read behind the admin's "Convert to HTML to edit":
 * it returns a document-format page's content as HTML and changes nothing. The write stays
 * `PUT /pages/:pageId/html` with the version this read returned.
 */

const WS = "workspace-local";
const TEXT = "Have a question?";
const DOC = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: TEXT }] }] };

async function startServer(t: { after: (fn: () => Promise<void>) => void }) {
  const originalPassword = process.env.TOVU_ADMIN_PASSWORD;
  delete process.env.TOVU_ADMIN_PASSWORD;
  t.after(async () => {
    if (originalPassword === undefined) delete process.env.TOVU_ADMIN_PASSWORD;
    else process.env.TOVU_ADMIN_PASSWORD = originalPassword;
  });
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

type Row = { id: string; slug: string; version: number; bodyFormat: string; bodyHtml: string | null };

async function send(baseUrl: string, cookie: string, method: string, path: string, body?: unknown) {
  const response = await fetch(`${baseUrl}/api/admin/v1/workspaces/${WS}/${path}`, {
    method,
    headers: { "content-type": "application/json", cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, raw: await response.text() };
}

async function createRow(baseUrl: string, cookie: string, surface: "posts" | "pages") {
  const { status, raw } = await send(baseUrl, cookie, "POST", surface, { title: "Contact" });
  assert.equal(status, 201, raw);
  return (JSON.parse(raw) as { post: Row }).post;
}

async function createDocPage(baseUrl: string, cookie: string, bodyJson: unknown = DOC) {
  const page = await createRow(baseUrl, cookie, "pages");
  const { status, raw } = await send(baseUrl, cookie, "PUT", `pages/${page.id}`, {
    title: "Contact", slug: page.slug, status: "draft", bodyJson,
  });
  assert.equal(status, 200, raw);
  return (JSON.parse(raw) as { post: Row }).post;
}

test("returns a document page's content as HTML with its version, and changes nothing", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const page = await createDocPage(baseUrl, cookie);

  const { status, raw } = await send(baseUrl, cookie, "GET", `pages/${page.id}/html-conversion`);

  assert.equal(status, 200, raw);
  const conversion = JSON.parse(raw) as { html: string; version: number };
  assert.match(conversion.html, /<p>Have a question\?<\/p>/);
  assert.equal(conversion.version, page.version);
  const after = await send(baseUrl, cookie, "GET", `pages/${page.id}`);
  assert.equal((JSON.parse(after.raw) as { post: Row }).post.bodyFormat, "doc");
});

test("writing that HTML with that version keeps the content; an older version is refused", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const page = await createDocPage(baseUrl, cookie);
  const read = await send(baseUrl, cookie, "GET", `pages/${page.id}/html-conversion`);
  const { html, version } = JSON.parse(read.raw) as { html: string; version: number };

  const stale = await send(baseUrl, cookie, "PUT", `pages/${page.id}/html`, { html, expectedVersion: version - 1 });
  assert.equal(stale.status, 409, stale.raw);

  const converted = await send(baseUrl, cookie, "PUT", `pages/${page.id}/html`, { html, expectedVersion: version });
  assert.equal(converted.status, 200, converted.raw);
  const { post } = JSON.parse(converted.raw) as { post: Row };
  assert.equal(post.bodyFormat, "html");
  assert.match(post.bodyHtml ?? "", /Have a question\?/);

  const again = await send(baseUrl, cookie, "GET", `pages/${page.id}/html-conversion`);
  assert.equal(again.status, 409, again.raw);
});

test("refuses a document that converts to no HTML, so the page is left alone", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const titleOnly = { type: "doc", content: [{ type: "title", content: [{ type: "text", text: "Contact" }] }] };
  const page = await createDocPage(baseUrl, cookie, titleOnly);

  const { status, raw } = await send(baseUrl, cookie, "GET", `pages/${page.id}/html-conversion`);

  assert.equal(status, 422, raw);
  assert.match(raw, /nothing was changed/);
});

test("answers not found for an unknown id and for a post", async (t) => {
  const { baseUrl, cookie } = await startServer(t);
  const post = await createRow(baseUrl, cookie, "posts");

  assert.equal((await send(baseUrl, cookie, "GET", "pages/missing/html-conversion")).status, 404);
  assert.equal((await send(baseUrl, cookie, "GET", `pages/${post.id}/html-conversion`)).status, 404);
});

test("is refused without the HTML editing permission", async (t) => {
  const { baseUrl, cookie, deps } = await startServer(t);
  const page = await createDocPage(baseUrl, cookie);
  const bare = await loginAsBarePrincipal(deps, baseUrl);

  const { status, raw } = await send(baseUrl, bare, "GET", `pages/${page.id}/html-conversion`);

  assert.equal(status, 403, raw);
});

test("reports a malformed conversion result without returning the rendered page", async (t) => {
  const { baseUrl, cookie, deps } = await startServer(t);
  const page = await createDocPage(baseUrl, cookie);
  const findById = deps.postRepo.findById.bind(deps.postRepo);
  deps.postRepo.findById = async (input) => {
    const row = await findById(input);
    // Simulate a repository adapter returning a version that cannot be used for an edit.
    return row && input.id === page.id ? { ...row, version: NaN } : row;
  };

  const { status, raw } = await send(baseUrl, cookie, "GET", `pages/${page.id}/html-conversion`);
  assert.equal(status, 500, raw);
  assert.equal(JSON.parse(raw).code, "INTERNAL_ERROR");
  assert.doesNotMatch(raw, /Have a question|invalid response/);
});
