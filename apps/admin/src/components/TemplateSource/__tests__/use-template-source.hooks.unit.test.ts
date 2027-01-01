import { useFetchQuery } from "@jini-ai/ui/fetch-query";
import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { describe, expect, it, vi } from "vitest";

import { templateAssetUrl, useTemplateSource } from "../use-template-source.hooks";
import { createFakeTemplateSourcePort } from "../template-source-dependencies.hooks";

/**
 * @file `useTemplateSource`/`templateAssetUrl` — the template-source fetch extracted out of
 * `TemplateSourceModal.tsx` (moved here from `features/posts/__tests__/
 * use-post-template-source.hooks.unit.test.ts`, 2026-09-24, alongside the hook itself — see
 * `use-template-source.hooks.ts`'s own file header). `TemplateSourceModal.unit.test.tsx` already
 * covers the same four outcomes end-to-end through the rendered component (stubbing global
 * `fetch`), so this file's job is to pin the hook's own contract in isolation against a
 * `TemplateSourcePort` fake instead: it never fetches for a non-static/`null` tier, starts
 * `loading`, and resolves to `loaded`/`error`.
 */

describe("templateAssetUrl", () => {
  it("builds /theme-assets/{themeId}/pages/{templateFilename} for a v1 theme (apiVersion undefined), URL-encoding both segments", () => {
    expect(templateAssetUrl({ themeId: "basic", templateFilename: "blog-post.html", apiVersion: undefined })).toBe("/theme-assets/basic/pages/blog-post.html");
    expect(templateAssetUrl({ themeId: "my theme", templateFilename: "a b.html", apiVersion: undefined })).toBe("/theme-assets/my%20theme/pages/a%20b.html");
  });

  // 2026-08-19 architecture audit finding 1: every current static theme (`src/themes/static/basic`,
  // and its six siblings) is apiVersion 2, whose page templates live under `render/pages/`, not
  // `pages/` — the unconditional v1 path this test used to be the ONLY coverage for. Regression for
  // "View Template" 404ing on every real built-in theme today.
  it("builds /theme-assets/{themeId}/render/pages/{templateFilename} for a v2 theme (apiVersion: 2)", () => {
    expect(templateAssetUrl({ themeId: "basic", templateFilename: "blog-post.html", apiVersion: 2 })).toBe("/theme-assets/basic/render/pages/blog-post.html");
    expect(templateAssetUrl({ themeId: "my theme", templateFilename: "a b.html", apiVersion: 2 })).toBe("/theme-assets/my%20theme/render/pages/a%20b.html");
  });
});

