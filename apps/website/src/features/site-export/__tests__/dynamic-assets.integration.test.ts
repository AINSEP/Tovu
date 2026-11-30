import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import express from "express";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { exportSite } from "../site-exporter.js";

interface Asset { url: string; type: string; body: string }
const PREFIX = "/theme-assets/runtime/";

/** Exercise the real exporter with an injected in-memory public site, without module mocks. */
async function capture({ t, html, assets }: {
  t: TestContext; html: string; assets: readonly Asset[];
}, _optional = {}) {
  const outputDir = await mkdtemp(path.join(tmpdir(), "tovu-dynamic-assets-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const deps = createRouteDeps();
  await Promise.all([deps.siteTitleReady, deps.seoReady]);
  deps.themes = [];
  deps.resolveActiveThemeId = async () => "none";
  deps.listPublishedPosts = async () => ({ posts: [] });
  deps.resolveStorefrontProducts = async () => [];
  const app = express();
  app.get("/", (_req, res) => res.type("html").send(html));
  app.get("/robots.txt", (_req, res) => res.type("text").send("User-agent: *\n"));
  app.get("/llms.txt", (_req, res) => res.type("text/markdown").send("# Runtime assets\n"));
  for (const asset of assets) {
    app.get(asset.url, (_req, res) => res.type(asset.type).send(asset.body));
  }
  app.use((_req, res) => res.status(404).type("html").send("<html><body>Missing page</body></html>"));
  deps.createSiteApp = () => app;
  const report = await exportSite({ routeDeps: deps, outputDir, includeThemePreviews: false });
  assert.deepEqual(report.routes.failed, [], "the source site must render successfully");
  assert.deepEqual(report.assets.failed, [], "a discovered asset must be available");
  return { report, outputDir };
}

async function assertCaptured({ captured, asset }: {
  captured: Awaited<ReturnType<typeof capture>>; asset: Asset;
}, _optional = {}): Promise<void> {
  const exported = captured.report.assets.succeeded.find(item => item.url === asset.url);
  assert.ok(exported, `Missing dynamic asset: ${asset.url}`);
  assert.equal(exported.data.toString(), asset.body);
  assert.equal(await readFile(path.join(captured.outputDir, exported.outputFile), "utf8"), asset.body);
}

test("TB22: exports a public video referenced only by an inline script", async t => {
  const video: Asset = { url: PREFIX + "hero.mp4", type: "video/mp4", body: "hero-video-bytes" };
  const captured = await capture({ t, assets: [video], html:
    `<html><body><video id="hero"></video><script>document.querySelector('#hero').src = '${video.url}';</script></body></html>` });
  await assertCaptured({ captured, asset: video });
});

test("TB22: exports a data-referenced wall manifest and its public image", async t => {
  const image: Asset = { url: PREFIX + "wall/one.svg", type: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg"/>' };
  const manifest: Asset = { url: PREFIX + "wall.json", type: "application/json", body: JSON.stringify({ images: [{ src: image.url }] }) };
  const captured = await capture({ t, assets: [manifest, image], html:
    `<html><body><div data-wall-manifest="${manifest.url}"></div></body></html>` });
  await assertCaptured({ captured, asset: manifest });
  await assertCaptured({ captured, asset: image });
});

test("TB22: exports an image reached through two linked JSON manifests", async t => {
  const image: Asset = { url: PREFIX + "wall/two.svg", type: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg"><title>Two</title></svg>' };
  const inner: Asset = { url: PREFIX + "inner.json", type: "application/json", body: JSON.stringify({ images: [{ src: image.url }] }) };
  const outer: Asset = { url: PREFIX + "outer.json", type: "application/json", body: JSON.stringify({ href: inner.url }) };
  const captured = await capture({ t, assets: [outer, inner, image], html:
    `<html><head><link rel="manifest" href="${outer.url}"></head><body>Wall</body></html>` });
  await assertCaptured({ captured, asset: outer });
  await assertCaptured({ captured, asset: inner });
  await assertCaptured({ captured, asset: image });
});
