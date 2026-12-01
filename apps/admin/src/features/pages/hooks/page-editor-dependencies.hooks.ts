import { useEffect, useState } from "react";
import { getAdminDraftIdentity } from "@jini-ai/admin/shell/lib/admin-draft-identity";
import { themesApi } from "@/features/themes/api/themes-api";
import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import { postsApi } from "@/features/posts/posts-host-ports";
import { pagesApi } from "@/features/pages/api/pages-api";
import { defaultPagesPort } from "./pages-dependencies.hooks";
import { authenticatedAdminRequest } from "@/lib/admin-http/request";
import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { createPreviewEmbedIdsLoader, previewEmbedIdsPath, usePreviewEmbedIds, type UsePreviewEmbedIds } from "@jini-ai/cms/react/pages/hooks/use-preview-embed-ids.hooks";
import type { StandingDraftAutosaveInput, StandingDraftAutosaveSnapshot } from "@/hooks/use-standing-draft-autosave.hooks";
import type { PageEditorPort as CorePageEditorPort } from "@jini-ai/core/contracts/site/content-editor-ports";
import type { AdminPagePluginEmbed } from "@jini-ai/admin/pages/api/pages-api.types";

type PageEditorPort = CorePageEditorPort<AdminPost, AdminPagePluginEmbed, StandingDraftAutosaveInput, StandingDraftAutosaveSnapshot>;

/**
 * @file The only place under `features/pages/hooks` that reaches `lib/api` for these five routes —
 * see `page-editor-port.hooks.ts` for why the split exists.
 */

/** The live implementation, as a module-level singleton — matches `integrations/jini-admin/redirects-ports.ts`'s
 *  `redirectsHostPorts`. `getPresentation` narrows `api.getPresentation()`'s wider response down to
 *  the fields this port promises. */
export const defaultPageEditorPort: PageEditorPort = {
  getPage: ({ routeSlug }, _options = {}) => pagesApi.getPage({ id: routeSlug }),
  getPresentation: async () => {
    const { activeThemeTemplates, settings, availableThemes } = await themesApi.getPresentation({ kind: "page" });
    const activeTheme = availableThemes.find((theme) => theme.id === settings.activeThemeId);
    return {
      activeThemeTemplates,
      activeThemeId: settings.activeThemeId,
      activeThemeApiVersion: activeTheme?.apiVersion,
      // "View Template" parity with `features/posts` (2026-09-24) — same `?? null` normalization
      // `usePostEditor`'s own load effect applies for "theme absent from `availableThemes`".
      activeThemeTier: activeTheme?.tier ?? null,
    };
  },
  updatePageHtml: ({ id, html, expectedVersion }, _options = {}) => pagesApi.updatePageHtml({ id, html, expectedVersion }),
  // The shared posts route saves pages too; `entry` makes a failure notice say "page".
  updatePost: defaultPagesPort.updatePost,
  deletePage: defaultPagesPort.deletePage,
  templatePreviewUrl: ({ id, templateChoice }, _options = {}) => postsApi.templatePreviewUrl({ id, templateChoice }),
  putAutosave: ({ id, draft }, options = {}) => postsApi.putAutosave({ id, draft }, options),
  getBackupPrincipalId: () => getAdminDraftIdentity(),
  getAutosave: ({ id }, _options = {}) => postsApi.getAutosave({ id }),
  discardAutosave: ({ id }, _options = {}) => postsApi.discardAutosave({ id }),
};

/** The live embed-inspection port: the shared authenticated adapter (cookies, deadlines, session
 *  invalidation) against this workspace's posts. Built once — a stable `load` identity. */
const loadPreviewEmbedIds = createPreviewEmbedIdsLoader({ path: previewEmbedIdsPath, workspaceId: WORKSPACE_ID, request: authenticatedAdminRequest });

/** `usePreviewEmbedIds` bound to the live port, for `panels.tsx` to hand `PageEditor`. */
export const useLivePreviewEmbedIds: UsePreviewEmbedIds = (args) => usePreviewEmbedIds({ ...args, load: loadPreviewEmbedIds, useEffect, useState });
