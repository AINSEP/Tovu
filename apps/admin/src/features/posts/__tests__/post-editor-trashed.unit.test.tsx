import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import { publishContentRefresh, resetContentRefreshBus } from "@jini-ai/admin/shell/lib/content-refresh-bus";
import { createPostEditorRouteKeyStore } from "@jini-ai/admin/posts/post-editor-route-key";
import { ApiError } from "@/lib/admin-http/request";
import { createFakePostEditorPort } from "../hooks/post-editor-dependencies.hooks";
import { usePostEditor } from "../hooks/use-post-editor.hooks";

/**
 * @file The open post is moved to Trash by someone else (the assistant). Its GET then answers 404,
 * which the outside-change check swallows, so the editor kept showing it as live.
 */

const POST: AdminPost = {
  id: "p1", workspaceId: "ws1", kind: "post", title: "Hello World", slug: "hello-world",
  bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Body." }] }] },
  bodyFormat: "doc", status: "draft", templateChoice: null, overridesThemePage: false,
  updatedAt: "2026-08-01T00:00:00.000Z", version: 3,
};

const routeKeys = createPostEditorRouteKeyStore();

afterEach(() => {
  resetContentRefreshBus();
  localStorage.clear();
});

async function openEditor() {
  const port = createFakePostEditorPort({ post: POST });
  const navigate = vi.fn();
  const { result } = renderHook(() => usePostEditor({ postId: POST.slug, deps: { routeKeys, port, navigate, t: (k: string) => k } }));
  await waitFor(() => expect(result.current.post, "the post is loaded").not.toBeNull());
  const trash = () => {
    vi.spyOn(port, "getPost").mockRejectedValue(new ApiError({ message: "post not found", status: 404 }));
    act(() => publishContentRefresh());
  };
  return { result, navigate, trash };
}

describe("usePostEditor when the open post is trashed elsewhere", () => {
  it("goes back to the posts list when there is nothing unsaved", async () => {
    const { navigate, trash } = await openEditor();
    trash();
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/posts"));
  });

  it("stays, keeps the unsaved edits and says why", async () => {
    const { result, navigate, trash } = await openEditor();
    act(() => result.current.setTitle({ next: "Typed title" }));
    trash();
    await waitFor(() => expect(result.current.error).toContain("moved to Trash"));
    expect(result.current.title).toBe("Typed title");
    expect(navigate).not.toHaveBeenCalledWith("/posts");
  });
});
