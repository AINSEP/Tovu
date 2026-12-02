import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import type { PageHeadContext, PageHeadHook } from "@jini-ai/cms/seo";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { buildExtraHead } from "../extra-head.js";

test("home head defaults to the root canonical when no extra contributors are configured", async () => {
  const deps = createRouteDeps();
  deps.pageHeadContributors = undefined;
  deps.seoDeps = { ...deps.seoDeps, renderBaseUrl: "https://head.example" };

  const html = await buildExtraHead({ deps, route: "home", siteTitle: "Head fixture", post: undefined });

  assert.match(html, /<link rel="canonical" href="https:\/\/head\.example\/"\/>/);
  assert.match(html, /<title>Head fixture<\/title>/);
});

test("a page head passes its custom canonical and request context to the configured contributor", async () => {
  const contexts: PageHeadContext[] = [];
  const contributor: PageHeadHook = { priority: 200, handle: async context => {
    contexts.push(context);
    return [{ kind: "link", rel: "canonical", href: context.canonicalUrl, priority: 500 }];
  } };
  const deps = createRouteDeps();
  deps.pageHeadContributors = [contributor];
  deps.seoDeps = { ...deps.seoDeps, renderBaseUrl: "https://head.example" };

  const html = await buildExtraHead({ deps, route: "page", siteTitle: "Docs & guides", post: undefined },
    { canonicalFallbackPath: "/docs" });

  assert.deepEqual(contexts.map(({ workspaceId, route, siteTitle, canonicalUrl, entry }) =>
    ({ workspaceId, route, siteTitle, canonicalUrl, entry })), [{ workspaceId: deps.workspaceId,
    route: "page", siteTitle: "Docs & guides", canonicalUrl: "https://head.example/docs", entry: undefined }]);
  assert.match(html, /<link rel="canonical" href="https:\/\/head\.example\/docs"\/>/);
  assert.doesNotMatch(html, /href="https:\/\/head\.example\/"/);
});
