import { t as translatePosts } from "../posts-i18n";
import { PostAutosaveRecoveryBanner } from "@jini-ai/admin/posts/editor/notices/PostAutosaveRecoveryBanner";
import { standingDraftRecoveryMessage } from "@jini-ai/ui/panel-kit";
import { AdminContentEditorContext, completeAdminContentResponse, createAdminContentExecutors, type AdminContentEditor } from "@/lib/admin-live-content";
import { useState } from "react";
import { useLoadedPostApply } from "../hooks/use-loaded-post-apply.hooks";
import { createPostEditorRouteKeyStore } from "@jini-ai/admin/posts/post-editor-route-key";
import { act, fireEvent, render, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";
import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import { ApiError } from "@/lib/admin-http/request";
import { createFakePostEditorPort } from "../hooks/post-editor-dependencies.hooks";
import {
  FILE_HANDLER_ALLOWED_MIME_TYPES,
  handleFileDrop,
  handleFilePaste,
  uploadDroppedFile,
} from "../hooks/post-editor-file-upload";
import {
  usePostEditor,
  useWiredPostEditor,
} from "../hooks/use-post-editor.hooks";
import type { PostEditorController } from "../hooks/use-post-editor.hooks";
import type { PostEditorPort } from "../hooks/post-editor-dependencies.hooks";

/**
 * @file `usePostEditor` — first coverage for this hook (none existed before the `useWiredX`
 * conversion this file lands alongside; see `use-post-editor.hooks.ts`'s own file header).
 *
 * Drives {@link usePostEditor} directly with `createFakePostEditorPort` throughout — unlike
 * `Jini redirects/react/__tests__/use-redirects.hooks.unit.test.tsx`'s split (a `fetch`-stubbed `useWiredRedirects` group plus a
 * smaller injected-port group), this hook has no `lib/fetch-query` wiring to also exercise, so there
 * is nothing a `fetch` stub would additionally cover that the injected port doesn't already reach.
 * One small `useWiredPostEditor` smoke test at the end confirms the wiring itself (real port, real
 * `navigate`) composes without throwing.
 *
 * The hook mounts a REAL TipTap editor (`useEditor`, not injected — editor/local-state
 * infrastructure per this conversion's own port file header, not a host service) — every test that
 * needs `result.current.editor` non-null waits for it, same as `PostEditor.unit.test.tsx` already
 * does for the full component.
 */

const POST: AdminPost = {
  id: "p1",
  workspaceId: "ws1",
  kind: "post",
  title: "Hello World",
  slug: "hello-world",
  bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Body." }] }] },
  bodyFormat: "doc",
  status: "draft",
  templateChoice: null,
  overridesThemePage: false,
  updatedAt: "2026-08-01T00:00:00.000Z",
  version: 3,
};

const PAGE: AdminPost = { ...POST, id: "pg1", kind: "page", slug: "about-page" };

/** {@link uploadDroppedFile}/{@link handleFileDrop}/{@link handleFilePaste} group's own fixture —
 *  what `port.uploadMedia` resolves with, standing in for a real upload response. */
const UPLOADED_MEDIA: AdminMedia = {
  id: "asset-99",
  workspaceId: "ws1",
  title: "photo.png",
  slug: "photo-png",
  alt: "",
  caption: "",
  credit: "",
  sha256: "fake-sha",
  status: "active",
  createdAt: "2026-08-12T00:00:00.000Z",
  updatedAt: "2026-08-12T00:00:00.000Z",
  version: 1,
  width: null,
  height: null,
  cssClass: null,
  htmlAttributes: null,
  contentType: "image/png",
  publicUrl: null,
};

function fakeNavigate() {
  return vi.fn<(path: string) => void>();
}

/** Injected `t` for every test below except the dedicated "t is genuinely injected" group further
 *  down — identity function, matching `wired-hooks-convention.md`'s own `t: (k) => k` example so
 *  every other assertion in this file stays independent of `PostEditor`'s actual copy. */
const fakeT = (key: string): string => key;

it.each(["resolve", "reject"])("a superseded Post load cannot overwrite the live editor when it later %ss", async outcome => {
  const current = { ...POST, id: "current-id", slug: "current-post", title: "Current title", version: 8, templateChoice: "current.html",
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Current body" }] }] } };
  const port = createFakePostEditorPort({ post: current });
  const presentation = await port.getPresentation();
  vi.spyOn(port, "getPresentation").mockResolvedValueOnce({ ...presentation, activeThemeTemplates: ["old.html"] })
    .mockResolvedValueOnce({ ...presentation, activeThemeTemplates: ["current.html"] });
  let resolve!: (value: { post: AdminPost }) => void;
  let reject!: (error: Error) => void;
  const oldLoad = new Promise<{ post: AdminPost }>((yes, no) => { resolve = yes; reject = no; });
  const get = vi.spyOn(port, "getPost").mockImplementation(({ id }) => id === "old-route" ? oldLoad : Promise.resolve({ post: current }));
  const navigate = vi.fn();
  const { result, rerender } = renderHook(({ route }) => usePostEditor({ postId: route, deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }), {
    initialProps: { route: "old-route" },
  });
  await waitFor(() => expect(get, "route A begins its held read").toHaveBeenCalledWith({ id: "old-route" }));
  rerender({ route: current.slug });
  await waitFor(() => expect(result.current.post?.version, "route B hydrates its current basis").toBe(current.version));
  expect(result.current.editor?.isDestroyed, "B uses a live TipTap editor").toBe(false);
  await act(async () => {
    if (outcome === "resolve") resolve({ post: { ...POST, slug: "old-canonical", templateChoice: "old.html" } });
    else reject(new Error("late private route A failure"));
    await oldLoad.catch(() => undefined);
  });
  expect(result.current.editor?.getText(), "late A cannot replace B's body").toContain("Current body");
  expect(result.current.title, "late A cannot replace B's title").toBe(current.title);
  expect(result.current.post?.version, "late A cannot replace B's saved basis").toBe(current.version);
  expect(result.current.availableTemplates, "late A cannot replace B's template choices").toEqual(["current.html"]);
  expect(result.current.templateChoice, "B's selected template stays current").toBe("current.html");
  expect(navigate, "late A cannot redirect the current route").not.toHaveBeenCalled();
  expect(result.current.error, "late A rejection cannot show a banner on B").toBeNull();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  // A REFUSED autosave mirrors the operator's text into `localStorage`
  // (`lib/shell-collaborators.ts`'s `standingDraftLocalBackup`), and jsdom keeps one storage for the whole file — so
  // without this, one test's refused draft becomes the NEXT test's mount-time `recoverableDraft`
  // for the same post id. Refusals are reachable from any test here now that
  // `createFakePostEditorPort` models the server's real version guard.
  localStorage.clear();
});

describe("new posts stay local until their first Save", () => {
  it("Publish clicked during the first Save publishes the one created post", async () => {
    const port = createFakePostEditorPort();
    const createPost = port.createPost.bind(port);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const create = vi.spyOn(port, "createPost").mockImplementation(async input => { await gate; return createPost(input); });
    const update = vi.spyOn(port, "updatePost");
    const { result } = renderHook(() => usePostEditor({ postId: "", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    let saving!: Promise<void>;
    let publishing!: Promise<void>;
    act(() => { saving = result.current.save({}); publishing = result.current.save({}, { statusOverride: "published" }); });
    await act(async () => { release(); await Promise.all([saving, publishing]); });
    expect(create).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({ target: { id: port.post.id }, patch: expect.objectContaining({ status: "published", expectedVersion: 1 }) });
    expect(port.post.status).toBe("published");
    expect(result.current.post?.status).toBe("published");
    expect(result.current.saving).toBe(false);
  });

  it("Save clicked with newer text during creation saves the latest intent to the same post", async () => {
    const port = createFakePostEditorPort();
    const createPost = port.createPost.bind(port);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const create = vi.spyOn(port, "createPost").mockImplementation(async input => { await gate; return createPost(input); });
    const update = vi.spyOn(port, "updatePost");
    const { result, rerender } = renderHook(({ segment }) => usePostEditor({ postId: segment, deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }), { initialProps: { segment: "" } });
    await waitFor(() => expect(result.current.post).not.toBeNull());
    let first!: Promise<void>;
    let second!: Promise<void>;
    let last!: Promise<void>;
    act(() => { first = result.current.save({}); });
    act(() => result.current.setTitle({ next: "Intermediate title" }));
    act(() => { second = result.current.save({}); });
    act(() => result.current.setTitle({ next: "Latest title" }));
    act(() => { last = result.current.save({}); });
    await act(async () => { release(); await Promise.all([first, second, last]); });
    expect(create).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(port.post.title).toBe("Latest title");
    expect(result.current.dirty).toBe(false);
    rerender({ segment: port.post.slug });
    act(() => result.current.setTitle({ next: "Saved again" }));
    await act(() => result.current.save({}));
    expect(create).toHaveBeenCalledTimes(1);
    expect(port.post.title).toBe("Saved again");
  });

  it("opens a local editor and typing never creates or autosaves a row", async () => {
    const port = createFakePostEditorPort();
    const get = vi.spyOn(port, "getPost");
    const create = vi.spyOn(port, "createPost");
    const { result } = renderHook(() => usePostEditor({ postId: "", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    expect(result.current.title).toBe("Untitled");
    expect(result.current.dirty).toBe(false);
    expect(get).not.toHaveBeenCalled();
    vi.useFakeTimers();
    try {
      act(() => result.current.setTitle({ next: "My first post" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(result.current.slug).toBe("my-first-post");
      expect(result.current.dirty).toBe(true);
      expect(create).not.toHaveBeenCalled();
      expect(port.putAutosaveCalls).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it.each(["draft", "published"] as const)("the first %s save creates once with the working content, then later saves update its real id", async status => {
    const port = createFakePostEditorPort();
    const create = vi.spyOn(port, "createPost");
    const update = vi.spyOn(port, "updatePost");
    const navigate = fakeNavigate();
    const { result, rerender } = renderHook(({ segment }) => usePostEditor({ postId: segment, deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }), { initialProps: { segment: "" } });
    await waitFor(() => expect(result.current.post).not.toBeNull());
    act(() => { result.current.setTitle({ next: "My first post" }); result.current.setAuthor("Ada"); result.current.setShowAuthor(true); });
    await act(async () => { await Promise.all([result.current.save({}, { statusOverride: status }), result.current.save({}, { statusOverride: status })]); });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ title: "My first post", status, author: "Ada", showAuthor: true, bodyJson: expect.any(Object) }));
    expect(update).not.toHaveBeenCalled();
    expect(result.current.post?.id).toBeTruthy();
    expect(navigate).toHaveBeenCalledWith("/posts/my-first-post", { replace: true });
    rerender({ segment: "my-first-post" });
    act(() => result.current.setTitle({ next: "Another title" }));
    await act(() => result.current.save({}));
    expect(create).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({ target: { id: port.post.id }, patch: expect.objectContaining({ expectedVersion: 1 }) });
  });

  it("a refused first Save keeps the text and route, and can be retried without a partial row", async () => {
    const port = createFakePostEditorPort();
    const create = vi.spyOn(port, "createPost").mockRejectedValueOnce(new Error("quota exceeded"));
    const navigate = fakeNavigate();
    const { result } = renderHook(() => usePostEditor({ postId: "", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    act(() => result.current.setTitle({ next: "Keep this text" }));
    await act(() => result.current.save({}));
    expect(result.current.error).toBe("quota exceeded");
    expect(result.current.title).toBe("Keep this text");
    expect(result.current.dirty).toBe(true);
    expect(result.current.saving).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    await act(() => result.current.save({}));
    expect(create).toHaveBeenCalledTimes(2);
    expect(result.current.post?.id).toBeTruthy();
  });

  it("a non-Error first-save failure uses the save fallback and keeps the working text", async () => {
    const port = createFakePostEditorPort();
    vi.spyOn(port, "createPost").mockRejectedValue("offline");
    const { result } = renderHook(() => usePostEditor({ postId: "", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    act(() => result.current.setTitle({ next: "Keep this text" }));
    await act(() => result.current.save({}));
    expect(result.current.error).toBe("save failed");
    expect(result.current.title).toBe("Keep this text");
    expect(result.current.saving).toBe(false);
  });

  it("deleting an unsaved post leaves without sending a delete to the server", async () => {
    const port = createFakePostEditorPort();
    const remove = vi.spyOn(port, "deletePost");
    const navigate = fakeNavigate();
    const { result } = renderHook(() => usePostEditor({ postId: "", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    await act(() => result.current.remove());
    expect(remove).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith("/posts");
  });
});

describe("usePostEditor — load", () => {
  it("populates post/title/slug/status and the theme fields from the injected port", async () => {
    const port = createFakePostEditorPort({
      post: POST,
      presentation: {
        settings: { activeThemeId: "basic" },
        availableThemes: [{ id: "basic", tier: "static", apiVersion: 2 }],
        activeThemeTemplates: ["blog-post.html"],
        activeThemeStaticPageIds: ["pricing"],
      },
    });
    const navigate = fakeNavigate();

    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }));

    await waitFor(() => expect(result.current.post).toEqual(POST));
    expect(result.current.title).toBe("Hello World");
    expect(result.current.slug).toBe("hello-world");
    expect(result.current.status).toBe("draft");
    expect(result.current.activeThemeId).toBe("basic");
    expect(result.current.activeThemeTier).toBe("static");
    expect(result.current.activeThemeApiVersion).toBe(2);
    expect(result.current.availableTemplates).toEqual(["blog-post.html"]);
    // "hello-world" is not in the theme's own static page ids ("pricing") — no collision.
    expect(result.current.hasSlugCollision).toBe(false);
  });

  it("defaults templateChoice to the theme's first template when the post has never had one set", async () => {
    const port = createFakePostEditorPort({
      post: { ...POST, templateChoice: null },
      presentation: { activeThemeTemplates: ["blog-post.html", "page-shell.html"] },
    });

    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));

    await waitFor(() => expect(result.current.post).not.toBeNull());
    expect(result.current.templateChoice).toBe("blog-post.html");
  });

  it("hasSlugCollision is true when the post's slug matches one of the active theme's own static page ids", async () => {
    const port = createFakePostEditorPort({
      post: { ...POST, slug: "pricing" },
      presentation: { activeThemeStaticPageIds: ["pricing", "about"] },
    });

    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));

    await waitFor(() => expect(result.current.slug).toBe("pricing"));
    expect(result.current.hasSlugCollision).toBe(true);
  });

  it("reports a load failure via error, leaving post null", async () => {
    const port = createFakePostEditorPort({ getPostError: "post not found" });

    const { result } = renderHook(() => usePostEditor({ postId: "missing", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));

    await waitFor(() => expect(result.current.error).toBe("post not found"));
    expect(result.current.post).toBeNull();
  });

  it("synthesizes a title node from the loaded post.title into a pre-migration bodyJson (back-compat, post-title-in-document feature)", async () => {
    const port = createFakePostEditorPort({
      post: { ...POST, bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Body." }] }] } },
    });

    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));

    await waitFor(() => expect(result.current.editor).not.toBeNull());
    await waitFor(() => {
      const json = result.current.editor!.getJSON() as { content?: Array<{ type?: string }> };
      expect(json.content?.[0]?.type).toBe("title");
    });
    expect(result.current.dirty).toBe(false); // freshly loaded, untouched — must not show dirty
  });

  // 11-01 owner bug: the assistant/API can rename a post without rewriting its body's title node.
  // Opening it used to keep the body's old title, flip `title` state back to it, mark the editor
  // dirty (autosave on open, "Leave site?" on exit) and let a Save silently revert the rename.
  it("opens clean with the stored title when the body's title node still holds an older title", async () => {
    const port = createFakePostEditorPort({
      post: {
        ...POST,
        title: "Renamed by assistant",
        bodyJson: {
          type: "doc",
          content: [
            { type: "title", attrs: { textAlign: "center" }, content: [{ type: "text", text: "Hello World" }] },
            { type: "paragraph", content: [{ type: "text", text: "Body." }] },
          ],
        },
      },
    });

    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));

    await waitFor(() => expect(result.current.editor).not.toBeNull());
    await waitFor(() => expect(result.current.post).not.toBeNull());
    const json = result.current.editor!.getJSON() as { content?: Array<{ attrs?: { textAlign?: string }; content?: Array<{ text?: string }> }> };
    expect(json.content?.[0]?.content?.[0]?.text).toBe("Renamed by assistant");
    expect(json.content?.[0]?.attrs?.textAlign).toBe("center");
    expect(result.current.title).toBe("Renamed by assistant");
    expect(result.current.dirty).toBe(false);
    expect(result.current.contentDirty).toBe(false);
  });
});

// readable-slugs S6a (2026-09-23): an old id-based bookmark quietly catches up to the slug URL, same
// `slugRedirectPath` (`lib/slug-redirect-path.ts`) rule `use-widget-instance-editor.hooks.ts` and
// `use-page-editor.hooks.ts` already apply. Posts have no root-slug exception (that's a Pages-only
// concept — every post's slug is always a real path segment), so this is the plain case.
describe("usePostEditor — slug redirect on load", () => {
  const POST_UUID = "b7e6c8a0-1f2d-4e3a-9c5b-6a7d8e9f0a1b";

  it("replace-navigates to the slug URL when postId is the post's raw (UUID-shaped) id", async () => {
    const port = createFakePostEditorPort({ post: { ...POST, id: POST_UUID, slug: "hello-world" } });
    const navigate = fakeNavigate();
    const { result } = renderHook(() => usePostEditor({ postId: POST_UUID, deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }));

    await waitFor(() => expect(result.current.post).not.toBeNull());
    expect(navigate).toHaveBeenCalledWith("/posts/hello-world", { replace: true });
  });

  it("does not navigate when postId already IS the post's slug", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const navigate = fakeNavigate();
    const { result } = renderHook(() => usePostEditor({ postId: "hello-world", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }));

    await waitFor(() => expect(result.current.post).not.toBeNull());
    expect(navigate).not.toHaveBeenCalled();
  });
});

// G5 (2026-10-12): since `0e8ca8ac7` an untitled post's slug follows its title until first publish, so
// the first save moves the post to a new slug while the address bar kept the old one — a reload or a
// new tab then showed "post 'untitled-6' was not found". The save now replace-navigates to the saved
// slug, and the editor stays mounted on its own record (no refetch, `post-editor-route-key.ts`).
describe("usePostEditor — the URL follows a slug the save changed", () => {
  const UNTITLED: AdminPost = { ...POST, title: "Untitled", slug: "untitled-6", bodyJson: { type: "doc", content: [] } };

  it("replace-navigates to the title-derived slug after the first save of an untitled post", async () => {
    const port = createFakePostEditorPort({ post: UNTITLED });
    const navigate = fakeNavigate();
    const { result } = renderHook(() => usePostEditor({ postId: "untitled-6", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    await waitFor(() => expect(result.current.post).not.toBeNull());

    act(() => result.current.setTitle({ next: "Conflict base" }));
    await act(async () => { await result.current.save({}); });

    expect(port.post.slug).toBe("conflict-base");
    expect(navigate).toHaveBeenCalledWith("/posts/conflict-base", { replace: true });
  });

  it("replace-navigates after a manual slug rename too, and does not refetch when the route catches up", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const getPost = vi.spyOn(port, "getPost");
    const navigate = fakeNavigate();
    const { result, rerender } = renderHook(({ postId }) => usePostEditor({ postId: postId, deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }), {
      initialProps: { postId: "hello-world" },
    });
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    await waitFor(() => expect(result.current.post).not.toBeNull());

    act(() => result.current.setSlug({ value: "renamed" }));
    await act(async () => { await result.current.save({}); });
    expect(navigate).toHaveBeenCalledWith("/posts/renamed", { replace: true });

    const loads = getPost.mock.calls.length;
    rerender({ postId: "renamed" });
    expect(getPost).toHaveBeenCalledTimes(loads);
    expect(result.current.post?.slug).toBe("renamed");
    expect(result.current.message).not.toBeNull();
  });

  it("does not navigate when the slug did not change, or when the URL names the post by id", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const navigate = fakeNavigate();
    const { result } = renderHook(() => usePostEditor({ postId: "hello-world", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    await waitFor(() => expect(result.current.post).not.toBeNull());
    await act(async () => { await result.current.save({}); });
    expect(navigate).not.toHaveBeenCalled();

    const byId = createFakePostEditorPort({ post: POST });
    const byIdNavigate = fakeNavigate();
    const byIdHook = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port: byId, navigate: byIdNavigate, t: fakeT } }));
    await waitFor(() => expect(byIdHook.result.current.editor).not.toBeNull());
    await waitFor(() => expect(byIdHook.result.current.post).not.toBeNull());
    act(() => byIdHook.result.current.setSlug({ value: "renamed" }));
    await act(async () => { await byIdHook.result.current.save({}); });
    expect(byId.post.slug).toBe("renamed");
    expect(byIdNavigate).not.toHaveBeenCalled();
  });
});

describe("usePostEditor — templatePreviewUrl / previewFormTarget (2026-08-14, moved out of PostEditor.tsx/PostPreview)", () => {
  it("is empty before the post loads, then reflects the INJECTED port's templatePreviewUrl once loaded", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));

    expect(result.current.templatePreviewUrl).toBe("");
    expect(result.current.previewFormTarget).toBe("");

    await waitFor(() => expect(result.current.post).toEqual(POST));

    // `createFakePostEditorPort`'s own `templatePreviewUrl` returns a `fake://` scheme the real
    // `api.templatePreviewUrl` (`lib/api.ts`) could never produce — proving `usePostEditor` reads
    // this off the injected port rather than calling `lib/api` itself.
    expect(result.current.templatePreviewUrl).toBe("fake://template-preview/p1?templateChoice=");
    expect(result.current.previewFormTarget).toBe("post-preview-pending-p1");
  });

  it("rebuilds templatePreviewUrl through the port when templateChoice changes", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).toEqual(POST));

    act(() => result.current.setTemplateChoice("blog-post.html"));

    expect(result.current.templatePreviewUrl).toBe("fake://template-preview/p1?templateChoice=blog-post.html");
  });
});

describe("usePostEditor — previewExpanded (2026-09-15, Level 1 of preview fullscreen)", () => {
  it("starts collapsed and flips on togglePreviewExpanded", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).toEqual(POST));

    expect(result.current.previewExpanded).toBe(false);
    act(() => result.current.togglePreviewExpanded());
    expect(result.current.previewExpanded).toBe(true);
    act(() => result.current.togglePreviewExpanded());
    expect(result.current.previewExpanded).toBe(false);
  });

  it("collapses when the operator switches back to the Editor tab — must never outlive the Preview tab it expands", async () => {
    // Same lifetime rule `apps/desktop/src/renderer/App.hooks.ts`'s `useExpandedMode` states for
    // itself: expanding hides/covers other chrome, so it must never survive the thing it was
    // expanding going away. Here that thing is the Preview tab, not the whole editor.
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).toEqual(POST));

    act(() => result.current.setView("preview"));
    act(() => result.current.togglePreviewExpanded());
    expect(result.current.previewExpanded).toBe(true);

    act(() => result.current.setView("edit"));
    expect(result.current.previewExpanded).toBe(false);
  });

  it("Escape collapses the expanded preview", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).toEqual(POST));

    act(() => result.current.setView("preview"));
    act(() => result.current.togglePreviewExpanded());
    expect(result.current.previewExpanded).toBe(true);

    // A real `KeyboardEvent` on `document` — the handler is a raw `document.addEventListener`, not
    // React's synthetic delegation, so `fireEvent.keyDown` (which dispatches through React's own
    // root) would prove nothing about this listener either way. Deliberately NOT asserting
    // `defaultPrevented`: this handler never calls `preventDefault()` (nothing here traps focus), so
    // that assertion would itself be a false RED — see this repo's own documented jsdom trap.
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(result.current.previewExpanded).toBe(false);
  });

  it("removes the keydown listener on collapse, and again on unmount", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const addSpy = vi.spyOn(document, "addEventListener");
    const removeSpy = vi.spyOn(document, "removeEventListener");
    const { result, unmount } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).toEqual(POST));

    act(() => result.current.setView("preview"));
    act(() => result.current.togglePreviewExpanded());
    const firstHandler = addSpy.mock.calls.find(([eventName]) => eventName === "keydown")?.[1];
    expect(firstHandler, "expanding must register a keydown listener").toBeDefined();

    act(() => result.current.togglePreviewExpanded()); // collapse
    expect(removeSpy).toHaveBeenCalledWith("keydown", firstHandler);

    addSpy.mockClear();
    removeSpy.mockClear();
    act(() => result.current.togglePreviewExpanded()); // expand again, so unmount has something to clean up
    // A fresh closure, not `firstHandler` — the effect re-runs and registers a new function
    // reference each time `previewExpanded` flips true, same as any other `useEffect` with a
    // dependency-gated listener. Unmount must clean up THIS one, not the one from the first expand.
    const secondHandler = addSpy.mock.calls.find(([eventName]) => eventName === "keydown")?.[1];
    expect(secondHandler, "re-expanding must register another keydown listener").toBeDefined();

    unmount();
    expect(removeSpy).toHaveBeenCalledWith("keydown", secondHandler);

    addSpy.mockRestore();
    removeSpy.mockRestore();
  });

  it("writes nothing to localStorage or sessionStorage — must not survive navigation the way the reverted admin.show_site_page overlay did", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).toEqual(POST));

    act(() => result.current.setView("preview"));
    act(() => result.current.togglePreviewExpanded());
    act(() => result.current.togglePreviewExpanded());
    act(() => result.current.togglePreviewExpanded());

    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});

