import { expect, it, vi } from "vitest";
import { bindPosts } from "@jini-ai/admin/posts/Posts";
import { Posts } from "../index";

vi.mock("@jini-ai/admin/posts/Posts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@jini-ai/admin/posts/Posts")>();
  return { ...actual, bindPosts: vi.fn(actual.bindPosts) };
});

/** @file `Posts.tsx`'s route builders: the admin URL a row links to and the router path its editor opens on. */
it("builds the post's admin link under /admin and its editor route without the base", () => {
  expect(Posts).toBeTypeOf("function");
  const { postAdminPath, postEditorRoute } = vi.mocked(bindPosts).mock.calls[0]![0].deps;
  expect(postAdminPath({ slug: "spring-sale" })).toBe("/admin/posts/spring-sale");
  expect(postEditorRoute({ slug: "spring-sale" })).toBe("/posts/spring-sale");
});
