import { useTabBarKeyboard } from "@jini-ai/ui/tab-strip";
import { useThemePreviewFrame } from "@/features/themes/hooks/use-theme-preview-refresh.hooks";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
/** Spec/ADR: ADS-memory/.local-artifacts/theme-preview-refresh/design.md */
import { cleanup, fireEvent, render, screen, waitFor } from "@/__tests__/render-with-jini-kits";
import { afterEach, expect, it, vi } from "vitest";
import { PageEditor } from "../../pages/PageEditor";
import { usePageEditor } from "../../pages/hooks/use-page-editor.hooks";
import { createFakePageEditorPort } from "@/features/pages/__tests__/support/page-editor-fake-port";
import { createFakeThemeCanvasPort } from "@/features/pages/__tests__/support/theme-canvas-fake-port";
import { publishThemePreviewRefresh, resetThemePreviewRefresh } from "../theme-preview-refresh";
import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";

const requiredPageEditorHooks = {
  useTabBarKeyboardHook: useTabBarKeyboard,
  useThemePreviewFrameHook: useThemePreviewFrame,
  usePreviewEmbedIds: () => [],
};

// Only jsdom's unimplemented DOM submit is observed; services are injected fakes, no module mocks.
afterEach(() => {
  cleanup();
  resetThemePreviewRefresh();
  vi.restoreAllMocks();
});
it("theme refresh remounts and resubmits the dirty page preview without replacing the unsaved HTML", async () => {
  const page: AdminPost = {
    id: "pg1",
    workspaceId: "workspace-local",
    kind: "page",
    title: "Contact",
    slug: "contact",
    bodyJson: {},
    bodyFormat: "html",
    bodyHtml: "<h1>Saved</h1>",
    status: "draft",
    updatedAt: "2026-08-01T00:00:00.000Z",
    version: 1,
  };
  const port = createFakePageEditorPort({ page, activeThemeTemplates: ["pages-default.html"] });
  const deps = {
    port,
    themeCanvasPort: createFakeThemeCanvasPort(),
    navigate: () => {},
    t: ({ key }: { locale: string; key: string }) => key,
    locale: "en",
  };
  const submissions: HTMLFormElement[] = [];
  vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(function (this: HTMLFormElement) {
    submissions.push(this);
  });
  render(
    <FetchQueryProvider>
      <PageEditor {...requiredPageEditorHooks} slug="contact" usePageEditorHook={({ routeSlug }) => usePageEditor({ routeSlug, deps })} />
    </FetchQueryProvider>,
  );
  await waitFor(() => expect(screen.getByTitle("Page preview")).toBeTruthy());
  fireEvent.click(screen.getByRole("tab", { name: "HTML" }));
  const editor = screen.getByRole("textbox", { name: "Page HTML" });
  fireEvent.change(editor, { target: { value: "<h1>Unsaved exact HTML</h1>" } });
  expect(editor).toHaveValue("<h1>Unsaved exact HTML</h1>");
  expect(screen.getByRole("textbox", { name: "Page title" })).toHaveValue("Contact");
  fireEvent.click(screen.getByRole("tab", { name: "Preview" }));
  const before = screen.getByTitle("Page preview");
  await waitFor(() =>
    expect(submissions.at(-1)?.querySelector('input[name="bodyHtml"]')?.getAttribute("value")).toBe(
      "<h1>Unsaved exact HTML</h1>",
    ),
  );
  publishThemePreviewRefresh({ revision: "theme-save" });
  await waitFor(() => expect(screen.getByTitle("Page preview")).not.toBe(before));
  await waitFor(() =>
    expect(submissions.at(-1)?.action).toBe(
      "fake://template-preview/pg1?templateChoice=&__tovu_preview=theme-save",
    ),
  );
  expect(submissions.at(-1)?.querySelector('input[name="bodyHtml"]')?.getAttribute("value")).toBe(
    "<h1>Unsaved exact HTML</h1>",
  );
});