describe("usePostEditor — pending-content-preview debounce (2026-08-14, moved out of PostPreview)", () => {
  // Fake timers are installed only AFTER the editor has mounted (real timers/`waitFor` for that
  // part, same as every other test in this file) and torn down in `afterEach` regardless of how the
  // test exits — installing them any earlier risks TipTap's own internal scheduling running under
  // them too, and leaving them installed after a failing assertion would leak into the next test.
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Stands in for the `<form ref={previewFormRef}>` DOM node `PostPreview` would normally attach —
   *  this test drives `usePostEditor` in isolation, with no `PostPreview` rendered, so it calls the
   *  callback ref directly the same way a real mount would (2026-10-05: a callback ref, so the form
   *  node is an effect dependency — see `PostEditorController.previewFormRef`'s own doc). */
  function attachFakeForm(ref: PostEditorController["previewFormRef"]): { submit: ReturnType<typeof vi.fn<(...args: any[]) => any>> } {
    const fakeForm = { submit: vi.fn() };
    act(() => ref(fakeForm as unknown as HTMLFormElement));
    return fakeForm;
  }

  it("uses the supplied clock and cancels the scheduled preview on unmount", async () => {
    const port = createFakePostEditorPort({ post: { ...POST, status: "published", publishAt: "2020-01-01T00:00:00Z" } });
    const cancel = vi.fn();
    const schedule = vi.fn(() => cancel);
    const timing = { clock: { nowMs: () => 0 }, schedule };
    const { result, unmount } = renderHook(() => usePostEditor({
      postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT, timing },
    }));
    await waitFor(() => expect(result.current.scheduled).toBe(true));
    attachFakeForm(result.current.previewFormRef);
    act(() => result.current.setView("preview"));
    expect(schedule).toHaveBeenCalledWith(expect.any(Function), 500);
    expect(cancel).not.toHaveBeenCalled();
    unmount();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("recognizes future publication and cancels a preview on unmount", async () => {
    const port = createFakePostEditorPort({ post: { ...POST, status: "published", publishAt: "2099-01-01T00:00:00Z" } });
    const { result, unmount } = renderHook(() => usePostEditor({
      postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT },
    }));
    await waitFor(() => expect(result.current.scheduled).toBe(true));
    vi.useFakeTimers();
    const form = attachFakeForm(result.current.previewFormRef);
    act(() => result.current.setView("preview"));
    unmount();
    act(() => vi.advanceTimersByTime(500));
    expect(form.submit).not.toHaveBeenCalled();
  });

  it("collapses THREE rapid pending changes into exactly ONE submit, 500ms after the LAST one — not the first, not three", async () => {
    const port = createFakePostEditorPort({ post: { ...POST, status: "published" } });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    const form = attachFakeForm(result.current.previewFormRef);

    vi.useFakeTimers();
    act(() => result.current.setView("preview"));
    // First change: title differs from the loaded post, so contentDirty (and therefore
    // canShowPendingContentPreview, since status is published) flips true here — this is what
    // arms the debounce, same as an operator's first keystroke after a publish.
    act(() => result.current.setTitle({ next: "Edit 1" }));
    vi.advanceTimersByTime(200);
    // Second and third changes each land inside the still-running 500ms window and must each
    // restart it — templateChoice is in the effect's own dependency list for exactly this reason
    // (a pending template pick should also postpone the fire so the eventual submit carries it).
    act(() => result.current.setTemplateChoice("blog-post.html"));
    vi.advanceTimersByTime(200);
    act(() => result.current.setTemplateChoice("page-shell.html"));

    expect(form.submit).not.toHaveBeenCalled();
    // 499ms after the LAST change (page-shell.html) — the whole point of a trailing debounce is
    // that nothing has fired yet, even though 600ms have elapsed since the FIRST change.
    vi.advanceTimersByTime(499);
    expect(form.submit).not.toHaveBeenCalled();
    // The 500th ms after the last change — exactly one submit, not three.
    vi.advanceTimersByTime(1);
    expect(form.submit).toHaveBeenCalledTimes(1);
  });

  it("cancels the pending submit entirely when the operator leaves the Preview tab before it fires", async () => {
    const port = createFakePostEditorPort({ post: { ...POST, status: "published" } });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    const form = attachFakeForm(result.current.previewFormRef);

    vi.useFakeTimers();
    act(() => result.current.setView("preview"));
    act(() => result.current.setTitle({ next: "Edit 1" }));
    vi.advanceTimersByTime(300);
    act(() => result.current.setView("edit"));
    vi.advanceTimersByTime(1000);

    expect(form.submit).not.toHaveBeenCalled();
  });

  // Owner-reported bug (2026-09-11): confirmed live in a real browser that switching to the Preview
  // tab on a brand-new, never-edited draft rendered `PostPreview`'s pending-content form/iframe pair
  // (that component's own `canShowPendingContentPreview` was fixed to cover exactly this case) but
  // the iframe stayed at `about:blank` forever — this hook had its OWN, separate copy of
  // `canShowPendingContentPreview` gating the debounce effect's `active` flag, and that copy was
  // never widened past the pre-2026-09-11 `contentDirty` shortcut. `PostPreview` rendering the right
  // markup means nothing if this effect never calls `form.submit()` at all. This test does NOT touch
  // `setTitle`/`setTemplateChoice` or anything else that would flip `contentDirty` — a truly untouched
  // draft is the exact scenario the bug needed and the fix now covers.
  it("schedules and fires the debounced submit for a CLEAN, never-edited DRAFT post — not just a dirty one (2026-09-11 widening)", async () => {
    const port = createFakePostEditorPort({ post: { ...POST, status: "draft" } });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    expect(result.current.dirty, "must genuinely be the untouched-draft case, not accidentally already dirty").toBe(false);
    expect(result.current.contentDirty, "must genuinely be the untouched-draft case, not accidentally already dirty").toBe(false);

    const form = attachFakeForm(result.current.previewFormRef);

    vi.useFakeTimers();
    act(() => result.current.setView("preview"));
    vi.advanceTimersByTime(500);

    expect(form.submit, "a clean draft's Preview tab must still POST its bodyJson through the real template — not silently do nothing").toHaveBeenCalledTimes(1);
  });

  it.each([
    ["author", (editor: PostEditorController) => editor.setAuthor("Someone Else")],
    ["showAuthor", (editor: PostEditorController) => editor.setShowAuthor(true)],
    ["featured image", (editor: PostEditorController) => editor.setFeaturedMediaId("m-new")],
  ] as const)("re-submits a published post's preview when only its %s changed", async (_field, change) => {
    const port = createFakePostEditorPort({ post: { ...POST, status: "published" } });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    const form = attachFakeForm(result.current.previewFormRef);

    vi.useFakeTimers();
    act(() => result.current.setView("preview"));
    vi.advanceTimersByTime(500);
    expect(form.submit, "an unchanged published post shows the live page").not.toHaveBeenCalled();
    act(() => change(result.current));
    vi.advanceTimersByTime(500);
    expect(form.submit).toHaveBeenCalledTimes(1);
  });

  // 2026-10-05 owner bug: toggling full screen remounted the form + iframe pair without changing any
  // editor state, so the new, empty iframe was never submitted into and the draft preview went blank.
  it("re-submits into a NEWLY attached form when nothing else changed — a remounted iframe starts empty", async () => {
    const port = createFakePostEditorPort({ post: { ...POST, status: "draft" } });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    vi.useFakeTimers();
    act(() => result.current.setView("preview"));
    const first = attachFakeForm(result.current.previewFormRef);
    vi.advanceTimersByTime(500);
    expect(first.submit).toHaveBeenCalledTimes(1);

    act(() => result.current.previewFormRef(null));
    const second = attachFakeForm(result.current.previewFormRef);
    vi.advanceTimersByTime(500);
    expect(second.submit).toHaveBeenCalledTimes(1);
    expect(first.submit).toHaveBeenCalledTimes(1);
  });
});

describe("usePostEditor — title/slug/status setters", () => {
  it("setSlug/setStatus update state directly", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());

    act(() => result.current.setSlug({ value: "new-slug" }));
    expect(result.current.slug).toBe("new-slug");

    act(() => result.current.setStatus("published"));
    expect(result.current.status).toBe("published");
  });

  it("setTitle updates title state AND the editor's own title node text (two-way sync, post-title-in-document feature)", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    act(() => result.current.setTitle({ next: "Renamed" }));

    expect(result.current.title).toBe("Renamed");
    await waitFor(() => {
      const json = result.current.editor!.getJSON() as { content?: Array<{ content?: Array<{ text?: string }> }> };
      expect(json.content?.[0]?.content?.[0]?.text).toBe("Renamed");
    });
  });
});

