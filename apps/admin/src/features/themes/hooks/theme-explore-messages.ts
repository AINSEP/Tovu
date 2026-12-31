import { themeRequestError } from "../theme-request-error";
/**
 * @file Theme Explore's refusal and notice copy helpers: the locked-identity rename/delete reasons,
 * the rename and reset failure messages, and the one-placeholder translator they share. Pure; split
 * out of `use-theme-explore.hooks.ts`, whose controller is their only caller.
 */
import { resolveThemeLayout } from "@jini-ai/cms/themes/layout";
import { type Translate } from '@jini-ai/core/text';
import { ApiError } from "@/lib/admin-http/request";
import type { ThemeFileGroup } from "../api/themes-api.types";

/**
 * Groups whose files' NAME or EXISTENCE can never change — mirrors the server's own
 * `IDENTITY_LOCKED_GROUPS` rename/delete block in `explore.ts` (see that constant's doc comment for
 * the full reasoning). 2026-08-11 judgment call, still true after `script`'s CONTENT became editable
 * (2026-08-29 — see `explore.ts`'s `CONTENT_EDIT_LOCKED_GROUPS`): a silent rename or delete would
 * reopen the "nobody breaks the page from this screen" hole through a `<script src>` or similar
 * reference this screen has no way to find and fix (unlike a page rename, which gets a URL-change
 * warning because the renderer tracks page routes — nothing tracks arbitrary cross-file references the
 * same way). This client-side copy only avoids a pointless round trip; the server is the real
 * enforcement point. Shared by {@link startRename} and `openDeleteConfirm` (2026-08-29) — one set, not
 * two that could drift apart.
 */
export const IDENTITY_LOCKED_GROUPS: ReadonlySet<ThemeFileGroup> = new Set(["script", "other"]);

/**
 * `t(key)` with its one `{token}` placeholder filled by `value`. The replacement is a function, so a
 * `$&` or `$1` in a file name is inserted as written rather than read as a replacement pattern.
 *
 * @complexity O(k) in the translated string's length.
 */
export function translateWith({ t, key, token, value }: { t: Translate; key: string; token: string; value: string }, _options = {}): string {
  return t(key).replace(`{${token}}`, () => value);
}

/** The refusal copy per `action`: one whole sentence per case, so each locale can word it freely. */
const LOCKED_IDENTITY_COPY = {
  renamed: {
    page: "{file} can't be renamed — every theme requires this exact page to load at all.",
    file: "{file} can't be renamed — every theme requires this exact file to load at all.",
    group:
      "{file} can't be renamed — this file type is read-only in Explore, and renaming it could break a page or script that still refers to it by this name.",
  },
  deleted: {
    page: "{file} can't be deleted — every theme requires this exact page to load at all.",
    file: "{file} can't be deleted — every theme requires this exact file to load at all.",
    group:
      "{file} can't be deleted — this file type is read-only in Explore, and deleting it could break a page or script that still refers to it by this name.",
  },
} as const;

/** Use the server's v1/v2 layout resolver to explain required-file and group refusals inline.
 *  The server still enforces file identity, including restrictions the client cannot see. */
export function lockedIdentityChangeReason(
  { path, kind, apiVersion, action, t }: {
    path: string; kind: ThemeFileGroup | undefined; apiVersion: 2 | undefined; action: "renamed" | "deleted"; t: Translate;
  },
  _options = {},
): string | null {
  const layout = resolveThemeLayout({}, { apiVersion });
  const required = layout.requiredFiles.includes(path);
  if (!required && (kind === undefined || !IDENTITY_LOCKED_GROUPS.has(kind))) return null;
  const copy = LOCKED_IDENTITY_COPY[action];
  const key = path === layout.indexPagePath ? copy.page : required ? copy.file : copy.group;
  return translateWith({ t, key, token: "file", value: path });
}


/**
 * The error a failed rename reports: a `NAME_TAKEN` conflict names the taken `name`, any other
 * `Error` its own message, and anything else a generic fallback. Pulled out of `performRename`'s
 * `catch` under the complexity ceiling.
 */
export function renameErrorMessage({ e, name, t }: { e: unknown; name: string; t: Translate }, _options = {}): string {
  if (e instanceof ApiError && e.code === "NAME_TAKEN") {
    return translateWith({ t, key: "'{name}' already exists in this theme", token: "name", value: name });
  }
  return themeRequestError({ error: e, key: "failed to rename file", t: t });
}

/** Copy for the reset route's 409 codes, keyed by `ApiError.code`. `{file}` is the file being reset. */
const RESET_REFUSAL_COPY: ReadonlyMap<string, string> = new Map([
  ["ORIGINAL_LAYOUT_MISMATCH", "This theme's saved original doesn't match its current layout, so its files can't be reset."],
  ["NOT_IN_ORIGINAL", "{file} isn't in this theme's original, so there's nothing to reset it to."],
  ["NO_ORIGINAL", "This theme has no stored original, so nothing can be reset."],
]);

/**
 * The error a failed reset of `path` reports: the translated copy for a refusal code in
 * {@link RESET_REFUSAL_COPY}, else any `Error`'s own message (a server refusal with no copy here keeps the
 * server's English), else a translated generic fallback. Pulled out of `reset`'s `catch` under the
 * complexity ceiling, like {@link renameErrorMessage}.
 *
 * @complexity O(k) in the message length.
 */
export function resetErrorMessage({ e, path, t }: { e: unknown; path: string; t: Translate }, _options = {}): string {
  const copy = e instanceof ApiError && e.code !== undefined ? RESET_REFUSAL_COPY.get(e.code) : undefined;
  if (copy !== undefined) return translateWith({ t, key: copy, token: "file", value: path });
  return themeRequestError({ error: e, key: "failed to reset file", t: t });
}
