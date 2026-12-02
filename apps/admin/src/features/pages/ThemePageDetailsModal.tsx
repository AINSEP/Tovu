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

/** Visible heading supplies the dialog's accessible name. */
function ThemePageDetailsHeader({ pageId, t }: { pageId: string; t: Translate }): ReactNode {
  return (
    <div className="theme-page-details-header">
      <p className="theme-page-details-kicker">{t("Page")}</p>
      <h2 id={TITLE_ID}>{pageId}</h2>
    </div>
  );
}

/** File and publish state as label/value pairs. */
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

/** Optional publish and reset notes; omit the wrapper when neither applies. */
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

/** Decorative warning; the adjoining text carries the collision information. */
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

/** Show every collision regardless of publish state: the record's override can
 * still win the URL. Use the existing warning button style for its editor link.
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
