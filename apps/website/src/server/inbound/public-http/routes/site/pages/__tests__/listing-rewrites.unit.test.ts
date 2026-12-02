import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { dispatchHttpRequest } from "#src/server/__tests__/helpers/in-process-http";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import type { RouteDeps } from "#src/server/routes/types";
import { registerListingRewrites } from "../handlers/listing.js";
import { listingState } from "@jini-ai/cms/public-http/routes/site/pages/listing/listing-state";

function appWithRewrites() {
  const app = express();
  registerListingRewrites({ app, deps: portFake<RouteDeps>({}) });
  app.use((req, res) => { res.json({ url: req.url, originalUrl: req.originalUrl }); });
  return app;
}

test("a numbered listing page is rewritten to its page, keeping the query", async () => {
  const response = await dispatchHttpRequest({ app: appWithRewrites(), method: "get", url: "/blog/page/2?tag=news" });
  assert.deepEqual(JSON.parse(String(response.body)), { url: "/blog?tag=news", originalUrl: "/blog/page/2?tag=news" });
});

test("a /page/<segment> that is not a listing page number falls through untouched", async () => {
  const response = await dispatchHttpRequest({ app: appWithRewrites(), method: "get", url: "/blog/page/about-us" });
  assert.deepEqual(JSON.parse(String(response.body)), { url: "/blog/page/about-us", originalUrl: "/blog/page/about-us" });
});

test("a numbered root listing without a query rewrites to / and records page state only on that request", async () => {
  const app = express();
  registerListingRewrites({ app, deps: portFake<RouteDeps>({}) });
  // Read the same public state seam consumed by the page renderer, after Express rematches the URL.
  app.use((req, res) => res.json({ url: req.url, originalUrl: req.originalUrl,
    page: listingState.listingPageRequestOf({ req })?.page ?? null,
    batch: listingState.listingBatchRequestOf({ req }) ?? null }));
  const numbered = await dispatchHttpRequest({ app, method: "get", url: "/page/3" });
  assert.equal(numbered.status, 200);
  assert.deepEqual(JSON.parse(numbered.body), { url: "/", originalUrl: "/page/3", page: 3, batch: null });
  const ordinary = await dispatchHttpRequest({ app, method: "get", url: "/" });
  assert.deepEqual(JSON.parse(ordinary.body), { url: "/", originalUrl: "/", page: null, batch: null });
});

test("a see-more rewrite keeps the query and makes its batch available to the page renderer", async () => {
  const app = express();
  registerListingRewrites({ app, deps: portFake<RouteDeps>({}) });
  app.use((req, res) => res.json({ url: req.url, originalUrl: req.originalUrl,
    batch: listingState.listingBatchRequestOf({ req }), page: listingState.listingPageRequestOf({ req }) ?? null }));
  const response = await dispatchHttpRequest({ app, method: "get", url: "/blog/_more/2/24?tag=news" });
  assert.equal(response.status, 200);
  const result = JSON.parse(response.body);
  assert.equal(result.url, "/blog?tag=news");
  assert.equal(result.originalUrl, "/blog/_more/2/24?tag=news");
  assert.equal(result.page, null);
  assert.equal(result.batch.pagePath, "/blog");
  assert.equal(result.batch.key, 2);
  assert.equal(result.batch.after, 24);
});

test("a malformed see-more key falls through without recording batch state", async () => {
  const app = express();
  registerListingRewrites({ app, deps: portFake<RouteDeps>({}) });
  app.use((req, res) => res.json({ url: req.url, batch: listingState.listingBatchRequestOf({ req }) ?? null }));
  const response = await dispatchHttpRequest({ app, method: "get", url: "/blog/_more/not-a-key/24?tag=news" });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), { url: "/blog/_more/not-a-key/24?tag=news", batch: null });
});
