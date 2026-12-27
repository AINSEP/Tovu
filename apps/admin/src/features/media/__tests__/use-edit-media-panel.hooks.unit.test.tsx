import { useFetchMutation, useFetchQuery } from "@jini-ai/ui/fetch-query";
import { embedMarkerSnippet } from "@jini-ai/cms/widgets/markers";
import { embedPolicy } from "@/integrations/jini-admin/embed-policy-ports";
import { parseMediaHtmlAttributes } from "@jini-ai/admin/media";
import { describeApiError } from "@/lib/admin-http/request";
import { t as translate } from "../media-i18n";

const hooks = { useFetchMutation, useFetchQuery };
const deps = { embedMarkerSnippet, embedPolicy, parseMediaHtmlAttributes, describeApiError, translate,
  writeText: (value: string) => navigator.clipboard.writeText(value) };

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";
import { mediaApi } from "@/features/media/api/media-api";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { createFakeMediaPort } from "@jini-ai/admin/screens/media/hooks/fake-media-port";
import { VERSION_CONFLICT_MESSAGE } from "@jini-ai/admin/shell/lib/version-conflict";
import { useEditMediaPanel } from "@jini-ai/admin/screens/media/hooks/use-edit-media-panel.hooks";
import { useWiredEditMediaPanel } from "@/features/media/hooks/media-dependencies.hooks";

/**
 * @file `useEditMediaPanel` — the metadata-edit panel's `save()`, driven against the injected
 * `MediaPort` shared with `use-media.hooks.ts` (see `media-port.hooks.ts`). `Media.unit.test.tsx`
 * already covers the real-client path; this is the "injected port" half.
 *
 * `fetch-query` migration (2026-08-12): every `renderHook` now needs `wrapper: FetchQueryProvider`
 * — see `Jini redirects/react/__tests__/use-redirects.hooks.unit.test.tsx`'s identical wrapper for the pilot
 * precedent.
 */

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

