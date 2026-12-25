import { useWiredMedia, useWiredEditMediaPanel, useWiredMediaProviderCatalog } from "@/features/media/hooks/media-dependencies.hooks";
import { useMediaTabs } from "@jini-ai/admin/screens/media/hooks/use-media-tabs.hooks";
import { useWiredMediaPreview } from "@/features/media/hooks/use-media-preview.hooks";
import { useEditMediaModal } from "@jini-ai/admin/screens/media/hooks/use-edit-media-modal.hooks";
import { useAdminKitValues } from "@jini-ai/admin/react/kit";
import { useMediaCardMetadata } from "@jini-ai/admin/screens/media/hooks/use-media-card-metadata.hooks";
import { useMediaCardDetails } from "@jini-ai/admin/screens/media/hooks/use-media-card-details.hooks";
import { useMediaGridSize } from "@jini-ai/admin/screens/media/hooks/use-media-grid-size.hooks";
import { useAdminThemeBoundary } from "@/admin-themes/use-admin-theme.hooks";
import { useMediaItemLink } from "@jini-ai/admin/screens/media/hooks/use-media-item-link.hooks";
import { fireEvent, render, screen, waitFor, within } from "@/__tests__/render-with-jini-kits";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Media } from "@jini-ai/admin/screens/media/Media";
import { MEDIA_PROPS } from "@/media-panel";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";

const requiredMediaHooks = {
  ...MEDIA_PROPS.hooks,
  useMediaHook: useWiredMedia,
  useMediaTabsHook: useMediaTabs,
  useMediaPreviewHook: useWiredMediaPreview,
  useEditMediaPanelHook: useWiredEditMediaPanel,
  useEditMediaModalHook: useEditMediaModal,
  useAdminKitValuesHook: useAdminKitValues,
  useMediaCardMetadataHook: useMediaCardMetadata,
  useMediaCardDetailsHook: useMediaCardDetails,
  useMediaGridSizeHook: useMediaGridSize,
  useAdminThemeBoundaryHook: useAdminThemeBoundary,
  useMediaItemLinkHook: useMediaItemLink, useMediaProviderCatalogHook: useWiredMediaProviderCatalog,
};

/**
 * Owner report 2026-10-29 (todos.md "Media page grid for tall/long images and videos"): every tile
 * cropped to one landscape box, a vertical 1080×1920 video showed only its middle third with full
 * player controls inside the card, a tall wordmark read "REAT / ALLE", and a wide screen held only
 * two fixed 360px columns. These tests drive the real `Media` screen with the shapes from that report.
 */

function item(id: string, title: string, contentType: string) {
  return {
    id, workspaceId: "workspace-local", title, slug: id, alt: `${title} alt`, caption: "", credit: "",
    sha256: id, contentType, status: "active", createdAt: "2026-10-29T00:00:00.000Z",
    updatedAt: "2026-10-29T00:00:00.000Z", version: 1, width: null, height: null, cssClass: null, htmlAttributes: null,
  };
}
const ITEMS = [item("m-video", "GRV recap", "video/mp4"), item("m-long", "Poster", "image/png")];

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const body = String(url).includes("/settings/effective") ? { data: [] } : { media: ITEMS };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => vi.unstubAllGlobals());

async function cardFor(name: string) {
  return (await screen.findByRole("button", { name })).closest(".media-card") as HTMLElement;
}

function setSize(el: Element, sizes: Record<string, number>) {
  for (const [key, value] of Object.entries(sizes)) Object.defineProperty(el, key, { configurable: true, value });
}

