import "../../styles/theme-pages-tab.css";
import "../../styles/feature-entrances.css";
import { DataTable, RowMenu } from "@jini-ai/admin/react";
import { agentHandle, buildAgentListHandles } from "@jini-ai/core/agent-handles";
import { Kui } from "kuinetic/react";
import { useState, type ReactNode } from "react";

import { InfoTip } from "@jini-ai/ui/admin-widgets";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import { siteUrl } from "../../lib/site-url";
import type { ThemePageRow } from "@jini-ai/admin/pages/hooks/use-theme-pages.hooks";
import { themePageRowMenuItems } from "./rules";
import { ThemePageDetailsModal } from "./ThemePageDetailsModal";
import {
  themePagePublishState,
  themeStudioHref,
  themeStudioRoutePath,
  themePagePublicLinkState,
  type ThemePagePublishState,
} from "./lib/theme-page-publish-state";

import { type Translate } from '@jini-ai/core/text';
/**
 * @file Theme Pages table: page, public URL, publish switch and row actions.
 * Owner decision: the page name links to Theme Studio; the public URL is a
 * separate external destination, shown as a link only when that page is live.
 * Details opens the single always-mounted dialog; Edit lives in the row menu.
 * Anchors use `themeStudioHref`, which includes the admin base. Router actions
 * use `themeStudioRoutePath`, since `navigate` adds that base itself.
 * Theme files have no content record to edit or delete through My Pages.
 */

/** Native publish switch, shared styling with Theme Studio.
 * `btn-toggle-switch` exempts it from the table's row-action button reset;
 * without that class, locked-on and off switches lose their distinct backgrounds.
 * Locked switches retain their actual position and have no click handler.
 */
function ThemePagePublishToggle({
  row,
  state,
  saving,
  onSetPublished,
  handle,
  t,
}: {
  row: ThemePageRow;
  state: ThemePagePublishState;
  saving: boolean;
  onSetPublished: (published: boolean) => void;
  /** Distinct row handle for agent actions. */
  handle: string;
  t: Translate;
}): ReactNode {
  const on = state.kind === "toggle" ? state.published : state.on;
  // Locked forever; a live toggle is additionally disabled for the duration of its own round trip —
  // same "can't act while the very action it's for is in flight" shape `ThemeExplorePublishToggle`
  // uses, narrowed to THIS row rather than the whole screen (see `Pages.tsx`'s `savingPageId`).
  const disabled = state.kind === "locked" || saving;

  // Only a live toggle gets a handler: a locked switch is always `disabled`, so a click handler on
  // it could never fire (the earlier `handleClick` re-checked `state.kind` for a case no click
  // could reach).
  const handleClick = state.kind === "toggle" ? () => onSetPublished(!state.published) : undefined;

  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={`${t("Publish")} ${row.pageId}`}
      className={on ? "theme-explore-switch btn-toggle-switch is-on" : "theme-explore-switch btn-toggle-switch"}
      disabled={disabled}
      onClick={handleClick}
      {...agentHandle({ handle: `${handle}-publish` }, {
        role: "button",
        label: state.kind === "locked" ? "Publish switch — locked, cannot be changed from here" : "Toggle whether this theme page is published",
      })}
    >
      <span className="theme-explore-switch-knob" aria-hidden="true" />
    </button>
  );
}

/** Decorative lock: distinguishes a fixed position independently of switch color.
 * The disabled switch and adjacent InfoTip already expose the lock to assistive technology.
 */
