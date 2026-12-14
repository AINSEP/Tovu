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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ALLOWED_MIME_TYPES } from "@jini-ai/cms/media";
import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";

import { Media } from "../Media";
import { MEDIA_JSON_UPLOAD_MAX_BYTES } from "@tovu/contracts/upload-limits";
import { MEDIA_PROPS } from "@/media-panel";
import { gridResponseBody, isGridUrl } from "./media-grid-fetch.test-helper";
import { mediaApi } from "@/features/media/api/media-api";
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
 * @file `Media` — MSG-05's preview-grid rewrite. Pins the two behaviors the dispatch called out as
 * load-bearing:
 *
 * 1. Content-type detection has no server signal to read (`AdminMedia` carries no MIME field), so
 *    `MediaPreview` falls back client-side: `<img>` → onError → `<video>` → onError → a
 *    non-previewable placeholder. Asserted end to end by firing synthetic `error` events (jsdom
 *    does not perform real resource fetches for `<img>`/`<video src>`, so there is nothing to mock
 *    at the network layer for the previews themselves — only `listMedia`/trash/purge/update go
 *    through the mocked `fetch`).
 * 2. The row-actions column moved from always-visible buttons into a `RowMenu` More menu per card,
 *    and permanent delete now gates through `ConfirmDialog` instead of `window.confirm` — trashing
 *    stays a single unconfirmed action, matching the original code's own trash-vs-purge asymmetry.
 *
 * Follows the RTL harness `Plugins.unit.test.tsx`/`Dashboard.unit.test.tsx` established for this
 * package (mocked global `fetch`, URL-routed rather than call-order-coupled, no server).
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const ACTIVE_ITEM = {
  id: "media-1",
  workspaceId: "workspace-local",
  title: "Sunset Photo",
  slug: "sunset-photo",
  alt: "A sunset over the ocean",
  caption: "",
  credit: "",
  sha256: "abc123",
  contentType: "image/png",
  status: "active",
  // Newer than TRASHED_ITEM below (2026-09-11 media-order-by dispatch: the grid now defaults to
  // "Created" newest-first client-side too — `sortMediaByOrder`, `rules.ts`), so this item still
  // lands at grid index 0 the way this file's lightbox nav tests below assume — swapped alongside
  // TRASHED_ITEM's own timestamp rather than rewriting those tests' index-based assertions.
  createdAt: "2026-07-02T09:00:00.000Z",
  updatedAt: "2026-07-02T09:00:00.000Z",
  version: 1,
  width: null,
  height: null,
  cssClass: null,
  htmlAttributes: null,
};
const TRASHED_ITEM = {
  id: "media-2",
  workspaceId: "workspace-local",
  title: "Trashed Clip",
  slug: "trashed-clip",
  alt: "",
  caption: "",
  credit: "",
  sha256: "def456",
  contentType: "video/mp4",
  status: "trashed",
  createdAt: "2026-07-01T09:00:00.000Z",
  updatedAt: "2026-07-01T09:00:00.000Z",
  version: 1,
  width: null,
  height: null,
  cssClass: null,
  htmlAttributes: null,
};
const MEDIA_RESPONSE = { media: [ACTIVE_ITEM, TRASHED_ITEM] };
/** Both fixtures on one grid: trashed media lives only on the Trash tab (owner, 2026-10-23), so the
 *  lightbox tests that need two cards side by side un-trash the clip. */
const TWO_ACTIVE_RESPONSE = { media: [ACTIVE_ITEM, { ...TRASHED_ITEM, status: "active" }] };

/** Routes a mocked `fetch` call on method + a distinguishing URL substring — see
 *  `Dashboard.unit.test.tsx`'s identical helper for why (order/count-coupled mocks silently
 *  mis-assert the moment a call is added or reordered). */
async function answerGrid({ url, list }: { url: string; list: { handler: () => Promise<Response> } | undefined }): Promise<Response> {
  if (!list) throw new Error(`Media test: no list route to derive ${url} from`);
  const { media } = (await (await list.handler()).json()) as { media: AdminMedia[] };
  return jsonResponse(gridResponseBody({ url, media }));
}

function routeFetch(routes: Array<{ method?: string; match: string; handler: () => Promise<Response> }>) {
  return (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    // A grid page is the server's filtered, ordered, counted answer; the stub derives it from its list route.
    if (isGridUrl({ url })) return answerGrid({ url, list: routes.find((r) => r.match === "/media" && (r.method ?? "GET") === "GET") });
    const entry = routes.find((r) => url.includes(r.match) && (r.method ?? "GET") === method);
    if (!entry) return Promise.reject(new Error(`Media test: no mocked route for ${method} ${url}`));
    return entry.handler();
  };
}

/** Wraps every render in `FetchQueryProvider` (2026-08-12, `lib/fetch-query` migration) — `Media`'s
 *  hooks are now backed by `useFetchQuery`/`useFetchMutation`, which throw without a
 *  `QueryClientProvider` ancestor. `main.tsx` provides this in production; here it is one
 *  `FetchQueryProvider` per render, matching `taxonomy`'s own component-test precedent.
 *
 *  Takes `Media`'s own props (defaulted to `{}`) so a test can override an injectable seam —
 *  e.g. `useMediaTabsHook` below — without every other existing call site needing to change. */
function renderScreen(props: Partial<React.ComponentProps<typeof Media>> = {}) {
  return render(
    <FetchQueryProvider>
      <Media {...MEDIA_PROPS} hooks={requiredMediaHooks} {...props} />
    </FetchQueryProvider>
  );
}

let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

beforeEach(() => {
  fetchMock = vi.fn();
  // `useMedia`/`useEditMediaPanel` now also call `useAdminLocale()` (real `fetch`, not this
  // screen's own concern), which would otherwise consume one of this file's strictly-ordered
  // `mockResolvedValueOnce` slots and shift every later assertion by one call. Routed to a fixed
  // default-locale response outside `fetchMock`'s own call queue — same interceptor pattern
  // `Members.unit.test.tsx` uses.
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (String(url).includes("/settings/effective") && String(url).includes("namespace=core.language")) {
      return Promise.resolve(
        new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }),
      );
    }
    return fetchMock(url, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  // `setActiveTab` drives real `history.replaceState` via `lib/router`'s `navigate()` — reset
  // between tests so one test's tab click can't leak a `?tab=` into the next (same convention
  // `Deployment.unit.test.tsx`/`SettingsUi.unit.test.tsx` document for the identical reason).
  window.history.replaceState(null, "", "/");
});

/** Upload moved into a dialog behind the page's "Upload image" button (owner item #9, 2026-10-13). */
function openUploadDialog() {
  fireEvent.click(screen.getByRole("button", { name: "Upload image or video" }));
}

it("uses the returned provider catalog for both rows and count", async () => {
  fetchMock.mockImplementation(routeFetch([
    { match: "/media/providers", handler: async () => jsonResponse({}) },
    { match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) },
  ]));
  const catalog = [{ id: "openai", label: "OpenAI" }];
  renderScreen({ tabId: "external-providers", hooks: { ...requiredMediaHooks, useMediaProviderCatalogHook: () => catalog } });
  expect(await screen.findByLabelText("OpenAI API key")).toBeTruthy();
  expect(screen.queryByLabelText("Nano Banana API key")).toBeNull();
  const tab = screen.getByRole("tab", { name: /External Providers/ });
  expect(tab.querySelector(".jini-ui-tab-bar-count")?.textContent).toBe("1");
});

function cardFor(container: HTMLElement, title: string): HTMLElement {
  const titleEl = Array.from(container.querySelectorAll(".media-card-title")).find((el) => el.textContent === title);
  if (!titleEl) throw new Error(`no card titled "${title}"`);
  const card = titleEl.closest(".media-card");
  if (!card) throw new Error(`card titled "${title}" has no .media-card ancestor`);
  return card as HTMLElement;
}