const ITEM: AdminMedia = {
  id: "m1",
  workspaceId: "ws1",
  title: "Old title",
  slug: "old-title",
  alt: "",
  caption: "",
  credit: "",
  sha256: "sha1",
  status: "active",
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
  version: 1,
  width: null,
  height: null,
  cssClass: null,
  htmlAttributes: null,
  contentType: "image/png",
  publicUrl: null,
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("useEditMediaPanel — injected port (no fetch stub)", () => {
  it("parses invalid HTML attributes through the host-bound hook", () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [] })));
    const { result } = renderHook(() => useWiredEditMediaPanel({
      item: ITEM, onSaved: vi.fn(), onCancel: vi.fn(),
    }), { wrapper });
    expect(result.current.htmlAttributesError).toBeNull();
    act(() => { result.current.setHtmlAttributes('onerror="alert(1)"'); });
    expect(result.current.htmlAttributesError).toMatch(/onerror/i);
  });

  it.each([
    { slug: ITEM.slug, target: { slug: ITEM.slug } },
    { slug: "", target: { id: ITEM.id } },
    { slug: "  ", target: { id: ITEM.id } },
  ])("copies a resolvable media marker for slug '$slug'", async ({ slug, target }) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...window.navigator, clipboard: { writeText } });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [] })));
    const { result } = renderHook(() => useWiredEditMediaPanel({
      item: { ...ITEM, slug }, onSaved: vi.fn(), onCancel: vi.fn(),
    }), { wrapper });

    const snippet = `<div data-embed-config='${JSON.stringify({ type: "media", ...target })}'></div>`;
    expect(result.current.draft.slug).toBe(slug);
    expect(result.current.embedSnippet).toBe(snippet);
    await act(async () => { await result.current.copyEmbedCode(); });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(snippet);
  });

  it("closes an unchanged panel without writing metadata or announcing a save", async () => {
    const port = createFakeMediaPort({ media: [ITEM] });
    const update = vi.spyOn(port, "updateMedia");
    const onSaved = vi.fn();
    const onCancel = vi.fn();
    const { result } = renderHook(() => useEditMediaPanel({ item: ITEM, onSaved, onCancel , hooks, deps: { ...deps, setTimeout, port, locale: "en" } }), { wrapper });
    await act(async () => { await result.current.save(); });
    expect(onCancel).toHaveBeenCalledExactlyOnceWith();
    expect(onSaved).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(port.items).toEqual([ITEM]);
  });

  it("persists independent metadata fields, including nonblank CSS and parsed pixel sizes", async () => {
    const port = createFakeMediaPort({ media: [ITEM] });
    const onSaved = vi.fn();
    const { result } = renderHook(() => useEditMediaPanel({ item: ITEM, onSaved, onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }), { wrapper });
    act(() => {
      result.current.setSlug("edited-slug");
      result.current.setAlt("Accessible description");
      result.current.setCaption("Photo caption");
      result.current.setCredit("Photographer");
      result.current.setWidth("640");
      result.current.setHeight("480");
      result.current.setCssClass(" photo-frame ");
    });
    await act(async () => { await result.current.save(); });
    expect(port.items).toEqual([{ ...ITEM, slug: "edited-slug", alt: "Accessible description", caption: "Photo caption",
      credit: "Photographer", width: 640, height: 480, cssClass: " photo-frame ", version: ITEM.version + 1 }]);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("a blank description is an explicit clear and an untouched one is never sent", async () => {
    const item = { ...ITEM, description: "A red barn in snow." };
    const port = createFakeMediaPort({ media: [item] });
    const update = vi.spyOn(port, "updateMedia");
    const { result } = renderHook(() => useEditMediaPanel({ item, onSaved: vi.fn(), onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }), { wrapper });
    expect(result.current.description).toBe("A red barn in snow.");
    act(() => { result.current.setTitle("Barn"); });
    await act(async () => { await result.current.save(); });
    expect(update).toHaveBeenLastCalledWith({ id: "m1" }, { title: "Barn", expectedVersion: item.version });
    act(() => { result.current.setDescription("  "); });
    await act(async () => { await result.current.save(); });
    // The first save moved the baseline to the stored record (Jini 0.7.50), so the title is no longer
    // "changed" and only the cleared description goes out, guarded by the version the first save produced.
    expect(update).toHaveBeenLastCalledWith({ id: "m1" }, { description: "", expectedVersion: item.version + 1 });
  });

  it("an undescribed asset gains a typed description and a blank one stays omitted", async () => {
    const port = createFakeMediaPort({ media: [ITEM] });
    const update = vi.spyOn(port, "updateMedia");
    const onCancel = vi.fn();
    const { result } = renderHook(() => useEditMediaPanel({ item: ITEM, onSaved: vi.fn(), onCancel , hooks, deps: { ...deps, setTimeout, port, locale: "en" } }), { wrapper });
    expect(result.current.description).toBe("");
    act(() => { result.current.setDescription(" "); });
    await act(async () => { await result.current.save(); });
    expect(update).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledOnce();
    act(() => { result.current.setDescription("Two horses by a fence."); });
    await act(async () => { await result.current.save(); });
    expect(update).toHaveBeenLastCalledWith({ id: "m1" }, { description: "Two horses by a fence.", expectedVersion: ITEM.version });
  });

  it("clears stored CSS, HTML attributes and dimensions when their inputs are blank", async () => {
    const item = { ...ITEM, cssClass: "framed", htmlAttributes: 'data-motion="fade-in"', width: 640, height: 480 };
    const port = createFakeMediaPort({ media: [item] });
    const { result } = renderHook(() => useEditMediaPanel({ item, onSaved: vi.fn(), onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }), { wrapper });
    act(() => {
      result.current.setCssClass("  ");
      result.current.setHtmlAttributes("  ");
      result.current.setWidth("");
      result.current.setHeight("");
    });
    expect(result.current.htmlAttributesError).toBeNull();
    await act(async () => { await result.current.save(); });
    expect(port.items).toEqual([{ ...item, cssClass: null, htmlAttributes: null, width: null, height: null, version: item.version + 1 }]);
  });

  it("retains the creator principal when the injected port has no user-list capability", async () => {
    const item = { ...ITEM, createdBy: "legacy-principal" };
    const port = createFakeMediaPort({ media: [item] });
    const { result } = renderHook(() => useEditMediaPanel({ item, onSaved: vi.fn(), onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }), { wrapper });
    await act(async () => {});
    expect(result.current.createdByLabel).toBe("legacy-principal");
    expect(result.current.error).toBeNull();
  });

  // `publicUrl` (readable-slugs S5a, UI half, 2026-09-23) reads straight off `item.publicUrl` — no
  // port call at all, unlike the old `originalUrl` this replaces (that read
  // `port.mediaOriginalUrl(item.id)`, the authenticated admin byte route `MediaPreview`'s `<img>`
  // still uses — see `use-media-preview.hooks.ts`, untouched by this change). Proves the field is a
  // plain pass-through of the server-computed value, not something this hook derives itself.
  it("publicUrl is exactly item.publicUrl, not something this hook computes from the port", () => {
    const mediaOriginalUrlSpy = vi.spyOn(mediaApi, "mediaOriginalUrl");
    const item: AdminMedia = { ...ITEM, publicUrl: "https://localhost:3000/m/old-title" };
    const port = createFakeMediaPort({ media: [item] });
    const { result } = renderHook(() => useEditMediaPanel({ item, onSaved: vi.fn(), onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }), {
      wrapper,
    });

    expect(result.current.publicUrl).toBe("https://localhost:3000/m/old-title");
    expect(mediaOriginalUrlSpy).not.toHaveBeenCalled();
  });

  it("publicUrl is null when the server has none to offer (trashed asset, or no public transform registered)", () => {
    const item: AdminMedia = { ...ITEM, publicUrl: null };
    const port = createFakeMediaPort({ media: [item] });
    const { result } = renderHook(() => useEditMediaPanel({ item, onSaved: vi.fn(), onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }), {
      wrapper,
    });

    expect(result.current.publicUrl).toBeNull();
  });

  it("copyUrl writes publicUrl to the clipboard and flips urlCopied", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...window.navigator, clipboard: { writeText } });
    const item: AdminMedia = { ...ITEM, publicUrl: "https://localhost:3000/m/old-title" };
    const port = createFakeMediaPort({ media: [item] });
    const { result } = renderHook(() => useEditMediaPanel({ item, onSaved: vi.fn(), onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }), {
      wrapper,
    });

    expect(result.current.urlCopied).toBe(false);
    await act(async () => {
      await result.current.copyUrl();
    });

    expect(writeText).toHaveBeenCalledWith("https://localhost:3000/m/old-title");
    expect(result.current.urlCopied).toBe(true);
  });

  // `publicUrl === null` has no row shown at all (`Media.tsx` hides it) — `copyUrl` still needs its
  // own guard so a stray call (e.g. a lingering event handler during the null-render window) never
  // hands `writeText` a `null`, which is a type error `navigator.clipboard.writeText` isn't built to
  // reject gracefully the way an empty string would.
  it("copyUrl is a no-op when publicUrl is null", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...window.navigator, clipboard: { writeText } });
    const item: AdminMedia = { ...ITEM, publicUrl: null };
    const port = createFakeMediaPort({ media: [item] });
    const { result } = renderHook(() => useEditMediaPanel({ item, onSaved: vi.fn(), onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }), {
      wrapper,
    });

    await act(async () => {
      await result.current.copyUrl();
    });

    expect(writeText).not.toHaveBeenCalled();
    expect(result.current.urlCopied).toBe(false);
  });

  // Embed code (readable-slugs S5b step 1 landed the shared helper, `d25f352a7`): always
  // `slug`-keyed, never guarded on null the way `publicUrl` is — `item.slug` is always a non-empty
  // string (uploads always derive one, `deriveUniqueMediaSlug`).
  it("copyEmbedCode writes embedMarkerSnippet('media','slug', item.slug) to the clipboard and flips embedCopied", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...window.navigator, clipboard: { writeText } });
    const port = createFakeMediaPort({ media: [ITEM] });
    const { result } = renderHook(() => useEditMediaPanel({ item: ITEM, onSaved: vi.fn(), onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }), {
      wrapper,
    });

    expect(result.current.embedCopied).toBe(false);
    await act(async () => {
      await result.current.copyEmbedCode();
    });

    expect(writeText).toHaveBeenCalledWith(`<div data-embed-config='{"type":"media","slug":"${ITEM.slug}"}'></div>`);
    expect(result.current.embedCopied).toBe(true);
  });

  it("saves a changed title through the injected port and calls onSaved, never touching the real api client", async () => {
    const updateSpy = vi.spyOn(mediaApi, "updateMedia");
    const port = createFakeMediaPort({ media: [ITEM] });
    const onSaved = vi.fn();
    const { result } = renderHook(
      () => useEditMediaPanel({ item: ITEM, onSaved, onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }),
      { wrapper }
    );

    act(() => result.current.setTitle("New title"));
    await act(async () => {
      await result.current.save();
    });

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(port.items[0]?.title).toBe("New title");
    expect(updateSpy).not.toHaveBeenCalled();
  });

  const copyCases = [
    { method: "copyHash", flag: "hashCopied", text: ITEM.sha256 },
    { method: "copyUrl", flag: "urlCopied", text: "https://localhost:3000/m/old-title" },
    { method: "copyEmbedCode", flag: "embedCopied", text: `<div data-embed-config='{"type":"media","slug":"${ITEM.slug}"}'></div>` },
  ] as const;

  it.each(copyCases)("$method waits for clipboard success, then resets $flag after 1500ms", async ({ method, flag, text }) => {
    vi.useFakeTimers();
    let resolveWrite!: () => void;
    const writeText = vi.fn(() => new Promise<void>((resolve) => { resolveWrite = resolve; }));
    vi.stubGlobal("navigator", { ...window.navigator, clipboard: { writeText } });
    const item = { ...ITEM, publicUrl: "https://localhost:3000/m/old-title" };
    const port = createFakeMediaPort({ media: [item] });
    const { result } = renderHook(() => useEditMediaPanel({ item, onSaved: vi.fn(), onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }), { wrapper });

    let copying!: Promise<void>;
    await act(async () => { copying = result.current[method](); });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(text);
    expect(result.current[flag]).toBe(false);
    await act(async () => { resolveWrite(); await copying; });
    expect(result.current[flag]).toBe(true);
    act(() => { vi.advanceTimersByTime(1499); });
    expect(result.current[flag]).toBe(true);
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current[flag]).toBe(false);
  });

  it.each(copyCases)("$method leaves $flag false when clipboard permission is denied", async ({ method, flag }) => {
    let rejectWrite!: (error: Error) => void;
    const writeText = vi.fn(() => new Promise<void>((_, reject) => { rejectWrite = reject; }));
    vi.stubGlobal("navigator", { ...window.navigator, clipboard: { writeText } });
    const item = { ...ITEM, publicUrl: "https://localhost:3000/m/old-title" };
    const port = createFakeMediaPort({ media: [item] });
    const { result } = renderHook(() => useEditMediaPanel({ item, onSaved: vi.fn(), onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }), { wrapper });

    let copying!: Promise<void>;
    await act(async () => { copying = result.current[method](); });
    expect(result.current[flag]).toBe(false);
    await act(async () => {
      rejectWrite(new Error("clipboard permission denied"));
      await expect(copying).resolves.toBeUndefined();
    });
    expect(result.current[flag]).toBe(false);
  });

  /**
   * Negative verification (per this refactor's own required check): confirms the assertions above
   * are not vacuous. Temporarily replacing `port.updateMedia` in `use-edit-media-panel.hooks.ts`'s
   * `save()` with a direct call to the real `api.updateMedia` and re-running this suite fails both
   * assertions (`onSaved` never fires because there's no real network in this test environment,
   * and `port.items[0]?.title` stays `"Old title"` since the fake was never written to) — see this
   * feature's commit / handoff report for the recorded run.
   */
  it("surfaces a save failure via error, and does not call onSaved", async () => {
    const port = createFakeMediaPort({ media: [ITEM] });
    port.updateMedia = () => Promise.reject(new Error("save route down"));
    const onSaved = vi.fn();
    const { result } = renderHook(
      () => useEditMediaPanel({ item: ITEM, onSaved, onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }),
      { wrapper }
    );

    act(() => result.current.setTitle("New title"));
    await act(async () => {
      await result.current.save();
    });

    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.error).toBe("failed to save media metadata");
    expect(onSaved).not.toHaveBeenCalled();
  });
});