describe("useTemplateSource", () => {
  it("loads an empty template from an unseeded fake port", async () => {
    const port = createFakeTemplateSourcePort();
    const { result } = renderHook(() => useTemplateSource({ themeId: "basic", themeTier: "static", themeApiVersion: 2, templateFilename: "empty.html", port }));

    await waitFor(() => expect(result.current).toEqual({ status: "loaded", html: "" }));
  });

  it("never calls the port for a non-static theme tier", () => {
    const port = createFakeTemplateSourcePort({ html: "<p>x</p>" });
    const fetchSpy = vi.spyOn(port, "fetchTemplateSource");
    const { result } = renderHook(() => useTemplateSource({ themeId: "t1", themeTier: "handlebars", themeApiVersion: 2, templateFilename: "post.html", port }));

    expect(result.current).toEqual({ status: "loading" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("never calls the port when the tier is null (undetermined)", () => {
    const port = createFakeTemplateSourcePort({ html: "<p>x</p>" });
    const fetchSpy = vi.spyOn(port, "fetchTemplateSource");
    renderHook(() => useTemplateSource({ themeId: "t1", themeTier: null, themeApiVersion: undefined, templateFilename: "post.html", port }));

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("starts loading, then resolves to loaded with the fetched html for a static theme", async () => {
    const port = createFakeTemplateSourcePort({ html: "<h1>Hello template</h1>" });
    const { result } = renderHook(() => useTemplateSource({ themeId: "basic", themeTier: "static", themeApiVersion: 2, templateFilename: "blog-post.html", port }));

    expect(result.current).toEqual({ status: "loading" });

    await waitFor(() => expect(result.current).toEqual({ status: "loaded", html: "<h1>Hello template</h1>" }));
  });

  it("resolves to error with the rejection's message on a port failure", async () => {
    const port = createFakeTemplateSourcePort({ fetchTemplateSourceError: new Error("network down") });
    const { result } = renderHook(() => useTemplateSource({ themeId: "basic", themeTier: "static", themeApiVersion: 2, templateFilename: "x.html", port }));

    await waitFor(() => expect(result.current).toEqual({ status: "error", message: "network down" }));
  });

  it.each(["resolve", "reject"] as const)("ignores a stale template that settles via %s after the newer template loads", async (settlement) => {
    let resolveOld!: (html: string) => void;
    let rejectOld!: (error: unknown) => void;
    const fetchTemplateSource = vi.fn()
      .mockImplementationOnce(() => new Promise<string>((resolve, reject) => { resolveOld = resolve; rejectOld = reject; }))
      .mockResolvedValueOnce("<h1>new template</h1>");
    const port = { fetchTemplateSource };
    const { result, rerender } = renderHook(
      ({ filename }) => useTemplateSource({ themeId: "basic", themeTier: "static", themeApiVersion: 2, templateFilename: filename, port }),
      { initialProps: { filename: "old.html" } },
    );
    rerender({ filename: "new.html" });
    await waitFor(() => expect(result.current).toEqual({ status: "loaded", html: "<h1>new template</h1>" }));
    expect(fetchTemplateSource).toHaveBeenNthCalledWith(2, { url: "/theme-assets/basic/render/pages/new.html" });
    await act(async () => {
      if (settlement === "resolve") resolveOld("<h1>old template</h1>");
      else rejectOld(new Error("old template failed"));
    });
    expect(result.current).toEqual({ status: "loaded", html: "<h1>new template</h1>" });
  });

  it("uses the fallback message for a non-Error rejection", async () => {
    const port = { fetchTemplateSource: vi.fn().mockRejectedValue("offline") };
    const { result } = renderHook(() => useTemplateSource({ themeId: "basic", themeTier: "static", themeApiVersion: 2, templateFilename: "x.html", port }));
    await waitFor(() => expect(result.current).toEqual({ status: "error", message: "The template could not load while offline. Reconnect to the site." }));
  });

  it("fetches the v1 URL built by templateAssetUrl for a v1 (apiVersion undefined) theme", async () => {
    const port = createFakeTemplateSourcePort({ html: "ok" });
    const fetchSpy = vi.spyOn(port, "fetchTemplateSource");
    renderHook(() => useTemplateSource({ themeId: "basic", themeTier: "static", themeApiVersion: undefined, templateFilename: "blog-post.html", port }));

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith({ url: "/theme-assets/basic/pages/blog-post.html" }));
  });

  it("fetches the v2 render/pages/ URL built by templateAssetUrl for an apiVersion: 2 theme", async () => {
    const port = createFakeTemplateSourcePort({ html: "ok" });
    const fetchSpy = vi.spyOn(port, "fetchTemplateSource");
    renderHook(() => useTemplateSource({ themeId: "basic", themeTier: "static", themeApiVersion: 2, templateFilename: "blog-post.html", port }));

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith({ url: "/theme-assets/basic/render/pages/blog-post.html" }));
  });
});

it.each([new Error("adapter canary"), { rejected: "adapter canary" }])("keeps adapter rejection ownership: %s", async cause => {
  const port = createFakeTemplateSourcePort();
  vi.spyOn(port, "fetchTemplateSource").mockRejectedValue(cause);
  const { result } = renderHook(() => {
    useTemplateSource({ themeId: "basic", themeTier: "static", themeApiVersion: 2, templateFilename: "cause.html", port });
    return useFetchQuery({ key: ["themes", "template-source", "basic", 2, "cause.html"], fetch: async () => { throw new Error("observer must join the active read"); } }, { staleTime: 0 });
  });
  await waitFor(() => expect(result.current.error).toBeTruthy());
  if (cause instanceof Error) expect(result.current.error).toBe(cause);
  else expect(result.current.error).toMatchObject({ message: "The template did not load and no details were returned. Check your connection to the site.", cause });
});
