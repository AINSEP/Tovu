import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import { assertRecordedIncidentId, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import type { SeoRouteDeps } from "#src/server/runtime/composition/modules/seo";
import { registerSeoSitemapRoute } from "../../seo-documents.js";

test("sitemap build failure returns a correlated incident and the next request can serve XML", async t => {
  const incidents = createRouteIncidentReporter();
  const failure = new Error("sitemap storage unavailable");
  const deps = portFake<SeoRouteDeps>({
    workspaceId: "docs",
    seoReady: Promise.resolve(),
    sitemapService: { buildSitemap: async () => { throw failure; } },
  });
  const app = express();
  app.use((_req, res, next) => {
    res.locals.failureReporter = incidents.reporter;
    next();
  });
  registerSeoSitemapRoute({ app, deps, errors: incidents.errors });
  const baseUrl = await startTestServer(app, t);
  const url = `${baseUrl}/sitemap.xml`;

  const failed = await fetch(url);
  assert.equal(failed.status, 500);
  assert.match(failed.headers.get("content-type") ?? "", /^text\/plain\b/);
  assert.equal(incidents.reports.length, 1);
  const errorId = assertRecordedIncidentId({ report: incidents.reports[0] });
  const failureBody = await failed.text();
  assert.ok(failureBody.endsWith(`Error ID: ${errorId}`), "the SEO document error ends with its recorded incident ID");
  assert.doesNotMatch(failureBody, /sitemap storage unavailable/);

  deps.sitemapService = portFake<SeoRouteDeps["sitemapService"]>({
    buildSitemap: async () => [{ loc: `${baseUrl}/overview` }],
  });
  const recovered = await fetch(url);
  assert.equal(recovered.status, 200);
  assert.match(recovered.headers.get("content-type") ?? "", /^text\/xml\b/);
  assert.ok((await recovered.text()).includes(`<loc>${baseUrl}/overview</loc>`), "the recovered sitemap restores the overview entry");
});
