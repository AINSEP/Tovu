import assert from "node:assert/strict";
import test from "node:test";

import { PostNotFoundError } from "@jini-ai/cms/posts/post";
import { getAdminPostByIdOrSlug, InMemoryPostRepo } from "../../post/index.js";
import { buildPostRecord } from "../../post/__tests__/post-record.fixture.js";
import { getAdminPageByHandle } from "../admin-page-lookup.js";

const ROOT_PAGE = buildPostRecord({ id: "page-home", kind: "page", slug: "/" });

test("getAdminPageByHandle resolves the admin's 'home' handle to the page claiming '/'", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [ROOT_PAGE] });

  const { post } = await getAdminPageByHandle({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "home" } });

  assert.equal(post.id, ROOT_PAGE.id);
});

test("the 'home' handle resolves the root page even when another page owns the 'home' slug", async () => {
  const realHome = buildPostRecord({ id: "page-real-home", kind: "page", slug: "home" });
  const repo = new InMemoryPostRepo({}, { initialRows: [ROOT_PAGE, realHome] });

  const { post } = await getAdminPageByHandle({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "home" } });

  assert.equal(post.id, ROOT_PAGE.id);
  const literal = await getAdminPostByIdOrSlug({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "home" } });
  assert.equal(literal.post.id, realHome.id);
});

test("a page whose slug is 'home' stays reachable by its own id", async () => {
  const realHome = buildPostRecord({ id: "page-real-home", kind: "page", slug: "home" });
  const repo = new InMemoryPostRepo({}, { initialRows: [ROOT_PAGE, realHome] });

  const { post } = await getAdminPageByHandle({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: realHome.id } });

  assert.equal(post.id, realHome.id);
});

test("a post whose slug is 'home' is not hijacked by the page alias", async () => {
  const homePost = buildPostRecord({ id: "post-home", kind: "post", slug: "home" });
  const repo = new InMemoryPostRepo({}, { initialRows: [ROOT_PAGE, homePost] });

  const page = await getAdminPageByHandle({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "home" } });
  assert.equal(page.post.id, ROOT_PAGE.id);
  const { post } = await getAdminPostByIdOrSlug({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "home" } });
  assert.equal(post.id, homePost.id);
});

test("'home' stays the root alias when no page claims '/', even if a page owns the 'home' slug", async () => {
  const realHome = buildPostRecord({ id: "page-real-home", kind: "page", slug: "home" });
  const repo = new InMemoryPostRepo({}, { initialRows: [realHome] });

  await assert.rejects(
    () => getAdminPageByHandle({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "home" } }),
    (error: unknown) => error instanceof PostNotFoundError
      && error.message === "There is no home page yet. Give a page the address '/' to make it the home page.",
  );
});

test("a miss that is not the home handle keeps Jini's own not-found error", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [ROOT_PAGE] });

  await assert.rejects(
    () => getAdminPageByHandle({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "no-such-page" } }),
    (error: unknown) => error instanceof PostNotFoundError && error.message.includes("'no-such-page'"),
  );
});

test("'home' with no page at '/' says so in plain words", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [] });

  await assert.rejects(
    () => getAdminPageByHandle({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: " HOME " } }),
    (error: unknown) => error instanceof PostNotFoundError
      && error.message === "There is no home page yet. Give a page the address '/' to make it the home page.",
  );
});

test("the shared post selector never aliases a missing 'home' to the root", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [ROOT_PAGE] });
  await assert.rejects(
    () => getAdminPostByIdOrSlug({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "home" } }),
    PostNotFoundError,
  );
});

test("a trashed root cannot be opened through the home handle", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [{ ...ROOT_PAGE, deletedAt: ROOT_PAGE.updatedAt }] });
  await assert.rejects(
    () => getAdminPageByHandle({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "home" } }),
    PostNotFoundError,
  );
});

test("a failed root lookup propagates the repository error", async () => {
  const repo = new InMemoryPostRepo({});
  const failure = new Error("repository unavailable");
  repo.findBySlug = async () => { throw failure; };
  await assert.rejects(
    () => getAdminPageByHandle({ deps: { repo }, input: { workspaceId: "workspace-1", idOrSlug: "home" } }),
    error => error === failure,
  );
});
