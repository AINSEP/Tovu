import { formatTimestamp, type Translate } from "@jini-ai/core/text";
import { VIEWER_TIME_ZONE } from "@jini-ai/admin/shell/lib/viewer-time-zone";
import { distinctRowNames } from "../../lib/distinct-row-names";
import type { SiteImport, SiteShare } from "./hooks/site-transfer-dependencies.hooks";
import { importSourceLabel } from "./site-transfer-rules";

/**
 * @file The names that tell one row of the Export and Import tables from another. Every export row
 * repeats Copy link, Download zip and Revoke, and every import row repeats Finish setup and Open,
 * so each control's accessible name ends with the row's own identity (what it is and when it was
 * made). Built from copy the tables already show, so nothing here needs its own translation.
 */

/** What an export is, as the Type column says it. @complexity O(1). */
export function shareTypeLabel({ share, t }: { share: Pick<SiteShare, "file">; t: Translate }, _options = {}): string {
  return share.file.endsWith(".tovu.zip") ? t("Tovu backup") : t("Static site");
}

function shareIdentity({ share, t }: { share: SiteShare; t: Translate }): string {
  return `${shareTypeLabel({ share, t })} ${formatTimestamp({ iso: share.createdAt }, { viewerTimeZone: VIEWER_TIME_ZONE })}`;
}

function importIdentity({ item, t }: { item: SiteImport; t: Translate }): string {
  const when = formatTimestamp({ iso: item.createdAt }, { viewerTimeZone: VIEWER_TIME_ZONE });
  return [item.newSiteName, importSourceLabel({ source: item.source, t }), when].filter(Boolean).join(", ");
}

/**
 * Looks up a row's name from the rows the list draws. A row the list did not draw (cannot happen
 * for a cell the table renders) still gets its own identity, never a blank name.
 * @complexity O(n) once for n rows, then O(1) per lookup.
 */
export function exportRowNamer({ shares, t }: { shares: readonly SiteShare[]; t: Translate }, _options = {}): (share: SiteShare) => string {
  const names = distinctRowNames({ rows: shares.map(share => ({ id: share.shareId, name: shareIdentity({ share, t }) })) });
  return share => names.get(share.shareId) ?? shareIdentity({ share, t });
}

/** The same lookup for the past-imports rows. @complexity O(n) once, then O(1) per lookup. */
export function importRowNamer({ imports, t }: { imports: readonly SiteImport[]; t: Translate }, _options = {}): (item: SiteImport) => string {
  const names = distinctRowNames({ rows: imports.map(item => ({ id: item.importId, name: importIdentity({ item, t }) })) });
  return item => names.get(item.importId) ?? importIdentity({ item, t });
}