describe("page header", () => {
  it("uses the shared .page-header primitive with the Content kicker", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    renderScreen();

    expect(await screen.findByRole("heading", { name: "Media" })).toBeInTheDocument();
    expect(screen.getByText("Content")).toBeInTheDocument();
  });

  it("renders the section's own Publish media button (plan-publish-sections-2026-09-25.md §2 S3)", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    renderScreen();

    expect(await screen.findByRole("button", { name: "Publish media" })).toBeInTheDocument();
  });
});

describe("Media page file drops", () => {
  beforeEach(() => {
    fetchMock.mockImplementation(routeFetch([
      { match: "/media", handler: async () => jsonResponse(MEDIA_RESPONSE) },
      { method: "POST", match: "/media", handler: async () => jsonResponse({ media: ACTIVE_ITEM }) },
    ]));
    // jsdom has no DataTransfer constructor or writable FileList made from arbitrary Files.
    vi.stubGlobal("DataTransfer", class {
      files: File[] = [];
      items = { add: (file: File) => this.files.push(file) };
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it("sends every dropped image and video through the dialog uploader, one at a time", async () => {
    const upload = vi.spyOn(mediaApi, "uploadMedia");
    const submitted: Array<File | undefined> = [];
    function useObservedMedia(input: Parameters<typeof useWiredMedia>[0]) {
      const controller = useWiredMedia(input);
      return { ...controller, upload: () => {
        submitted.push(controller.fileInputRef.current?.files?.[0]);
        return controller.upload();
      } };
    }
    const { container } = renderScreen({ hooks: { ...requiredMediaHooks, useMediaHook: useObservedMedia } });
    const header = await screen.findByRole("heading", { name: "Media" });
    openUploadDialog();
    fireEvent.change(screen.getByLabelText("File to upload"), { target: { files: [new File(["old"], "old.png")] } });
    fireEvent.change(screen.getByRole("textbox", { name: "Alt text (optional)" }), { target: { value: "Old description" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    const drag = { dataTransfer: { types: ["Files"], files: [] } };
    fireEvent.dragEnter(header, drag);
    expect(screen.getByText("Drop images or videos here")).toBeVisible();
    fireEvent.dragLeave(header, drag);
    expect(screen.queryByText("Drop images or videos here")).toBeNull();
    expect(fireEvent.dragOver(header, drag)).toBe(false);
    expect(screen.getByText("Drop images or videos here")).toBeVisible();
    const card = cardFor(container, "Sunset Photo.png");
    const files = [new File(["a"], "a.png", { type: "image/png" }), new File(["b"], "b.mp4", { type: "video/mp4" })];
    expect(fireEvent.drop(card, { dataTransfer: { types: ["Files"], files } })).toBe(false);
    expect(screen.queryByText("Drop images or videos here")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Uploading…");
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    expect(submitted).toEqual(files);
    expect(upload.mock.calls.map(([, options]) => options?.alt)).toEqual([undefined, undefined]);
    expect(upload.mock.calls.map(([input]) => input)).toEqual([
      { filename: "a.png", contentType: "image/png", dataBase64: "YQ==" },
      { filename: "b.mp4", contentType: "video/mp4", dataBase64: "Yg==" },
    ]);
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });

  it("keeps the dialog's size error visible while continuing with the next file", async () => {
    const upload = vi.spyOn(mediaApi, "uploadMedia");
    renderScreen();
    const header = await screen.findByRole("heading", { name: "Media" });
    Object.defineProperty(screen.getByLabelText("File to upload"), "files", { writable: true, value: [] });
    const large = new File(["a"], "large.mp4", { type: "video/mp4" });
    Object.defineProperty(large, "size", { value: MEDIA_JSON_UPLOAD_MAX_BYTES + 1 });
    fireEvent.drop(header, { dataTransfer: { types: ["Files"], files: [large, new File(["b"], "b.png", { type: "image/png" })] } });
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls[0]?.[0].filename).toBe("b.png");
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(screen.getByRole("alert")).toHaveTextContent("This file is too large to upload here.");
  });

  it.each(["text/plain", "text/uri-list"])("leaves %s drags and drops alone", async (type) => {
    const upload = vi.spyOn(mediaApi, "uploadMedia");
    renderScreen();
    const header = await screen.findByRole("heading", { name: "Media" });
    const drag = { dataTransfer: { types: [type], files: [] } };
    expect(fireEvent.dragEnter(header, drag)).toBe(true);
    expect(fireEvent.dragOver(header, drag)).toBe(true);
    expect(screen.queryByText("Drop images or videos here")).toBeNull();
    expect(fireEvent.drop(header, drag)).toBe(true);
    expect(upload).not.toHaveBeenCalled();
  });
});

describe("upload toolbar accessible names (regression: agent-driveability audit)", () => {
  // Both fields need names beyond this file's own `agentHandle(..., { label })`: a
  // `data-agent-label` attribute is invisible to a real screen reader or a generic browser agent.
  it("the file picker has a real accessible name, not just an agentHandle label", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    renderScreen();

    await screen.findByRole("heading", { name: "Media" });
    openUploadDialog();
    // `getByLabelText` (not `getByRole`): this jsdom/aria-query stack computes no ARIA role at all
    // for a bare `<input type="file">` (verified — it shows up under none of `getByRole`'s listed
    // groups), even though real browsers expose one. `getByLabelText` still resolves its `aria-label`
    // directly, which is what actually matters here: a real accessible name, reachable by a query
    // that only succeeds via a genuine label mechanism (never by reading the attribute string off
    // the markup).
    expect(screen.getByLabelText("File to upload")).toBeInTheDocument();
  });

  it("replaces browser chooser copy with the localized chooser and selected-file status", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    renderScreen();

    await screen.findByRole("heading", { name: "Media" });
    openUploadDialog();
    expect(screen.getByText("No file chosen")).toBeInTheDocument();
    expect(screen.getByText("Choose file")).toHaveAttribute("for", screen.getByLabelText("File to upload").id);

    fireEvent.change(screen.getByLabelText("File to upload"), {
      target: { files: [new File(["image"], "sunset.png", { type: "image/png" })] },
    });

    expect(screen.getByText("sunset.png")).toBeInTheDocument();
  });

  it("uploads the selected file bytes and trimmed alt, refreshes the grid, and clears the chooser", async () => {
    const user = userEvent.setup();
    const uploaded = { ...ACTIVE_ITEM, id: "media-new", title: "New Photo", slug: "new-photo" };
    let uploadedBody: unknown = null;
    let items = [ACTIVE_ITEM];
    const gridReads: string[] = [];
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/admin/v1/workspaces/workspace-local/media" && method === "POST") {
        uploadedBody = JSON.parse(String(init?.body));
        items = [uploaded, ...items];
        return Promise.resolve(jsonResponse({ media: uploaded }));
      }
      if (isGridUrl({ url }) && method === "GET") {
        gridReads.push(url);
        return Promise.resolve(jsonResponse(gridResponseBody({ url, media: items as AdminMedia[] })));
      }
      return Promise.reject(new Error(`unexpected ${method} ${url}`));
    });
    const { container } = renderScreen();
    await waitForCard(container, "Sunset Photo.png");
    const gridReadsBeforeUpload = gridReads.length;
    openUploadDialog();
    const fileInput = screen.getByLabelText("File to upload") as HTMLInputElement;
    await user.upload(fileInput, new File([new Uint8Array([0, 1, 2, 253, 254, 255])], "new.png", { type: "image/png" }));
    await user.type(screen.getByRole("textbox", { name: "Alt text (optional)" }), "  New photo alt  ");
    await user.click(screen.getByRole("button", { name: "Upload" }));

    await waitForCard(container, "New Photo.png");
    expect(uploadedBody).toEqual({ filename: "new.png", contentType: "image/png", dataBase64: "AAEC/f7/", alt: "New photo alt" });
    // The new card arrived through a re-read of the grid's page one, not a client-side insert.
    expect(gridReads.length).toBeGreaterThan(gridReadsBeforeUpload);
    expect(new URL(gridReads.at(-1)!, "http://localhost").searchParams.get("tab")).toBe("all");
    await waitFor(() => expect(fileInput.files).toHaveLength(0));
    expect(fileInput).toHaveValue("");
    expect(screen.getByText("No file chosen")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Alt text (optional)", hidden: true })).toHaveValue("");
    // Closes only after the successful upload.
    expect(document.querySelector(".media-upload-dialog")).not.toHaveAttribute("open");
  });

  it("the alt-text field has a real accessible name beyond its placeholder", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    renderScreen();

    await screen.findByRole("heading", { name: "Media" });
    openUploadDialog();
    expect(screen.getByRole("textbox", { name: "Alt text (optional)" })).toBeInTheDocument();
  });

  // 2026-09-07 (Agent H, following up on Agent F's flag): this `accept` list is a hand-copied
  // literal, same "kept in sync manually with the server list" pattern as
  // `FILE_HANDLER_ALLOWED_MIME_TYPES` (`apps/admin/src/features/posts/hooks/use-post-editor.hooks.ts`)
  // and `IMPORTABLE_CONTENT_TYPES` (`apps/website/src/features/media-import/fetch-image.ts`) — it had
  // drifted the same way theirs had: `video/mp4`/`video/webm` were added to the server's real ceiling
  // (`DEFAULT_ALLOWED_MIME_TYPES`, `@jini-ai/cms/media`'s `media-service.ts`) 2026-08-24 but never
  // mirrored into this upload `<input>`'s `accept` attribute or its handle label. Compare with the
  // server contract itself so future changes cannot silently drift again.
  it("the file picker's accept list matches DEFAULT_ALLOWED_MIME_TYPES minus audio types", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    renderScreen();

    await screen.findByRole("heading", { name: "Media" });
    openUploadDialog();
    const fileInput = screen.getByLabelText("File to upload");
    const accepted = new Set((fileInput.getAttribute("accept") ?? "").split(",").filter(Boolean));
    // audio excluded pending owner decision on audio uploads; text/vtt (caption files) is not a picture or a
    // movie, so it is not offered in the media picker (it was already missing before this pin was repaired).
    // `.mov`/`.m4v` are the extension spellings of the QuickTime/M4V types the server list already holds.
    const expected = new Set(
      [...DEFAULT_ALLOWED_MIME_TYPES].filter((mimeType) => !mimeType.startsWith("audio/") && mimeType !== "text/vtt"),
    );
    expected.add(".mov").add(".m4v");
    expect(accepted).toEqual(expected);
  });
});

describe("upload and import dialogs (owner item #9, 2026-10-13)", () => {
  it("shows two buttons with both dialogs closed until one is pressed", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const { container } = renderScreen();

    await screen.findByRole("heading", { name: "Media" });
    expect(screen.getByRole("button", { name: "Upload image or video" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import from URL" })).toBeInTheDocument();
    expect(document.querySelector(".media-upload-dialog")).not.toHaveAttribute("open");
    expect(document.querySelector(".jini-media-import-dialog")).not.toHaveAttribute("open");
  });

  it("opens Upload image focused on the file chooser, with Upload disabled until a file is chosen", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const { container } = renderScreen();

    await screen.findByRole("heading", { name: "Media" });
    openUploadDialog();
    expect(document.querySelector(".media-upload-dialog")).toHaveAttribute("open");
    expect(screen.getByLabelText("File to upload")).toHaveFocus();
    expect(screen.getByRole("button", { name: "Upload" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("File to upload"), { target: { files: [new File(["image"], "a.png", { type: "image/png" })] } });
    // Alt text is optional and never blocks.
    expect(screen.getByRole("button", { name: "Upload" })).toBeEnabled();
  });

  it("shows a refused upload inside the dialog and keeps it open with the chosen file", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (String(input).endsWith("/media") && method === "POST") return Promise.resolve(jsonResponse({ error: { message: "File too large" } }, 413));
      return Promise.resolve(jsonResponse(MEDIA_RESPONSE));
    });
    const { container } = renderScreen();
    await waitForCard(container, "Sunset Photo.png");
    openUploadDialog();
    await user.upload(screen.getByLabelText("File to upload") as HTMLInputElement, new File(["x"], "big.png", { type: "image/png" }));
    await user.click(screen.getByRole("button", { name: "Upload" }));

    const dialog = document.querySelector(".media-upload-dialog") as HTMLElement;
    expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
    expect(dialog).toHaveAttribute("open");
    expect(screen.getByText("big.png")).toBeInTheDocument();
    // Not duplicated in the page banner.
    expect(Array.from(container.querySelectorAll(".notice.error")).filter((el) => !dialog.contains(el))).toEqual([]);
  });
});

describe("empty state", () => {
  it("renders a real .card/.empty-state instead of an empty grid", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse({ media: [] })) }]));
    renderScreen();

    expect(await screen.findByText("No media uploaded yet.")).toBeInTheDocument();
  });
});