describe("usePostEditor — dirty guard / confirmLeave", () => {
  it("is not dirty immediately after load, and becomes dirty after a change", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    expect(result.current.dirty).toBe(false);

    act(() => result.current.setSlug({ value: "changed" }));
    await waitFor(() => expect(result.current.dirty).toBe(true));
  });

  it("confirmLeave returns true without prompting when not dirty", async () => {
    const confirmSpy = vi.spyOn(window, "confirm");
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());

    expect(result.current.confirmLeave()).toBe(true);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("confirmLeave shows a localized prompt and returns the operator's answer", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const t = (key: string) => translatePosts({ locale: "es", key });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    act(() => result.current.setSlug({ value: "changed" }));
    await waitFor(() => expect(result.current.dirty).toBe(true));

    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    expect(result.current.confirmLeave()).toBe(false);
    expect(confirm).toHaveBeenCalledExactlyOnceWith("Tienes cambios sin guardar. ¿Salir sin guardar?");
  });
});

describe("usePostEditor — save", () => {
  it("saves title/slug/status/bodyJson/templateChoice/overridesThemePage through the injected port, clearing dirty", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    act(() => {
      result.current.editor!.commands.setContent({
        type: "doc",
        content: [
          { type: "title", content: [{ type: "text", text: "Edited title" }] },
          { type: "paragraph", content: [{ type: "text", text: "Edited body." }] },
        ],
      });
      result.current.setTitle({ next: "Edited title" });
      result.current.setSlug({ value: "new-slug" });
      result.current.setStatus("published");
      result.current.setTemplateChoice("article.html");
      result.current.setOverridesThemePage(true);
    });
    await waitFor(() => expect(result.current.dirty).toBe(true));
    const bodyJson = result.current.editor!.getJSON();
    expect(result.current.editor!.state.doc.textContent).toBe("Edited titleEdited body.");

    await act(async () => {
      await result.current.save({});
    });

    expect(port.post.slug).toBe("new-slug");
    const persistedFields = {
      title: "Edited title", slug: "new-slug", status: "published", bodyJson,
      templateChoice: "article.html", overridesThemePage: true,
    };
    expect(port.updatePostCalls).toEqual([{ ...persistedFields, expectedVersion: POST.version }]);
    expect(port.post).toMatchObject(persistedFields);
    expect(result.current.message).toMatch(/^Saved/);
    expect(result.current.dirty).toBe(false); // re-baselined against the just-saved state
  });

  // No-op save guard (2026-10-10): the server skips a write whose content matches what's stored and
  // answers with the SAME version, so the editor must say nothing new was saved; a real write bumps
  // the version and keeps the normal "Saved · version N".
  it("says 'No changes found' when the save comes back with the same version, 'Saved · version N' when it bumps", async () => {
    const port = createFakePostEditorPort({ post: POST }); // POST.version === 3
    const realUpdate = port.updatePost.bind(port);
    port.updatePost = async ({ patch }) => {
      port.updatePostCalls.push(patch);
      return { post: port.post }; // the server's no-op answer: the stored row, version unchanged
    };
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());

    await act(async () => { await result.current.save({}); });
    expect(port.updatePostCalls[0].expectedVersion).toBe(3);
    expect(result.current.message).toBe("No changes found · nothing new saved (version 3)");

    port.updatePost = realUpdate;
    act(() => result.current.setSlug({ value: "new-slug" }));
    await act(async () => { await result.current.save({}); });
    expect(result.current.message).toBe("Saved · version 4");
  });

  it("save('published') forces status to published in the same call, without a separate status change", async () => {
    const port = createFakePostEditorPort({ post: { ...POST, status: "draft" } });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());

    await act(async () => {
      await result.current.save({}, { statusOverride: "published" });
    });

    expect(port.post.status).toBe("published");
    expect(result.current.status).toBe("published");
    expect(result.current.message).toMatch(/^Published/);
  });

  it("a server failure shows a short plain line, then the server's own text and code (Jini 0.7.48)", async () => {
    const port = createFakePostEditorPort({ post: POST });
    port.updatePost = async () => { throw Object.assign(new Error("boom"), { status: 500 }); };
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    act(() => result.current.setSlug({ value: "new-slug" }));
    await waitFor(() => expect(result.current.dirty).toBe(true));
    await act(async () => { await result.current.save({}); });
    expect(result.current.error).toBe("Not saved. Your edits are still here. boom (500)");
    expect(result.current.dirty).toBe(true);
  });

  it("a failed save surfaces the port's error message and leaves dirty state untouched", async () => {
    const port = createFakePostEditorPort({ post: POST, updatePostError: "save failed on the server" });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    act(() => result.current.setSlug({ value: "new-slug" }));
    await waitFor(() => expect(result.current.dirty).toBe(true));

    await act(async () => {
      await result.current.save({});
    });

    expect(result.current.error).toBe("save failed on the server");
    expect(result.current.dirty).toBe(true); // not re-baselined — the save never actually landed
  });

  /**
   * Stale-settlement race (2026-09-05 sweep). The buttons now disable while saving, but overlapping
   * calls at the controller boundary still need the generation guard. Model the server's version
   * check too: a late stale request must not change persisted status while the UI reports published.
   */
  it("a slower Save request that settles AFTER a later Publish click does not overwrite Publish's result", async () => {
    let state: AdminPost = { ...POST, status: "draft" };
    const resolvers: Array<() => void> = [];
    const port: PostEditorPort = {
      ...createFakePostEditorPort({ post: state }),
      async getPost() {
        return { post: state };
      },
      async getPresentation() {
        return {
          settings: { workspaceId: "fake-ws", activeThemeId: "fake-theme", updatedAt: new Date(0).toISOString() },
          availableThemes: [],
          activeThemeTemplates: [],
          activeThemeStaticPageIds: [],
        };
      },
      updatePost({ patch }) {
        return new Promise((resolve, reject) => {
          // Each call parks its own resolution instead of settling immediately, so the test
          // controls the ORDER two overlapping `save()` calls settle in, independent of which one
          // was issued first.
          resolvers.push(() => {
            // Model the server's version guard at write time, not an unconditional late write.
            const { expectedVersion, ...fields } = patch;
            if (expectedVersion !== undefined && expectedVersion !== state.version) {
              reject(new ApiError({ message: "stale save", status: 409 }, { code: "VERSION_CONFLICT", body: {
                details: { expectedVersion, currentVersion: state.version },
              } }));
              return;
            }
            state = { ...state, ...fields, version: state.version + 1 } as AdminPost;
            resolve({ post: state });
          });
        });
      },
      async deletePost() {
        return { post: state };
      },
      async listPosts() {
        return { posts: [] };
      },
      async uploadMedia() {
        throw new Error("not used by this test");
      },
      templatePreviewUrl: () => "",
      async putAutosave() {
        return { applied: true };
      },
      async getAutosave() {
        return { autosave: null };
      },
      async discardAutosave() {
        return { ok: true };
      },
    };

    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    // Issue Save (keeps `status` at "draft"), then Publish before either settles.
    await waitFor(() => expect(result.current.post?.version).toBe(POST.version));
    let saveSettled = false;
    let publishSettled = false;
    act(() => {
      result.current.save({}).then(() => {
        saveSettled = true;
      });
      result.current.save({}, { statusOverride: "published" }).then(() => {
        publishSettled = true;
      });
    });
    expect(resolvers).toHaveLength(2);

    // Publish — the LATER click, the operator's actual final intent — settles FIRST over the wire...
    await act(async () => {
      resolvers[1]();
      await Promise.resolve();
    });
    // ...then Save's request, issued first but slower, settles SECOND, after Publish already won.
    await act(async () => {
      resolvers[0]();
      await Promise.resolve();
    });
    await waitFor(() => expect(saveSettled && publishSettled).toBe(true));

    // A correct implementation keeps whichever call the operator issued LAST (Publish) as the final
    // state, regardless of which request happened to settle last over the wire.
    expect(result.current.status).toBe("published");
    expect(result.current.message).toMatch(/^Published/);
    expect(state.status).toBe("published");
    expect(state.version).toBe(POST.version + 1);
  });

  /**
   * M4 (`ADS-memory/.local-artifacts/terra-admin-review-2026-09-20/plan-content.md`) — Save and
   * Publish had no `saving`-driven `disabled` at all, unlike `use-page-editor.hooks.ts`'s Pages twin
   * (`PageEditorController.saving`, `PageEditor.tsx:192`/`:208`). Same deferred-`updatePost` port
   * shape as the race test just above, manually resolved — never a timer — so each test controls
   * exactly when a write settles.
   */
  function deferredSavePort(initial: AdminPost): { port: PostEditorPort; resolvers: Array<() => void> } {
    let state = initial;
    const resolvers: Array<() => void> = [];
    const port: PostEditorPort = {
      ...createFakePostEditorPort({ post: state }),
      async getPost() {
        return { post: state };
      },
      async getPresentation() {
        return {
          settings: { workspaceId: "fake-ws", activeThemeId: "fake-theme", updatedAt: new Date(0).toISOString() },
          availableThemes: [],
          activeThemeTemplates: [],
          activeThemeStaticPageIds: [],
        };
      },
      updatePost({ patch }) {
        return new Promise((resolve) => {
          resolvers.push(() => {
            state = { ...state, ...patch, version: state.version + 1 } as AdminPost;
            resolve({ post: state });
          });
        });
      },
      async deletePost() {
        return { post: state };
      },
      async listPosts() {
        return { posts: [] };
      },
      async uploadMedia() {
        throw new Error("not used by this test");
      },
      templatePreviewUrl: () => "",
      async putAutosave() {
        return { applied: true };
      },
      async getAutosave() {
        return { autosave: null };
      },
      async discardAutosave() {
        return { ok: true };
      },
    };
    return { port, resolvers };
  }

  it("saving is true while a save is in flight and false once it settles", async () => {
    const { port, resolvers } = deferredSavePort({ ...POST, status: "draft" });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());

    expect(result.current.saving).toBe(false);

    let settled = false;
    act(() => {
      result.current.save({}).then(() => {
        settled = true;
      });
    });
    expect(resolvers).toHaveLength(1);
    expect(result.current.saving).toBe(true);

    await act(async () => {
      resolvers[0]();
      await Promise.resolve();
    });
    await waitFor(() => expect(settled).toBe(true));

    expect(result.current.saving).toBe(false);
  });

  it("an older save settling does not clear saving while a newer save is still in flight", async () => {
    const { port, resolvers } = deferredSavePort({ ...POST, status: "draft" });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());

    act(() => {
      void result.current.save({});
      void result.current.save({}, { statusOverride: "published" });
    });
    expect(resolvers).toHaveLength(2);
    expect(result.current.saving).toBe(true);

    // The OLDER call (Save, issued first) settles first — its own `finally` must not be the one that
    // flips `saving` back off, since the newer call (Publish) is still in flight. Today `saving`
    // does not exist at all, so this is RED until `runSave`'s generation check guards it.
    await act(async () => {
      resolvers[0]();
      await Promise.resolve();
    });
    expect(result.current.saving).toBe(true);

    await act(async () => {
      resolvers[1]();
      await Promise.resolve();
    });
    expect(result.current.saving).toBe(false);
  });
});

