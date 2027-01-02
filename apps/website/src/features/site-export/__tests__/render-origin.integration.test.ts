import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { IncomingMessage, ServerResponse, type RequestListener } from "node:http";
import { PassThrough } from "node:stream";
import type { Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as adapters from "@jini-ai/devops/static-export/node";
import { captureStaticSite } from "../../site-backup/static-download-host.js";
import { staticDownloadLayout } from "../../site-backup/static-download-host.js";

// Reuse the engine's app-factory port; each export has its own in-memory transport address.
const apps = new Map<string, RequestListener>();
let sequence = 0;
mock.module("@jini-ai/devops/static-export/node", { namedExports: { ...adapters,
  createNodeAppFactory: ({ createApp }: { createApp(): RequestListener }) => ({ open: async () => {
    const baseUrl = `http://render-${++sequence}.invalid`;
    apps.set(baseUrl, createApp());
    return { baseUrl, close: async () => { apps.delete(baseUrl); } };
  } }),
} });

async function dispatch(app: RequestListener, address: string, headers: Record<string, string> = {}): Promise<Response> {
  const url = new URL(address), socket = new PassThrough();
  socket.resume();
  Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" });
  const req = new IncomingMessage(socket as unknown as Socket);
  req.method = "GET"; req.url = url.pathname + url.search; req.headers = { host: url.host, ...headers }; req.push(null);
  const res = new ServerResponse(req); res.assignSocket(socket as unknown as Socket);
  const chunks: Buffer[] = [], write = res.write.bind(res), end = res.end.bind(res);
  res.write = ((chunk: Uint8Array | string, ...args: unknown[]) => { chunks.push(Buffer.from(chunk)); return write(chunk, ...args as []); }) as typeof res.write;
  res.end = ((chunk?: Uint8Array | string, ...args: unknown[]) => { if (chunk) chunks.push(Buffer.from(chunk)); return end(chunk, ...args as []); }) as typeof res.end;
  const deadline = setTimeout(() => socket.destroy(new Error("render timed out")), 10_000);
  try { return await new Promise<Response>((resolve, reject) => {
    socket.on("error", reject);
    res.on("finish", () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode,
      headers: Object.fromEntries(Object.entries(res.getHeaders()).map(([key, value]) => [key, String(value)])) })));
    app(req, res);
  }); } finally { clearTimeout(deadline); socket.destroy(); }
}
mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input)), app = apps.get(url.origin);
  assert.ok(app, `Unexpected outbound request: ${url}`);
  return dispatch(app, url.href, Object.fromEntries(new Headers(init?.headers)));
});
const { createApp, createRouteDeps } = await import("#src/server/runtime/composition/app");
const { exportSite } = await import("../site-exporter.js");

function site(label = "Original") {
  const deps = createRouteDeps();
  deps.themes = [];
  deps.resolveActiveThemeId = async () => "none";
  deps.createSiteApp = () => createApp(deps, { themeIdOverride: "none" });
  // Deliberately stale public identity must never decide where this response is served.
  deps.originRegistry.canonicalOrigin = async () => ({ scheme: "https", host: "saved.example", source: "workspace-setting", verifiedAt: "2026-10-31T00:00:00Z" });
  deps.seoDeps = { ...deps.seoDeps, originRegistry: deps.originRegistry,
    siteTitle: async () => label };
  return deps;
}
function absoluteValues(xml: string, tag: string): string[] {
  return [...xml.matchAll(new RegExp(`<${tag}[^>]*>([^<]+)</${tag}>`, "g"))].map(match => match[1]!);
}

for (const origin of ["http://localhost:3000", "http://127.0.0.1:4000", "http://live.example"]) {
  test(`live sitemap, robots, canonical, feed and llms follow ${origin}`, async () => {
    const deps = site(), app = createApp(deps, { themeIdOverride: "none" });
    for (const [route, tag] of [["/sitemap.xml", "loc"], ["/feed.xml", "link"]]) {
      const response = await dispatch(app, origin + route), body = await response.text();
      assert.equal(response.status, 200, body);
      const links = absoluteValues(body, tag!);
      assert.ok(links.length > 0, body);
      assert.ok(links.every(link => link.startsWith(origin + "/")), body);
    }
    const html = await (await dispatch(app, origin + "/")).text();
    assert.ok(html.includes(`rel="canonical" href="${origin}/"`), html.slice(0, 3000));
    assert.ok(html.includes(`href="${origin}/feed.xml"`));
    const robots = await (await dispatch(app, origin + "/robots.txt")).text();
    assert.ok(robots.includes(`Sitemap: ${origin}/sitemap.xml`), robots);
    const llms = await (await dispatch(app, origin + "/llms.txt")).text();
    const links = [...llms.matchAll(/^- \[[^\n]*\]\(([^)]+)\)/gm)].map(match => match[1]!);
    assert.ok(links.length > 0, llms);
    assert.ok(links.every(link => link.startsWith(origin + "/")), llms);
  });
}