describe("preview fallback chain", () => {
  it("renders <img> first, using api.mediaOriginalUrl and a real alt", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const { container } = renderScreen();

    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    const img = card.querySelector("img");
    expect(img).toBeInTheDocument();
    expect(img).toHaveAttribute("src", mediaApi.mediaOriginalUrl({ id: "media-1" }));
    expect(img).toHaveAttribute("alt", "A sunset over the ocean");
    expect(img).toHaveAttribute("loading", "lazy");
  });

  it("falls back from image alt text to the title when alt is blank", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const { container } = renderScreen({ tabId: "trash" });

    const card = cardFor(await waitForCard(container, "Trashed Clip.mp4"), "Trashed Clip.mp4");
    const img = card.querySelector("img");
    expect(img).toHaveAttribute("alt", "Trashed Clip");
  });

  // why: a grid card's video has no `controls` since the 2026-10-29 grid design (a still frame that
  // opens the lightbox, where it plays); `media-grid-fit.unit.test.tsx` covers that card shape.
  it("swaps to <video> (same src, no controls in the card, no autoplay) when the image probe fails", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const { container } = renderScreen();

    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    const img = card.querySelector("img")!;
    fireEvent.error(img);

    await waitFor(() => {
      const video = card.querySelector("video");
      expect(video).toBeInTheDocument();
      expect(video).toHaveAttribute("src", mediaApi.mediaOriginalUrl({ id: "media-1" }));
      expect(video).not.toHaveAttribute("controls");
      expect(video).not.toHaveAttribute("autoplay");
      expect(card.querySelector("img")).not.toBeInTheDocument();
    });
  });

  it("falls back to an informative placeholder — not a blank box — when both the image and video probes fail, and still offers the file via the same byte-route URL", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const { container } = renderScreen();

    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    // Drives the FULL chain — image fails, confirm it actually became a <video> (not stuck
    // "loading"), THEN fail that too — rather than jumping straight to asserting the end state,
    // since a fallback chain whose middle link never fires would otherwise look identical to one
    // that works.
    fireEvent.error(card.querySelector("img")!);
    await waitFor(() => expect(card.querySelector("video")).toBeInTheDocument());
    fireEvent.error(card.querySelector("video")!);

    await waitFor(() => {
      expect(card.querySelector("video")).not.toBeInTheDocument();
      expect(card.querySelector("img")).not.toBeInTheDocument();
      expect(within(card).getByText("Preview not available")).toBeInTheDocument();
    });
    const downloadLink = within(card).getByRole("link", { name: /download original/i });
    expect(downloadLink).toHaveAttribute("href", mediaApi.mediaOriginalUrl({ id: "media-1" }));
  });
});