describe("usePostEditor — writes target the loaded row's id, not the route slug", () => {
  // Since readable-slugs S6a the route segment is the post's SLUG. The server resolves a slug up
  // front, so the first save happens to work — but once the operator renames the slug and saves,
  // the route segment names nothing, and every later save, overwrite, autosave, and delete 404'd
  // ("post '<old-slug>' was not found"). The fake resolves by id only, so it fails on the slug at once.
  it("saves, autosaves, and deletes by post.id when the editor was opened by slug and the slug is renamed", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const navigate = fakeNavigate();
    const { result } = renderHook(() => usePostEditor({ postId: "hello-world", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    act(() => result.current.setSlug({ value: "renamed-once" }));
    await act(async () => {
      await result.current.save({});
    });
    expect(navigate).toHaveBeenCalledWith("/posts/renamed-once", { replace: true });
    const putAutosave = vi.spyOn(port, "putAutosave");
    vi.useFakeTimers();
    try {
      act(() => result.current.setSlug({ value: "renamed-twice" }));
      await act(async () => vi.advanceTimersByTimeAsync(3001));
      expect(putAutosave).toHaveBeenCalledTimes(1);
      expect(putAutosave).toHaveBeenCalledWith({ id: POST.id, draft: expect.objectContaining({
        slug: "renamed-twice", baseVersion: POST.version + 1,
      }) }, { keepalive: false });
      expect(await putAutosave.mock.results[0].value).toEqual({ applied: true });
      expect((await port.getAutosave({ id: POST.id })).autosave?.slug).toBe("renamed-twice");
    } finally {
      vi.useRealTimers();
    }
    await act(async () => {
      await result.current.save({});
    });

    expect(result.current.error).toBeNull();
    expect(port.post.slug).toBe("renamed-twice");
    expect(navigate).toHaveBeenCalledWith("/posts/renamed-twice", { replace: true });

    await act(async () => {
      await result.current.remove();
    });
    expect(result.current.error).toBeNull();
    expect(navigate).toHaveBeenCalledWith("/posts");
  });
});

describe("usePostEditor — delete", () => {
  it("removes a POST and navigates to /posts", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const deletePost = vi.spyOn(port, "deletePost");
    const navigate = fakeNavigate();
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());

    await act(async () => {
      await result.current.remove();
    });

    expect(navigate).toHaveBeenCalledWith("/posts");
    expect(deletePost).toHaveBeenCalledExactlyOnceWith({ id: POST.id });
  });

  it("removes a PAGE and navigates to /pages — kind-aware, not hardcoded to /posts", async () => {
    const port = createFakePostEditorPort({ post: PAGE });
    const deletePost = vi.spyOn(port, "deletePost");
    const navigate = fakeNavigate();
    const { result } = renderHook(() => usePostEditor({ postId: "pg1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());

    await act(async () => {
      await result.current.remove();
    });

    expect(navigate).toHaveBeenCalledWith("/pages");
    expect(deletePost).toHaveBeenCalledExactlyOnceWith({ id: PAGE.id });
  });

  it("a failed delete surfaces the error and resets deleting/confirmingDelete without navigating", async () => {
    const port = createFakePostEditorPort({ post: POST, deletePostError: "delete failed" });
    const navigate = fakeNavigate();
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    act(() => result.current.onDeleteClick());

    await act(async () => {
      await result.current.remove();
    });

    expect(result.current.error).toBe("The site did not confirm the deletion. Check the list before trying again.");
    expect(result.current.deleting).toBe(false);
    expect(result.current.confirmingDelete).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("usePostEditor — injected port is genuinely read (negative verification)", () => {
  /**
   * Confirms the hook's `title`/`slug` truly come from whatever port is passed in, not a fixture the
   * test file happens to reuse everywhere else above — the same reasoning `Jini redirects/react/__tests__/use-redirects.hooks.unit.test.tsx`'s own "does not resolve `redirects` while the injected port's list call is still
   * pending" test states for itself.
   */
  it("reflects a DIFFERENT post's title/slug than every other test in this file uses", async () => {
    const port = createFakePostEditorPort({
      post: { ...POST, id: "p9", title: "A Totally Different Title", slug: "totally-different-slug" },
    });

    const { result } = renderHook(() => usePostEditor({ postId: "p9", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));

    await waitFor(() => expect(result.current.title).toBe("A Totally Different Title"));
    expect(result.current.slug).toBe("totally-different-slug");
  });
});

describe("usePostEditor — injected t is genuinely returned, not built internally", () => {
  /**
   * Standing i18n rule (2026-08-11, `PostEditor.tsx` no longer imports `useAdminLocale`/
   * `POSTS_DICT` itself): `t` must come from the hook's own `deps.t`, not something this hook
   * quietly rebuilds from a dictionary it reaches for on its own. A DISTINCTIVE fake (not the
   * identity `fakeT` every other test in this file uses) proves the returned `t` is literally the
   * same function reference/behavior passed in — an identity `t` would pass this same assertion
   * even if the hook silently ignored `deps.t` and returned its own `(k) => k`.
   */
  it("result.current.t is exactly the injected function, not a hook-internal one", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const distinctiveT = (key: string): string => `TRANSLATED[${key}]`;

    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: distinctiveT } }));

    await waitFor(() => expect(result.current.post).not.toBeNull());
    expect(result.current.t("Save")).toBe("TRANSLATED[Save]");
    expect(result.current.t).toBe(distinctiveT);
  });
});

describe("uploadDroppedFile / handleFileDrop / handleFilePaste — file-handler drag & paste upload (2026-08-12, B1)", () => {
  it("FILE_HANDLER_ALLOWED_MIME_TYPES is exactly the server's DEFAULT_ALLOWED_MIME_TYPES ceiling (2026-09-07) — its own doc comment claims this, so drift here is a false comment, not just a stale list", () => {
    // Hardcoded, not imported from `@jini-ai/cms` — mirrors this constant's own doc comment on why
    // (that subpath is the full server-side upload/DB implementation, no place in a browser bundle).
    // Keep in sync BY HAND with `@jini-ai/cms/media`'s `media-service.ts` `DEFAULT_ALLOWED_MIME_TYPES`,
    // same as `fetch-image.test.ts`'s equivalent pin for `IMPORTABLE_CONTENT_TYPES` in apps/website.
    expect(new Set(FILE_HANDLER_ALLOWED_MIME_TYPES)).toEqual(
      new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "image/svg+xml", "video/mp4", "video/webm"])
    );
  });

  it("uploadDroppedFile uploads through port.uploadMedia and returns {assetId, alt: file.name}", async () => {
    const port = createFakePostEditorPort({ post: POST, uploadMediaResult: UPLOADED_MEDIA });
    const uploadMedia = vi.spyOn(port, "uploadMedia");
    const bytes = new Uint8Array([0, 1, 127, 128, 255]);
    const file = new File([bytes], "photo.png", { type: "image/png" });

    const result = await uploadDroppedFile({ port, file });

    expect(result).toEqual({ assetId: "asset-99", alt: "photo.png" });
    expect(uploadMedia).toHaveBeenCalledExactlyOnceWith({
      filename: "photo.png", contentType: "image/png", dataBase64: "AAF/gP8=",
    });
    expect(Array.from(atob(uploadMedia.mock.calls[0][0].dataBase64), (char) => char.charCodeAt(0))).toEqual(Array.from(bytes));
  });

  it("uploadDroppedFile returns null (not a throw) when the upload fails — a failed file must not crash the drop/paste handler", async () => {
    const port = createFakePostEditorPort({ post: POST, uploadMediaError: "upload failed" });
    const file = new File(["bytes"], "photo.png", { type: "image/png" });

    const result = await uploadDroppedFile({ port, file });

    expect(result).toBeNull();
  });

  it("handleFileDrop inserts a ref-based {assetId, transformName, alt} media node at the drop position (2026-09-11: the generic media node, not the legacy image-only ref) — the SAME node shape insertMediaEmbed (the Media picker's own command) produces, never a data: URL", async () => {
    const port = createFakePostEditorPort({ post: POST, uploadMediaResult: UPLOADED_MEDIA });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    const editor = result.current.editor!;
    const dropPos = editor.state.doc.content.size; // end of doc — a plausible drop position
    act(() => editor.commands.setTextSelection(editor.state.doc.firstChild!.nodeSize + 1));
    expect(editor.state.selection.from).not.toBe(dropPos);
    const file = new File(["bytes"], "photo.png", { type: "image/png" });

    handleFileDrop({ port: port, editor: editor, files: [file], pos: dropPos });

    await waitFor(() => {
      const json = editor.getJSON() as { content?: Array<{ type?: string; attrs?: Record<string, unknown> }> };
      const inserted = json.content?.find((node) => node.type === "media");
      expect(inserted?.attrs).toMatchObject({ assetId: "asset-99", transformName: "public", alt: "photo.png" });
      expect(editor.state.doc.nodeAt(dropPos)?.type.name).toBe("media");
      expect(editor.state.doc.nodeAt(dropPos)?.attrs.assetId).toBe("asset-99");
    });
    expect(JSON.stringify(editor.getJSON())).not.toContain("data:"); // never base64-inlined
  });

  it("handleFilePaste inserts through insertMediaEmbed at the current selection (2026-09-11: the generic media node) — same node shape as drop, positioned differently since onPaste carries no pos argument", async () => {
    const port = createFakePostEditorPort({ post: POST, uploadMediaResult: UPLOADED_MEDIA });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    const editor = result.current.editor!;
    act(() => editor.commands.setContent({
      type: "doc",
      content: [
        { type: "title", content: [{ type: "text", text: POST.title }] },
        { type: "paragraph", content: [{ type: "text", text: "Before paste" }] },
        { type: "paragraph", content: [{ type: "text", text: "After paste" }] },
      ],
    }));
    const pastePos = editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).nodeSize;
    act(() => editor.commands.setTextSelection(pastePos + 1));
    const file = new File(["bytes"], "photo.png", { type: "image/png" });

    handleFilePaste({ port: port, editor: editor, files: [file] });

    await waitFor(() => {
      const json = editor.getJSON() as { content?: Array<{ type?: string; attrs?: Record<string, unknown> }> };
      const inserted = json.content?.find((node) => node.type === "media");
      expect(inserted?.attrs).toMatchObject({ assetId: "asset-99", transformName: "public", alt: "photo.png" });
      expect(editor.state.doc.nodeAt(pastePos)?.type.name).toBe("media");
      expect(editor.state.doc.child(1).textContent).toBe("Before paste");
      expect(editor.state.doc.child(3).textContent).toBe("After paste");
    });
  });

  it("a failed drop or paste upload reaches onError with the file and the cause, and inserts nothing", async () => {
    const port = createFakePostEditorPort({ post: POST, uploadMediaError: "disk is full" });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    const editor = result.current.editor!;
    const before = JSON.stringify(editor.getJSON());
    const failures: Array<{ name: string; message: string }> = [];
    const onError = ({ file, error }: { file: File; error: unknown }) => failures.push({ name: file.name, message: (error as Error).message });
    const file = new File(["bytes"], "photo.png", { type: "image/png" });

    handleFileDrop({ port, editor, files: [file], pos: 1, onError });
    handleFilePaste({ port, editor, files: [file], onError });

    await waitFor(() => expect(failures).toHaveLength(2));
    expect(failures).toEqual([{ name: "photo.png", message: "disk is full" }, { name: "photo.png", message: "disk is full" }]);
    expect(JSON.stringify(editor.getJSON())).toBe(before);
  });

  it("shows the editor's error message in plain words when a dropped image fails to upload", async () => {
    const port = createFakePostEditorPort({ post: POST, uploadMediaError: "disk is full" });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    const editor = result.current.editor!;
    const handler = editor.extensionManager.extensions.find((extension) => extension.name === "fileHandler")!;
    const file = new File(["bytes"], "photo.png", { type: "image/png" });

    act(() => { handler.options.onDrop(editor, [file], 1); });

    await waitFor(() => expect(result.current.error).toContain("photo.png"));
    expect(result.current.error).toContain("disk is full");
  });

  it("handleFileDrop uploads and inserts every file independently — one failing upload in a multi-file drop does not block the others", async () => {
    let call = 0;
    const port = createFakePostEditorPort({ post: POST });
    // Override uploadMedia directly (createFakePostEditorPort's own options only model ONE
    // fixed result/error, not a per-call sequence) so the first file fails and the second succeeds.
    port.uploadMedia = vi.fn(async () => {
      call += 1;
      if (call === 1) throw new Error("first upload failed");
      return { media: UPLOADED_MEDIA };
    });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    const editor = result.current.editor!;
    const dropPos = editor.state.doc.content.size;
    const bad = new File(["bytes"], "bad.png", { type: "image/png" });
    const good = new File(["bytes"], "good.png", { type: "image/png" });

    handleFileDrop({ port: port, editor: editor, files: [bad, good], pos: dropPos });

    await waitFor(() => {
      const json = editor.getJSON() as { content?: Array<{ type?: string; attrs?: Record<string, unknown> }> };
      const inserted = json.content?.filter((node) => node.type === "media") ?? [];
      expect(inserted).toHaveLength(1); // only the successful upload landed
      expect(inserted[0]?.attrs).toMatchObject({ alt: "good.png" });
    });
  });
});

