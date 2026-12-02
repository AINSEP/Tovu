import { describe, expect, it, vi } from "vitest";

import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";

/**
 * @file Coverage for `page-editor-dependencies.hooks.ts`'s remaining gaps:
 * - `defaultPageEditorPort.deletePage` — every existing suite (`PageEditor.unit.test.tsx`,
 *   `use-page-editor.unit.test.ts`) exercises the real port for load/save/preview but never
 *   deletes through it; delete-through-the-hook is only exercised via `createFakePageEditorPort`.
 * - `createFakePageEditorPort(...).current` — the getter test doubles use to inspect
 *   post-write state is never actually read by any existing test.
 * - the fake port's three "unknown page id" guard clauses (`updatePageHtml`, `updatePost`,
 *   `deletePage`) — unreachable through `usePageEditor` itself (it only ever calls these with the
 *   loaded page's own id), so they're exercised here by direct invocation with a mismatched id,
 *   the fake's own defensive contract.
 * - `getPresentation()`'s `activeThemeTemplates ?? []` default and `templatePreviewUrl`'s
 *   `templateChoice ?? ""` default — mutation-swept SURVIVED against the full existing suite:
 *   `use-page-editor.unit.test.ts`'s own `fakeDeps()` omits `activeThemeTemplates` in three tests
 *   (exercising the default) but never asserts `availableTemplates`, a gap that file's own header
 *   comment already names ("`availableTemplates` simply ends up `undefined` rather than `[]`,
 *   which nothing in these hook-level [tests] checks"); nothing calls the fake's
 *   `templatePreviewUrl` at all. Both closed here directly rather than by adding an assertion to
 *   that file's existing tests.
 */

const { deletePage, updatePageHtml } = vi.hoisted(() => ({ deletePage: vi.fn(), updatePageHtml: vi.fn() }));

vi.mock("../../api/pages-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/pages-api")>();
  return { ...actual, pagesApi: { ...actual.pagesApi, deletePage, updatePageHtml } };
});

const { defaultPageEditorPort } = await import("../page-editor-dependencies.hooks");
const { createFakePageEditorPort } = await import("@/features/pages/__tests__/support/page-editor-fake-port");

const PAGE: AdminPost = {
  id: "page-1",
  workspaceId: "w1",
  kind: "page",
  slug: "privacy-policy",
  title: "Privacy Policy",
  status: "published",
  bodyJson: {},
  bodyFormat: "html",
  bodyHtml: "<p>hello</p>",
  templateChoice: null,
  updatedAt: "2026-08-01T00:00:00.000Z",
  version: 1,
};

describe("defaultPageEditorPort.deletePage", () => {
  it("forwards id to api.deletePage, returning the response unchanged", async () => {
    const response = { post: PAGE };
    deletePage.mockResolvedValue(response);
    await expect(defaultPageEditorPort.deletePage({ id: "page-1" })).resolves.toEqual(response);
    expect(deletePage).toHaveBeenCalledWith({ id: "page-1" });
  });
});

it("S7b: the live editor port forwards the HTML save's basis", async () => {
  const response = { post: PAGE };
  updatePageHtml.mockResolvedValue(response);
  const input = { id: PAGE.id, html: "<p>Edited</p>", expectedVersion: PAGE.version };
  await expect(defaultPageEditorPort.updatePageHtml(input)).resolves.toEqual(response);
  expect(updatePageHtml).toHaveBeenCalledWith(input);
});

describe("createFakePageEditorPort — .current and id-mismatch guards", () => {
  it("current reflects the seeded page, then each write in turn", async () => {
    const port = createFakePageEditorPort({ page: PAGE });
    expect(port.current).toEqual(PAGE);

    await port.updatePageHtml({ id: "page-1", html: "<p>edited</p>", expectedVersion: PAGE.version });
    expect(port.current.bodyHtml).toBe("<p>edited</p>");

    await port.updatePost({ target: { id: "page-1" }, patch: { title: "Renamed" } });
    expect(port.current.title).toBe("Renamed");
  });

  it("updatePageHtml rejects for an id that doesn't match the seeded page", async () => {
    const port = createFakePageEditorPort({ page: PAGE });
    await expect(port.updatePageHtml({ id: "wrong-id", html: "<p>x</p>", expectedVersion: PAGE.version })).rejects.toThrow(
      "fake page editor port: unknown page id wrong-id",
    );
  });

  it("updatePost rejects for an id that doesn't match the seeded page", async () => {
    const port = createFakePageEditorPort({ page: PAGE });
    await expect(port.updatePost({ target: { id: "wrong-id" }, patch: { title: "x" } })).rejects.toThrow(
      "fake page editor port: unknown page id wrong-id",
    );
  });

  it("deletePage rejects for an id that doesn't match the seeded page", async () => {
    const port = createFakePageEditorPort({ page: PAGE });
    await expect(port.deletePage({ id: "wrong-id" })).rejects.toThrow(
      "fake page editor port: unknown page id wrong-id",
    );
    expect(port.deleteCalled).toBe(false);
  });

  it("putAutosave rejects an unknown page id without overwriting the recoverable draft", async () => {
    const autosave = {
      bodyFormat: "html" as const,
      bodyHtml: "<p>recoverable</p>",
      title: "Recoverable title",
      slug: "privacy-policy",
      baseVersion: PAGE.version,
      savedAt: "2026-09-06T00:00:00.000Z",
      savedByPrincipalId: "user-local",
    };
    const port = createFakePageEditorPort({ page: PAGE, autosave });

    await expect(port.putAutosave({ id: "wrong-id", draft: {
      bodyFormat: "html",
      bodyHtml: "<p>wrong page</p>",
      title: "Wrong title",
      slug: "wrong-page",
      baseVersion: PAGE.version,
    } })).rejects.toThrow("fake page editor port: unknown page id wrong-id");

    expect(port.putAutosaveCalls).toEqual([]);
    await expect(port.getAutosave({ id: PAGE.id })).resolves.toEqual({ autosave });
    expect(port.current).toEqual(PAGE);
  });
});

describe("createFakePageEditorPort — getPresentation and templatePreviewUrl defaults", () => {
  it("getPresentation defaults activeThemeTemplates to [] when not seeded", async () => {
    const port = createFakePageEditorPort({ page: PAGE });
    await expect(port.getPresentation()).resolves.toMatchObject({ activeThemeTemplates: [] });
  });

  it("templatePreviewUrl defaults templateChoice to '' when null", () => {
    const port = createFakePageEditorPort({ page: PAGE });
    expect(port.templatePreviewUrl({ id: "page-1", templateChoice: null })).toBe("fake://template-preview/page-1?templateChoice=");
  });

  it("templatePreviewUrl includes an explicit templateChoice", () => {
    const port = createFakePageEditorPort({ page: PAGE });
    expect(port.templatePreviewUrl({ id: "page-1", templateChoice: "blog-post.html" })).toBe(
      "fake://template-preview/page-1?templateChoice=blog-post.html",
    );
  });
});