/**
 * `MediaLightbox` — a single shared `<dialog>` for the whole grid (see that component's own doc
 * comment in `Media.tsx`), opened per card via `MediaPreview`'s corner "view larger" trigger.
 * Because it is ONE instance rather than one per card, the collision `ConfirmDialog`'s own test
 * suite pins (two *simultaneously mounted* dialogs both reachable via `getElementById`, see
 * `ConfirmDialog.unit.test.tsx`'s "multiple instances" describe block) cannot occur here the same
 * way — there is only ever one `<dialog class="media-lightbox">` in the DOM. The equivalent risk
 * for a shared instance is temporal, not simultaneous: opening item B after item A must actually
 * re-target the label, not leave `aria-labelledby` resolving to a stale heading. The "single shared
 * instance" describe block below is this suite's version of that regression pin.
 */
describe("lightbox", () => {
  it("opens via the expand trigger, and aria-labelledby resolves to a heading with the item's own title", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");

    const dialog = document.querySelector("dialog.media-lightbox")!;
    expect(dialog.hasAttribute("open")).toBe(false);

    await user.click(within(card).getByRole("button", { name: /view "sunset photo" larger/i }));

    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(true));
    const labelledbyId = dialog.getAttribute("aria-labelledby")!;
    expect(labelledbyId).not.toBe("");
    expect(document.getElementById(labelledbyId)).toBe(
      within(dialog as HTMLElement).getByRole("heading", { name: "Sunset Photo" })
    );
  });

  it("renders the SAME MediaPreview fallback chain as the grid card (same src, same image-to-video fallback), not a reimplementation", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    await user.click(within(card).getByRole("button", { name: /view "sunset photo" larger/i }));

    const dialog = document.querySelector("dialog.media-lightbox")! as HTMLElement;
    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(true));

    const lightboxImg = dialog.querySelector(".media-lightbox-media img")!;
    expect(lightboxImg).toHaveAttribute("src", mediaApi.mediaOriginalUrl({ id: "media-1" }));

    fireEvent.error(lightboxImg);
    await waitFor(() => {
      expect(dialog.querySelector(".media-lightbox-media video")).toHaveAttribute(
        "src",
        mediaApi.mediaOriginalUrl({ id: "media-1" })
      );
    });
  });

  /**
   * Regression: the lightbox is ONE shared `MediaPreview` instance at a fixed tree position, and
   * `useMediaPreview`'s `stage` is component state with no reset-on-`item` effect. Without a
   * changing `key`, navigating from an asset that fell through to `"unsupported"` to a perfectly
   * good image kept the placeholder — the previous asset's fallback verdict applied to the next
   * one. Grid cards never showed this because each card owns its own instance.
   */
  it("resets the image/video/placeholder fallback chain when navigating to the next asset, instead of carrying the previous asset's verdict across", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(TWO_ACTIVE_RESPONSE)) }]));
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    await user.click(within(card).getByRole("button", { name: /view "sunset photo" larger/i }));

    const dialog = document.querySelector("dialog.media-lightbox")! as HTMLElement;
    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(true));

    // Drive asset 1 all the way down the chain: image fails, then video fails.
    fireEvent.error(dialog.querySelector(".media-lightbox-media img")!);
    await waitFor(() => expect(dialog.querySelector(".media-lightbox-media video")).not.toBeNull());
    fireEvent.error(dialog.querySelector(".media-lightbox-media video")!);
    await waitFor(() => expect(dialog.querySelector(".media-lightbox-media .media-card-placeholder")).not.toBeNull());

    fireEvent.keyDown(dialog, { key: "ArrowRight" });

    await waitFor(() => {
      expect(dialog.querySelector(".media-lightbox-media img")).toHaveAttribute("src", mediaApi.mediaOriginalUrl({ id: "media-2" }));
    });
    expect(dialog.querySelector(".media-lightbox-media .media-card-placeholder")).toBeNull();
  });

  it("the native cancel event (what a real browser fires on Escape) closes the dialog and returns focus to the card's expand trigger", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    const expandButton = within(card).getByRole("button", { name: /view "sunset photo" larger/i });

    await user.click(expandButton);
    const dialog = document.querySelector("dialog.media-lightbox")!;
    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(true));

    fireEvent(dialog, new Event("cancel", { cancelable: true }));

    expect(dialog.hasAttribute("open")).toBe(false);
    expect(expandButton).toHaveFocus();
  });

  it("calls onCancel-equivalent (closes) when the click lands on the dialog element itself (the backdrop area), not on dialog content", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    await user.click(within(card).getByRole("button", { name: /view "sunset photo" larger/i }));

    const dialog = document.querySelector("dialog.media-lightbox")!;
    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(true));

    fireEvent.click(within(dialog as HTMLElement).getByRole("heading", { name: "Sunset Photo" }));
    expect(dialog.hasAttribute("open")).toBe(true);

    fireEvent.click(dialog);
    expect(dialog.hasAttribute("open")).toBe(false);
  });

  it("ArrowRight/ArrowLeft navigate between assets and update the counter, clamping at the last item rather than wrapping", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(TWO_ACTIVE_RESPONSE)) }]));
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    await user.click(within(card).getByRole("button", { name: /view "sunset photo" larger/i }));

    const dialog = document.querySelector("dialog.media-lightbox")! as HTMLElement;
    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(true));
    expect(within(dialog).getByText("1 / 2")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Close" })).toHaveFocus();

    await user.keyboard("{ArrowRight}");
    expect(within(dialog).getByRole("heading", { name: "Trashed Clip" })).toBeInTheDocument();
    expect(within(dialog).getByText("2 / 2")).toBeInTheDocument();

    // Past the last item: stays put rather than wrapping to the first.
    await user.keyboard("{ArrowRight}");
    expect(within(dialog).getByRole("heading", { name: "Trashed Clip" })).toBeInTheDocument();
    expect(within(dialog).getByText("2 / 2")).toBeInTheDocument();

    await user.keyboard("{ArrowLeft}");
    expect(within(dialog).getByRole("heading", { name: "Sunset Photo" })).toBeInTheDocument();
    expect(within(dialog).getByText("1 / 2")).toBeInTheDocument();
    await user.keyboard("{ArrowLeft}");
    expect(within(dialog).getByText("1 / 2")).toBeInTheDocument();
  });

  it("omits the expand trigger once an asset resolves as unsupported — nothing larger to show than the existing placeholder", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");

    fireEvent.error(card.querySelector("img")!);
    await waitFor(() => expect(card.querySelector("video")).toBeInTheDocument());
    fireEvent.error(card.querySelector("video")!);
    await waitFor(() => expect(within(card).getByText("Preview not available")).toBeInTheDocument());

    expect(within(card).queryByRole("button", { name: /view .* larger/i })).not.toBeInTheDocument();
  });

  /**
   * Regression pin for the shared-instance design: proves the grid mounts exactly ONE
   * `.media-lightbox` dialog for multiple cards (not one per card), and that re-opening it for a
   * DIFFERENT item correctly re-targets `aria-labelledby` to that item's own heading rather than
   * leaving it resolved to whichever item opened the dialog first. See this file's own header
   * comment above for why this is the shared-instance analogue of `ConfirmDialog`'s
   * simultaneous-instances regression test.
   */
  describe("single shared instance (not one dialog per card)", () => {
    it("mounts exactly one .media-lightbox for a multi-card grid, and re-targets its label when a different card's trigger opens it", async () => {
      const user = userEvent.setup();
      fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(TWO_ACTIVE_RESPONSE)) }]));
      const { container } = renderScreen();
      await waitForCard(container, "Sunset Photo.png");
      await waitForCard(container, "Trashed Clip.mp4");

      expect(document.querySelectorAll("dialog.media-lightbox")).toHaveLength(1);

      const card1 = cardFor(container, "Sunset Photo.png");
      await user.click(within(card1).getByRole("button", { name: /view "sunset photo" larger/i }));
      const dialog = document.querySelector("dialog.media-lightbox")!;
      await waitFor(() => expect(dialog.hasAttribute("open")).toBe(true));
      expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)).toHaveTextContent("Sunset Photo");

      fireEvent(dialog, new Event("cancel", { cancelable: true }));
      await waitFor(() => expect(dialog.hasAttribute("open")).toBe(false));

      const card2 = cardFor(container, "Trashed Clip.mp4");
      await user.click(within(card2).getByRole("button", { name: /view "trashed clip" larger/i }));
      await waitFor(() => expect(dialog.hasAttribute("open")).toBe(true));

      expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)).toHaveTextContent("Trashed Clip");
      expect(document.querySelectorAll("dialog.media-lightbox")).toHaveLength(1);
    });
  });
});