/**
 * Standing-draft autosave (2026-09-06) — debounce/ordering mechanics are proven once, generically,
 * in `use-standing-draft-autosave.unit.test.ts`; these prove WIRING — that `usePostEditor` feeds the
 * hook the right shape and reacts to it correctly — via `createFakePostEditorPort`.
 */
describe("usePostEditor — standing-draft autosave + recovery", () => {
  it("a seeded standing draft is exposed as recoverableDraft on load, and never silently applied to the working copy", async () => {
    const seeded = {
      bodyFormat: "doc" as const,
      bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "recovered" }] }] },
      title: "Recovered title",
      slug: "recovered-slug",
      baseVersion: POST.version,
      savedAt: "2026-09-06T00:00:00.000Z",
      savedByPrincipalId: "user-local",
    };
    const port = createFakePostEditorPort({ post: POST, autosave: seeded });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    await waitFor(() => expect(result.current.recoverableDraft).not.toBeNull());

    expect(result.current.recoverableDraft).toEqual({ ...seeded, serverUpdatedAt: POST.updatedAt });
    // The banner is offered, not applied — the loaded post's own title is still what's shown.
    expect(result.current.title).toBe(POST.title);
    expect(result.current.slug).toBe(POST.slug);
    expect(result.current.editor!.getJSON().content).toMatchObject([
      { type: "title", content: [{ type: "text", text: POST.title }] },
      ...(POST.bodyJson as { content: unknown[] }).content,
    ]);
    expect(result.current.editor!.state.doc.textContent).toBe(`${POST.title}Body.`);
  });

  it("restoreRecoveredDraft applies the draft into the editor/title/slug and dismisses the banner, without telling the server", async () => {
    const seeded = {
      bodyFormat: "doc" as const,
      bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "recovered" }] }] },
      title: "Recovered title",
      slug: "recovered-slug",
      baseVersion: POST.version,
      savedAt: "2026-09-06T00:00:00.000Z",
      savedByPrincipalId: "user-local",
    };
    const port = createFakePostEditorPort({ post: POST, autosave: seeded });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    await waitFor(() => expect(result.current.recoverableDraft).not.toBeNull());

    act(() => result.current.restoreRecoveredDraft());

    expect(result.current.title).toBe("Recovered title");
    expect(result.current.slug).toBe("recovered-slug");
    expect(result.current.editor!.getJSON().content).toMatchObject([
      { type: "title", content: [{ type: "text", text: seeded.title }] },
      ...seeded.bodyJson.content,
    ]);
    expect(result.current.editor!.state.doc.textContent).toBe("Recovered titlerecovered");
    expect(result.current.recoverableDraft).toBeNull();
    expect(port.discardAutosaveCalled).toBe(false);
  });

  it("discardRecoveredDraft clears the standing draft server-side and dismisses the banner", async () => {
    const seeded = {
      bodyFormat: "doc" as const,
      bodyJson: { type: "doc", content: [] },
      title: "Recovered title",
      slug: "hello-world",
      baseVersion: POST.version,
      savedAt: "2026-09-06T00:00:00.000Z",
      savedByPrincipalId: "user-local",
    };
    const port = createFakePostEditorPort({ post: POST, autosave: seeded });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    await waitFor(() => expect(result.current.recoverableDraft).not.toBeNull());

    await act(async () => result.current.discardRecoveredDraft());

    expect(port.discardAutosaveCalled).toBe(true);
    expect(result.current.recoverableDraft).toBeNull();
    // Discarding must not silently apply the draft it just threw away.
    expect(result.current.title).toBe(POST.title);
  });

  it("a failed discardRecoveredDraft keeps the banner and says so in plain words", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const seeded = {
      bodyFormat: "doc" as const, bodyJson: { type: "doc", content: [] }, title: "Recovered title", slug: "hello-world",
      baseVersion: POST.version, savedAt: "2026-09-06T00:00:00.000Z", savedByPrincipalId: "user-local",
    };
    const port = createFakePostEditorPort({ post: POST, autosave: seeded });
    port.discardAutosave = vi.fn(async () => { throw new Error("offline"); });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.recoverableDraft).not.toBeNull());

    await act(async () => result.current.discardRecoveredDraft());

    expect(result.current.recoverableDraft).not.toBeNull();
    expect(result.current.error).toContain("Could not discard the recovered draft");
  });

  it("editing schedules a debounced autosave PUT matching buildPostAutosaveDraft's own shape", async () => {
    vi.useFakeTimers();
    try {
      const port = createFakePostEditorPort({ post: POST });
      const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(result.current.editor).not.toBeNull();

      act(() => result.current.setTitle({ next: "Edited via autosave" }));
      act(() => result.current.editor!.commands.insertContentAt(result.current.editor!.state.doc.content.size - 1, " New body edit."));
      const bodyJson = result.current.editor!.getJSON();
      expect(result.current.editor!.state.doc.textContent).toBe("Edited via autosaveBody. New body edit.");
      await act(async () => vi.advanceTimersByTimeAsync(3001));

      expect(port.putAutosaveCalls).toHaveLength(1);
      expect(port.putAutosaveCalls[0]).toEqual({
        bodyFormat: "doc",
        bodyJson,
        title: "Edited via autosave",
        slug: "edited-via-autosave",
        author: "",
        showAuthor: false,
        baseVersion: POST.version,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not autosave when only the featured image changed: a parked draft carries no image", async () => {
    vi.useFakeTimers();
    try {
      const port = createFakePostEditorPort({ post: POST });
      const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
      await act(async () => vi.advanceTimersByTimeAsync(0));

      act(() => result.current.setFeaturedMediaId("m-new"));
      expect(result.current.contentDirty).toBe(true);
      await act(async () => vi.advanceTimersByTimeAsync(3001));

      expect(port.putAutosaveCalls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a successful save clears the standing draft, even when nothing was ever recovered", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());

    act(() => result.current.setTitle({ next: "Saved for real" }));
    await act(async () => {
      await result.current.save({});
    });

    expect(port.discardAutosaveCalled).toBe(true);
  });

  /**
   * The save-vs-in-flight-autosave race, asserted at the COMPOSED level rather than only on the
   * shared hook. `discardAutosaveCalled` alone (the assertion directly above) would still be `true`
   * under an implementation where the discard raced the in-flight PUT and lost — the stale crumb
   * would land AFTER the save and resurrect superseded content on the next reload. This asserts the
   * observable SEQUENCE the port actually saw, which only an ordered implementation can produce.
   */
  it("a Save issued while an autosave PUT is still in flight leaves the DISCARD as the last write the server sees", async () => {
    const ops: string[] = [];
    let releasePut!: () => void;
    const base = createFakePostEditorPort({ post: POST });
    const port: typeof base = {
      ...base,
      get post() {
        return base.post;
      },
      get putAutosaveCalls() {
        return base.putAutosaveCalls;
      },
      get discardAutosaveCalled() {
        return base.discardAutosaveCalled;
      },
      async putAutosave({ id, draft }) {
        ops.push("put:start");
        await new Promise<void>((resolve) => {
          releasePut = resolve;
        });
        ops.push("put:end");
        return base.putAutosave({ id, draft });
      },
      async discardAutosave({ id }) {
        ops.push("discard");
        return base.discardAutosave({ id });
      },
    };

    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(result.current.editor).not.toBeNull();

      // Type, let the debounce fire, and hold that PUT open — this is the in-flight autosave.
      act(() => result.current.setTitle({ next: "Typed then saved fast" }));
      await act(async () => vi.advanceTimersByTimeAsync(3001));
      expect(ops).toEqual(["put:start"]);

      // The operator clicks Save while that write is still on the wire.
      let saveSettled = false;
      act(() => {
        void result.current.save({}).then(() => {
          saveSettled = true;
        });
      });
      await act(async () => vi.advanceTimersByTimeAsync(0));
      // The discard must NOT have jumped the queue ahead of the still-open PUT.
      expect(ops).toEqual(["put:start"]);

      releasePut();
      await act(async () => vi.advanceTimersByTimeAsync(0));
      await act(async () => vi.advanceTimersByTimeAsync(3001));

      expect(saveSettled).toBe(true);
      expect(ops).toEqual(["put:start", "put:end", "discard"]);
      // The literal defect: nothing may be written after the discard, or the next editor load
      // would offer a crumb the save already superseded.
      expect(ops[ops.length - 1]).toBe("discard");
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * The "reload the page on accident or exit out of the page" case in the owner's own words, at the
   * composed level: an edit made inside the debounce window must be parked when the editor goes
   * away, not dropped with the cancelled timer.
   */
  it("navigating away mid-edit parks the pending draft instead of dropping it", async () => {
    vi.useFakeTimers();
    try {
      const port = createFakePostEditorPort({ post: POST });
      const { result, unmount } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(result.current.editor).not.toBeNull();

      act(() => result.current.setTitle({ next: "Half-typed, then left the screen" }));
      // Well inside the 3s idle window — the debounce has provably not fired yet.
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(port.putAutosaveCalls).toHaveLength(0);

      unmount();
      await act(async () => vi.advanceTimersByTimeAsync(0));

      expect(port.putAutosaveCalls).toHaveLength(1);
      expect(port.putAutosaveCalls[0]).toMatchObject({ title: "Half-typed, then left the screen" });
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * STALE BASIS (2026-09-06) — the two-tab case, at the composed level. `simulateConcurrentSave`
   * moves the stored row under this editor exactly as another operator's save would, so the next
   * autosave tick is refused by the fake's own version guard rather than by a stubbed answer.
   *
   * Asserts the two things that together ARE the fix: the editor's controller now carries something
   * an operator can be told (`autosaveStaleBasis` — what `PostEditor.tsx` renders its notice from),
   * and the operator's typed text is still exactly where they left it. Asserting only that
   * `putAutosave` was called would pass under the silent bug this closes, and asserting only the
   * notice without the text would pass under a "fix" that reported the conflict by throwing the
   * work away — which would be worse than the original defect.
   */
  it("a refused autosave surfaces autosaveStaleBasis carrying the refused text, and leaves the working copy untouched", async () => {
    vi.useFakeTimers();
    try {
      const port = createFakePostEditorPort({ post: POST });
      const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(result.current.editor).not.toBeNull();
      expect(result.current.autosaveStaleBasis).toBeNull();

      // Another operator saves. This editor is not told, and still believes it is on POST.version.
      port.simulateConcurrentSave({});

      act(() => result.current.setTitle({ next: "Typed while the other tab was saving" }));
      await act(async () => vi.advanceTimersByTimeAsync(3001));

      expect(port.putAutosaveCalls).toHaveLength(1);
      expect(result.current.autosaveStaleBasis).toEqual({
        baseVersion: POST.version,
        draft: expect.objectContaining({ title: "Typed while the other tab was saving", baseVersion: POST.version }),
      });
      // The single most important property of this whole path.
      expect(result.current.title).toBe("Typed while the other tab was saving");
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * The notice must not linger once autosaving actually works again — an operator staring at a
   * false "autosaving has paused" would stop trusting the true one.
   *
   * Walks the whole two-tab recovery the product actually offers: the refused tick, the operator's
   * own Save rejected by the same superseded basis (`409 VERSION_CONFLICT`), their explicit "Save
   * anyway", and then a tick on the fresh basis that the server accepts. Their text survives every
   * step of it.
   */
  it("autosaveStaleBasis clears once a write is accepted again, rather than sticking for the session", async () => {
    vi.useFakeTimers();
    try {
      const port = createFakePostEditorPort({ post: POST });
      const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(result.current.editor).not.toBeNull();

      port.simulateConcurrentSave({});
      act(() => result.current.setTitle({ next: "Typed while the other tab was saving" }));
      await act(async () => vi.advanceTimersByTimeAsync(3001));
      expect(result.current.autosaveStaleBasis).not.toBeNull();

      // The operator's own Save hits the same superseded basis, then they choose to overwrite.
      await act(async () => {
        await result.current.save({});
      });
      expect(result.current.saveConflict).not.toBeNull();
      await act(async () => {
        await result.current.saveOverwritingConflict();
      });

      act(() => result.current.setTitle({ next: "Typed again, now on the current version" }));
      await act(async () => vi.advanceTimersByTimeAsync(3001));

      expect(result.current.autosaveStaleBasis).toBeNull();
      expect(result.current.title).toBe("Typed again, now on the current version");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("useWiredPostEditor", () => {
  /**
   * Smoke test for the composition itself (real `defaultPostEditorPort` + real `navigate`), NOT a
   * network test — `fetch` is stubbed to fail deterministically (same discipline every other test in
   * this file, and `Jini redirects/react/__tests__/use-redirects.hooks.unit.test.tsx`, already follows: never let a real request
   * reach the network — jsdom's pinned test origin, `http://localhost:3000/`
   * (`vitest.config.ts`), is this machine's real dev server, and an unstubbed call here would
   * actually hit it). Assert the requested post and method as well as the server's settled error,
   * so a miswired default port cannot pass merely by rejecting some unrelated request.
   */
  it("composes the real port and real navigate without throwing", async () => {
    const fetchSpy = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ error: "not found" }), { status: 404 }));
    vi.stubGlobal("fetch", fetchSpy);
    const { result } = renderHook(() => useWiredPostEditor({ postId: "nonexistent", routeKeys: createPostEditorRouteKeyStore() }));
    await waitFor(() => expect(result.current.error).toBe("not found"));
    const postRequest = fetchSpy.mock.calls.find(([url]) => url === "/api/admin/v1/workspaces/workspace-local/posts/nonexistent");
    expect(postRequest).toBeDefined();
    expect(postRequest?.[1]?.method ?? "GET").toBe("GET");
  });
});

/**
 * Optimistic concurrency (2026-09-06) — the editor half of the guard `be45461e` added to
 * `updatePost` and `routes/posts/update.ts` wired to the wire.
 *
 * Every conflict below is reached by the editor genuinely being stale (`simulateConcurrentSave`
 * advances the fake's row behind its back) rather than by seeding a canned rejection: a canned one
 * would pass identically if the editor never sent a version at all, which is exactly the bug.
 */
describe("usePostEditor — optimistic concurrency", () => {
  it("sends the version the editor loaded as expectedVersion on every save", async () => {
    const port = createFakePostEditorPort({ post: POST }); // POST.version === 3
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    // Also the loaded row, not just the editor: `expectedVersion` comes from `post`, so a test that
    // acted while the load effect was still in flight would assert against an unloaded editor and
    // read the documented no-basis fallback instead of the behavior it means to pin.
    await waitFor(() => expect(result.current.post).not.toBeNull());

    await act(async () => {
      await result.current.save({});
    });

    expect(port.updatePostCalls).toHaveLength(1);
    expect(port.updatePostCalls[0].expectedVersion).toBe(3);

    // And the NEXT save uses the version that save produced, not the stale original — otherwise
    // every second save in a session would conflict with itself.
    await act(async () => {
      await result.current.save({});
    });
    expect(port.updatePostCalls[1].expectedVersion).toBe(4);
  });

  it("rejects a save whose basis another operator superseded, WITHOUT discarding the operator's typed work", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    // Also the loaded row, not just the editor: `expectedVersion` comes from `post`, so a test that
    // acted while the load effect was still in flight would assert against an unloaded editor and
    // read the documented no-basis fallback instead of the behavior it means to pin.
    await waitFor(() => expect(result.current.post).not.toBeNull());

    act(() => result.current.setTitle({ next: "My careful rewrite" }));
    act(() => result.current.setSlug({ value: "my-careful-rewrite" }));
    await waitFor(() => expect(result.current.dirty).toBe(true));

    // Another operator saves first.
    act(() => port.simulateConcurrentSave({}, { title: "Their version" }));

    await act(async () => {
      await result.current.save({});
    });

    expect(result.current.saveConflict).toEqual({ expectedVersion: 3, currentVersion: 4, attemptedStatus: undefined });
    // Not folded into the generic save-error line — the two need opposite reactions.
    expect(result.current.error).toBeNull();
    // The operator's work: still here, still unsaved, still dirty.
    expect(result.current.title).toBe("My careful rewrite");
    expect(result.current.slug).toBe("my-careful-rewrite");
    expect(result.current.dirty).toBe(true);
    // And the other operator's save is intact — this was a rejection, not a report.
    expect(port.post.title).toBe("Their version");
    expect(port.post.version).toBe(4);
  });

  it("keeps rejecting an ordinary Save after a conflict — nothing silently re-bases", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    // Also the loaded row, not just the editor: `expectedVersion` comes from `post`, so a test that
    // acted while the load effect was still in flight would assert against an unloaded editor and
    // read the documented no-basis fallback instead of the behavior it means to pin.
    await waitFor(() => expect(result.current.post).not.toBeNull());
    act(() => result.current.setTitle({ next: "Mine" }));
    act(() => port.simulateConcurrentSave({}, { title: "Theirs" }));

    await act(async () => {
      await result.current.save({});
    });
    await act(async () => {
      await result.current.save({});
    });

    expect(result.current.saveConflict).not.toBeNull();
    expect(port.post.title).toBe("Theirs");
  });

  it("saveOverwritingConflict re-reads the current version, lands the work, and keeps the publish intent", async () => {
    const port = createFakePostEditorPort({ post: { ...POST, status: "draft" } });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    // Also the loaded row, not just the editor: `expectedVersion` comes from `post`, so a test that
    // acted while the load effect was still in flight would assert against an unloaded editor and
    // read the documented no-basis fallback instead of the behavior it means to pin.
    await waitFor(() => expect(result.current.post).not.toBeNull());
    act(() => result.current.setTitle({ next: "Mine, published" }));
    act(() => port.simulateConcurrentSave({}, { title: "Theirs" }));

    await act(async () => {
      await result.current.save({}, { statusOverride: "published" });
    });
    expect(result.current.saveConflict?.attemptedStatus).toBe("published");

    // The row can advance again while the operator is deciding whether to overwrite.
    act(() => port.simulateConcurrentSave({}, { title: "Their next revision" }));
    expect(result.current.saveConflict?.currentVersion).toBe(4);

    await act(async () => {
      await result.current.saveOverwritingConflict();
    });

    expect(result.current.saveConflict).toBeNull();
    expect(port.post.title).toBe("Mine, published");
    // The ORIGINAL intent replayed — a rejected Publish must not quietly retry as a draft save.
    expect(port.post.status).toBe("published");
    expect(result.current.status).toBe("published");
    expect(result.current.message).toMatch(/^Published/);
    // Sent against the version the other operator produced, not the stale basis.
    expect(port.updatePostCalls.at(-1)?.expectedVersion).toBe(5);
  });

  it("saveOverwritingConflict never pulls the other operator's content into the working copy", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    // Also the loaded row, not just the editor: `expectedVersion` comes from `post`, so a test that
    // acted while the load effect was still in flight would assert against an unloaded editor and
    // read the documented no-basis fallback instead of the behavior it means to pin.
    await waitFor(() => expect(result.current.post).not.toBeNull());
    act(() => result.current.setTitle({ next: "Mine" }));
    act(() => port.simulateConcurrentSave({}, { title: "Theirs" }));
    await act(async () => {
      await result.current.save({});
    });

    await act(async () => {
      await result.current.saveOverwritingConflict();
    });

    // Re-reading the row is for its VERSION only. If the fresh row's title had been applied, this
    // would read "Theirs" and the operator's rewrite would be gone.
    expect(result.current.title).toBe("Mine");
    expect(port.post.title).toBe("Mine");
  });

  it("dismissSaveConflict hides the banner and saves nothing", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    // Also the loaded row, not just the editor: `expectedVersion` comes from `post`, so a test that
    // acted while the load effect was still in flight would assert against an unloaded editor and
    // read the documented no-basis fallback instead of the behavior it means to pin.
    await waitFor(() => expect(result.current.post).not.toBeNull());
    act(() => result.current.setTitle({ next: "Mine" }));
    act(() => port.simulateConcurrentSave({}, { title: "Theirs" }));
    await act(async () => {
      await result.current.save({});
    });

    act(() => result.current.dismissSaveConflict());

    expect(result.current.saveConflict).toBeNull();
    expect(result.current.title).toBe("Mine");
    expect(port.post.title).toBe("Theirs");
  });

  it("treats a slug-uniqueness 409 as an ordinary save error, NOT a version conflict", async () => {
    const base = createFakePostEditorPort({ post: POST });
    const port: PostEditorPort = {
      ...base,
      async updatePost() {
        // Same status, same route, no code — the exact envelope the slug-collision branch returns.
        throw new ApiError({ message: "slug 'taken' already exists", status: 409 });
      },
    };
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    // Also the loaded row, not just the editor: `expectedVersion` comes from `post`, so a test that
    // acted while the load effect was still in flight would assert against an unloaded editor and
    // read the documented no-basis fallback instead of the behavior it means to pin.
    await waitFor(() => expect(result.current.post).not.toBeNull());

    await act(async () => {
      await result.current.save({});
    });

    expect(result.current.saveConflict).toBeNull();
    // Jini 0.7.50 replaces the server's raw slug refusal with a plain translated line (fakeT is the identity).
    expect(result.current.error).toBe("Choose a different URL slug for this post.");
  });

  // Was "falls back to an unguarded save only when no post has loaded yet": that save wrote the
  // editor's empty doc over the stored row with no version to check (client report 2026-11-21).
  it("refuses to save when no post has loaded — the editor would write an empty body with no version to check", async () => {
    const port = createFakePostEditorPort({ post: POST, getPostError: "boom" });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.error).toBe("boom"));
    expect(result.current.post).toBeNull();

    await act(async () => {
      await result.current.save({});
    });

    expect(port.updatePostCalls).toHaveLength(0);
    expect(result.current.error).toBe("This post hasn't finished loading, so nothing was saved. Wait a moment, then try again.");
  });
});


describe("templateFor — saved post template remains selectable", () => {
  it.each([{ templates: ["post.html"] }, { templates: [] }])("keeps a filtered-out saved choice visible with $templates", async ({ templates }) => {
    const port = createFakePostEditorPort({
      post: { ...POST, templateChoice: "page.html" },
      presentation: { activeThemeTemplates: templates },
    });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    expect(result.current.availableTemplates).toEqual([...templates, "page.html"]);
    expect(result.current.templateChoice).toBe("page.html");
    expect(result.current.dirty).toBe(false);
    expect(port.updatePostCalls).toEqual([]);
  });
});

describe("postpolish editor save policy", () => {
  it("follows input and document title edits, saves through derivation, then stops on a manual slug", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    await waitFor(() => expect(result.current.title).toBe(POST.title));
    act(() => result.current.setTitle({ next: "Café Launch" }));
    expect(result.current.slug).toBe("cafe-launch");
    await act(async () => result.current.save({}));
    expect(port.updatePostCalls[0].slugFromTitle).toBe(true);
    expect(port.updatePostCalls[0]).not.toHaveProperty("slug");
    expect(result.current.slug).toBe("cafe-launch");
    expect(result.current.dirty).toBe(false);
    act(() => result.current.editor!.commands.setContent({ type: "doc", content: [
      { type: "title", content: [{ type: "text", text: "Document Title" }] }, { type: "paragraph" },
    ] }));
    expect(result.current.slug).toBe("document-title");
    act(() => result.current.setSlug({ value: "my-url" }));
    act(() => result.current.setTitle({ next: "Another title" }));
    expect(result.current.slug).toBe("my-url");
    await act(async () => result.current.save({}));
    expect(port.updatePostCalls[1].slug).toBe("my-url");
    expect(port.updatePostCalls[1]).not.toHaveProperty("slugFromTitle");
  });
  it.each([{ status: "published" as const }, { everPublished: true }, { slug: "manual-url" }])("keeps the stored URL when title following is disallowed: %j", async (fields) => {
    const port = createFakePostEditorPort({ post: { ...POST, ...fields } });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.title).toBe(POST.title));
    const slug = result.current.slug;
    act(() => result.current.setTitle({ next: "Changed title" }));
    expect(result.current.slug).toBe(slug);
  });
  it("defaults cover hiding on, saves false only when changed, and reloads the saved choice", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const first = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(first.result.current.title).toBe(POST.title));
    expect(first.result.current.hideCoverImageInBody).toBe(true);
    act(() => first.result.current.setHideCoverImageInBody(false));
    expect(first.result.current.dirty).toBe(true);
    await act(async () => first.result.current.save({}));
    expect(port.updatePostCalls[0].hideCoverImageInBody).toBe(false);
    expect(first.result.current.dirty).toBe(false);
    first.unmount();
    const second = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(second.result.current.title).toBe(POST.title));
    expect(second.result.current.hideCoverImageInBody).toBe(false);
    await act(async () => second.result.current.save({}));
    expect(port.updatePostCalls[1]).not.toHaveProperty("hideCoverImageInBody");
  });
});

