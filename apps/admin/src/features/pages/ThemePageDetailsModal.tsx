import type { ReactNode } from "react";
import { agentHandle } from "@jini-ai/core/agent-handles";

import { adminHref, navigate } from "@jini-ai/admin/shell/lib/router";

import { themePageCollisionAdminPath, themePagePublishSummary } from "./hooks/use-theme-pages.hooks";
import type { ThemePageRow } from "@jini-ai/admin/pages/hooks/use-theme-pages.hooks";
import type { ThemePageSlugCollision } from "@jini-ai/admin/pages/hooks/theme-pages-port.hooks";
import { themePageCollisionMessage } from "./lib/theme-page-publish-state";
import { useThemePageDetailsModal } from "@jini-ai/admin/pages/ThemePageDetailsModal.hooks";

import { type Translate } from '@jini-ai/core/text';
/**
 * @file Details for one theme page: file, publish state and slug collisions.
 * The table keeps one native dialog mounted and changes its selected row.
 * Its visible heading supplies the accessible name through `aria-labelledby`.
 * Owner decision: Edit belongs in the row menu; the dialog footer only closes it.
 * Collision notices remain visible regardless of publish state, since the
 * colliding record's override can still decide which content visitors see.
 */

/** Stable id for the dialog's own accessible name — a static constant, not a generated one, since
 *  exactly one instance of this component is ever mounted at a time (see this file's own header). */
const TITLE_ID = "theme-page-details-title";

/**
 * The dialog's opening block — a small-caps `t("Page")` kicker over the page id itself, styled as
 * the actual heading it is (see this file's header) instead of inheriting body-text
 * size. Its own component purely so {@link ThemePageDetailsModal} stays a flat list of blocks.
 *
 * @complexity O(1).
 */
function ThemePageDetailsHeader({ pageId, t }: { pageId: string; t: Translate }): ReactNode {
  return (
    <div className="theme-page-details-header">
      <p className="theme-page-details-kicker">{t("Page")}</p>
      <h2 id={TITLE_ID}>{pageId}</h2>
    </div>
  );
}

/**
 * `File`/`Publish` as a real label/value grid (a `<dl>`, one `dt`/`dd` pair per fact) rather than
 * the two `"Label: value"` sentences this replaced — the two most scannable facts on the screen,
 * so they get their own row instead of blending into paragraph text (see this file's
 * header). Same `t("File")`/`t("Publish")` strings as before; only the layout changed.
 *
 * @complexity O(1).
 */
function ThemePageDetailsFacts({ row, t }: { row: ThemePageRow; t: Translate }): ReactNode {
  return (
    <dl className="theme-page-details-facts">
      <div className="theme-page-details-fact">
        <dt>{t("File")}</dt>
        <dd>
          <code>{row.filePath}</code>
        </dd>
      </div>
      <div className="theme-page-details-fact">
        <dt>{t("Publish")}</dt>
        <dd>{themePagePublishSummary({ row, t })}</dd>
      </div>
    </dl>
  );
}

/**
 * The toggle explainer and "no original to reset to" note — unchanged copy, grouped into one quiet
 * block instead of two full-weight paragraphs sitting in the middle of the dialog like documentation
 * (see this file's header). Returns `null` when neither applies, so
 * {@link ThemePageDetailsModal} never renders an empty wrapper.
 *
 * @complexity O(1).
 */