describe("row actions via RowMenu", () => {
  it("an active item's menu offers Trash (not Delete permanently), and selecting it POSTs to .../trash with no confirm dialog", async () => {
    const user = userEvent.setup();
    let trashCalled = false;
    fetchMock.mockImplementation(
      routeFetch([
        { match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) },
        {
          match: "/media/media-1/trash",
          method: "POST",
          handler: () => {
            trashCalled = true;
            return Promise.resolve(jsonResponse({ media: { ...ACTIVE_ITEM, status: "trashed" } }));
          },
        },
      ])
    );
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");

    await user.click(within(card).getByRole("button", { name: /actions for "sunset photo"/i }));
    expect(screen.queryByRole("menuitem", { name: /delete permanently/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Trash" }));

    await waitFor(() => expect(trashCalled).toBe(true));
    // `ConfirmDialog` stays mounted unconditionally (its own doc comment explains why), so its
    // content is always in the DOM — the thing to assert is that it never *opened* for the
    // reversible trash step, i.e. the native `<dialog>` never gained the `open` attribute.
    const dialog = document.querySelector("dialog.confirm-dialog");
    expect(dialog?.hasAttribute("open")).toBe(false);
  });

  it("a trashed item's menu offers Delete permanently, which opens ConfirmDialog rather than deleting immediately", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const { container } = renderScreen({ tabId: "trash" });
    const card = cardFor(await waitForCard(container, "Trashed Clip.mp4"), "Trashed Clip.mp4");

    await user.click(within(card).getByRole("button", { name: /actions for "trashed clip"/i }));
    expect(screen.queryByRole("menuitem", { name: "Trash" })).not.toBeInTheDocument();

    // `ConfirmDialog` is mounted unconditionally, so its title text exists in the DOM even while
    // closed (see the sibling "no confirm for trash" test) — the real signal that selecting this
    // item opened it is the native `<dialog>` gaining the `open` attribute.
    const dialog = document.querySelector("dialog.confirm-dialog")!;
    expect(dialog.hasAttribute("open")).toBe(false);
    await user.click(screen.getByRole("menuitem", { name: /delete permanently/i }));

    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(true));
    expect(screen.getByText(/permanently delete "trashed clip".*cannot be undone/i)).toBeInTheDocument();
  });

  it("confirming the purge dialog DELETEs the asset", async () => {
    const user = userEvent.setup();
    let deleteCalled = false;
    fetchMock.mockImplementation(
      routeFetch([
        { match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) },
        {
          match: "/media/media-2",
          method: "DELETE",
          handler: () => {
            deleteCalled = true;
            return Promise.resolve(jsonResponse({ purged: true }));
          },
        },
      ])
    );
    const { container } = renderScreen({ tabId: "trash" });
    const card = cardFor(await waitForCard(container, "Trashed Clip.mp4"), "Trashed Clip.mp4");

    await user.click(within(card).getByRole("button", { name: /actions for "trashed clip"/i }));
    await user.click(screen.getByRole("menuitem", { name: /delete permanently/i }));
    await screen.findByText("Delete permanently?");

    await user.click(screen.getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(deleteCalled).toBe(true));
  });

  it("canceling the purge dialog sends no DELETE and closes the dialog", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const { container } = renderScreen({ tabId: "trash" });
    const card = cardFor(await waitForCard(container, "Trashed Clip.mp4"), "Trashed Clip.mp4");

    await user.click(within(card).getByRole("button", { name: /actions for "trashed clip"/i }));
    await user.click(screen.getByRole("menuitem", { name: /delete permanently/i }));
    const dialog = document.querySelector("dialog.confirm-dialog")!;
    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(true));

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(dialog.hasAttribute("open")).toBe(false);
    const deleteCalls = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "DELETE");
    expect(deleteCalls).toHaveLength(0);
  });
});

describe("metadata edit stays a partial patch", () => {
  it("editing only the alt field sends {alt: ...} and nothing else", async () => {
    const user = userEvent.setup();
    let patchBody: unknown = null;
    // `routeFetch`'s handlers don't receive `init`, so this one test reads `fetch`'s body directly
    // rather than through that helper — the point is asserting the exact PATCH payload, not routing.
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH" && url.includes("/media/media-1")) {
        patchBody = JSON.parse(String(init?.body));
        return Promise.resolve(jsonResponse({ media: ACTIVE_ITEM }));
      }
      if (url.includes("/media")) return Promise.resolve(jsonResponse(MEDIA_RESPONSE));
      return Promise.reject(new Error(`unexpected ${method} ${url}`));
    });

    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");

    await user.click(within(card).getByRole("button", { name: /actions for "sunset photo"/i }));
    await user.click(screen.getByRole("menuitem", { name: /edit metadata/i }));

    const altInput = await screen.findByLabelText("Alt");
    await user.clear(altInput);
    await user.type(altInput, "Updated alt text");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(patchBody).toEqual({ alt: "Updated alt text" }));
  });

  it("setting width/height sends {width, height} as numbers; leaving them blank sends nothing (native size)", async () => {
    const user = userEvent.setup();
    let patchBody: unknown = null;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH" && url.includes("/media/media-1")) {
        patchBody = JSON.parse(String(init?.body));
        return Promise.resolve(jsonResponse({ media: ACTIVE_ITEM }));
      }
      if (url.includes("/media")) return Promise.resolve(jsonResponse(MEDIA_RESPONSE));
      return Promise.reject(new Error(`unexpected ${method} ${url}`));
    });

    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");

    await user.click(within(card).getByRole("button", { name: /actions for "sunset photo"/i }));
    await user.click(screen.getByRole("menuitem", { name: /edit metadata/i }));

    const widthInput = await screen.findByLabelText("Width (px)");
    const heightInput = await screen.findByLabelText("Height (px)");
    // Both start blank (ACTIVE_ITEM.width/height are `null`, the "native size" default).
    expect(widthInput).toHaveValue(null);
    expect(heightInput).toHaveValue(null);

    await user.type(widthInput, "800");
    await user.type(heightInput, "450");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(patchBody).toEqual({ width: 800, height: 450 }));
  });

  it("clearing existing width and height sends null for native size", async () => {
    const user = userEvent.setup();
    const sizedItem = { ...ACTIVE_ITEM, width: 800, height: 450 };
    let patchBody: unknown = null;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH" && url.includes("/media/media-1")) {
        patchBody = JSON.parse(String(init?.body));
        return Promise.resolve(jsonResponse({ media: ACTIVE_ITEM }));
      }
      if (method === "GET" && url.includes("/media")) return Promise.resolve(jsonResponse({ media: [sizedItem] }));
      return Promise.reject(new Error(`unexpected ${method} ${url}`));
    });
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    await user.click(within(card).getByRole("button", { name: /actions for "sunset photo"/i }));
    await user.click(screen.getByRole("menuitem", { name: /edit metadata/i }));
    await user.clear(await screen.findByLabelText("Width (px)"));
    await user.clear(screen.getByLabelText("Height (px)"));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patchBody).toEqual({ width: null, height: null }));
  });
});