it("postpolish: a settling Save preserves a later cover toggle and manual slug edit", async () => {
  const port = createFakePostEditorPort({ post: POST });
  const update = port.updatePost.bind(port);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  port.updatePost = async ({ target, patch }) => { const result = await update({ target, patch }); await gate; return result; };
  const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
  await waitFor(() => expect(result.current.title).toBe(POST.title));
  await waitFor(() => expect(result.current.dirty).toBe(false));
  act(() => { result.current.setTitle({ next: "Saved title" }); result.current.setHideCoverImageInBody(false); });
  let save!: Promise<void>;
  act(() => { save = result.current.save({}); });
  await waitFor(() => expect(port.updatePostCalls).toHaveLength(1));
  act(() => { result.current.setHideCoverImageInBody(true); result.current.setSlug({ value: "pending-manual-url" }); });
  await act(async () => { release(); await save; });
  expect(result.current.hideCoverImageInBody).toBe(true);
  expect(result.current.slug).toBe("pending-manual-url");
  expect(result.current.dirty).toBe(true);
});


describe("usePostEditor coverage boundaries", () => {
  it("preserves the working copy when overwriting cannot re-read the current version, then allows retry", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    act(() => result.current.setTitle({ next: "Keep my work" }));
    act(() => port.simulateConcurrentSave({}, { title: "Their work" }));
    await act(async () => { await result.current.save({}, { statusOverride: "published" }); });
    const conflict = result.current.saveConflict;
    expect(conflict).toEqual({ expectedVersion: 3, currentVersion: 4, attemptedStatus: "published" });
    const getPost = port.getPost.bind(port);
    port.getPost = async () => { throw new Error("offline"); };
    await act(async () => { await result.current.saveOverwritingConflict(); });
    expect(result.current.error).toBe("could not re-read the current version — your changes are still here, try again");
    expect(result.current.saveConflict).toEqual(conflict);
    expect(result.current.title).toBe("Keep my work");
    expect(result.current.dirty).toBe(true);
    expect(port.post.title).toBe("Their work");
    expect(port.updatePostCalls).toHaveLength(1);
    port.getPost = getPost;
    await act(async () => { await result.current.saveOverwritingConflict(); });
    expect(port.post.title).toBe("Keep my work");
    expect(port.post.status).toBe("published");
    expect(result.current.error).toBeNull();
  });

  for (const operation of ["save", "publish", "delete"] as const) {
    it(`reports the ${operation} fallback for a non-Error rejection`, async () => {
      const port = createFakePostEditorPort({ post: POST });
      const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
      await waitFor(() => expect(result.current.post).not.toBeNull());
      await waitFor(() => expect(result.current.editor).not.toBeNull());
      const before = structuredClone(port.post);
      if (operation === "delete") port.deletePost = async () => { throw "offline"; };
      else port.updatePost = async () => { throw "offline"; };
      await act(async () => {
        if (operation === "delete") await result.current.remove();
        else await result.current.save({}, { statusOverride: operation === "publish" ? "published" : undefined });
      });
      expect(result.current.error).toBe(operation === "delete" ? "You are offline. Reconnect and check the list before trying to delete again." : `${operation} failed`);
      expect(result.current.saving).toBe(false);
      expect(result.current.deleting).toBe(false);
      expect(port.post).toEqual(before);
    });
  }

  it("reports a non-Error load rejection and ignores deletion before a row loads", async () => {
    const port = createFakePostEditorPort({ post: POST });
    port.getPost = async () => { throw "offline"; };
    const navigate = fakeNavigate();
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate, t: fakeT } }));
    // A non-HTTP failure is a defect here: the plain line, never the raw value.
    await waitFor(() => expect(result.current.error).toBe("This post didn't finish loading. Reload the page; nothing was changed."));
    await act(async () => { await result.current.remove(); });
    expect(result.current.post).toBeNull();
    expect(result.current.deleting).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  for (const action of ["onDrop", "onPaste"] as const) {
    it(`the configured FileHandler ${action} uploads into the real editor`, async () => {
      const port = createFakePostEditorPort({ post: POST, uploadMediaResult: UPLOADED_MEDIA });
      const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
      await waitFor(() => expect(result.current.post).not.toBeNull());
      await waitFor(() => expect(result.current.editor).not.toBeNull());
      const editor = result.current.editor!;
      const extension = editor.extensionManager.extensions.find(item => item.name === "fileHandler");
      expect(extension).toBeDefined();
      const file = new File(["bytes"], `${action}.png`, { type: "image/png" });
      act(() => extension!.options[action](editor, [file], editor.state.doc.content.size));
      await waitFor(() => expect(editor.getJSON().content?.find(node => node.type === "media")?.attrs).toMatchObject({
        assetId: "asset-99", transformName: "public", alt: `${action}.png`,
      }));
      expect(JSON.stringify(editor.getJSON())).not.toContain("data:");
    });
  }

  it("the configured editor drop handler leaves an internal move to ProseMirror", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.editor).not.toBeNull());
    const editor = result.current.editor!;
    const before = editor.getJSON();
    const handleDrop = editor.options.editorProps.handleDrop!;
    expect(handleDrop.call(editor.view, editor.view, new Event("drop") as DragEvent, editor.state.doc.slice(0), true)).toBe(false);
    expect(editor.getJSON()).toEqual(before);
  });
});


