import { afterEach, describe, expect, it, vi } from "vitest";

import { createFakePostEditorPort, defaultFeaturedImageRenditionUrl, defaultPostEditorPort } from "../hooks/post-editor-dependencies.hooks";
import { postsApi } from "@/features/posts/posts-host-ports";

// The hook suite is being edited by another worker. These are the port's own contracts,
// including its id guards, which the hook cannot reach with its loaded post's id.
describe("post editor dependencies", () => {
  it("accepts the create operation's options object and forwards it through the live binding", async () => {
    const port = createFakePostEditorPort();
    const input = { title: "First save" };
    const options: Record<string, never> = {};
    const created = await port.createPost(input, options);
    expect(created.post.title).toBe("First save");
    const create = vi.spyOn(postsApi, "createPost").mockResolvedValue(created);
    try {
      await expect(defaultPostEditorPort.createPost(input, options)).resolves.toEqual(created);
      expect(create).toHaveBeenCalledWith(input, options);
    } finally { create.mockRestore(); }
  });

  it("builds real template preview URLs with encoded ids and the three template choices", () => {
    const base = "/api/admin/v1/workspaces/workspace-local/posts/post%2Fone/template-preview";
    for (const [choice, suffix] of [[null, ""], ["", "?templateChoice="], ["long form.html", "?templateChoice=long%20form.html"]] as const) {
      const url = new URL(defaultPostEditorPort.templatePreviewUrl({ id: "post/one", templateChoice: choice }), window.location.origin);
      expect(url.pathname + url.search).toBe(base + suffix);
    }
  });

  it("replaces the fake's current row so subsequent reads and saves use the replacement", async () => {
    const port = createFakePostEditorPort();
    const replacement = { ...port.post, id: "replacement", title: "Replacement", version: 7 };
    port.post = replacement;
    await expect(port.getPost({ id: replacement.id })).resolves.toEqual({ post: replacement });
    const saved = await port.updatePost({ target: { id: replacement.id }, patch: { title: "Updated", expectedVersion: 7 } });
    expect(saved.post).toEqual({ ...replacement, title: "Updated", version: 8 });
    expect(port.post).toEqual(saved.post);
  });

  it.each(["update", "delete", "autosave"] as const)("refuses %s for a different id without changing the row or parking a draft", async operation => {
    const port = createFakePostEditorPort();
    const original = { ...port.post };
    const action = operation === "update"
      ? () => port.updatePost({ target: { id: "missing" }, patch: { title: "Must not persist" } })
      : operation === "delete"
        ? () => port.deletePost({ id: "missing" })
        : () => port.putAutosave({ id: "missing", draft: { baseVersion: original.version, title: "Unsaved", slug: "unsaved",
          bodyFormat: "doc", bodyJson: { type: "doc", content: [] } } });
    await expect(action()).rejects.toThrow("fake post not found: missing");
    expect(port.post).toEqual(original);
    expect(port.putAutosaveCalls).toEqual([]);
    await expect(port.getAutosave({ id: original.id })).resolves.toEqual({ autosave: null });
  });

  it("derives a slug from the stored title when the patch requests a slug without replacing the title", async () => {
    const port = createFakePostEditorPort();
    port.post = { ...port.post, title: "A New Title", slug: "old-slug" };
    await port.updatePost({ target: { id: port.post.id }, patch: { slugFromTitle: true } });
    expect(port.post.title).toBe("A New Title");
    expect(port.post.slug).toBe("a-new-title");
    expect(port.post).not.toHaveProperty("slugFromTitle");
  });
});

describe("post editor dependencies — live list and rendition bindings, fake list and upload defaults", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists posts through the admin API", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ posts: [] }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    await expect(defaultPostEditorPort.listPosts()).resolves.toEqual({ posts: [] });
    expect(calls).toEqual([expect.stringMatching(/\/workspaces\/workspace-local\/posts$/)]);
  });

  it("uploads media through the admin API's media endpoint", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), init });
      return new Response(JSON.stringify({ media: { id: "m1" } }), { status: 201, headers: { "content-type": "application/json" } });
    }));
    const file = new File([new Uint8Array([0])], "a & b.png", { type: "image/png" });
    await expect(defaultPostEditorPort.uploadMedia({ file })).resolves.toEqual({ media: { id: "m1" } });
    const url = new URL(requests[0].url, window.location.origin);
    expect(url.pathname).toBe("/api/admin/v1/workspaces/workspace-local/media");
    expect(Object.fromEntries(url.searchParams)).toEqual({ filename: file.name, kind: "media", contentType: file.type });
    expect(requests[0].init?.body).toBe(file);
    expect(new Headers(requests[0].init?.headers).get("content-type")).toBe("application/octet-stream");
    expect(requests[0]?.init?.method).toBe("POST");
  });

  it("builds the cover preview's resized rendition URL with an encoded id", () => {
    expect(defaultFeaturedImageRenditionUrl({ id: "media/1" })).toMatch(/\/m\/media%2F1\/public\.v1\/image\.jpg$/);
  });

  it("the fake lists its mentionable posts (none by default) and uploads a default media row", async () => {
    const empty = createFakePostEditorPort();
    await expect(empty.listPosts()).resolves.toEqual({ posts: [] });
    const withPosts = createFakePostEditorPort({ mentionablePosts: [empty.post] });
    await expect(withPosts.listPosts()).resolves.toEqual({ posts: [{ post: empty.post }] });
    const uploaded = await empty.uploadMedia({ file: new File(["x"], "a.png", { type: "image/png" }) });
    expect(uploaded.media.id).toEqual(expect.any(String));
  });
});

