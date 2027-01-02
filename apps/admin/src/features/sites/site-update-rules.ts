import { ApiError } from "@/lib/admin-http/request";
import type { Translate } from "@jini-ai/core/text";

import type { SiteUpdatePreview, SiteUpdateRow, SiteUpdateState } from "./hooks/site-update-port.hooks";

/** @file Pure rules of the "Update my copy" review: grouping, wording and what can be applied. */

/** Review order: what needs a decision first, then what will change, then what stays. */
const GROUPS: ReadonlyArray<{ state: SiteUpdateState; title: string; lead: string }> = [
  { state: "conflict", title: "Both copies changed or there's no shared version", lead: "Yours stays unless you choose theirs." },
  { state: "new", title: "New in their copy", lead: "Will be added to your site." },
  { state: "there", title: "Changed in their copy", lead: "Will be updated on your site." },
  { state: "removed", title: "Removed from their copy", lead: "These stay on your site unless you move them to Trash." },
  { state: "blocked", title: "Can't update this item", lead: "These stay as they are." },
  { state: "here", title: "Changed in my copy", lead: "Your version stays." },
];

export interface SiteUpdateGroup { state: SiteUpdateState; title: string; lead: string; rows: SiteUpdateRow[] }

/** The non-empty groups in review order; unchanged items are only counted. @complexity O(rows). */
export function groupUpdateRows({ rows }: { rows: readonly SiteUpdateRow[] }, _optional = {}): SiteUpdateGroup[] {
  return GROUPS.map((group) => ({ ...group, rows: rows.filter((row) => row.state === group.state) })).filter((group) => group.rows.length > 0);
}

/** Whether applying would write anything: incoming items, or a conflict the owner gave to them. */
export function canApplyUpdate({ rows, theirs }: { rows: readonly SiteUpdateRow[]; theirs: ReadonlySet<string> }, _optional = {}): boolean {
  return rows.some((row) => row.state === "new" || row.state === "there" || (row.state === "conflict" && theirs.has(row.key)));
}

/** Nothing here asks anything of the owner: no change to take, decide on, remove or unblock. */
export function isUpToDate({ rows }: { rows: readonly SiteUpdateRow[] }, _optional = {}): boolean {
  return rows.every((row) => row.state === "unchanged" || row.state === "here");
}

/** Only keys still in conflict may overwrite; a choice made on an older preview is dropped. */
export function overwriteKeys({ rows, theirs }: { rows: readonly SiteUpdateRow[]; theirs: ReadonlySet<string> }, _optional = {}): string[] {
  return rows.filter((row) => row.state === "conflict" && theirs.has(row.key)).map((row) => row.key);
}

/** Whether two previews would apply the same changes. Removed items never take part in applying, so
 *  moving one to Trash must not read as "their copy changed". @complexity O(rows log rows). */
export function sameUpdate({ shown, latest }: { shown: SiteUpdatePreview; latest: SiteUpdatePreview }, _optional = {}): boolean {
  const print = (preview: SiteUpdatePreview) => JSON.stringify(
    preview.rows.filter((row) => row.state !== "removed").map((row) => `${row.key} ${row.state} ${row.reason ?? ""}`).sort(),
  );
  return print(shown) === print(latest);
}

const TYPE_NAMES: Readonly<Record<string, string>> = {
  post: "Post", page: "Page", media: "Media", menu: "Menu", form: "Form", taxonomy: "Taxonomy", term: "Term",
  "content-type": "Content type", "collection-entry": "Collection entry", widget: "Widget", "widget-area": "Widget area",
  "site-setting": "Site setting", redirect: "Redirect",
};

export function updateTypeName({ entityType, t }: { entityType: string; t: Translate }, _optional = {}): string {
  const name = TYPE_NAMES[entityType];
  return name === undefined ? entityType : t(name);
}

/** What the owner sees for one item. An item with no name of its own is shown by its type and ID. */
export function updateItemName({ row, t }: { row: SiteUpdateRow; t: Translate }, _optional = {}): string {
  return row.label ?? `${updateTypeName({ entityType: row.entityType, t })} ${row.entityId}`;
}

/** The refusals this screen can explain better than the server's own text, or `null`. */
export function updateRefusalKey({ error }: { error: unknown }, _optional = {}): string | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code === "COPY_MISMATCH") return "This file isn't a copy of this site. Open the site it belongs to and import it there.";
  if (error.status === 403) return "You need permission to publish on this site. Ask someone who can publish to import this file.";
  if (/BUSY|LOCKED/.test(error.code ?? "")) return "The website is busy. Try again shortly.";
  return null;
}

/** A definite client refusal wrote nothing; anything else (lost reply, server fault) may have. */
export function mayHaveSaved({ error }: { error: unknown }, _optional = {}): boolean {
  return !(error instanceof ApiError && error.status >= 400 && error.status < 500);
}

/** The server's refusals name row IDs and "this destination"; here the destination is the owner's own
 *  site. The publishing screen has its own table, but its sentences speak about "the live site". */
const BLOCKED_REASONS: ReadonlyArray<{ pattern: RegExp; text: string }> = [
  { pattern: /^(?:[\w-]+ )?'.+' is in the trash at this destination|^ENTITY_IN_TRASH: /, text: "It's in your Trash. Restore it, then check again." },
  { pattern: /permanently (?:removed|deleted)|is tombstoned|^ENTITY_TOMBSTONED: /, text: "You permanently deleted it, so it can't be brought back." },
  { pattern: /(?:slug|name|key) '.+' is already held by a different /, text: "Another item on your site already uses this name." },
  { pattern: /which is missing at this destination/, text: "It uses something that isn't on your site." },
  { pattern: /^required blob '.+' is not available/, text: "A file it needs is missing from this copy." },
];

/** Why an item can't be updated. An unknown refusal keeps the server's own words, never a vague line. */
export function blockedReasonText({ reason, t }: { reason: string; t: Translate }, _optional = {}): string {
  return t(BLOCKED_REASONS.find(({ pattern }) => pattern.test(reason))?.text ?? reason);
}
