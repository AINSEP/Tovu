import assert from "node:assert/strict";
import test from "node:test";

import { PostNotFoundError } from "@jini-ai/cms/posts/post";
import { getAdminPostByIdOrSlug } from "../index.js";
import { InMemoryPostRepo } from "../repo.memory.js";
import { buildPostRecord } from "./post-record.fixture.js";

/**
 * @file The admin's `home` handle resolving through the host's id-or-slug lookup
 * (`admin-post-lookup.ts`). The admin publishes the Page claiming `/` at `/admin/pages/home`
 * (`apps/admin/src/features/pages/rules.ts`), so an agent following that handle must not get
 * `post 'home' was not found`.
 */

const ROOT_PAGE = buildPostRecord({ id: "page-home", kind: "page", slug: "/" });

test("getAdminPostByIdOrSlug resolves the admin's 'home' handle to the page claiming '/'", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [ROOT_PAGE] });

  const { post } = await getAdminPostByIdOrSlug({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "home" } });

  assert.equal(post.id, ROOT_PAGE.id);
});

test("the 'home' handle resolves the root page even when another page owns the 'home' slug", async () => {
  const realHome = buildPostRecord({ id: "page-real-home", kind: "page", slug: "home" });
  const repo = new InMemoryPostRepo({}, { initialRows: [ROOT_PAGE, realHome] });

  const { post } = await getAdminPostByIdOrSlug({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "home" } });

  assert.equal(post.id, ROOT_PAGE.id);
});

test("a page whose slug is 'home' stays reachable by its own id", async () => {
  const realHome = buildPostRecord({ id: "page-real-home", kind: "page", slug: "home" });
  const repo = new InMemoryPostRepo({}, { initialRows: [ROOT_PAGE, realHome] });

  const { post } = await getAdminPostByIdOrSlug({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: realHome.id } });

  assert.equal(post.id, realHome.id);
});

test("a post whose slug is 'home' is not hijacked by the page alias", async () => {
  const homePost = buildPostRecord({ id: "post-home", kind: "post", slug: "home" });
  const repo = new InMemoryPostRepo({}, { initialRows: [ROOT_PAGE, homePost] });

  const { post } = await getAdminPostByIdOrSlug({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "home" } });

  assert.equal(post.id, homePost.id);
});

test("'home' stays the root alias when no page claims '/', even if a page owns the 'home' slug", async () => {
  const realHome = buildPostRecord({ id: "page-real-home", kind: "page", slug: "home" });
  const repo = new InMemoryPostRepo({}, { initialRows: [realHome] });

  await assert.rejects(
    () => getAdminPostByIdOrSlug({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "home" } }),
    (error: unknown) => error instanceof PostNotFoundError && error.message.includes("slug '/'"),
  );
});

test("a miss that is not the home handle keeps Jini's own not-found error", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [ROOT_PAGE] });

  await assert.rejects(
    () => getAdminPostByIdOrSlug({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "no-such-page" } }),
    (error: unknown) => error instanceof PostNotFoundError && error.message.includes("'no-such-page'"),
  );
});

test("'home' with no page at '/' names the root slug it stands for and how to list real selectors", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [] });

  await assert.rejects(
    () => getAdminPostByIdOrSlug({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: " HOME " } }),
    (error: unknown) => error instanceof PostNotFoundError
      && error.message.includes("slug '/'")
      && error.message.includes("content_read.content_post"),
  );
});
