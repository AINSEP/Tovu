import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { pageHtmlConversionRoute } from "../../inbound/admin-http/routes/pages/html-conversion.js";
import { loginAsBarePrincipal } from "../helpers/http-test-server.js";
import { bootSite, expectJson, send } from "../helpers/unrun-site-boot.js";

interface Page {
  id: string;
  slug: string;
  version: number;
  bodyFormat: string;
}

const bodyJson = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Conversion preview" }] }],
};

test("HTML conversion preserves persisted page content and refuses unavailable previews", async (t) => {
  const site = await bootSite(t, "pglite");
  const { post: created } = await expectJson<{ post: Page }>(await send(site, "POST", `${site.ws}/pages`, { title: "Conversion preview" }), 201);
  const path = `${site.ws}/pages/${created.id}`;
  const conversionPath = `${path}/html-conversion`;
  const { post: saved } = await expectJson<{ post: Page }>(await send(site, "PUT", path, {
    title: "Conversion preview", slug: created.slug, status: "draft", bodyJson,
  }), 200);

  const preview = await expectJson<{ html: string; version: number }>(await send(site, "GET", conversionPath), 200);
  assert.match(preview.html, /<p>Conversion preview<\/p>/);
  assert.equal(preview.version, saved.version);
  const { post: unchanged } = await expectJson<{ post: Page }>(await send(site, "GET", path), 200);
  assert.equal(unchanged.version, saved.version);
  assert.equal(unchanged.bodyFormat, "doc");

  const prohibitedCookie = await loginAsBarePrincipal(site.deps, site.baseUrl);
  assert.equal((await send({ ...site, cookie: prohibitedCookie }, "GET", conversionPath)).status, 403);
  assert.equal((await send(site, "GET", `${site.ws}/pages/absent/html-conversion`)).status, 404);
  const { post: article } = await expectJson<{ post: Page }>(await send(site, "POST", `${site.ws}/posts`, { title: "An article" }), 201);
  assert.equal((await send(site, "GET", `${site.ws}/pages/${article.id}/html-conversion`)).status, 404);

  const emptyPage = await expectJson<{ post: Page }>(await send(site, "POST", `${site.ws}/pages`, { title: "Empty page" }), 201);
  assert.equal((await send(site, "GET", `${site.ws}/pages/${emptyPage.post.id}/html-conversion`)).status, 422);
  const parsed = pageHtmlConversionRoute.parse({ params: { workspaceId: site.deps.workspaceId, pageId: "" }, query: {}, body: undefined });
  assert.ok(!parsed.ok, 'the input is rejected');
  assert.equal(parsed.error.message, "A workspace and page ID are required.");

  const findById = site.deps.postRepo.findById.bind(site.deps.postRepo);
  site.deps.postRepo.findById = async (args) => {
    const row = await findById(args);
    return row && args.id === saved.id ? { ...row, version: NaN } : row;
  };
  try {
    const failed = await send(site, "GET", conversionPath);
    assert.equal(failed.status, 500);
    assert.doesNotMatch(await failed.text(), /Conversion preview|invalid response/);
  } finally {
    site.deps.postRepo.findById = findById;
  }

  const { post: converted } = await expectJson<{ post: Page }>(await send(site, "PUT", `${path}/html`, {
    html: preview.html, expectedVersion: preview.version,
  }), 200);
  assert.equal(converted.bodyFormat, "html");
  assert.equal((await send(site, "GET", conversionPath)).status, 409);
  const deletedAt = new Date().toISOString();
  await site.deps.postRepo.softDelete({ workspaceId: site.deps.workspaceId, id: saved.id, deletedAt, updatedAt: deletedAt, version: converted.version + 1 });
  assert.equal((await send(site, "GET", conversionPath)).status, 404);
});