test("concurrent apps and two request origins keep their own SEO dependencies", async () => {
  const first = site("First site"), appA = createApp(first, { themeIdOverride: "none" });
  const second = site("Second site");
  second.seoDeps = { ...second.seoDeps, postRepo: { ...second.seoDeps.postRepo,
    findById: async input => { const post = await first.seoDeps.postRepo.findById(input); return post && { ...post, title: "Second entry" }; } } };
  const appB = createApp(second, { themeIdOverride: "none" });
  const [a, b, c] = await Promise.all([
    dispatch(appA, "http://localhost:3000/"), dispatch(appB, "http://127.0.0.1:4000/"), dispatch(appA, "http://third.example/")
  ]);
  const [htmlA, htmlB, htmlC] = await Promise.all([a.text(), b.text(), c.text()]);
  assert.ok(htmlA.includes("First site"), htmlA.slice(0, 3000));
  assert.ok(htmlB.includes("Second site"), htmlB.slice(0, 3000));
  for (const [html, origin] of [[htmlA, "http://localhost:3000"], [htmlB, "http://127.0.0.1:4000"], [htmlC, "http://third.example"]]) {
    assert.ok(html!.includes(`rel="canonical" href="${origin}/"`));
    assert.ok(!html!.includes("saved.example"));
  }
});

test("trusted proxy origin includes forwarded port; untrusted forwarding is ignored", async () => {
  const app = createApp(site(), { themeIdOverride: "none" });
  const headers = { "x-forwarded-host": "public.example:8443", "x-forwarded-proto": "https" };
  app.set("trust proxy", false);
  assert.ok((await (await dispatch(app, "http://localhost:3000/feed.xml", headers)).text()).includes("http://localhost:3000/feed.xml"));
  app.set("trust proxy", "loopback");
  assert.ok((await (await dispatch(app, "http://localhost:3000/feed.xml", headers)).text()).includes("https://public.example:8443/feed.xml"));
});

test("a malformed Host header renders with the stored-origin fallback instead of failing", async () => {
  const app = createApp(site(), { themeIdOverride: "none" });
  for (const route of ["/", "/feed.xml", "/sitemap.xml", "/robots.txt", "/llms.txt"]) {
    const response = await dispatch(app, "http://localhost:3000" + route, { host: "bad.example:99999" });
    assert.equal(response.status, 200, route);
    assert.ok(!(await response.text()).includes("bad.example"), route);
  }
});

for (const publicUrl of [undefined, "https://download.example", "https://user.github.io/repo/"]) {
  test(`static copy domain ${publicUrl ?? "omitted"} controls discovery and SEO`, async () => {
    const deps = site();
    const copy = await captureStaticSite({ render: input => exportSite({ ...input, routeDeps: deps, includeThemePreviews: false }),
      context: async () => ({ name: "Site", slug: "site", theme: "none" }), now: () => new Date("2026-10-31T00:00:00Z") }, { publicUrl });
    assert.ok(!("reason" in copy), JSON.stringify(copy));
    const renderedLlms = copy.files.find(file => file.path === "llms.txt")!.content.toString();
    const renderedBase = publicUrl?.replace(/\/$/, "") ?? "";
    assert.ok(renderedLlms.includes(`](${renderedBase}/how-themes-work)`), renderedLlms);
    const files = new Map(staticDownloadLayout({ copy }).map(file => [file.path, file.content.toString()]));
    // The root index is the download's landing page; SEO belongs to the actual delivered site home.
    const home = files.get("sites/none/index.html")!;
    assert.ok(home, "the theme folder must contain its rendered home");
    assert.ok(files.get("index.html")!.includes('href="sites/none/index.html"'), "the landing page must link to the delivered home");
    // The download-layout owner makes local content links relative for offline viewing.
    assert.ok(files.get("sites/none/llms.txt")!.includes("](how-themes-work/index.html)"), files.get("sites/none/llms.txt"));
    assert.ok(files.has("sites/none/how-themes-work/index.html"), "the linked post must be a delivered file");
    if (!publicUrl) {
      assert.ok(!files.has("sites/none/sitemap.xml")); assert.ok(!files.has("sites/none/feed.xml"));
      assert.match(files.get("README.txt")!, /sitemap.xml was left out/);
      assert.doesNotMatch(files.get("sites/none/robots.txt")!, /Sitemap:/);
      assert.doesNotMatch(home, /rel="canonical"|application\/rss\+xml/);
      assert.match(files.get("sites/none/llms.txt")!, /^- \[.+\]\((?!https?:)\S+\)/m);
      assert.doesNotMatch(files.get("sites/none/llms.txt")!, /https?:\/\/(?:saved\.example|render-\d+\.invalid|localhost)/);
    } else {
      const base = publicUrl.replace(/\/$/, "");
      for (const [file, tag] of [["sitemap.xml", "loc"], ["feed.xml", "link"]]) {
        const urls = absoluteValues(files.get(`sites/none/${file!}`)!, tag!);
        assert.ok(urls.length > 0); assert.ok(urls.every(url => url.startsWith(base + "/")), files.get(`sites/none/${file!}`));
      }
      assert.ok(home.includes(`rel="canonical" href="${base}/"`));
      assert.ok(home.includes(`href="${base}/feed.xml"`));
      assert.ok(home.includes('href="index.html"'), "the offline home link must resolve to a delivered file even for a project URL");
    }
  });
}

