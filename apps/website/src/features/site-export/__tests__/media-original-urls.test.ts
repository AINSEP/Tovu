import { createHash } from "node:crypto";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import sharp from "sharp";
import { SharpImageTransformer } from "@jini-ai/cms/media/node";
import { rewriteExportPhotoUrls } from "#src/features/media/index";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { registerTransform, uploadMedia } from "@jini-ai/cms/media";
import { exportSite } from "../site-exporter.js";
import { rewriteMediaOriginalUrls as rewriteWithDeps, rewriteExportMediaResponse as rewriteResponseWithDeps } from "@jini-ai/devops/static-export/site/media-original-urls";
import { bindExportMediaUrls, type ExportMediaUrlHostDeps } from "../media-url-bindings.js";

/** Each direct rewrite binds the host deps the way the exporter does for its route. */
const rewriteMediaOriginalUrls = (required: { body: string; deps: ExportMediaUrlHostDeps }, optional: { contentType?: string } = {}) =>
  rewriteWithDeps({ body: required.body, deps: bindExportMediaUrls({ deps: required.deps }) }, optional);
const rewriteExportMediaResponse = (required: { response: Response; deps: ExportMediaUrlHostDeps }) =>
  rewriteResponseWithDeps({ response: required.response, deps: bindExportMediaUrls({ deps: required.deps }) });

const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h10v10z"/></svg>');

async function fixture() {
  const deps = createRouteDeps();
  const { media } = await uploadMedia({
    deps: { createHash, clock: deps.clock, idGen: deps.idGen, mediaRepo: deps.mediaRepo, blobRepo: deps.assetBlobRepo,
      renditionRepo: deps.assetRenditionRepo, blobStore: deps.blobStore },
    input: { workspaceId: deps.workspaceId, bytes: SVG, filename: "logo.svg", contentType: "image/svg+xml", createdByPrincipal: "test" },
  });
  // Direct upload predates the host recording hook: exercise the real read-path backfill.
  return { deps, media, old: `/m/${media.slug}/original`, canonical: `/m/${media.slug}/original.svg?v=${media.source.sha256.slice(0, 12)}` };
}

// Guards rewriteMediaOriginalUrls's canonical helper call and replacement of a stale v query.
test("export upgrades legacy originals with the current version while preserving unrelated query and fragment", async () => {
  const { deps, media, old } = await fixture();
  assert.equal(await rewriteMediaOriginalUrls({ body: `<img src="${old}?v=old&download=1#cover">`, deps }),
    `<img src="${old}.svg?v=${media.source.sha256.slice(0, 12)}&download=1#cover">`);
});

test("export rewrites legacy original URLs in HTML, inline CSS, XML and JSON, preserving tails and external URLs", async () => {
  const { deps, media, old, canonical } = await fixture();
  const configured = await deps.originRegistry.canonicalOrigin({ workspaceId: deps.workspaceId });
  // The configured origin carries a non-default port in this fixture; dropping it names another site.
  const origin = `${configured.scheme}://${configured.host}${configured.port === undefined ? "" : `:${configured.port}`}`;
  const body = `<header><img src="${old}?v=1#mark"></header><footer style="background:url(${old})"></footer>` +
    `<link rel="icon" href="${old}"><image:loc>${origin}${old}</image:loc>{"src":"${old}"}` +
    `<img src="https://foreign.invalid${old}"><img src="${old}.svg"><img src="${old}-other">`;
  const expected = `<header><img src="${canonical}#mark"></header><footer style="background:url(${canonical})"></footer>` +
    `<link rel="icon" href="${canonical}"><image:loc>${origin}${old}</image:loc>{"src":"${old}"}` +
    `<img src="https://foreign.invalid${old}"><img src="${old}.svg"><img src="${old}-other">`;
  assert.equal(await rewriteMediaOriginalUrls({ body, deps }), expected);
  assert.equal((await deps.mediaContentTypeStore.getMany({ workspaceId: deps.workspaceId, sha256s: [media.source.sha256] })).get(media.source.sha256), "image/svg+xml");
  assert.equal(await rewriteMediaOriginalUrls({ body: expected, deps }), expected);
  for (const [contentType, body, expected] of [
    ['application/xml', `<urlset><image:loc>${origin}${old}</image:loc></urlset>`, `<urlset><image:loc>${origin}${canonical}</image:loc></urlset>`],
    ['application/manifest+json', `{"icons":[{"src":"${old}"}],"description":"${old}"}`, `{"icons":[{"src":"${canonical}"}],"description":"${old}"}`],
    ['text/css', `body{background:url(${old})}`, `body{background:url(${canonical})}`],
  ] as const) assert.equal(await rewriteMediaOriginalUrls({ body, deps }, { contentType }), expected);
});