describe("htmlAttributes — live hint must never gate save() (regression pin for a7cce060)", () => {
  it("htmlAttributesError reflects the live draft (null when empty/valid, a specific message when rejected)", () => {
    const port = createFakeMediaPort({ media: [ITEM] });
    const { result } = renderHook(
      () => useEditMediaPanel({ item: ITEM, onSaved: vi.fn(), onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }),
      { wrapper }
    );

    expect(result.current.htmlAttributesError).toBeNull();
    act(() => result.current.setHtmlAttributes('onerror="alert(1)"'));
    expect(result.current.htmlAttributesError).toMatch(/onerror/i);
    act(() => result.current.setHtmlAttributes(""));
    expect(result.current.htmlAttributesError).toBeNull();
  });

  /**
   * The exact shape of the reverted bug (`a7cce060`): `save()` used to check
   * `if (htmlAttributesError) return;` BEFORE `diffMediaMetadata` ever ran, so a changed title never
   * reached the port while the attributes draft was invalid. This calls `save()` directly (not
   * through `Media.tsx`'s Save button — that DOM-level path is covered in `Media.unit.test.tsx`) to
   * pin the hook's own contract independently of how any future UI wires the button.
   */
  it("save() still calls the port and completes while htmlAttributes is invalid — proves save() has no early-return gate on it (the exact shape of a7cce060: `if (htmlAttributesError) return;` BEFORE anything was ever sent)", async () => {
    const port = createFakeMediaPort({ media: [ITEM] });
    const onSaved = vi.fn();
    const { result } = renderHook(
      () => useEditMediaPanel({ item: ITEM, onSaved, onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }),
      { wrapper }
    );

    act(() => result.current.setHtmlAttributes('onerror="alert(1)"'));
    expect(result.current.htmlAttributesError).toBeTruthy();
    act(() => result.current.setTitle("New title"));

    await act(async () => {
      await result.current.save();
    });

    // `diffMediaMetadata` is a diff, not a validator — it has no opinion on whether a changed value
    // is ALLOWED, only on whether it changed (see `rules.ts`'s own doc). So a genuinely dirty,
    // genuinely invalid `htmlAttributes` legitimately rides along in the same atomic patch as the
    // title change; a REAL server would then reject the whole call (see Jini's `updateMediaMetadata`
    // write-nothing-on-rejection test). What this proves is narrower and load-bearing on its own:
    // `save()` actually reached the port at all — the old bug never got this far.
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(port.items[0]?.title).toBe("New title");
    expect(port.items[0]?.htmlAttributes).toBe('onerror="alert(1)"');
  });

  it("a valid htmlAttributes change reaches the port, matching cssClass's identical trim-to-null convention", async () => {
    const port = createFakeMediaPort({ media: [ITEM] });
    const onSaved = vi.fn();
    const { result } = renderHook(
      () => useEditMediaPanel({ item: ITEM, onSaved, onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }),
      { wrapper }
    );

    act(() => result.current.setHtmlAttributes('data-motion="fade-in"'));
    await act(async () => {
      await result.current.save();
    });

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(port.items[0]?.htmlAttributes).toBe('data-motion="fade-in"');
  });
});

