import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import { createApp, createRouteDeps } from "../../runtime/composition/app.js";
import { bootAuthenticated } from "../helpers/http-test-server.js";
import { contributeStalePages } from "#src/features/seo/tool-registrations";

test("route and assistant return the same public pages by recent traffic, with an age fallback", async t => {
  const deps = createRouteDeps();
  const { workspaceId } = deps;
  const page = { workspaceId, title: "A", id: "a", slug: "a", status: "published", kind: "page" as const, bodyJson: null, bodyFormat: "html" as const, bodyHtml: "", version: 1, updatedAt: "2020-01-01T00:00:00Z" };
  deps.seoDeps.postRepo.list = async () => [page, { ...page, id: "b", slug: "b", updatedAt: "2021-01-01T00:00:00Z" },
    { ...page, id: "new", updatedAt: deps.clock.nowIso() }, { ...page, status: "draft" }, { ...page, kind: "post" }, { ...page, memberAccessJson: '{"visibility":"members"}' }];
  deps.analyticsSink.list = async () => [{ workspaceId, path: "/b", kind: "pageview" }] as Awaited<ReturnType<typeof deps.analyticsSink.list>>;
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps), t);
  const url = baseUrl + "/api/admin/v1/workspaces/" + workspaceId + "/analytics/stale-pages?days=";
  assert.equal((await fetch(url + "0", { headers: { cookie } })).status, 400);
  const response = await fetch(url + "30", { headers: { cookie } });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.items.map((item: { id: string }) => item.id), ["b", "a"]);
  const [tool] = await contributeStalePages().build(deps, {});
  assert.equal(tool.descriptor.readOnly, true);
  const ctx = { principal: { id: await deps.ownerPrincipalId }, input: { days: 30 } } as Parameters<typeof tool.handler>[0];
  assert.deepEqual(await tool.handler(ctx), result);
  deps.analyticsSink.list = async () => { throw Error(); };
  assert.deepEqual((await tool.handler(ctx) as typeof result).items.map((item: { id: string }) => item.id), ["a", "b"]);
});