test("without a verified origin, absolute and malformed references stay as written and the export continues", async () => {
  const { deps, old, canonical } = await fixture();
  const unverified = { ...deps, originRegistry: { ...deps.originRegistry, canonicalOrigin: async () => { throw new Error("no verified origin"); } } };
  const body = `<img src="${old}"><a href="https://example.invalid${old}">x</a><img src="/m/%E0%A4%A/original">`;
  assert.equal(await rewriteMediaOriginalUrls({ body, deps: unverified }),
    `<img src="${canonical}"><a href="https://example.invalid${old}">x</a><img src="/m/%E0%A4%A/original">`);
});

test("export response rewrite preserves MIME and security headers and leaves binary responses untouched", async () => {
  const { deps, old, canonical } = await fixture();
  const response = await rewriteExportMediaResponse({ deps, response: new Response(`<img src="${old}">`, {
    headers: { "content-type": "text/html; charset=utf-8", "content-length": "1", "x-content-type-options": "nosniff" },
  }) });
  assert.equal(await response.text(), `<img src="${canonical}">`);
  assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("content-length"), null);
  const binary = new Response(SVG, { headers: { "content-type": "image/svg+xml" } });
  assert.equal(await rewriteExportMediaResponse({ response: binary, deps }), binary);
  assert.deepEqual(Buffer.from(await binary.arrayBuffer()), SVG);
});

test("export URL upgrades keep private documents, missing assets, trashed assets and unrelated URL suffixes unchanged", async () => {
  const { deps, media } = await fixture();
  await deps.mediaRepo.save({ ...media, id: "private-document", slug: "private-document", kind: "document" });
  await deps.mediaRepo.save({ ...media, id: "trashed-asset", slug: "trashed-asset", status: "trashed" });
  const body = '<a href="/m/private-document/original">file</a><img src="/m/missing/original"><img src="/m/trashed-asset/original">';
  assert.equal(await rewriteMediaOriginalUrls({ body, deps }), body);
  const empty = new Response(null, { status: 204 });
  assert.equal(await rewriteExportMediaResponse({ response: empty, deps }), empty);
});

