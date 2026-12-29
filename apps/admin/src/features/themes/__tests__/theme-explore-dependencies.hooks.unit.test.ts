import { afterEach, describe, expect, it, vi } from "vitest";

import { themesApi } from "@/features/themes/api/themes-api";
import { createFakeThemeExplorePort, defaultThemeExplorePort } from "../hooks/theme-explore-dependencies.hooks";

/**
 * @file `theme-explore-dependencies.hooks.ts` bundles `defaultThemeExplorePort` (the real wiring
 * to `lib/api`) and `createFakeThemeExplorePort` (the in-memory test double `use-theme-explore
 * .hooks.unit.test.ts` and `ThemeExplore.unit.test.tsx` use instead of it). `defaultThemeExplorePort`
 * is only reachable via `useWiredThemeExplore`, which no existing suite calls, so none of its eight
 * methods had ever executed. The fake's `resetThemeFile`/`renameThemeFile` are also never called by
 * any existing suite — rename/reset tests there override `port.renameThemeFile`/`port.resetThemeFile`
 * with a `vi.fn()` instead of driving the fake's own logic — and `copyThemeFile`/`setPagePublished`'s
 * not-found branches are untested. This suite covers both directly.
 */

afterEach(() => {
  vi.restoreAllMocks();
});

describe("defaultThemeExplorePort — real api wiring", () => {
  it("getThemeDetail delegates with the theme id and preserves the API response", async () => {
    const detail = {
      id: "basic",
      name: "Basic",
      tier: "declarative",
      status: "active",
      errors: [],
      pages: [],
      partials: [],
      hasOriginal: true,
      files: [],
    };
    const spy = vi.spyOn(themesApi, "getThemeDetail").mockResolvedValue(detail as never);
    await expect(defaultThemeExplorePort.getThemeDetail({ themeId: "basic" })).resolves.toEqual(detail);
    expect(spy).toHaveBeenCalledWith({ themeId: "basic" });
  });

  it("getThemeFile delegates to api.getThemeFile with the theme id and path", async () => {
    const spy = vi.spyOn(themesApi, "getThemeFile").mockResolvedValue({ path: "pages/index.html", content: "<html></html>" });
    await expect(defaultThemeExplorePort.getThemeFile({ themeId: "basic", path: "pages/index.html" })).resolves.toMatchObject({
      content: "<html></html>",
    });
    expect(spy).toHaveBeenCalledWith({ themeId: "basic", path: "pages/index.html" });
  });

  it("putThemeFile delegates to api.putThemeFile with the theme id, path, and content", async () => {
    const spy = vi.spyOn(themesApi, "putThemeFile").mockResolvedValue({ path: "pages/index.html", bytes: 42 });
    await expect(defaultThemeExplorePort.putThemeFile({ themeId: "basic", path: "pages/index.html", content: "<html/>" })).resolves.toEqual({
      path: "pages/index.html",
      bytes: 42,
    });
    // The port forwards its optional args as given; with none the api gets an empty options object (no expectedHash).
    expect(spy).toHaveBeenCalledWith({ themeId: "basic", path: "pages/index.html", content: "<html/>" }, {});
  });

  it("resetThemeFile delegates to api.resetThemeFile with the theme id and path", async () => {
    const spy = vi
      .spyOn(themesApi, "resetThemeFile")
      .mockResolvedValue({ path: "pages/index.html", wasModified: true, bytes: 10, content: "orig" });
    await expect(defaultThemeExplorePort.resetThemeFile({ themeId: "basic", path: "pages/index.html" })).resolves.toMatchObject({
      content: "orig",
    });
    expect(spy).toHaveBeenCalledWith({ themeId: "basic", path: "pages/index.html" });
  });

  it("saveThemeOriginal delegates to api.saveThemeOriginal with the theme id", async () => {
    const spy = vi.spyOn(themesApi, "saveThemeOriginal").mockResolvedValue({ themeId: "basic", saved: true });
    await expect(defaultThemeExplorePort.saveThemeOriginal({ themeId: "basic" })).resolves.toMatchObject({ saved: true });
    expect(spy).toHaveBeenCalledWith({ themeId: "basic" });
  });

  it("renameThemeFile delegates to api.renameThemeFile with the theme id, path, and new name", async () => {
    const spy = vi.spyOn(themesApi, "renameThemeFile").mockResolvedValue({
      path: "pages/about.html",
      group: "page",
      readable: true,
      editable: true,
      resettable: false,
      modified: null,
      renamedFrom: "pages/old.html",
    });
    await expect(defaultThemeExplorePort.renameThemeFile({ themeId: "basic", path: "pages/old.html", name: "about.html" })).resolves.toMatchObject({
      path: "pages/about.html",
    });
    expect(spy).toHaveBeenCalledWith({ themeId: "basic", path: "pages/old.html", name: "about.html" });
  });

  it("copyThemeFile delegates to api.copyThemeFile with the theme id and path", async () => {
    const spy = vi.spyOn(themesApi, "copyThemeFile").mockResolvedValue({
      path: "pages/about-1.html",
      group: "page",
      readable: true,
      editable: true,
      resettable: false,
      modified: null,
      copiedFrom: "pages/about.html",
    });
    await expect(defaultThemeExplorePort.copyThemeFile({ themeId: "basic", path: "pages/about.html" })).resolves.toMatchObject({
      path: "pages/about-1.html",
    });
    expect(spy).toHaveBeenCalledWith({ themeId: "basic", path: "pages/about.html" });
  });

  it("deleteThemeFile delegates to api.deleteThemeFile with the theme id and path", async () => {
    const spy = vi.spyOn(themesApi, "deleteThemeFile").mockResolvedValue({ path: "pages/about.html", deleted: true });
    await expect(defaultThemeExplorePort.deleteThemeFile({ themeId: "basic", path: "pages/about.html" })).resolves.toMatchObject({
      path: "pages/about.html",
    });
    expect(spy).toHaveBeenCalledWith({ themeId: "basic", path: "pages/about.html" });
  });

  it("setPagePublished delegates to api.setThemePagePublished with the theme id, page, and published flag", async () => {
    const spy = vi.spyOn(themesApi, "setThemePagePublished").mockResolvedValue({
      page: "about",
      published: true,
      publishedPages: ["about"],
    });
    await expect(defaultThemeExplorePort.setPagePublished({ themeId: "basic", page: "about", published: true })).resolves.toMatchObject({
      page: "about",
      published: true,
    });
    expect(spy).toHaveBeenCalledWith({ themeId: "basic", page: "about", published: true });
  });
});

