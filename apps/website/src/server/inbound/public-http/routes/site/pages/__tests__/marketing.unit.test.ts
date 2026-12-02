import assert from "node:assert/strict";
import test from "node:test";
import type { PublicPostRecord } from "@jini-ai/cms/posts/post";
import { InMemoryPostRepo } from "#src/features/post/index";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import type { RouteDeps } from "#src/server/routes/types";
import { resolveMarketingPageOrOverride, resolvePostAfterMarketingCheck } from "../handlers/marketing.js";

const POST: PublicPostRecord = {
  id: "marketing-override", workspaceId: "marketing-workspace", slug: "pricing", title: "Authored pricing",
  bodyJson: { type: "doc", content: [] }, bodyFormat: "html", bodyHtml: "<p>Authored pricing body</p>",
  kind: "page", status: "published", version: 1, updatedAt: "2026-11-01T00:00:00.000Z",
};

test("a disabled theme falls through without reading a post or rendering a theme page", async () => {
  const reads: unknown[] = [];
  const deps = portFake<RouteDeps>({ workspaceId: POST.workspaceId,
    postRepo: { findBySlug: async (input: unknown) => { reads.push(input); throw new Error("disabled theme must not read posts"); } },
  });
  const result = await resolveMarketingPageOrOverride({ deps, theme: null, slug: "pricing",
    staticMenus: undefined, siteAssistantEnabled: false });
  assert.deepEqual(result, { kind: "fallthrough" });
  assert.deepEqual(reads, []);
});

test("an authored marketing override is reused without a second repository lookup", async () => {
  const reads: unknown[] = [];
  const deps = portFake<RouteDeps>({ workspaceId: POST.workspaceId,
    postRepo: { findBySlug: async (input: unknown) => { reads.push(input); throw new Error("override must not be read twice"); } },
  });
  const result = await resolvePostAfterMarketingCheck({ deps, slug: "pricing",
    marketingResolution: { kind: "overridingPost", post: POST } });
  assert.deepEqual(result, POST);
  assert.deepEqual(reads, []);
});

test("marketing fallthrough reads the published post in the requested workspace and slug", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [POST, { ...POST, id: "other-workspace",
    workspaceId: "foreign-workspace", title: "Foreign pricing" }, { ...POST, id: "other-slug", slug: "docs", title: "Documentation" }] });
  const reads: unknown[] = [];
  const deps = portFake<RouteDeps>({ workspaceId: POST.workspaceId,
    postRepo: { findBySlug: async (input: Parameters<typeof repo.findBySlug>[0]) => {
      reads.push(input);
      return repo.findBySlug(input);
    } },
  });
  const result = await resolvePostAfterMarketingCheck({ deps, slug: "pricing", marketingResolution: { kind: "fallthrough" } });
  assert.deepEqual(result, POST);
  assert.deepEqual(reads, [{ workspaceId: "marketing-workspace", slug: "pricing" }]);
});

test("marketing fallthrough propagates the original storage failure", async () => {
  const failure = new Error("pricing read failed");
  const reads: unknown[] = [];
  const deps = portFake<RouteDeps>({ workspaceId: POST.workspaceId,
    postRepo: { findBySlug: async (input: unknown) => { reads.push(input); throw failure; } },
  });
  await assert.rejects(resolvePostAfterMarketingCheck({ deps, slug: "pricing", marketingResolution: { kind: "fallthrough" } }),
    error => error === failure);
  assert.deepEqual(reads, [{ workspaceId: "marketing-workspace", slug: "pricing" }]);
});
