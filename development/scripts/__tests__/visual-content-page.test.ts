import test from "node:test";
import assert from "node:assert/strict";
import { seedVisualContentPage, type VisualPageRequest } from "../../e2e/support/visual-content-page.js";

function memoryPageApi(_required = {}, { kind = "page", failHtml = false } = {}) {
  const calls: Array<Parameters<VisualPageRequest>[0]> = [];
  let post: Record<string, unknown> = {};
  const request: VisualPageRequest = async input => {
    calls.push(input);
    const data = input.data as Record<string, unknown>;
    if (input.method === "POST") {
      // Match the Pages create route's deliberately narrow field set; it does not accept a template choice.
      post = { title: data.title, slug: data.slug, status: data.status, templateChoice: null,
        id: "visual-page", kind, bodyFormat: "doc", bodyHtml: null, version: 1 };
      return Response.json({ post }, { status: 201 });
    }
    if (input.url.endsWith("/html")) {
      if (failHtml) return Response.json({ error: "HTML fixture was refused" }, { status: 409 });
      assert.equal(data.expectedVersion, post.version);
      post = { ...post, bodyFormat: "html", bodyHtml: data.html, version: 2 };
    } else if (input.method === "PUT") {
      assert.equal(data.expectedVersion, post.version);
      assert.equal(data.title, post.title);
      assert.equal(data.slug, post.slug);
      assert.deepEqual(data.bodyJson, { type: "doc", content: [] });
      post = { ...post, status: data.status, version: 3 };
    }
    return Response.json({ post });
  };
  return { request, calls, row: () => post };
}

test("visual page fixture writes real HTML before publishing a page with the default page-shell fallback", async () => {
  const api = memoryPageApi();
  const result = await seedVisualContentPage({ request: api.request });
  assert.equal(api.row().kind, "page");
  assert.equal(api.row().bodyFormat, "html");
  assert.equal(api.row().status, "published");
  assert.equal(api.row().templateChoice, null);
  assert.match(String(api.row().bodyHtml), /<h1>T30 content page<\/h1>/);
  assert.ok(String(api.row().bodyHtml).includes(result.marker));
  assert.deepEqual(api.calls.map(({ method = "GET" }) => method), ["POST", "PUT", "PUT", "GET"]);
  assert.equal((api.calls[0].data as { status: string }).status, "draft");
  assert.equal(api.calls.at(-1)?.url, "/api/admin/v1/workspaces/workspace-local/pages/visual-page");
});

test("visual page fixture refuses a post masquerading as a page before writing its body", async () => {
  const api = memoryPageApi({}, { kind: "post" });
  await assert.rejects(seedVisualContentPage({ request: api.request }), /must create a page/);
  assert.equal(api.calls.length, 1);
});

test("visual page fixture stops on a refused HTML write and never publishes empty content", async () => {
  const api = memoryPageApi({}, { failHtml: true });
  await assert.rejects(seedVisualContentPage({ request: api.request }), /write visual page HTML.*409/);
  assert.equal(api.row().status, "draft");
  assert.equal(api.calls.length, 2);
});