for (const basePath of [undefined, "/preview"]) {
  test(`static export writes original.svg and rewrites theme, favicon, CSS, sitemap and manifest references (basePath=${basePath})`, async () => {
    const { deps, media, old, canonical } = await fixture();
    const { media: cssOnly } = await uploadMedia({
      deps: { createHash, clock: deps.clock, idGen: deps.idGen, mediaRepo: deps.mediaRepo, blobRepo: deps.assetBlobRepo,
        renditionRepo: deps.assetRenditionRepo, blobStore: deps.blobStore },
      input: { workspaceId: deps.workspaceId, bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="2"/></svg>'), filename: "background.svg", contentType: "image/svg+xml", createdByPrincipal: "test" },
    });
    const cssOld = `/m/${cssOnly.slug}/original`;
    const cssCanonical = `${cssOld}.svg?v=${cssOnly.source.sha256.slice(0, 12)}`;
    const app = express();
    app.get("/", (_req, res) => res.type("html").send(`<html><head><link rel="icon" href="${old}"><link rel="stylesheet" href="/theme-assets/test/main.css"><link rel="manifest" href="/theme-assets/test/site.webmanifest"></head><body><header><img src="${old}"></header><footer><img src="/m/${media.id}/original"></footer></body></html>`));
    app.get("/theme-assets/test/main.css", (_req, res) => res.type("css").send(`body{background:url(${cssOld})}`));
    app.get("/theme-assets/test/site.webmanifest", (_req, res) => res.type("application/manifest+json").send(JSON.stringify({ icons: [{ src: old }] })));
    app.get("/sitemap.xml", (_req, res) => res.type("xml").send(`<urlset><image:loc>${old}</image:loc></urlset>`));
    app.get("/robots.txt", (_req, res) => res.type("text").send(""));
    app.get("/feed.xml", (_req, res) => res.type("xml").send("<rss/>"));
    app.use(createApp(deps));
    const outputDir = mkdtempSync(path.join(tmpdir(), "tovu-original-ext-"));
    try {
      const report = await exportSite({ routeDeps: { ...deps, themes: [], listPublishedPosts: async () => ({ posts: [] }), resolveStorefrontProducts: async () => [], createSiteApp: () => app }, outputDir, publicUrl: `https://export.example.test${basePath ?? ""}` });
      assert.deepEqual(report.routes.failed, []);
      assert.deepEqual(report.assets.failed, []);
      const read = (file: string) => readFileSync(path.join(outputDir, file), "utf8");
      const prefix = basePath ?? "";
      assert.ok(read("index.html").includes(`src="${prefix}${canonical}"`));
      assert.ok(read("index.html").includes(`href="${prefix}${canonical}"`));
      assert.ok(read("index.html").includes(`src="${prefix}/m/${media.id}/original.svg?v=${media.source.sha256.slice(0, 12)}"`));
      assert.equal(read("theme-assets/test/main.css"), `body{background:url(${prefix}${cssCanonical})}`);
      assert.deepEqual(JSON.parse(read("theme-assets/test/site.webmanifest")), { icons: [{ src: prefix + canonical }] });
      assert.equal(read("sitemap.xml"), `<urlset><image:loc>${prefix}${canonical}</image:loc></urlset>`);
      for (const url of [canonical, `/m/${media.id}/original.svg?v=${media.source.sha256.slice(0, 12)}`, cssCanonical.split("?")[0]!]) {
        const asset = report.assets.succeeded.find(asset => asset.url === url);
        assert.ok(asset, `missing exported original ${url}`);
        assert.equal(asset.outputFile, url.slice(1).split("?")[0]);
        assert.equal(asset.contentType, "image/svg+xml");
        assert.deepEqual(readFileSync(path.join(outputDir, asset.outputFile)), asset.data);
        assert.equal(existsSync(path.join(outputDir, asset.outputFile.replace(/\.svg$/, ""))), false);
      }
    } finally { rmSync(outputDir, { recursive: true, force: true }); }
  });
}


test('export never rewrites media URLs in article text, code, scripts or non-URL metadata', async () => {
  const { deps, old, canonical } = await fixture();
  const inert = `<article><code>background:url(${old})</code><pre>src="${old}" {"src":"${old}"}</pre><p>${old}</p></article><!-- <img src="${old}"> --><script>const url="${old}";</script><meta name="description" content="${old}">`;
  const body = inert + `<img src="${old}"><style>.x{background:url(${old})}</style><meta property="og:image" content="${old}">`;
  assert.equal(await rewriteMediaOriginalUrls({ body, deps }), inert + `<img src="${canonical}"><style>.x{background:url(${canonical})}</style><meta property="og:image" content="${canonical}">`);
  const response = new Response(old, { headers: { 'content-type': 'text/plain' } });
  assert.equal(await rewriteExportMediaResponse({ response, deps }), response);
});

test("export publishes photo renditions for legacy theme, CSS and social URLs", async t => {
  const { deps } = await fixture();
  deps.imageTransformer = new SharpImageTransformer();
  await registerTransform({ deps: { transformRepo: deps.transformDefinitionRepo, clock: deps.clock, idGen: deps.idGen },
    input: { workspaceId: deps.workspaceId, name: "public", params: { format: "webp" }, owner: "core" } });
  const source = await sharp({ create: { width: 4, height: 4, channels: 3, background: "red" } })
    .jpeg().withExif({ IFD0: { Make: "Private camera" } }).toBuffer();
  const { media } = await uploadMedia({
    deps: { createHash, clock: deps.clock, idGen: deps.idGen, mediaRepo: deps.mediaRepo, blobRepo: deps.assetBlobRepo,
      renditionRepo: deps.assetRenditionRepo, blobStore: deps.blobStore },
    input: { workspaceId: deps.workspaceId, bytes: source, filename: "photo.jpg", contentType: "image/jpeg", createdByPrincipal: "test" },
  });
  const bare = `/m/${media.slug}/original`;
  const version = media.source.sha256.slice(0, 12);
  const canonical = `/m/${media.slug}/public.v1/image.webp?v=${version}`;
  const app = express();
  app.get("/", (_req, res) => res.type("html").send(`<html><head><meta property="og:image" content="${bare}.jpg"><link rel="stylesheet" href="/theme-assets/test/main.css"></head><body><img src="${bare}"></body></html>`));
  app.get("/theme-assets/test/main.css", (_req, res) => res.type("css").send(`body{background:url(${bare}.v1/photo.jpg)}`));
  app.use(createApp(deps));
  const outputDir = mkdtempSync(path.join(tmpdir(), "tovu-photo-export-"));
  t.after(() => rmSync(outputDir, { recursive: true, force: true }));
  const report = await exportSite({ routeDeps: { ...deps, themes: [], listPublishedPosts: async () => ({ posts: [] }),
    resolveStorefrontProducts: async () => [], createSiteApp: () => app }, outputDir, publicUrl: "https://export.example.test" });
  assert.deepEqual(report.assets.failed, []);
  for (const file of ["index.html", "theme-assets/test/main.css"]) {
    const body = readFileSync(path.join(outputDir, file), "utf8");
    assert.ok(body.includes(canonical), file);
    assert.ok(!body.includes(bare), file);
  }
  const asset = report.assets.succeeded.find(({ outputFile }) => outputFile === canonical.slice(1).split("?")[0]);
  assert.ok(asset, "the export fixture must have a photo in the library");
  const served = readFileSync(path.join(outputDir, asset.outputFile));
  assert.notDeepEqual(served, source);
  const metadata = await sharp(served).metadata();
  assert.equal(metadata.format, "webp");
  assert.equal(metadata.exif, undefined);
  assert.equal(report.assets.succeeded.some(({ url }) => url.includes(bare)), false);
  const sitemap = `<urlset><image:loc>https://example.test${bare}.jpg</image:loc><image:loc>https://other.test${bare}.jpg</image:loc></urlset>`;
  assert.equal(await rewriteExportPhotoUrls({ body: sitemap, contentType: "application/xml", deps, origin: "https://example.test" }),
    sitemap.replace(`https://example.test${bare}.jpg`, `https://example.test${canonical}`));
});