it("restoring without a recoverable draft leaves the loaded working copy unchanged", async () => {
  const port = createFakePostEditorPort({ post: POST });
  const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
  await waitFor(() => expect(result.current.post).not.toBeNull());
  await waitFor(() => expect(result.current.editor).not.toBeNull());
  const before = result.current.editor!.getJSON();
  act(() => result.current.restoreRecoveredDraft());
  expect(result.current.title).toBe(POST.title);
  expect(result.current.editor!.getJSON()).toEqual(before);
  expect(result.current.recoverableDraft).toBeNull();
  expect(port.updatePostCalls).toEqual([]);
});

describe("usePostEditor — remaining boundaries", () => {
  it("handleFilePaste skips a file whose upload fails and still inserts the others", async () => {
    let call = 0;
    const port = createFakePostEditorPort({ post: POST });
    port.uploadMedia = vi.fn(async () => {
      call += 1;
      if (call === 1) throw new Error("first upload failed");
      return { media: UPLOADED_MEDIA };
    });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    const editor = result.current.editor!;
    const bad = new File(["bytes"], "bad.png", { type: "image/png" });
    const good = new File(["bytes"], "good.png", { type: "image/png" });

    handleFilePaste({ port: port, editor: editor, files: [bad, good] });

    await waitFor(() => expect(port.uploadMedia).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      const json = editor.getJSON() as { content?: Array<{ type?: string; attrs?: Record<string, unknown> }> };
      const inserted = json.content?.filter((node) => node.type === "media") ?? [];
      expect(inserted.map((node) => node.attrs?.alt)).toEqual(["good.png"]);
    });
  });

  it("a key other than Escape leaves the expanded preview open", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).toEqual(POST));
    act(() => result.current.setView("preview"));
    act(() => result.current.togglePreviewExpanded());

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    });

    expect(result.current.previewExpanded).toBe(true);
  });

  it("a save before any row has loaded is refused, reaches no server, and parks no local backup", async () => {
    const port = createFakePostEditorPort({ post: POST, getPostError: "boom" });
    const update = vi.spyOn(port, "updatePost");
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.error).toBe("boom"));

    await act(async () => { await result.current.save({}); });

    expect(update).not.toHaveBeenCalled();
    expect(result.current.error).toBe("This post hasn't finished loading, so nothing was saved. Wait a moment, then try again.");
    expect(result.current.post).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it("restoring a parked draft whose author is null clears the byline name and keeps the loaded toggle", async () => {
    const autosave = {
      bodyFormat: "doc" as const, bodyJson: POST.bodyJson, title: POST.title, slug: POST.slug,
      baseVersion: POST.version, savedAt: "2026-10-09T01:00:00Z", savedByPrincipalId: "fake-principal", author: null,
    };
    const port = createFakePostEditorPort({ post: { ...POST, author: "admin", showAuthor: true }, autosave });
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.recoverableDraft).not.toBeNull());
    await waitFor(() => expect(result.current.author).toBe("admin"));

    act(() => result.current.restoreRecoveredDraft());

    expect(result.current.author).toBe("");
    expect(result.current.showAuthor).toBe(true);
    expect(result.current.recoverableDraft).toBeNull();
  });

  it("a settling save keeps a showAuthor toggle made while it was in flight", async () => {
    const port = createFakePostEditorPort({ post: POST });
    const update = port.updatePost.bind(port);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    port.updatePost = async ({ target, patch }) => { await gate; return update({ target, patch }); };
    const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
    await waitFor(() => expect(result.current.post).not.toBeNull());
    act(() => result.current.setShowAuthor(true));
    let pending!: Promise<void>;
    act(() => { pending = result.current.save({}); });
    act(() => result.current.setShowAuthor(false));

    await act(async () => { release(); await pending; });

    expect(port.post.showAuthor).toBe(true);
    expect(result.current.showAuthor).toBe(false);
    expect(result.current.dirty).toBe(true);
  });
});