/**
 * Regression pin for the 2026-08-12 audit round 2 blocker F1 (domain 4 — writing to the wrong
 * record): `<EditMediaPanel>` used to render with no `key`, so switching the edit target from item
 * A directly to item B (`toggleEditing`'s `A id -> B id` transition — see `use-media.hooks.ts`'s
 * `toggleEditing`, which only passes through `null` when re-clicking the SAME row) re-rendered the
 * SAME component instance instead of remounting it. `useEditMediaPanel` seeds `draft` inside a
 * `useState` initializer, which React runs once per mount and never again — so `draft` stayed bound
 * to A's (possibly edited, unsaved) values while `item` became B, and `save()` PATCHed B's id with
 * A's stale field values. Two ordinary clicks, no race, no adversarial input.
 *
 * Fixed by `key={editingItem.id}` on `<EditMediaPanel>` in `Media.tsx`, forcing a remount (and a
 * fresh `useState` seed from the NEW item) whenever the edit target's id changes.
 */
describe("switching edit target between items (regression: stale draft overwrite, audit F1)", () => {
  const ITEM_ALPHA = {
    id: "media-alpha",
    workspaceId: "workspace-local",
    title: "Alpha Original Title",
    slug: "alpha-original-title",
    alt: "Alpha Alt",
    caption: "Alpha Caption",
    credit: "Alpha Credit",
    sha256: "alpha-sha",
    status: "active",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    version: 1,
    width: null,
    height: null,
    cssClass: null,
  };
  const ITEM_BETA = {
    id: "media-beta",
    workspaceId: "workspace-local",
    title: "Beta Original Title",
    slug: "beta-original-title",
    alt: "Beta Alt",
    caption: "Beta Caption",
    credit: "Beta Credit",
    sha256: "beta-sha",
    status: "active",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    version: 1,
    width: null,
    height: null,
    cssClass: null,
  };
  const TWO_ITEM_RESPONSE = { media: [ITEM_ALPHA, ITEM_BETA] };

  it("shows B's own values (not A's stale draft) after an unsaved A->B switch, and PATCHes only what was actually changed on B", async () => {
    const user = userEvent.setup();
    let patchedUrl: string | null = null;
    let patchBody: unknown = null;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH") {
        patchedUrl = url;
        patchBody = JSON.parse(String(init?.body));
        return Promise.resolve(jsonResponse({ media: ITEM_BETA }));
      }
      if (url.includes("/media")) return Promise.resolve(jsonResponse(TWO_ITEM_RESPONSE));
      return Promise.reject(new Error(`unexpected ${method} ${url}`));
    });

    const { container } = renderScreen();
    const cardAlpha = cardFor(await waitForCard(container, "Alpha Original Title"), "Alpha Original Title");

    // Open A's edit panel and change its title — WITHOUT saving. This is the divergence that makes
    // a stale draft distinguishable from a fresh one.
    await user.click(within(cardAlpha).getByRole("button", { name: /actions for "alpha original title"/i }));
    await user.click(screen.getByRole("menuitem", { name: /edit metadata/i }));
    const titleInputA = await screen.findByLabelText("Title");
    expect(titleInputA).toHaveValue("Alpha Original Title");
    await user.clear(titleInputA);
    await user.type(titleInputA, "Changed Alpha Title");

    // Switch the edit target DIRECTLY to B through the row menu's "Edit metadata" action (the same
    // `toggleEditing` path the UI drives) — A's panel is never closed/saved first, so this is the
    // A-id -> B-id transition `toggleEditing` takes without ever passing through `null`.
    const cardBeta = cardFor(container, "Beta Original Title");
    await user.click(within(cardBeta).getByRole("button", { name: /actions for "beta original title"/i }));
    await user.click(screen.getByRole("menuitem", { name: /edit metadata/i }));

    // The panel must now be editing B, seeded from B's OWN values — not A's stale/changed draft.
    expect(await screen.findByRole("heading", { name: /editing "beta original title"/i })).toBeInTheDocument();
    const titleInputB = screen.getByLabelText("Title");
    await waitFor(() => expect(titleInputB).toHaveValue("Beta Original Title"));
    expect(screen.getByLabelText("Alt")).toHaveValue("Beta Alt");
    expect(screen.getByLabelText("Caption")).toHaveValue("Beta Caption");
    expect(screen.getByLabelText("Credit")).toHaveValue("Beta Credit");

    // Change ONE field on B (a different field than the one changed on A) and save.
    const creditInputB = screen.getByLabelText("Credit");
    await user.clear(creditInputB);
    await user.type(creditInputB, "Changed Beta Credit");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(patchBody).not.toBeNull());
    expect(patchedUrl).toContain("/media/media-beta");
    // The whole point of the regression: B's patch is derived from B's own values only. A stale
    // instance would additionally carry A's changed title (and A's original alt/caption/credit,
    // since the whole draft object stayed bound to A) into this same payload.
    expect(patchBody).toEqual({ credit: "Changed Beta Credit" });
    expect(JSON.stringify(patchBody)).not.toContain("Alpha");
  });
});

/**
 * `EditMediaPanel` — slug field (owner-directed, 2026-09-07). Leona's design: `slug` is a SEPARATE
 * field from `title` — auto-derived at upload, then edited deliberately, and never recomputed by a
 * title-only rename. Uniqueness is enforced server-side (409); this suite proves the field renders
 * pre-filled, saves independently of title, and surfaces a 409 conflict through the same error
 * banner every other save failure uses.
 */
describe("EditMediaPanel — slug field", () => {
  async function openEditPanel() {
    const user = userEvent.setup();
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    await user.click(within(card).getByRole("button", { name: /actions for "sunset photo"/i }));
    await user.click(screen.getByRole("menuitem", { name: /edit metadata/i }));
    await screen.findByRole("heading", { name: /editing "sunset photo"/i });
    return user;
  }

  it("renders pre-filled with the item's current slug, as its own field distinct from Title", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    await openEditPanel();

    expect(screen.getByLabelText("Title")).toHaveValue("Sunset Photo");
    expect(screen.getByLabelText("Slug")).toHaveValue("sunset-photo");
  });

  it("editing the slug alone PATCHes only slug, leaving title untouched in the payload", async () => {
    let patchBody: unknown = null;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH" && url.includes("/media/media-1")) {
        patchBody = JSON.parse(String(init?.body));
        return Promise.resolve(jsonResponse({ media: { ...ACTIVE_ITEM, slug: "renamed-slug" } }));
      }
      if (url.includes("/media")) return Promise.resolve(jsonResponse(MEDIA_RESPONSE));
      return Promise.reject(new Error(`unexpected ${method} ${url}`));
    });
    const user = await openEditPanel();
    const slugInput = screen.getByLabelText("Slug");
    await user.clear(slugInput);
    await user.type(slugInput, "renamed-slug");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(patchBody).not.toBeNull());
    expect(patchBody).toEqual({ slug: "renamed-slug" });
  });

  it("renaming ONLY the title leaves slug out of the patch entirely — slug is not recomputed from title", async () => {
    let patchBody: unknown = null;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH" && url.includes("/media/media-1")) {
        patchBody = JSON.parse(String(init?.body));
        return Promise.resolve(jsonResponse({ media: { ...ACTIVE_ITEM, title: "A Whole New Title" } }));
      }
      if (url.includes("/media")) return Promise.resolve(jsonResponse(MEDIA_RESPONSE));
      return Promise.reject(new Error(`unexpected ${method} ${url}`));
    });
    const user = await openEditPanel();
    const titleInput = screen.getByLabelText("Title");
    await user.clear(titleInput);
    await user.type(titleInput, "A Whole New Title");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(patchBody).not.toBeNull());
    expect(patchBody).toEqual({ title: "A Whole New Title" });
  });

  it("a 409 slug conflict from the server surfaces through the same save-error banner other failures use, naming the conflict", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH" && url.includes("/media/media-1")) {
        return Promise.resolve(jsonResponse({ error: "slug 'taken-slug' is already used by another media asset in this workspace" }, 409));
      }
      if (url.includes("/media")) return Promise.resolve(jsonResponse(MEDIA_RESPONSE));
      return Promise.reject(new Error(`unexpected ${method} ${url}`));
    });
    const user = await openEditPanel();
    const slugInput = screen.getByLabelText("Slug");
    await user.clear(slugInput);
    await user.type(slugInput, "taken-slug");
    await user.click(screen.getByRole("button", { name: "Save" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("slug 'taken-slug' is already used by another media asset in this workspace");
  });
});

