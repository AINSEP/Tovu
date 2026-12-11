import { expect, it, vi } from "vitest";
import { render, waitFor } from "@/__tests__/render-with-jini-kits";
import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import { createFakeTermPickerPort } from "@jini-ai/admin/screens/taxonomy/hooks/term-picker-dependencies.hooks";
import { useTermPicker, type TermPickerTarget } from "@jini-ai/admin/screens/taxonomy/hooks/use-term-picker.hooks";
import { useTermListReveal } from "@jini-ai/admin/screens/taxonomy/hooks/use-term-list-reveal.hooks";
import { taxonomyHostKit } from "../../taxonomy/taxonomy-host-ports";
import { PostSavedPanels } from "../editor/PostSavedPanels";

it("passes the current draft and saved identity to the injected panel hooks", async () => {
  const post: AdminPost = { id: "p1", workspaceId: "ws", kind: "post", title: "Saved", slug: "saved",
    bodyJson: {}, status: "draft", updatedAt: "2026-10-09T00:00:00Z", version: 1 };
  const draft = { title: "Edits", bodyJson: { type: "doc" } };
  const useContentAnalysisHook = vi.fn(() => ({
    hidden: true, view: { lead: "", report: null }, analyzing: false, error: null, analyze: vi.fn(), t: (key: string) => key,
  }));
  const port = createFakeTermPickerPort({ taxonomies: [{
    taxonomy: { id: "genre", name: "Genre", hierarchical: false, status: "active", updatedAt: post.updatedAt, version: 1 },
    terms: [{ id: "t1", taxonomyId: "genre", name: "Fiction", parentId: null, status: "active", updatedAt: post.updatedAt, version: 1 }],
  }] });
  const useTermPickerHook = vi.fn((target: TermPickerTarget) => useTermPicker({ target, port, locale: "en", kit: taxonomyHostKit }));
  const useTermListRevealHook = vi.fn(useTermListReveal);
  render(<PostSavedPanels {...draft} post={post} useContentAnalysisHook={useContentAnalysisHook}
    useTermPickerHook={useTermPickerHook} useTermListRevealHook={useTermListRevealHook} />);
  expect(useContentAnalysisHook).toHaveBeenCalledWith({ post, ...draft });
  expect(useTermPickerHook).toHaveBeenCalledWith({ contentType: "post", contentId: "p1" });
  await waitFor(() => expect(useTermListRevealHook).toHaveBeenCalled());
});
