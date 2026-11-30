import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import userEvent from "@testing-library/user-event";
import { render, screen, waitFor } from "@/__tests__/render-with-jini-kits";
import { Media } from "@jini-ai/admin/screens/media/Media";
import { bindMedia } from "@jini-ai/admin/screens/media/hooks/use-media.hooks";
import { useMediaPreview } from "@jini-ai/admin/screens/media/hooks/use-media-preview.hooks";
import { useFetchMutation, useFetchQuery, useInvalidate } from "@jini-ai/ui/fetch-query";
import { useGridPages } from "@jini-ai/cms/react/media/hooks/use-grid-pages.hooks";
import { useMediaWrites } from "@jini-ai/cms/react/media/hooks/use-media-writes.hooks";
import type { MediaProps } from "@jini-ai/admin/screens/media/Media";
import { MEDIA_PROPS } from "@/media-panel";
import { createFakeMediaPort } from "../hooks/media-dependencies.hooks";

const trashRow = ".media-card-meta:has(.media-card-restore)";

function stylesheetRule({ selector }: { selector: string }, _optional = {}) {
  const css = readFileSync(path.resolve(__dirname, "../../../styles/media.css"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`(?:^|})\\s*${escaped}\\s*{([^}]*)}`))?.[1] ?? "";
}

describe("TB26 Media Trash filenames", () => {
  it("wraps Restore and status before the filename can collapse to a dot", () => {
    // jsdom has no layout engine: pin both parts of the flex contract, then check
    // below that the real card matches the selector. Browser widths still need review.
    expect(stylesheetRule({ selector: trashRow })).toMatch(/flex-wrap:\s*wrap\s*;/);
    expect(stylesheetRule({ selector: `${trashRow} .media-card-title` }))
      .toMatch(/min-width:\s*min\(100%,\s*10rem\)\s*;/);
  });

  it("keeps the full filename accessible and Restore usable on the protected row", async () => {
    const item = {
      id: "trash-photo", workspaceId: "workspace-local", title: "Lucky Goat Coffee storefront",
      slug: "trash-photo", alt: "", caption: "", credit: "", sha256: "trash-photo",
      status: "trashed" as const, createdAt: "2026-11-08T00:00:00Z",
      updatedAt: "2026-11-08T00:00:00Z", version: 1, width: null, height: null,
      cssClass: null, htmlAttributes: null, contentType: "image/png", publicUrl: null,
    };
    const port = createFakeMediaPort({ media: [item] });
    const useMediaHook = bindMedia({
      hooks: { useLocaleHook: () => "en", useGridPages, useMediaWrites, useFetchQuery,
        useFetchMutation, useInvalidate, useContentRefreshSubscription: () => {} },
      deps: { port, translate: ({ key }) => key, describeApiError: ({ fallback }) => fallback,
        sizeRefusalFromError: () => null, readFileAsBase64: async () => "", maxJsonUploadBytes: 1024 },
    });
    const usePreview: MediaProps["hooks"]["useMediaPreviewHook"] = (media, translate) =>
      useMediaPreview(media, { port: { mediaOriginalUrl: (id) => `/original/${id}` } }, translate);
    const user = userEvent.setup();
    const { container } = render(<Media {...MEDIA_PROPS} tabId="trash" hooks={{ ...MEDIA_PROPS.hooks,
      useMediaHook, useMediaPreviewHook: usePreview, useMediaProviderCatalogHook: () => [],
    }} />);
    const filename = await screen.findByRole("button", { name: "Lucky Goat Coffee storefront.png" });
    const row = container.querySelector(trashRow);
    expect(row).not.toBeNull();
    expect(row).toContainElement(filename);
    await user.click(screen.getByRole("button", { name: "Restore: Lucky Goat Coffee storefront" }));
    await waitFor(() => expect(port.items[0]?.status).toBe("active"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Lucky Goat Coffee storefront.png" })).not.toBeInTheDocument());
  });
});