/**
 * `EditMediaPanel` — HTML attributes field (2026-09-07). The load-bearing regression this pins:
 * an earlier version of this field gated `save()` on the client-side allowlist check, so an
 * invalid HTML-attributes draft silently blocked saving every OTHER field too (title, alt,
 * caption, credit, cssClass — none of which have anything to do with this field). Reverted as
 * `a7cce060`; see `use-edit-media-panel.hooks.ts`'s own header for the full incident. These tests
 * prove that regression cannot recur: a live, visible hint is fine, a save-blocking gate is not.
 */
describe("EditMediaPanel — HTML attributes field", () => {
  async function openEditPanel() {
    const user = userEvent.setup();
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    await user.click(within(card).getByRole("button", { name: /actions for "sunset photo"/i }));
    await user.click(screen.getByRole("menuitem", { name: /edit metadata/i }));
    await screen.findByRole("heading", { name: /editing "sunset photo"/i });
    return user;
  }

  it("a valid value PATCHes htmlAttributes verbatim — proves the client actually sends the field, not just that the server would accept it", async () => {
    let patchBody: unknown = null;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH" && url.includes("/media/media-1")) {
        patchBody = JSON.parse(String(init?.body));
        return Promise.resolve(jsonResponse({ media: { ...ACTIVE_ITEM, htmlAttributes: 'data-motion="fade-in"' } }));
      }
      if (url.includes("/media")) return Promise.resolve(jsonResponse(MEDIA_RESPONSE));
      return Promise.reject(new Error(`unexpected ${method} ${url}`));
    });
    const user = await openEditPanel();
    await user.type(screen.getByLabelText("HTML attributes (optional)"), 'data-motion="fade-in"');
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(patchBody).not.toBeNull());
    expect(patchBody).toEqual({ htmlAttributes: 'data-motion="fade-in"' });
  });

  it("an on* handler shows a live, specific error naming it, but does NOT disable Save (regression pin for a7cce060)", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const user = await openEditPanel();
    const saveButton = screen.getByRole("button", { name: "Save" });
    expect(saveButton).not.toBeDisabled();

    await user.type(screen.getByLabelText("HTML attributes (optional)"), 'onerror="alert(1)"');

    expect(await screen.findByText(/onerror/i)).toBeInTheDocument();
    expect(saveButton).not.toBeDisabled();
  });

  it("clicking Save while HTML-attributes is invalid still sends the patch — the exact a7cce060 regression, corrected: the OLD code returned from save() before this request was ever attempted", async () => {
    let patchBody: unknown = null;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH" && url.includes("/media/media-1")) {
        patchBody = JSON.parse(String(init?.body));
        return Promise.resolve(jsonResponse({ media: { ...ACTIVE_ITEM, title: "A Whole New Title" } }, 400));
      }
      if (url.includes("/media")) return Promise.resolve(jsonResponse(MEDIA_RESPONSE));
      return Promise.reject(new Error(`unexpected ${method} ${url}`));
    });
    const user = await openEditPanel();
    // Leave the HTML-attributes field invalid (an on* handler) while ALSO changing title. Under the
    // reverted bug, `save()` returned before `diffMediaMetadata` ever ran, so NO request would ever
    // reach `fetch` at all and `patchBody` would stay `null` forever, regardless of the mocked
    // response below — this is a real fetch, not a stub the test drives directly.
    await user.type(screen.getByLabelText("HTML attributes (optional)"), 'onerror="alert(1)"');
    await screen.findByText(/onerror/i);
    const titleInput = screen.getByLabelText("Title");
    await user.clear(titleInput);
    await user.type(titleInput, "A Whole New Title");
    await user.click(screen.getByRole("button", { name: "Save" }));

    // `diffMediaMetadata` is a diff, not a validator (see `rules.ts`'s own doc) — a genuinely dirty,
    // genuinely invalid `htmlAttributes` legitimately rides along in the same atomic patch as the
    // title change; the mocked 400 above stands in for the real server then rejecting the whole call
    // (Jini's `updateMediaMetadata` writes nothing on a rejection, title included). What matters here
    // is narrower and load-bearing on its own: the request was actually SENT.
    await waitFor(() => expect(patchBody).not.toBeNull());
    expect(patchBody).toEqual({ title: "A Whole New Title", htmlAttributes: 'onerror="alert(1)"' });
  });

  it("displays the server's full 400 rejection for a value the client-side check accepts", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH" && url.includes("/media/media-1")) {
        return Promise.resolve(jsonResponse({ error: "media.htmlAttributes: 'data-motion' is not an allowed HTML attribute." }, 400));
      }
      if (url.includes("/media")) return Promise.resolve(jsonResponse(MEDIA_RESPONSE));
      return Promise.reject(new Error(`unexpected ${method} ${url}`));
    });
    const user = await openEditPanel();
    // A value THIS form's own allowlist accepts cleanly (no live hint appears) — the mocked 400
    // below stands in for the server's INDEPENDENT copy of the allowlist rejecting it anyway
    // (@jini-ai/cms/media's own `html-attributes.ts`, not this file's `rules.ts`), which is exactly
    // the scenario a client-only check could never catch on its own.
    await user.type(screen.getByLabelText("HTML attributes (optional)"), 'data-motion="fade-in"');
    await user.click(screen.getByRole("button", { name: "Save" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("media.htmlAttributes: 'data-motion' is not an allowed HTML attribute.");
  });
});

/**
 * `EditMediaModal` — owner ask (2026-09-07): the metadata edit form is now reachable from an eye
 * icon on the card, presented as a modal, instead of an inline panel pushing the grid down. Pins
 * two things: the eye icon actually opens the same form the row menu already did (not a second,
 * divergent UI), and it renders inside a `<dialog>` (not the old inline `.card`).
 */
