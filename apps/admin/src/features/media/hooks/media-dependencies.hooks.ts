import { useEffect, useState } from "react";
import type { MediaProviderOption } from "@jini-ai/core";
import { useMediaProviderCatalog } from "@jini-ai/cms/react/media/use-media-provider-catalog.hooks";
import type { AdminMedia, MediaGridPage } from "@jini-ai/core/contracts/site/cms-admin-media";
import { createFakeMediaPort as createJiniFakeMediaPort, type FakeMediaPortOptions } from "@jini-ai/admin/screens/media/hooks/fake-media-port";
import { mediaApi } from "@/features/media/api/media-api";
import { usersApi } from "@/features/users/api/users-api";
import { trashApi } from "@/features/trash/api/trash-api";
import type { MediaPort } from "@jini-ai/admin/screens/media/hooks/media-port.hooks";
import type { MediaGridPort, MediaGridView } from "@jini-ai/cms/react/media/hooks/use-grid-pages.hooks";
import { bindMedia, type MediaDependencies } from "@jini-ai/admin/screens/media/hooks/use-media.hooks";
import { useEditMediaPanel, type EditMediaPanelHookProps } from "@jini-ai/admin/screens/media/hooks/use-edit-media-panel.hooks";
import { parseMediaHtmlAttributes } from "@jini-ai/admin/media";
import { readFileAsBase64 } from "@jini-ai/admin/screens/media/rules";
import { useContentRefreshSubscription } from "@jini-ai/admin/shell/hooks/use-content-refresh-subscription.hooks";
import { embedMarkerSnippet } from "@jini-ai/cms/widgets/markers";
import { useGridPages } from "@jini-ai/cms/react/media/hooks/use-grid-pages.hooks";
import { useMediaWrites } from "@jini-ai/cms/react/media/hooks/use-media-writes.hooks";
import { useFetchMutation, useFetchQuery, useInvalidate } from "@jini-ai/ui/fetch-query";
import { MEDIA_JSON_UPLOAD_MAX_BYTES } from "@tovu/contracts/upload-limits";
import { describeApiError } from "@/lib/admin-http/request";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { embedPolicy } from "@/integrations/jini-admin/embed-policy-ports";
import { sizeRefusalFromError } from "../upload-size-copy";
import { t as translate } from "../media-i18n";

/**
 * @file The only place under `features/media` that reaches `lib/api` for the five `MediaPort`
 * routes — see `media-port.hooks.ts` for why the split exists.
 */

/** The live implementation, as a module-level singleton — matches `integrations/jini-admin/redirects-ports.ts`'s `redirectsHostPorts`. Each method wraps its `api` counterpart explicitly rather
 *  than pointing at it directly, so a route's default-parameter shape (`uploadMedia`'s
 *  `options = {}`, `updateMedia`'s `options = {}`) stays `lib/api.ts`'s to own. */
export const defaultMediaPort: MediaPort & MediaGridPort = {
  listMedia: () => mediaApi.listMedia(),
  listMediaGrid: (view, page) => mediaApi.listMediaGrid(view, page),
  uploadMedia: (input, options) => mediaApi.uploadMedia(input, options),
  updateMedia: (target, options) => mediaApi.updateMedia(target, options),
  trashMedia: (id) => mediaApi.trashMedia({ id }),
  deleteMedia: (id) => mediaApi.deleteMedia({ id }),
  // No media-specific restore route: the shared Trash restore already handles media rows.
  restoreMedia: async (id) => {
    const report = await trashApi.restoreTrashItems({ items: [{ entityType: "media", entityId: id }] });
    return { restored: report.restored === 1 };
  },
  mediaOriginalUrl: (id) => mediaApi.mediaOriginalUrl({ id }),
  listUsers: () => usersApi.listUsers(),
};

/** Bind both Jini controllers to the same host media port and operator locale. */
export const useWiredMedia = bindMedia({
  hooks: { useLocaleHook: useAdminLocale, useGridPages: useAdminGridPages, useMediaWrites, useFetchQuery, useFetchMutation, useInvalidate, useContentRefreshSubscription },
  deps: { port: defaultMediaPort, translate, describeApiError, sizeRefusalFromError, readFileAsBase64, maxJsonUploadBytes: MEDIA_JSON_UPLOAD_MAX_BYTES },
});

