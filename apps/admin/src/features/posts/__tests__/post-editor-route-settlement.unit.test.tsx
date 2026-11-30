import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPostEditorRouteKeyStore } from "@jini-ai/admin/posts/post-editor-route-key";
import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import { createFakePostEditorPort } from "../hooks/post-editor-dependencies.hooks";
import { usePostEditor } from "../hooks/use-post-editor.hooks";

const POST: AdminPost = {
  // A slug route must differ from the stable row ID: valid ID URLs deliberately survive renames.
  id: "row-a", workspaceId: "ws", kind: "post", title: "Post A", slug: "post-a",
  bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Body A" }] }] },
  bodyFormat: "doc", status: "draft", templateChoice: null, overridesThemePage: false,
  updatedAt: "2026-11-29T00:00:00.000Z", version: 3,
};
const OTHER: AdminPost = {
  ...POST, id: "post-b", slug: "post-b", title: "Post B", version: 8,
  bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Body B" }] }] },
};

function setup(_required: Record<string, never>, _optional = {}) {
  const port = createFakePostEditorPort({ post: POST });
  const getPost = port.getPost;
  port.getPost = input => input.id === OTHER.id ? Promise.resolve({ post: OTHER }) : getPost(input);
  const navigate = vi.fn();
  const routeKeys = createPostEditorRouteKeyStore();
  const hook = renderHook(({ route }) => usePostEditor({ postId: route, deps: { port, navigate, routeKeys, t: key => key } }), {
    initialProps: { route: POST.slug },
  });
  return { ...hook, port, navigate };
}

function gate<Value>(_required: Record<string, never>, _optional = {}) {
  let resolve!: (value: Value) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Value>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("Post editor route ownership", () => {
  it.each([false, true])("a late Save cannot replace another post's draft or conflict state, conflict=%s", async conflict => {
    const { result, rerender, port, navigate } = setup({});
    await waitFor(() => expect(result.current.post?.id).toBe(POST.id));
    act(() => result.current.setTitle({ next: "Saved title A" }));
    const held = gate<void>({});
    const update = port.updatePost;
    const write = vi.spyOn(port, "updatePost").mockImplementation(async input => { await held.promise; return update(input); });
    let saving!: Promise<void>;
    act(() => { saving = result.current.save({}); });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    if (conflict) port.simulateConcurrentSave({});
    rerender({ route: OTHER.slug });
    await waitFor(() => expect(result.current.post?.id).toBe(OTHER.id));
    act(() => result.current.setTitle({ next: "Keep draft B" }));
    const savingOnB = result.current.saving;
    await act(async () => { held.resolve(); await saving; });
    expect(result.current.post?.id, "A's settlement cannot replace B's basis").toBe(OTHER.id);
    expect(result.current.post?.version).toBe(OTHER.version);
    expect(result.current.title).toBe("Keep draft B");
    expect(result.current.editor?.getText()).toContain("Body B");
    expect(result.current.dirty).toBe(true);
    expect(result.current.saveConflict).toBeNull();
    expect(result.current.message).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    expect(savingOnB, "A's pending Save must not block B").toBe(false);
  });

  it.each(["resolve", "reject"])("a conflict reread abandoned by navigation cannot save or report an error when it %ss", async outcome => {
    const { result, rerender, port, navigate } = setup({});
    await waitFor(() => expect(result.current.post?.id).toBe(POST.id));
    act(() => result.current.setTitle({ next: "Draft A" }));
    port.simulateConcurrentSave({});
    await act(async () => { await result.current.save({}); });
    expect(result.current.saveConflict).not.toBeNull();
    const read = gate<{ post: AdminPost }>({});
    vi.spyOn(port, "getPost").mockReturnValueOnce(read.promise);
    let overwriting!: Promise<void>;
    act(() => { overwriting = result.current.saveOverwritingConflict(); });
    rerender({ route: OTHER.slug });
    await waitFor(() => expect(result.current.post?.id).toBe(OTHER.id));
    act(() => result.current.setTitle({ next: "Keep draft B" }));
    await act(async () => {
      if (outcome === "resolve") read.resolve({ post: port.post });
      else read.reject(new Error("abandoned read"));
      await overwriting;
    });
    expect(port.updatePostCalls, "abandoned recovery must not issue another write").toHaveLength(1);
    expect(result.current.post?.id).toBe(OTHER.id);
    expect(result.current.title).toBe("Keep draft B");
    expect(result.current.saveConflict).toBeNull();
    expect(result.current.error).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("revisiting a saved slug after another post reloads its current server state", async () => {
    const { result, rerender, port, navigate } = setup({});
    await waitFor(() => expect(result.current.post?.id).toBe(POST.id));
    act(() => result.current.setSlug({ value: "renamed-a" }));
    await act(async () => { await result.current.save({}); });
    expect(navigate).toHaveBeenCalledWith("/posts/renamed-a", { replace: true });
    rerender({ route: "renamed-a" });
    await waitFor(() => expect(result.current.slug).toBe("renamed-a"));
    rerender({ route: OTHER.slug });
    await waitFor(() => expect(result.current.post?.id).toBe(OTHER.id));
    port.simulateConcurrentSave({}, { title: "Assistant title A" });
    rerender({ route: "renamed-a" });
    await waitFor(() => expect(result.current.post?.id, "returning to A must not leave B on screen").toBe(POST.id));
    expect(result.current.post?.version).toBe(port.post.version);
    expect(result.current.title).toBe("Assistant title A");
    expect(result.current.dirty).toBe(false);
  });
});