describe("save() diffs against a frozen baseline, not the live `item` prop", () => {
  /**
   * Regression for TM-TOVU-2026-08-12-A round 2 (media's instance of the Comments lost-update
   * defect): `Media.tsx`'s `key={editingItem.id}` only remounts this panel on an ID change — a
   * background refetch of `KEYS.list` that changes the SAME item's OTHER fields (e.g. a different
   * operator concurrently editing `alt` while this panel is open, editing `title`) just re-renders
   * with a fresh `item` prop, exactly like `rerender` below simulates. Before the fix, `save()`
   * diffed `draft` against that live `item`, so `draft.alt`'s stale original value (never touched
   * by this operator) read as "changed" against the NEW live `alt` and got wrongly included in the
   * patch — silently reverting the other operator's committed write.
   *
   * Since Jini 0.7.50 the save also carries `expectedVersion` (the version the panel opened on), so a
   * save made over a newer stored version is refused as an edit conflict instead of merged: the patch
   * still holds only this operator's title, and nothing is written.
   */
  it("does not revert a field changed elsewhere while the panel stays open, when only a different field was edited here", async () => {
    const port = createFakeMediaPort({ media: [ITEM] });
    const update = vi.spyOn(port, "updateMedia");
    const onSaved = vi.fn();
    const { result, rerender } = renderHook(
      ({ item }: { item: AdminMedia }) => useEditMediaPanel({ item, onSaved, onCancel: vi.fn(), hooks, deps: { ...deps, setTimeout, port, locale: "en" } }),
      { initialProps: { item: ITEM }, wrapper }
    );

    // Operator A edits ONLY the title — never touches alt.
    act(() => result.current.setTitle("New title"));

    // Concurrently, a DIFFERENT write changes this same asset's `alt` on the server (another
    // operator, or any other invalidating action in this session). `Media.tsx` never remounts this
    // panel for a same-id update — it just passes a fresh `item` prop down, which this `rerender`
    // stands in for.
    await port.updateMedia({ id: ITEM.id }, { alt: "Changed by operator B" });
    rerender({ item: port.items[0]! });

    await act(async () => {
      await result.current.save();
    });

    // The patch holds only the edited title (never the untouched alt), guarded by the opened version.
    expect(update).toHaveBeenLastCalledWith({ id: ITEM.id }, { title: "New title", expectedVersion: ITEM.version });
    await waitFor(() => expect(result.current.error).toBe(VERSION_CONFLICT_MESSAGE));
    expect(onSaved).not.toHaveBeenCalled();
    // The field this operator never touched must survive the concurrent write, not get silently
    // reverted to its stale pre-edit value; the refused save stored nothing.
    expect(port.items[0]?.alt).toBe("Changed by operator B");
    expect(port.items[0]?.title).toBe(ITEM.title);
  });
});