it.each([true, false])("inserts a dropped link as an image at the resolved drop position (coordinates available: %s)", async (coordsAvailable) => {
  const port = createFakePostEditorPort({ post: POST });
  const { result } = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
  await waitFor(() => expect(result.current.post?.id).toBe(POST.id));
  const editor = result.current.editor!;
  const src = "https://images.example.test/diagram.png";
  act(() => {
    editor.commands.setContent({ type: "doc", content: [
      { type: "title", content: [{ type: "text", text: "Image notes" }] },
      { type: "paragraph", content: [{ type: "text", text: "Before" }] },
      { type: "paragraph", content: [{ type: "text", text: "After" }] },
    ] });
    editor.commands.setNodeSelection(editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).nodeSize);
  });
  const betweenParagraphs = editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).nodeSize;
  const position = vi.spyOn(editor.view, "posAtCoords")
    .mockReturnValue(coordsAvailable ? { pos: betweenParagraphs, inside: -1, affinity: 0 } : null);
  try {
    const drop = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: 31, clientY: 72 }) as DragEvent;
    Object.defineProperty(drop, "dataTransfer", {
      value: { getData: (format: string) => format === "text/uri-list" ? src : "" },
    });
    const handleDrop = editor.options.editorProps.handleDrop!;
    act(() => {
      expect(handleDrop.call(editor.view, editor.view, drop, editor.state.doc.slice(0), false)).toBe(true);
    });
    expect(position).toHaveBeenCalledExactlyOnceWith({ left: 31, top: 72 });
    expect(drop.defaultPrevented).toBe(true);
    expect(editor.getJSON().content?.map(node => node.type)).toEqual(
      coordsAvailable ? ["title", "paragraph", "image", "paragraph"] : ["title", "paragraph", "paragraph", "image"],
    );
    expect(editor.getJSON().content?.find(node => node.type === "image")?.attrs?.src).toBe(src);
  } finally {
    position.mockRestore();
  }
});

it("leaves the post unsavable and preserves the server refusal when applying the fetched body fails", async () => {
  const port = createFakePostEditorPort({ post: POST });
  const editorView = renderHook(() => usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } }));
  await waitFor(() => expect(editorView.result.current.post?.id).toBe(POST.id));
  const editor = editorView.result.current.editor!;
  const applyLoadedPost = vi.fn().mockImplementationOnce(() => {
    throw new ApiError({ message: "This version of the post is unavailable.", status: 409 });
  });
  const { result } = renderHook(() => {
    const [error, setError] = useState<string | null>(null);
    return { error, ...useLoadedPostApply({ editor, applyLoadedPost, setError, t: fakeT }) };
  });
  const first = { post: POST, activeThemeTemplates: ["standard"] };
  act(() => result.current.takeLoadedRow(first));
  expect(result.current.bodyReady).toBe(false);
  expect(result.current.error).toBe("This version of the post is unavailable.");
  expect(applyLoadedPost).toHaveBeenCalledExactlyOnceWith({ ...first, liveEditor: editor });
});

it("the real Restore banner and the authenticated tool commit the same post working copy", async () => {
  const seeded = { bodyFormat: "doc" as const,
    bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Recovered body" }] }] },
    title: "New title", slug: "new-title", baseVersion: POST.version,
    savedAt: "2026-09-06T00:00:00.000Z", savedByPrincipalId: "editor",
  };
  const prior = location.pathname + location.search;
  history.replaceState({}, "", "/admin/posts/p1");
  async function restore(via: "banner" | "tool") {
    const slot = { current: null as AdminContentEditor | null };
    const port = { ...createFakePostEditorPort({ post: POST, autosave: seeded }), getBackupPrincipalId: () => "editor" };
    const write = vi.spyOn(port, "putAutosave");
    function WorkingCopy() {
      const ctrl = usePostEditor({ postId: "p1", deps: { routeKeys: createPostEditorRouteKeyStore(), port, navigate: fakeNavigate(), t: fakeT } });
      return <>
        {ctrl.recoverableDraft && <PostAutosaveRecoveryBanner recoverableDraft={ctrl.recoverableDraft}
          serverUpdatedAt={POST.updatedAt} onRestore={ctrl.restoreRecoveredDraft} onDiscard={ctrl.discardRecoveredDraft}
          t={fakeT} standingDraftRecoveryMessage={standingDraftRecoveryMessage} />}
        <output data-testid="copy">{JSON.stringify({ title: ctrl.title, slug: ctrl.slug, body: ctrl.bodyJson })}</output>
      </>;
    }
    const view = render(<AdminContentEditorContext.Provider value={slot}><WorkingCopy /></AdminContentEditorContext.Provider>);
    try {
      const button = await view.findByRole("button", { name: "Restore" });
      if (via === "banner") fireEvent.click(button);
      else {
        const execute = createAdminContentExecutors({
          readEditor: () => slot.current, readScreen: () => ({ path: "/posts/p1", section: "posts" }),
          readPath: () => "/posts/p1", isAttached: () => true,
        });
        const state = await execute.content_draft_state!("content_draft_state", { id: "p1" });
        if (typeof state === "function") throw new Error("Expected draft state");
        const output = await execute.content_draft_resolve!("content_draft_resolve", {
          id: "p1", action: "restore", expectedDraftRevision: state.draftRevision, expectedSavedVersion: state.savedVersion,
        });
        expect(write).not.toHaveBeenCalled();
        expect(view.getByTestId("copy").textContent).toContain(POST.title);
        act(() => { expect(completeAdminContentResponse({ capabilityId: "content_draft_resolve", output })).toEqual({ status: "restored" }); });
      }
      expect(view.queryByRole("button", { name: "Restore" })).toBeNull();
      return view.getByTestId("copy").textContent;
    } finally { view.unmount(); }
  }
  try {
    const clicked = await restore("banner");
    expect(clicked).toContain("Recovered body");
    expect(await restore("tool")).toBe(clicked);
  } finally { history.replaceState({}, "", prior); }
});