/** CMS 0.7.5 retries the retained cursor through loadMore; admin names that action separately. */
export function useAdminGridPages(
  required: Parameters<MediaDependencies["hooks"]["useGridPages"]>[0],
  optional: Parameters<MediaDependencies["hooks"]["useGridPages"]>[1] = {},
): ReturnType<MediaDependencies["hooks"]["useGridPages"]> {
  const grid = useGridPages(required, optional);
  return { ...grid, retryLoadMore: grid.loadMore };
}

export function useWiredEditMediaPanel(props: EditMediaPanelHookProps, _optional = {}) {
  const locale = useAdminLocale();
  return useEditMediaPanel({
    ...props,
    hooks: { useFetchMutation, useFetchQuery },
    deps: {
      port: defaultMediaPort, locale, translate, describeApiError, embedPolicy, parseMediaHtmlAttributes,
      // Legacy records can lack a slug. The marker resolver can still find them by asset ID.
      embedMarkerSnippet: (target) => target.value?.trim()
        ? embedMarkerSnippet(target)
        : embedMarkerSnippet({ type: target.type, key: "id", value: props.item.id }),
      writeText: (value: string) => navigator.clipboard.writeText(value), setTimeout,
    },
  });
}

/**
 * The in-memory media port for tests: `@jini-ai/admin`'s fake plus this host's paged grid read, answered
 * as ONE page in the server's order with the server's counts. A test that needs paging passes its own
 * `listMediaGrid`. `itemId` is an exact lookup, never a scan.
 */
export function createFakeMediaPort(options: FakeMediaPortOptions = {}): ReturnType<typeof createJiniFakeMediaPort> & MediaGridPort {
  const port = createJiniFakeMediaPort(options);
  return Object.assign(port, {
    listMediaGrid: async ({ tab, orderBy }: MediaGridView, page: { itemId?: string } = {}) =>
      fakeGridPage({ items: port.items, tab, orderBy, itemId: page.itemId }),
  });
}

/** The fake's answer to one grid request, shaped like the route's: filter by tab, order, count everything. @complexity O(n log n). */
export function fakeGridPage({ items, tab, orderBy, itemId }: { items: AdminMedia[]; tab: MediaGridView["tab"]; orderBy: MediaGridView["orderBy"]; itemId?: string }, _optional: Record<string, never> = {}): MediaGridPage {
  const inTab = (item: AdminMedia, wanted: MediaGridView["tab"]): boolean => {
    if (wanted === "trash") return item.status === "trashed";
    if (item.status === "trashed") return false;
    const family = wanted === "images" ? "image/" : wanted === "videos" ? "video/" : "";
    return (item.contentType ?? "").startsWith(family);
  };
  const matching = items.filter((item) => inTab(item, tab));
  const ordered = orderBy === "alphabetical"
    ? matching.sort((a, b) => a.title.trim().toLocaleLowerCase().localeCompare(b.title.trim().toLocaleLowerCase()) || (a.id < b.id ? -1 : 1))
    : matching.sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1));
  const count = (wanted: MediaGridView["tab"]): number => items.filter((item) => inTab(item, wanted)).length;
  return {
    media: itemId === undefined ? ordered : ordered.filter((item) => item.id === itemId),
    nextCursor: null,
    counts: { all: count("all"), images: count("images"), videos: count("videos"), trash: count("trash") },
    hasUntypedActive: items.some((item) => item.status !== "trashed" && item.contentType === null),
  };
}

/**
 * `@jini-ai/cms`'s provider-catalog read bound to React's own hooks, in the `{ port }` shape the Media
 * screen calls it with. The cms hook takes `useEffect`/`useState` as required injected props; handing
 * `Media` the raw cms hook made every Media render throw (merge-27, 2026-11-26).
 *
 * @complexity O(1) per render plus one request per mount.
 */
export function useWiredMediaProviderCatalog(
  { port }: { port: Parameters<typeof useMediaProviderCatalog>[0]["port"] },
  _optional: Record<string, never> = {},
): readonly MediaProviderOption[] | null {
  return useMediaProviderCatalog({ port, useEffect, useState });
}