for (const publicUrl of ["https://user.github.io/repo/", "https://user.github.io/", "https://custom.example/"]) {
test(`publishing discovery uses ${publicUrl} and derives its prefix from that destination`, async t => {
  const deps = site(), outputDir = await mkdtemp(path.join(tmpdir(), "seo-publish-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const report = await exportSite({ routeDeps: deps, outputDir, publicUrl, basePath: "/repo", includeThemePreviews: false });
  assert.deepEqual(report.routes.failed, []);
  const files = new Map(report.routes.succeeded.map(file => [file.outputFile, String(file.data)]));
  for (const [file, tag] of [["sitemap.xml", "loc"], ["feed.xml", "link"]]) {
    const urls = absoluteValues(files.get(file!)!, tag!);
    assert.ok(urls.length > 0); assert.ok(urls.every(url => url.startsWith(publicUrl) && !url.includes("/repo/repo/")), files.get(file!));
  }
  const html = files.get("index.html")!;
  assert.ok(files.get("llms.txt")!.includes(`](${publicUrl}how-themes-work)`), files.get("llms.txt"));
  assert.ok(html.includes(`href="${publicUrl}"`));
  assert.ok(html.includes(`href="${publicUrl}feed.xml"`));
  assert.ok(html.includes(`href="${new URL(publicUrl).pathname}"`), "navigation must use the resolved destination's prefix too");
  assert.equal((await deps.originRegistry.canonicalOrigin({ workspaceId: deps.workspaceId })).host, "saved.example");
});
}

test("static export preserves snippet exclusions in saved rich text and HTML", async t => {
  const deps = site();
  const outputDir = await mkdtemp(path.join(tmpdir(), "snippet-export-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const post = await deps.postRepo.findBySlug({ workspaceId: deps.workspaceId, slug: "how-themes-work" });
  assert.ok(post, "The exported page must include the published post");
  await deps.postRepo.save({ ...post, bodyJson: { type: "doc", content: [
    { type: "paragraph", attrs: { noSnippet: true }, content: [{ type: "text", text: "Excluded paragraph." }] },
    { type: "paragraph", content: [{ type: "text", text: "Available for search." }] },
  ] } });
  await deps.postRepo.save({ ...post, id: "snippet-page", kind: "page", slug: "snippet-page", bodyFormat: "html",
    bodyHtml: "<section data-nosnippet>Excluded section.</section><p>Visible text.</p>" });
  const report = await exportSite({ routeDeps: deps, outputDir, publicUrl: "https://example.org/", includeThemePreviews: false });
  assert.deepEqual(report.routes.failed, []);
  const pages = new Map(report.routes.succeeded.map(file => [file.outputFile, String(file.data)]));
  assert.match(pages.get("how-themes-work/index.html") ?? "", /<div data-nosnippet(?:="")?><p>Excluded paragraph\.<\/p><\/div>/);
  assert.match(pages.get("snippet-page/index.html") ?? "", /<section data-nosnippet(?:="")?>Excluded section\.<\/section>/);
});

test("the static download renders linked block content on a published post", async () => {
  const { saveBlock } = await import("../../widgets/reusable-blocks.js");
  const { buildWidgetsDeps } = await import("../../widgets/deps.js");
  const deps = site();
  const { workspaceId } = deps;
  const post = await deps.postRepo.findBySlug({ workspaceId, slug: "how-themes-work" });
  assert.ok(post, "The seeded post must exist before it is edited");
  const { instance } = await saveBlock(buildWidgetsDeps({ ...deps, authorize: async () => ({ allowed: true, reason: "fixture" }) }),
    { workspaceId, actor: { principalId: "owner", kind: "user" } }, "Hours", "<h2>Block details</h2><button>Check hours</button>");
  await deps.postRepo.save({ ...post, bodyJson: { type: "doc", content: [
    { type: "widgetEmbed", attrs: { placementId: "first", widgetEntryId: instance.id } },
  ] }, version: post.version + 1 });
  const copy = await captureStaticSite({ render: input => exportSite({ ...input, routeDeps: deps, includeThemePreviews: false }),
    context: async () => ({ name: "Site", slug: "site", theme: "none" }), now: () => new Date("2026-10-31T00:00:00Z") }, {});
  assert.ok(!("reason" in copy), "The static copy must not be refused");
  const html = staticDownloadLayout({ copy }).find(file => file.path === "sites/none/how-themes-work/index.html")?.content.toString();
  assert.ok(html, "The exported page must be in the copy");
  assert.ok(html.includes("<h2>Block details</h2><button>Check hours</button>"), "The exported page must contain the reusable block");
});