function ThemePageLockGlyph(): ReactNode {
  return (
    <svg
      className="theme-page-lock-glyph"
      viewBox="0 0 24 24"
      width={14}
      height={14}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      aria-hidden="true"
    >
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

/** Publish control and locked reason. Full details belong in the row-menu dialog. */
function ThemePagePublishCell({
  row,
  saving,
  onSetPublished,
  handle,
  t,
}: {
  row: ThemePageRow;
  saving: boolean;
  onSetPublished: (published: boolean) => void;
  /** Distinct row handle for agent actions. */
  handle: string;
  t: Translate;
}): ReactNode {
  const state = themePagePublishState({ row, t });

  return (
    <div className="theme-page-publish-cell">
      <ThemePagePublishToggle row={row} state={state} saving={saving} onSetPublished={onSetPublished} handle={handle} t={t} />
      {state.kind === "locked" ? (
        <>
          <ThemePageLockGlyph />
          <InfoTip label={state.reason} />
        </>
      ) : null}
    </div>
  );
}

/** Only live addresses are links. Unpublished addresses and replaced home fallbacks
 * are muted text; error pages and template shells have no direct URL.
 */
function ThemePagePublicUrlCell({ row, handle, t }: { row: ThemePageRow; handle: string; t: Translate }): ReactNode {
  const link = themePagePublicLinkState({ row, t });
  if (link.kind === "none") {
    return <span className="theme-page-no-url">{t("No direct URL")}</span>;
  }
  if (link.kind === "not-live" || link.kind === "replaced") {
    return <span className="theme-page-url-not-live">{link.kind === "not-live" ? link.path : link.reason}</span>;
  }
  return (
    <a
      href={siteUrl({ path: link.path })}
      target="_blank"
      rel="noreferrer"
      {...agentHandle({ handle: `${handle}-view-live` }, { role: "link", label: "Open this theme page on the live public site" })}
    >
      {link.path}
    </a>
  );
}

const THEME_ROWS_ENTRANCE = "fade-in 140ms target:'table>tbody>tr:nth-child(-n+3)' cascade:24ms on:load";

function useThemeRowsEntrance(
  { pages, activeThemeId }: { pages: ThemePageRow[] | null; activeThemeId: string | null },
): string | undefined {
  const [entry, setEntry] = useState<"waiting" | "active" | "spent">("waiting");
  const loaded = pages !== null && activeThemeId !== null;
  const hasRows = loaded && pages.length > 0;
  // Commit the declaration with the initial rows, not one effect later. An empty first result
  // or a refresh that removes the table spends the entrance, even if rows arrive later.
  if (entry === "waiting" && loaded) setEntry(hasRows ? "active" : "spent");
  if (entry === "active" && !hasRows) setEntry("spent");
  return entry === "active" ? THEME_ROWS_ENTRANCE : undefined;
}

function ThemePagesEmptyState({ t }: { t: Translate }): ReactNode {
  return (
    <div className="card">
      <div className="empty-state">
        <p>{t("No theme pages.")}</p>
        <p className="page-description">{t("The active theme doesn't ship any of its own static pages.")}</p>
      </div>
    </div>
  );
}

/** Theme-page rows with one always-mounted details dialog.
 * The selected row ID is local view state; controller data owns loading and publishing.
 */
export function ThemePagesTab({
  pages,
  activeThemeId,
  error,
  savingPageId,
  setPagePublished,
  t,
}: {
  pages: ThemePageRow[] | null;
  activeThemeId: string | null;
  error: string | null;
  savingPageId: string | null;
  setPagePublished: (pageId: string, published: boolean) => void;
  t: Translate;
}): ReactNode {
  const [detailPageId, setDetailPageId] = useState<string | null>(null);
  const entrance = useThemeRowsEntrance({ pages, activeThemeId });

  // Localize controller fallback keys at the view boundary; unknown server details pass through.
  if (error && !pages) return <div className="notice error">{t(error)}</div>;
  // `activeThemeId` is gated together with `pages` rather than separately: both land from the same
  // chained load, so this second condition is unreachable in practice — it exists to make a row
  // with page data but no theme id UNREPRESENTABLE in the markup below, since that state could only
  // render a `?theme=` pointing at nothing. Narrowing it to `themeId` here also lets the `cell`
  // closures below see a plain `string`, which a destructured parameter would not carry.
  if (!pages || activeThemeId === null) return <div className="notice">{t("Loading theme pages…")}</div>;
  const themeId = activeThemeId;
  const detailRow = pages.find((p) => p.pageId === detailPageId) ?? null;
  // `pageId`s are the active theme's own filenames — stable and unique within one theme, so they
  // disambiguate one row's publish/menu/link handles from another's, same reasoning as every other
  // list on this workstream.
  const rowHandles = buildAgentListHandles({ prefix: "theme-page-row", ids: pages.map((row) => row.pageId) }
  );

  return (
    <>
      {error ? <div className="notice error">{t(error)}</div> : null}
      <Kui fx={entrance}>
        <DataTable
          rows={pages}
          rowKey={(row) => row.pageId}
          empty={<ThemePagesEmptyState t={t} />}
          columns={[
            {
              key: "page",
              header: t("Page"),
              // The page id IS the Theme Studio link (see this file's header) — same
              // destination/handle/label the old standalone "Theme Studio" column carried. No
              // `target`/`rel`: this is an in-app admin destination, and
              // `installInternalLinkInterceptor` (`@jini-ai/admin/browser`) deliberately declines to
              // intercept any anchor carrying a `target`, so `_blank` would cost a full SPA reload in
              // a second tab.
              cell: (row, index) => (
                <a
                  href={themeStudioHref({ themeId, pageId: row.pageId })}
                  {...agentHandle({ handle: `${rowHandles[index]}-edit` }, { role: "link", label: "Open this theme page in Theme Studio" })}
                >
                  {row.pageId}
                </a>
              ),
            },
            {
              key: "url",
              header: t("URL"),
              cell: (row, index) => <ThemePagePublicUrlCell row={row} handle={rowHandles[index]} t={t} />,
            },
            {
              key: "publish",
              header: t("Publish"),
              cell: (row, index) => (
                <ThemePagePublishCell
                  row={row}
                  saving={savingPageId === row.pageId}
                  onSetPublished={(published) => setPagePublished(row.pageId, published)}
                  handle={rowHandles[index]}
                  t={t}
                />
              ),
            },
            {
              key: "actions",
              header: t("More"),
              cell: (row, index) => (
                <RowMenu
                  triggerLabel={t('Actions for "{title}"').replace("{title}", () => row.pageId)}
                  agentHandle={`${rowHandles[index]}-menu`}
                  items={themePageRowMenuItems({
                    row,
                    handlers: { onOpenDetails: setDetailPageId, onEdit: ({ pageId }, _options = {}) => navigate({ routePath: themeStudioRoutePath({ themeId, pageId }) }) },
                    t,
                  })}
                />
              ),
            },
          ]}
        />
      </Kui>
      <ThemePageDetailsModal row={detailRow} onClose={() => setDetailPageId(null)} t={t} />
    </>
  );
}
