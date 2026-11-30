import assert from "node:assert/strict";

export type VisualPageRequest = (input: { url: string; method?: string; data?: unknown }) => Promise<Response>;
interface VisualPage {
  id: string; slug: string; title: string; kind: string; version: number;
  status: string; templateChoice: string | null; bodyFormat: string; bodyHtml: string | null;
}
const ROOT = "/api/admin/v1/workspaces/workspace-local/pages";

async function pageResponse({ response, status, operation }: { response: Response; status: number; operation: string }, _optional = {}): Promise<VisualPage> {
  assert.equal(response.status, status, `Could not ${operation}: HTTP ${response.status}`);
  const { post } = await response.json() as { post: VisualPage };
  assert.ok(post?.id, `The ${operation} response must include the page id`);
  return post;
}

/** Use the real routes and optimistic versions. The pin fixture resets this entire site per test,
 * so even a failing create/write/publish cannot leave content in an owner's site or another test. */
export async function seedVisualContentPage({ request }: { request: VisualPageRequest }, _optional = {}) {
  const title = "T30 content page";
  const slug = "t30-visual-content-page";
  const marker = "This is a real non-post page rendered inside the theme page shell.";
  const created = await pageResponse({ operation: "create visual page", status: 201, response: await request({
    url: ROOT, method: "POST", data: { title, slug, status: "draft" },
  }) });
  assert.equal(created.kind, "page", "Visual evidence must create a page, never another post");
  const html = `<h1>${title}</h1><p>${marker}</p><p>Wide screens should keep this readable column centered, with balanced space on both sides.</p>`;
  const written = await pageResponse({ operation: "write visual page HTML", status: 200, response: await request({
    url: `${ROOT}/${created.id}/html`, method: "PUT", data: { html, expectedVersion: created.version },
  }) });
  await pageResponse({ operation: "publish visual page", status: 200, response: await request({
    url: `${ROOT}/${created.id}`, method: "PUT", data: {
      title, slug, bodyJson: { type: "doc", content: [] }, status: "published", expectedVersion: written.version,
    },
  }) });
  const saved = await pageResponse({ operation: "read visual page", status: 200,
    response: await request({ url: `${ROOT}/${created.id}` }) });
  assert.equal(saved.kind, "page");
  assert.equal(saved.bodyFormat, "html");
  assert.equal(saved.status, "published");
  // The Pages routes leave this unset. The browser must prove the real static-tier shell fallback.
  assert.equal(saved.templateChoice, null);
  assert.equal(saved.bodyHtml, html);
  assert.equal(saved.slug, slug);
  return { title, slug, marker };
}