function ThemePageDetailsNotes({ row, t }: { row: ThemePageRow; t: Translate }): ReactNode {
  const showsToggleHint = row.published !== null;
  const showsNoOriginalHint = !row.resettable;
  if (!showsToggleHint && !showsNoOriginalHint) return null;
  return (
    <div className="theme-page-details-notes">
      {showsToggleHint ? (
        <p className="theme-page-details-muted">
          {t(
            "Whether this page has its own live URL on your site. Theme pages start off, because a theme ships generic placeholder content rather than yours. Turn one on once you've made it your own."
          )}
        </p>
      ) : null}
      {showsNoOriginalHint ? (
        <p className="theme-page-details-muted">
          {t("Added to this theme after it was installed — there is no original to reset to.")}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Purely decorative (`aria-hidden`) triangle marking the collision block as a warning before its
 * text is read — the block's own `.notice.warning` background/border already carry the same signal
 * for a screen reader via nothing (color alone), so this is a sighted-only reinforcement same as
 * {@link ThemePageLockGlyph} in `ThemePagesTab.tsx` is for the lock icon, not a second source of
 * truth. Same hand-rolled `viewBox="0 0 24 24"`/`stroke="currentColor"`/`strokeWidth={2}` idiom that
 * icon uses, so both read as one icon language rather than two.
 *
 * @complexity O(1).
 */
function ThemePageCollisionIcon(): ReactNode {
  return (
    <svg
      className="theme-page-details-collision-icon"
      viewBox="0 0 24 24"
      width={16}
      height={16}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      aria-hidden="true"
    >
      <path d="M10.29 3.86 1.82 18a1 1 0 0 0 .86 1.5h18.64a1 1 0 0 0 .86-1.5L13.71 3.86a1 1 0 0 0-1.72 0Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  );
}

/**
 * The slug-collision warning — same copy and same trigger (`row.collidingContent` alone) as before
 * this pass; only the presentation changed (see this file's header). Deliberately NOT gated
 * on `row.published` too: a page can be off and still lose the URL race depending on the colliding
 * record's own override, so hiding this behind a publish check would hide exactly the case that
 * caused the original owner confusion this modal exists to prevent (Theme Studio's Explore screen
 * had a warning card gated the same way for the same reason, until it was removed 2026-10-10).
 *
 * The action was a bare `<a>` with no button styling — the thing that read as a "broken text input"
 * in the owner's report. It is now `.btn-warning`, an existing primitive already used elsewhere for
 * this exact severity (`styles.css`), not a new class invented for this one dialog.
 *
 * @complexity O(1).
 */
function ThemePageDetailsCollisionWarning({
  collision,
  t,
}: {
  collision: ThemePageSlugCollision;
  t: Translate;
}): ReactNode {
  const adminPath = themePageCollisionAdminPath(collision);
  return (
    <div className="notice warning theme-page-details-collision">
      <div className="theme-page-details-collision-body">
        <ThemePageCollisionIcon />
        <p>{themePageCollisionMessage({ collision, t })}</p>
      </div>
      <a
        className="btn-warning"
        href={adminHref({ routePath: adminPath })}
        onClick={(e) => {
          e.preventDefault();
          navigate({ routePath: adminPath });
        }}
        {...agentHandle({ handle: "theme-page-details-collision-open" }, { role: "link", label: "Open the colliding content record" })}
      >
        {t("Open {title}").replace("{title}", () => collision.title)}
      </a>
    </div>
  );
}

interface ThemePageDetailsModalProps {
  /** The row this modal describes, or `null` while closed — `ThemePagesTab.tsx` clears this back to
   *  `null` on close rather than leaving the last-viewed row's data live underneath a closed dialog. */
  row: ThemePageRow | null;
  onClose: () => void;
  t: Translate;
  /** Injectable seam for the dialog's open/close lifecycle. Defaults to the real
   *  {@link useThemePageDetailsModal}; a test can pass a fake here to exercise this component's
   *  rendering without driving the real `<dialog>` lifecycle. */
  useModal?: typeof useThemePageDetailsModal;
}

export function ThemePageDetailsModal({ row, onClose, t, useModal = useThemePageDetailsModal }: ThemePageDetailsModalProps) {
  const { dialogRef, handleNativeCancel, handleBackdropClick } = useModal({ open: row !== null, onClose });

  return (
    <dialog
      ref={dialogRef}
      className="theme-page-details-dialog"
      aria-labelledby={TITLE_ID}
      onCancel={handleNativeCancel}
      onClick={handleBackdropClick}
      {...agentHandle({ handle: "theme-page-details-dialog" }, {
        role: "region",
        label: "This theme page's details — file path, publish state, and any colliding content record",
      })}
    >
      {row ? (
        <>
          <ThemePageDetailsHeader pageId={row.pageId} t={t} />
          <ThemePageDetailsFacts row={row} t={t} />
          <ThemePageDetailsNotes row={row} t={t} />
          {row.collidingContent ? <ThemePageDetailsCollisionWarning collision={row.collidingContent} t={t} /> : null}
        </>
      ) : null}
      <div className="theme-page-details-actions">
        <button
          type="button"
          className="btn-secondary"
          onClick={onClose}
          {...agentHandle({ handle: "theme-page-details-close" }, { role: "button", label: "Close this details dialog" })}
        >
          {t("Close")}
        </button>
      </div>
    </dialog>
  );
}
