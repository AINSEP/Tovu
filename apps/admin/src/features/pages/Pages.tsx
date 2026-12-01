import { Pages as JiniPages, type PagesListPaths, type PagesListSorting } from "@jini-ai/admin/pages/Pages";
import type { Translate } from "@jini-ai/core/text";

import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import {
  compareAdminPostsByTitle, compareAdminPostsBySlug, compareAdminPostsByStatus, compareAdminPostsByUpdated,
  columnSortLabel, updatedColumnSortLabel, DEFAULT_ADMIN_POST_SORT,
} from "@jini-ai/admin/shell/lib/admin-post-list-sort";
import { siteUrl } from "../../lib/site-url";
import { ServerLabel } from "@/components/status-labels";
import { PublishSectionButton } from "../publish-content/publish-section-button-binding";
import { postPublicPath as pagePublicPath } from "@jini-ai/cms/routing/public-path";
import { pageAdminPath } from "./rules";
import { useWiredPages } from "./hooks/use-pages.hooks";
import type { ThemePagesController } from "@jini-ai/admin/pages/hooks/use-theme-pages.hooks";
import { useWiredThemePages } from "./hooks/use-theme-pages.hooks";
import { ThemePagesTab } from "./ThemePagesTab";

/**
 * @file Host wiring for the Pages list screen. The screen itself (markup, columns, tab chrome,
 * confirm copy — and the "why" of each) is `@jini-ai/admin/pages/Pages`; this file binds this app's
 * real values into it: the wired "My Pages" hook, the Theme Pages hook + tab body (themes stay in
 * this app), the publish-section button, the localized server-status label, the column comparators
 * and sort labels `@jini-ai/admin/shell/lib/admin-post-list-sort` shares with the Posts list, and the page link rules
 * (`./rules.ts`'s `pageAdminPath`/`pagePublicPath`, shared with the page editor, plus `siteUrl`).
 *
 * `panels.tsx` still reaches this through `./index.ts` (lazy `panel-pages.ts` chunk), unchanged.
 */

const PAGES_SORTING: PagesListSorting<AdminPost> = {
  defaultSort: DEFAULT_ADMIN_POST_SORT,
  compareByTitle: compareAdminPostsByTitle,
  compareBySlug: compareAdminPostsBySlug,
  compareByStatus: compareAdminPostsByStatus,
  compareByUpdated: compareAdminPostsByUpdated,
  columnSortLabel,
  updatedColumnSortLabel,
};

const PAGES_PATHS: PagesListPaths = { pageAdminPath, pagePublicPath, siteUrl };

/** Passes the shared controller into the host's Theme Pages tab. */
function BoundThemePagesTab({ controller, t }: { controller: ThemePagesController; t: Translate }, _options = {}) {
  return <ThemePagesTab {...controller} t={t} />;
}

interface PagesProps {
  /**
   * Dependency injection seam for tests — the same convention `@jini-ai/ui`'s `CustomSelect` uses
   * for `useCustomSelect`, and `features/posts/Posts.tsx`'s `usePostsHook`.
   *
   * Defaulted to the real hook, so production callers (`panels.tsx`) pass nothing and behave
   * exactly as before. A test supplies a stub and drives this component through any state —
   * mid-delete, load failure, empty list — without module mocking, a fake `fetch`, or waiting on a
   * real request.
   */
  usePagesHook?: typeof useWiredPages;
  /** Same DI seam as `usePagesHook`, for the Theme Pages tab's own data source. */
  useThemePagesHook?: typeof useWiredThemePages;
}

export function Pages({ usePagesHook = useWiredPages, useThemePagesHook = useWiredThemePages }: PagesProps, _options = {}) {
  return (
    <JiniPages
      usePagesHook={usePagesHook}
      useThemePagesHook={useThemePagesHook}
      ThemePagesTab={BoundThemePagesTab}
      PublishSectionButton={PublishSectionButton}
      ServerLabel={ServerLabel}
      sorting={PAGES_SORTING}
      paths={PAGES_PATHS}
    />
  );
}