describe("createFakeThemeExplorePort — getThemeFile", () => {
  it("rejects when the path has no recorded content", async () => {
    const port = createFakeThemeExplorePort({ contents: {} });
    await expect(port.getThemeFile({ themeId: "basic", path: "pages/ghost.html" })).rejects.toThrow(
      "fake theme file not found: pages/ghost.html"
    );
  });
});

describe("createFakeThemeExplorePort — resetThemeFile", () => {
  it("resolves the current in-memory content for the path", async () => {
    const port = createFakeThemeExplorePort({ contents: { "pages/index.html": "<h1>hi</h1>" } });
    await expect(port.resetThemeFile({ themeId: "basic", path: "pages/index.html" })).resolves.toEqual({ content: "<h1>hi</h1>" });
  });

  it("resolves an empty string when the path has no recorded content", async () => {
    const port = createFakeThemeExplorePort({ contents: {} });
    await expect(port.resetThemeFile({ themeId: "basic", path: "pages/missing.html" })).resolves.toEqual({ content: "" });
  });
});

describe("createFakeThemeExplorePort — renameThemeFile", () => {
  it("moves the file's content and file-list entry to the new name, leaving sibling files untouched", async () => {
    const port = createFakeThemeExplorePort({
      files: [
        { path: "pages/old.html", group: "page", readable: true, editable: true, resettable: true },
        { path: "pages/about.html", group: "page", readable: true, editable: true, resettable: true },
      ],
      contents: { "pages/old.html": "<h1>old</h1>" },
    });

    await expect(port.renameThemeFile({ themeId: "basic", path: "pages/old.html", name: "new.html" })).resolves.toEqual({ path: "pages/new.html" });

    const detail = await port.getThemeDetail({ themeId: "basic" });
    expect(detail.files).toEqual([
      { path: "pages/new.html", group: "page", readable: true, editable: true, resettable: true },
      { path: "pages/about.html", group: "page", readable: true, editable: true, resettable: true },
    ]);
    await expect(port.getThemeFile({ themeId: "basic", path: "pages/new.html" })).resolves.toEqual({ content: "<h1>old</h1>" });
  });

  it("still relabels the file-list entry when the path has no recorded content", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/old.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: {},
    });

    await expect(port.renameThemeFile({ themeId: "basic", path: "pages/old.html", name: "new.html" })).resolves.toEqual({ path: "pages/new.html" });
    const detail = await port.getThemeDetail({ themeId: "basic" });
    expect(detail.files[0]?.path).toBe("pages/new.html");
  });
});