describe("EditMediaModal — eye-icon trigger", () => {
  it.each(["plugin-api-key", null])("shows read-only creation attribution (%s) in the edit dialog", async (createdBy) => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse({
      media: [{ ...ACTIVE_ITEM, createdBy }],
    })) }]));
    const user = userEvent.setup();
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    await user.click(within(card).getByRole("button", { name: /edit "sunset photo"/i }));
    const dialog = document.querySelector("dialog.media-edit-dialog")! as HTMLElement;
    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(true));
    expect(within(dialog).getByText("Created by")).toBeInTheDocument();
    expect(within(dialog).getByText(createdBy ?? "Unknown")).toBeInTheDocument();
    expect(within(dialog).queryByRole("textbox", { name: "Created by" })).not.toBeInTheDocument();
  });
  it("names the creator by username when the users list knows the principal", async () => {
    fetchMock.mockImplementation(routeFetch([
      { match: "/users", handler: () => Promise.resolve(jsonResponse({ users: [{ principalId: "owner-principal", username: "leona" }] })) },
      { match: "/media", handler: () => Promise.resolve(jsonResponse({ media: [{ ...ACTIVE_ITEM, createdBy: "owner-principal" }] })) },
    ]));
    const user = userEvent.setup();
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    await user.click(within(card).getByRole("button", { name: /edit "sunset photo"/i }));
    const dialog = document.querySelector("dialog.media-edit-dialog")! as HTMLElement;
    expect(await within(dialog).findByText("leona")).toBeInTheDocument();
    expect(within(dialog).queryByText("owner-principal")).not.toBeInTheDocument();
  });
  it("the card's eye icon opens the SAME edit form the row menu's 'Edit metadata' opens, inside a <dialog>", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const user = userEvent.setup();
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");

    const dialog = document.querySelector("dialog.media-edit-dialog")!;
    expect(dialog.hasAttribute("open")).toBe(false);

    await user.click(within(card).getByRole("button", { name: /edit "sunset photo"/i }));

    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(true));
    expect(within(dialog as HTMLElement).getByRole("heading", { name: /editing "sunset photo"/i })).toBeInTheDocument();
    expect(within(dialog as HTMLElement).getByLabelText("Title")).toHaveValue("Sunset Photo");
  });

  it("a phone card's title opens its metadata dialog and its row menu remains independent", async () => {
    const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      matches: query === "(max-width: 640px)", media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    try {
      fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
      const user = userEvent.setup();
      const { container } = renderScreen();
      const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
      const dialog = document.querySelector("dialog.media-edit-dialog") as HTMLElement;
      await user.click(within(card).getByRole("button", { name: 'Actions for "Sunset Photo"' }));
      expect(dialog.hasAttribute("open")).toBe(false);
      await user.keyboard("{Escape}");
      await user.click(within(card).getByRole("button", { name: "Edit metadata: Sunset Photo.png" }));
      await waitFor(() => expect(dialog.hasAttribute("open")).toBe(true));
      expect(within(dialog).getByLabelText("Title")).toHaveValue("Sunset Photo");
      expect(within(dialog).getByRole("heading", { name: 'Editing "Sunset Photo"' }).textContent).toBe('Editing "Sunset Photo"');
      expect(document.querySelector("dialog.media-lightbox")?.hasAttribute("open")).toBe(false);
    } finally {
      matchMedia.mockRestore();
    }
  });

  it("opens the desktop title tooltip without opening metadata, retaining the eye action", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const user = userEvent.setup();
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    expect(within(card).queryByRole("button", { name: "Edit metadata: Sunset Photo.png" })).toBeNull();
    const titleTrigger = within(card).getByRole("button", { name: "Sunset Photo.png" });
    expect(titleTrigger).toHaveAttribute("aria-expanded", "false");
    await user.click(titleTrigger);
    expect(titleTrigger).toHaveAttribute("aria-expanded", "true");
    expect(document.querySelector(".jini-ui-info-tip-bubble")).toHaveTextContent("Sunset Photo.png");
    expect(document.querySelector("dialog.media-edit-dialog")?.hasAttribute("open")).toBe(false);
    await user.keyboard("{Escape}");
    expect(titleTrigger).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(".jini-ui-info-tip-bubble")).toBeNull();
    expect(document.querySelector("dialog.media-edit-dialog")?.hasAttribute("open")).toBe(false);
    expect(within(card).getByRole("button", { name: 'Edit "Sunset Photo"' })).toBeInTheDocument();
  });

  it("is a single shared <dialog>, not one per card", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    renderScreen();
    await waitForCard(document.body, "Sunset Photo.png");

    expect(document.querySelectorAll("dialog.media-edit-dialog")).toHaveLength(1);
  });
});

/** Waits for the grid to have finished its initial load (the card for `title` exists), then
 *  returns the container for `cardFor` to re-scope against. */
/** Every card's displayed file name, in grid order. */
function cardTitles(): string[] {
  return Array.from(document.querySelectorAll(".media-card-title")).map((el) => el.textContent ?? "");
}

async function waitForCard(container: HTMLElement, title: string): Promise<HTMLElement> {
  await waitFor(() => {
    const found = Array.from(container.querySelectorAll(".media-card-title")).some((el) => el.textContent === title);
    expect(found).toBe(true);
  });
  return container;
}

describe("tab bar — useMediaTabsHook injection seam", () => {
  it("renders the tab the injected hook reports, proving the default isn't hardcoded", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    // The real `useMediaTabs` can only ever start on "all" — landing already filtered to the
    // trash tab on first render is a value the real hook cannot produce, so seeing only the
    // trashed fixture here proves this seam is wired to the injected hook, not calling
    // `useMediaTabs()` directly.
    renderScreen({ hooks: { ...requiredMediaHooks, useMediaTabsHook: () => ({ activeTab: "trash", setActiveTab: vi.fn() }) } });

    expect(await waitForCard(document.body, "Trashed Clip.mp4")).toBeInTheDocument();
    expect(cardTitles()).not.toContain("Sunset Photo.png");
  });
});

describe("?tab= deep linking", () => {
  it("opens directly on the tab named by the tabId prop", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    renderScreen({ tabId: "trash" });

    expect(await waitForCard(document.body, "Trashed Clip.mp4")).toBeInTheDocument();
    expect(cardTitles()).not.toContain("Sunset Photo.png");
  });

  it("falls back to All for an id that names no real tab, instead of blanking the panel", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    renderScreen({ tabId: "not-a-real-tab" });

    expect(await waitForCard(document.body, "Sunset Photo.png")).toBeInTheDocument();
  });

  it("switching tabs writes the new id into the URL's ?tab= so the shown tab is always the linkable one", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const user = userEvent.setup();
    renderScreen({ tabId: "all" });
    await waitForCard(document.body, "Sunset Photo.png");

    // A regex, not an exact string (2026-09-26 tab-count dispatch): the Videos tab's accessible name
    // now includes its item-count badge with no separator (e.g. "Videos1" for this file's one
    // `video/mp4` fixture, `TRASHED_ITEM`) — same substring-match idiom `TabBar.unit.test.tsx`'s own
    // count test documents, for the identical reason.
    await user.click(screen.getByRole("tab", { name: /Videos/ }));

    expect(window.location.search).toBe("?tab=videos");
  });
});

/**
 * `EditMediaPanel` — the remaining editable fields and live feedback: Caption and CSS class typing
 * reach the PATCH, the Save button reads "Saving…" while the request is in flight, and a copy
 * button flips to "Copied" after a clipboard write.
 */
describe("EditMediaPanel — caption, CSS class, pending save and copy feedback", () => {
  async function openEditPanel() {
    const user = userEvent.setup();
    const { container } = renderScreen();
    const card = cardFor(await waitForCard(container, "Sunset Photo.png"), "Sunset Photo.png");
    await user.click(within(card).getByRole("button", { name: /actions for "sunset photo"/i }));
    await user.click(screen.getByRole("menuitem", { name: /edit metadata/i }));
    await screen.findByRole("heading", { name: /editing "sunset photo"/i });
    return user;
  }

  it("sends typed Caption and CSS class values, labelling Save as Saving… until the PATCH answers", async () => {
    let patchBody: unknown = null;
    let answerPatch!: () => void;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH" && url.includes("/media/media-1")) {
        patchBody = JSON.parse(String(init?.body));
        return new Promise<Response>((resolve) => {
          answerPatch = () => resolve(jsonResponse({ media: { ...ACTIVE_ITEM, caption: "Dusk", cssClass: "hero" } }));
        });
      }
      if (url.includes("/media")) return Promise.resolve(jsonResponse(MEDIA_RESPONSE));
      return Promise.reject(new Error(`unexpected ${method} ${url}`));
    });
    const user = await openEditPanel();
    await user.type(screen.getByLabelText("Caption"), "Dusk");
    await user.type(screen.getByLabelText("CSS class (optional)"), "hero");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(patchBody).toEqual({ caption: "Dusk", cssClass: "hero" });
    answerPatch();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Saving…" })).not.toBeInTheDocument());
  });

  it("shows Copied on the sha256 row after copying the hash", async () => {
    fetchMock.mockImplementation(routeFetch([{ match: "/media", handler: () => Promise.resolve(jsonResponse(MEDIA_RESPONSE)) }]));
    const user = await openEditPanel();
    // Stubbed after `userEvent.setup()`, which installs its own clipboard on `navigator`.
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...window.navigator, clipboard: { writeText } });
    const hashRow = screen.getByText("sha256").closest(".field") as HTMLElement;
    await user.click(within(hashRow).getByRole("button", { name: "Copy" }));

    expect(writeText).toHaveBeenCalledWith("abc123");
    expect(await within(hashRow).findByRole("button", { name: "Copied" })).toBeInTheDocument();
  });
});
