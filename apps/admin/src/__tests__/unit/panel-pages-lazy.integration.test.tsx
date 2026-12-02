import { Suspense } from "react";
import { cleanup, render, screen } from "@/__tests__/render-with-jini-kits";
import { afterEach, expect, it, vi } from "vitest";
import { createPostEditorRouteKeyStore } from "@jini-ai/admin/posts/post-editor-route-key";
import { PostEditor, Posts, ThemeExplore } from "../../panel-pages";

const { editorModuleLoaded } = vi.hoisted(() => ({ editorModuleLoaded: vi.fn() }));
// Observe module evaluation, not mounting: a barrel can import the editor without rendering it.
// Keep the list composition real so an accidental editor import through it trips this probe.
vi.mock("../../features/posts/PostEditor", () => {
  editorModuleLoaded();
  return { PostEditor: () => <h1>Post editor probe</h1> };
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("opens the real Posts list without evaluating the editor module", async () => {
  const postsPath = "/api/admin/v1/workspaces/workspace-local/posts";
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    if ((init?.method ?? "GET") !== "GET") return new Response(null, { status: 405 });
    const url = new URL(String(input), window.location.origin);
    if (url.pathname === postsPath) return Response.json({ posts: [] });
    if (url.pathname.endsWith("/settings/effective") && url.searchParams.get("namespace") === "core.language") {
      return Response.json({ data: [{ key: "locale", value: "en" }] });
    }
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  expect(editorModuleLoaded).not.toHaveBeenCalled();
  const view = render(<Suspense fallback={<p>Opening Posts…</p>}><Posts /></Suspense>);

  expect(await screen.findByText("No posts yet.", {}, { timeout: 8_000 })).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledWith(postsPath, expect.objectContaining({ credentials: "same-origin" }));
  expect(editorModuleLoaded).not.toHaveBeenCalled();

  // Positive control: the same probe must observe loading when the editor route is opened.
  view.unmount();
  render(<Suspense fallback={<p>Opening Editor…</p>}>
    <PostEditor postId="hello" routeKeys={createPostEditorRouteKeyStore({})} />
  </Suspense>);
  expect(await screen.findByRole("heading", { name: "Post editor probe" })).toBeInTheDocument();
  expect(editorModuleLoaded).toHaveBeenCalledTimes(1);
}, 10_000);

it("opens Theme Explore rather than the theme list when no site theme is active", async () => {
  const presentation = "/api/admin/v1/workspaces/workspace-local/presentation";
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    if ((init?.method ?? "GET") !== "GET") return new Response(null, { status: 405 });
    if (input === presentation) return Response.json({ settings: { activeThemeId: null } });
    const url = new URL(String(input), window.location.origin);
    if (url.pathname.endsWith("/settings/effective") && url.searchParams.get("namespace") === "core.language") {
      return Response.json({ data: [{ key: "locale", value: "en" }] });
    }
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  render(<Suspense fallback={<p>Opening Theme Explore…</p>}><ThemeExplore themeId="" /></Suspense>);

  expect(await screen.findByText(/^No theme is active\. Your site renders unstyled/, {}, { timeout: 8_000 })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Themes" })).toHaveAttribute("href", "/admin/themes");
  expect(fetch).toHaveBeenCalledWith(presentation, expect.objectContaining({ credentials: "same-origin" }));
}, 10_000);