describe("createFakeThemeExplorePort — copyThemeFile", () => {
  it("appends the copy to the file list and copies its content when the source is a known file", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/about.html", group: "page", readable: true, editable: true, resettable: true }],
      contents: { "pages/about.html": "<h1>about</h1>" },
    });

    await expect(port.copyThemeFile({ themeId: "basic", path: "pages/about.html" })).resolves.toEqual({ path: "pages/about-1.html" });

    const detail = await port.getThemeDetail({ themeId: "basic" });
    expect(detail.files.map((f) => f.path)).toEqual(["pages/about.html", "pages/about-1.html"]);
    await expect(port.getThemeFile({ themeId: "basic", path: "pages/about-1.html" })).resolves.toEqual({ content: "<h1>about</h1>" });
  });

  it("still returns the computed destination path when the source is not in the file list", async () => {
    const port = createFakeThemeExplorePort({ files: [], contents: {} });
    await expect(port.copyThemeFile({ themeId: "basic", path: "pages/ghost.html" })).resolves.toEqual({ path: "pages/ghost-1.html" });
    const detail = await port.getThemeDetail({ themeId: "basic" });
    expect(detail.files).toEqual([]);
  });

  it("suffixes an extensionless base name directly", async () => {
    const port = createFakeThemeExplorePort({ files: [], contents: {} });
    await expect(port.copyThemeFile({ themeId: "basic", path: "scripts/README" })).resolves.toEqual({ path: "scripts/README-1" });
  });
});

describe("createFakeThemeExplorePort — setPagePublished", () => {
  it("updates the matching page file's published flag", async () => {
    const port = createFakeThemeExplorePort({
      files: [{ path: "pages/about.html", group: "page", readable: true, editable: true, resettable: true }],
    });
    await expect(port.setPagePublished({ themeId: "basic", page: "about", published: false })).resolves.toEqual({ page: "about", published: false });
    const detail = await port.getThemeDetail({ themeId: "basic" });
    expect(detail.files[0]).toMatchObject({ published: false });
  });

  it("rejects when no page file matches the given page id", async () => {
    const port = createFakeThemeExplorePort({ files: [] });
    await expect(port.setPagePublished({ themeId: "basic", page: "ghost", published: true })).rejects.toThrow("fake theme page not found: ghost");
  });
});

describe("createFakeThemeExplorePort — saveThemeOriginal", () => {
  it("refuses a theme that already has an original, like the server", async () => {
    const port = createFakeThemeExplorePort();
    await expect(port.saveThemeOriginal({ themeId: "basic" })).rejects.toThrow("theme 'basic' already has a stored original");
  });
});