describe("media grid tiles fit the asset instead of cropping it", () => {
  it("a vertical video card is a still frame with a play cue, its shape and its duration — no player controls", async () => {
    const user = userEvent.setup();
    render(<FetchQueryProvider><Media {...MEDIA_PROPS} hooks={requiredMediaHooks} /></FetchQueryProvider>);
    const card = await cardFor("GRV recap.mp4");
    fireEvent.error(card.querySelector(".media-card-preview img")!);
    const video = await waitFor(() => card.querySelector(".media-card-preview video") as HTMLVideoElement);
    setSize(video, { videoWidth: 1080, videoHeight: 1920, duration: 54.2 });
    fireEvent.loadedMetadata(video);

    expect(video.hasAttribute("controls")).toBe(false);
    expect(within(card).getByText("9:16 · 1080×1920")).toBeInTheDocument();
    expect(within(card).getByText("0:54")).toBeInTheDocument();

    // The still frame is the lightbox trigger now; the preview plays it at its real shape.
    await user.click(video);
    const dialog = document.querySelector("dialog.media-lightbox") as HTMLElement;
    await waitFor(() => expect(within(dialog).getByRole("heading", { name: "GRV recap" })).toBeInTheDocument());
  });

  it("an image taller than 1:3 gets the long-image treatment and badge", async () => {
    render(<FetchQueryProvider><Media {...MEDIA_PROPS} hooks={requiredMediaHooks} /></FetchQueryProvider>);
    const card = await cardFor("Poster.png");
    const img = card.querySelector(".media-card-preview img") as HTMLImageElement;
    setSize(img, { naturalWidth: 400, naturalHeight: 1600 });
    fireEvent.load(img);

    expect(img.classList.contains("media-card-media--long")).toBe(true);
    expect(within(card).getByText("Long image")).toBeInTheDocument();
    expect(within(card).getByText("400×1600")).toBeInTheDocument();
  });

  it("the card stylesheet fits (contain), never crops, and the columns stretch to fill the row", () => {
    const css = readFileSync(path.resolve(__dirname, "../../../styles/media.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (selector: string) => css.match(new RegExp(`(?:^|})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*{([^}]*)}`))?.[1] ?? "";
    expect(rule(".media-card-media")).toMatch(/object-fit:\s*contain/);
    expect(rule(".media-grid")).toMatch(/grid-template-columns:[^;]*1fr\)/);
  });

  it("a landscape image fills the preview edge to edge; a tall one stays whole over a blurred copy", async () => {
    render(<FetchQueryProvider><Media {...MEDIA_PROPS} hooks={requiredMediaHooks} /></FetchQueryProvider>);
    const card = await cardFor("Poster.png");
    const img = card.querySelector(".media-card-preview img") as HTMLImageElement;

    setSize(img, { naturalWidth: 1440, naturalHeight: 900 });
    fireEvent.load(img);
    expect(img.classList.contains("media-card-media--fill")).toBe(true);
    expect(card.querySelector(".media-card-backdrop")).toBeNull();

    setSize(img, { naturalWidth: 900, naturalHeight: 1440 });
    fireEvent.load(img);
    await waitFor(() => expect(img.classList.contains("media-card-media--fill")).toBe(false));
    expect(card.querySelector(".media-card-backdrop")).not.toBeNull();
  });

  it("the shape and length sit in the info section's second row, not on the picture", async () => {
    render(<FetchQueryProvider><Media {...MEDIA_PROPS} hooks={requiredMediaHooks} /></FetchQueryProvider>);
    const card = await cardFor("Poster.png");
    const img = card.querySelector(".media-card-preview img") as HTMLImageElement;
    setSize(img, { naturalWidth: 1440, naturalHeight: 900 });
    fireEvent.load(img);
    const size = await within(card).findByText("1440×900");
    expect(size.closest(".media-card-body")).not.toBeNull();
    expect(card.querySelector(".media-card-preview")!.contains(size)).toBe(false);
  });
});

describe("media toolbar: tab-aware upload icon button and the Size select", () => {
  beforeEach(() => window.localStorage.clear());

  it("the upload button is an icon with a tooltip and name that follow the tab, and the picker accepts only that kind", async () => {
    const user = userEvent.setup();
    window.history.pushState({}, "", "/admin/media");
    render(<FetchQueryProvider><Media {...MEDIA_PROPS} hooks={requiredMediaHooks} tabId="images" /></FetchQueryProvider>);
    const upload = await screen.findByRole("button", { name: "Upload image" });
    expect(upload).toHaveAttribute("aria-label", "Upload image");
    expect(upload.textContent).toBe("");
    await user.click(upload);
    expect(screen.getByLabelText("File to upload").getAttribute("accept")).not.toMatch(/video/);
  });

  it("All says image or video; Videos says video and accepts only video; Import keeps its name", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<FetchQueryProvider><Media {...MEDIA_PROPS} hooks={requiredMediaHooks} tabId="videos" /></FetchQueryProvider>);
    await user.click(await screen.findByRole("button", { name: "Upload video" }));
    expect(screen.getByLabelText("File to upload").getAttribute("accept")).toBe("video/mp4,video/webm,.mov,.m4v,video/quicktime,video/x-m4v");
    expect(screen.getByRole("button", { name: "Import from URL" })).toHaveAttribute("aria-label", "Import from URL");
    unmount();
    render(<FetchQueryProvider><Media {...MEDIA_PROPS} hooks={requiredMediaHooks} /></FetchQueryProvider>);
    expect(await screen.findByRole("button", { name: "Upload image or video" })).toBeInTheDocument();
  });

  it("the Size select defaults to Medium, resizes the grid and is remembered", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<FetchQueryProvider><Media {...MEDIA_PROPS} hooks={requiredMediaHooks} /></FetchQueryProvider>);
    const select = await screen.findByLabelText("Size");
    const grid = () => document.querySelector(".media-grid") as HTMLElement;
    await waitFor(() => expect(grid()).not.toBeNull());
    expect(select).toHaveValue("medium");
    expect(grid().dataset.size).toBe("medium");
    await user.selectOptions(select, "small");
    expect(grid().dataset.size).toBe("small");
    expect(window.localStorage.getItem("tovu.admin.media.cardSize")).toBe("small");
    unmount();
    render(<FetchQueryProvider><Media {...MEDIA_PROPS} hooks={requiredMediaHooks} /></FetchQueryProvider>);
    expect(await screen.findByLabelText("Size")).toHaveValue("small");
  });

  it("the stylesheet moves only the column minimum per size", () => {
    const css = readFileSync(path.resolve(__dirname, "../../../styles/media.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toMatch(/\.media-grid\[data-size="small"\]\s*{\s*--media-card-min:\s*\d+px/);
    expect(css).toMatch(/\.media-grid\[data-size="xl"\]\s*{\s*--media-card-min:\s*\d+px/);
    expect(css).toMatch(/--media-card-min:\s*280px/);
  });

  it("no card size shows the Active tag, so it never squeezes the file name (owner 2026-12-07)", () => {
    const css = readFileSync(path.resolve(__dirname, "../../../styles/media.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toMatch(/(^|})\s*\.media-card-meta \.status-active\s*{\s*display:\s*none;?\s*}/);
  });

  it("gives trashed filenames their own row before the badge and restore controls", () => {
    const css = readFileSync(path.resolve(__dirname, "../../../styles/media.css"), "utf8");
    expect(css).toMatch(/\.media-card-meta:has\(> \.status-trashed\)\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.media-card-meta:has\(> \.status-trashed\)\s*> \.media-card-title\s*\{[^}]*flex:\s*0 0 100%/);
  });

  it("Extra large always shows fewer columns than Large once Large has more than one", () => {
    const css = readFileSync(path.resolve(__dirname, "../../../styles/media.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const xl = Number(/\.media-grid\[data-size="xl"\]\s*{\s*--media-card-min:\s*(\d+)px/.exec(css)?.[1]);
    const gap = 16;
    const columns = (width: number, min: number) => Math.max(1, Math.floor((width + gap) / (min + gap)));
    for (let width = 576; width <= 2400; width++) expect(columns(width, xl), `content width ${width}`).toBeLessThan(columns(width, 280));
  });

  it("the icon buttons show a real tooltip bubble on hover and on keyboard focus (a bare title does not show reliably)", async () => {
    const user = userEvent.setup();
    render(<FetchQueryProvider><Media {...MEDIA_PROPS} hooks={requiredMediaHooks} tabId="videos" /></FetchQueryProvider>);
    const upload = await screen.findByRole("button", { name: "Upload video" });
    const importFromUrl = screen.getByRole("button", { name: "Import from URL" });
    const bubble = () => document.querySelector(".jini-ui-info-tip-bubble");
    expect(bubble()).toBeNull();
    await user.hover(upload);
    await waitFor(() => expect(bubble()).toHaveTextContent("Upload video"));
    await user.unhover(upload);
    await waitFor(() => expect(bubble()).toBeNull());
    await user.hover(importFromUrl);
    await waitFor(() => expect(bubble()).toHaveTextContent("Import from URL"));
    await user.unhover(importFromUrl);
    await waitFor(() => expect(bubble()).toBeNull());
    for (const [trigger, label] of [[upload, "Upload video"], [importFromUrl, "Import from URL"]] as const) {
      // user-event moves focus, but jsdom does not track the keyboard modality after pointer use.
      const matches = trigger.matches.bind(trigger);
      const focusVisible = vi.spyOn(trigger, "matches").mockImplementation(selector =>
        selector === ":focus-visible" ? document.activeElement === trigger : matches(selector));
      try {
        for (let steps = 0; steps < 20 && document.activeElement !== trigger; steps++) await user.tab();
        expect(document.activeElement).toBe(trigger);
        await waitFor(() => expect(bubble()).toHaveTextContent(label));
      } finally {
        focusVisible.mockRestore();
      }
    }
  });
});

describe("Chrome playback note", () => {
  it("only a confirmed small HEVC video shows the Chrome note", async () => {
    const MiB = 1024 * 1024;
    const items = [
      { ...item("m-hevc", "Small HEVC", "video/quicktime"), videoCodec: "hevc", byteSize: 10 * MiB },
      { ...item("m-big", "Big HEVC", "video/quicktime"), videoCodec: "hevc", byteSize: 60 * MiB },
      { ...item("m-mov", "Unprobed MOV", "video/quicktime"), byteSize: 10 * MiB },
      { ...item("m-h264", "Small H264", "video/quicktime"), videoCodec: "h264", byteSize: 10 * MiB },
      { ...item("m-nosize", "Sizeless HEVC", "video/mp4"), videoCodec: "hevc", byteSize: null },
    ];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const body = String(url).includes("/settings/effective") ? { data: [] } : { media: items };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }));
    render(<FetchQueryProvider><Media {...MEDIA_PROPS} hooks={requiredMediaHooks} /></FetchQueryProvider>);
    const card = async (title: string) => (await screen.findByRole("button", { name: new RegExp(`^${title}`) })).closest(".media-card") as HTMLElement;
    expect(within(await card("Small HEVC")).getByText("This video may not play in Chrome.")).toBeInTheDocument();
    // A QuickTime container or .mov name is not a codec; only the probed answer counts, and only under the base limit.
    for (const title of ["Big HEVC", "Unprobed MOV", "Small H264", "Sizeless HEVC"]) {
      expect(within(await card(title)).queryByText("This video may not play in Chrome.")).toBeNull();
    }
  });
});
