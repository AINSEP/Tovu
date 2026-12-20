import { MAX_THEME_READ_CONTEXT, MAX_THEME_READ_LINES } from "./theme-read-limits.js";
import type { AgentToolDefinition } from "@jini-ai/core";
import { MAX_THEME_FILE_BYTES } from "./theme-files.js";

const MUTATES_DURABLE_STATE = "mutates-durable-state";

/**
 * @file The Themes domain's agent-tool catalog, instantiating SPEC-016 REQ-22's naming/callability
 * convention (the same shape `redirects/agent-tools.ts`, `seo/agent-tools.ts`, and every other
 * domain catalog already use).
 *
 * Purpose:
 * A static, in-process catalog describing every agent-callable tool this domain exposes: list the
 * discovered themes, list one theme's files, read one file, write one file.
 *
 * Why this domain is deliberately BROADER than every other one here, and why that is sound rather
 * than an exception being carved out:
 *
 * Every other domain in this repo exposes narrow, schema-validated operations — `redirects_create`
 * takes a match type and a target, not a row of SQL. That narrowness IS the safety boundary there,
 * because the durable state behind those tools has no independent validator: nothing re-checks a
 * redirect rule after it is written, so the only place to enforce "a redirect is well-formed" is the
 * operation that creates one.
 *
 * Theme content is not like that, and never was. A theme is validated at LOAD time, every time,
 * against validators that have no idea who wrote the file:
 *   - a `.liquid` template must pass `liquid-allowlist.ts` (tag/filter allowlist, AST-walked),
 *   - a `.hbs` template must pass `handlebars-allowlist.ts` (helper/expression allowlist, no
 *     partials, no decorators, no raw output outside one sanctioned path),
 *   - a `.json` template is a closed block vocabulary the declarative renderer will not step
 *     outside of,
 *   - and whichever tier it is, rendering happens inside a `worker_threads` sandbox with a
 *     wall-clock timeout and V8 heap caps, falling back to a built-in body on any failure.
 * A human typing a template in an editor, an external coding agent editing the checkout, and this
 * in-app tool all produce a file on disk that goes through exactly that same gate. A narrow
 * `theme_set_template_header_tagline`-style tool would therefore buy no safety at all — it would
 * only buy inexpressiveness, while the actual guarantee stayed where it already is.
 *
 * So the boundary this catalog enforces is the one that IS load-bearing: WHICH FILES. Not which
 * edit. `theme_read_file`/`theme_write_file` resolve strictly inside one theme's own folder, under a
 * recognized theme root, with a real path-containment check (`theme-files.ts` — resolve first,
 * compare with `path.relative`, then re-verify against the `realpath` of the deepest existing
 * ancestor, so neither `../` traversal nor a symlink escape passes). That same reasoning is exactly
 * why this shape would NOT be sound for arbitrary filesystem access: there is no equivalent
 * load-time validator for "any file on the disk".
 *
 * Deliberate absences (the point of a catalog, not an oversight):
 * - `theme_delete_file` (HARD delete). Destructive and irreversible: not every file has a retained
 *   replacement revision, so a deleted `home.liquid` can be gone, and the theme it belonged
 *   to silently drops to `status: "invalid"`. Same caution class as every other domain's excluded
 *   irreversible operation (`redirects_import`'s mass live-routing change, Recovery's
 *   `backup_execute_restore`, Database's `database_execute_migrate_forward`).
 *
 *   Owner decision, 2026-08-30, resolving the "should the human Explore screen gaining its own
 *   gated file-delete route reopen this" question raised the same day: **agents get soft-delete
 *   only; hard delete stays human-gated.** `theme_trash_file`/`theme_restore_trashed_file` (below)
 *   are the agent-reachable, fully-reversible alternative — moving a file into `.trash/` (never
 *   removing bytes) through the exact same `validateFileIdentityChange` gate rename uses, so a
 *   theme's own required files, a built theme's generated tree, and `script`/`other`-group files
 *   stay just as un-trashable as they are un-renamable. `theme_delete_file` itself stays OUT of this
 *   catalog, unconditionally: `assistant/__tests__/tool-registrations.themes.test.ts`'s "no
 *   whole-theme or file-delete operation is agent-callable..." test asserts this by name and is
 *   certified to stay that way — do not add it, and do not weaken that test to add it.
 * - `theme_rename_folder` / `theme_create` / `theme_delete`. A theme's folder name IS its id
 *   (`loadTheme` fails a theme whose `theme.json` id disagrees with its folder), and the active
 *   theme is referenced by that id from presentation settings. Renaming or removing a folder can
 *   therefore break the LIVE site's active-theme resolution — a blast radius categorically wider
 *   than editing a FILE inside one theme, and one no per-file containment check constrains. Left
 *   out this pass on the same basis. (`theme_rename_file`, below, only ever touches a file inside an
 *   already-discovered theme's own folder — a different, narrower operation from renaming the
 *   folder itself, and not what this bullet excludes.) `theme_duplicate` (owner-approved
 *   2026-10-08, `duplicate-theme-tool.ts`) is not a `theme_create` either: it only ADDS a copy under
 *   a fresh id nothing references yet and never writes, renames, or removes an existing folder, so
 *   none of the active-theme blast radius above applies.
 *
 *   `theme_delete` stays unwired, but a whole theme CAN now be removed reversibly: `theme_trash`
 *   (owner-approved 2026-10-08, `trash-theme-tool.ts`) moves the folder to the Trash (restorable via
 *   `trash_restore_item`) and refuses the active theme, so the blast radius above cannot happen.
 * - Nothing here touches the ACTIVE theme selection. `theme.set` is a separate operation, exposed
 *   both to a human (`server/inbound/admin-http/routes/presentation/patch-active-theme.ts`) and, as
 *   of F7a (2026-09-24), to an agent (`theme_set_active`, `features/theme/set-active-theme-tool.ts`
 *   — deliberately its OWN file/catalog, not an entry in THIS catalog: it shares no validator with
 *   the file operations above, and it is the one write this domain's own `writableThemeIds`-shaped
 *   allowlist governs); this domain edits theme content, it does not decide which theme the site
 *   serves.
 *
 * How it relates to the project:
 * The server-side tool filter (ADR-014) consumes this catalog to decide which tool names an agent
 * session may even see; `authorize()` (ADR-021 §2) enforces the actual permission checks at call
 * time — this module only declares the catalog shape, it performs no I/O and no enforcement itself.
 *
 * Architectural role:
 * `theme` feature domain. Imports only its own domain's constants, so the published JSON Schemas
 * cannot drift from the validators — same discipline `redirects/agent-tools.ts` uses.
 */

/**
 * The permission gating reads in this domain. Reused rather than invented: `theme.set` is what
 * already gates the presentation/theme surface a human operator reaches
 * (`patch-active-theme.ts`, `apps/website/src/server/inbound/admin-http/routes/themes/list.ts`), so anyone who can already see and switch the
 * workspace's themes can read their files.
 */
export const THEME_READ_PERMISSION = "theme.set";

/**
 * The permission gating writes. A NEW permission rather than a reuse of `theme.set`, because the
 * existing catalog had no natural fit: `theme.set` is described as "Change the active
 * theme/presentation settings" — choosing among already-validated themes, an operation whose worst
 * outcome is the site looking wrong until it is switched back. Editing a theme's source files is a
 * different capability with a different worst case (a template that fails validation takes that
 * theme's pages to the fallback body until fixed), so it gets its own string and is granted to
 * `admin` but not `editor` in the built-in seed — while `theme.set` stays granted to both.
 */
export const THEME_WRITE_PERMISSION = "theme.edit";

/** Shared discovery guidance for the five tools using the content-replacement preflight. */
/** Script consent for theme files: only the page and post writers got this through `editGuidance`, and a theme
 *  template is where tracker tags most often land (overlay-playbook plan row B5). */
const THEME_SCRIPT_CONSENT_GUIDANCE = ' Declare optional scripts as {src, consent:[category]} instead of pasting executable tracker tags; omitted consent runs automatically, and several categories must all be allowed. Check permission with window.jiniConsent.allows({consent:[...]}). Existing raw scripts need author review: adding a declaration does not disable the old tag. Full-document themes need a supported document asset slot before consent can load; report that gap rather than rewriting stored pages.';

export const THEME_FILE_REPLACEMENT_GUIDANCE = ' Reversible file replacements run directly without confirmation, including items batches. Previous bytes are retained in .trash/revisions until you explicitly permanently delete them. Read text revisions with theme_read_file; theme_restore_trashed_file can recover to an unoccupied path where the existing file-identity rules allow. New files need no replacement confirmation.';

const THEME_ID_PROPERTY = {
  type: "string",
  minLength: 1,
  description: "A theme's id, exactly as returned by content_read.theme (it is also the theme's folder name).",
  // content_read.theme lists every theme with its id (the old theme_list id is retired), so a call without it is told where to look.
  obtainFrom: "content_read.theme",
} as const;

const RELATIVE_PATH_PROPERTY = {
  type: "string",
  minLength: 1,
  description:
    "A path relative to the theme's own folder, e.g. 'theme.json', 'tokens.json', 'styles.css', or 'templates/home.liquid'. Must stay inside that folder: an absolute path, or one escaping via '../', is refused. Use theme_list_files to discover what exists.",
} as const;

const LIST_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [],
  properties: {
    tier: {
      type: "string",
      enum: ["declarative", "templated", "handlebars", "static", "code"],
      description:
        "Filter to themes of exactly this capability tier. 'declarative' = JSON block trees, 'templated' = LiquidJS, 'handlebars' = Handlebars, 'static' = plain HTML/CSS/JS pages, 'code' = signed-plugin JS (reserved, no themes exist). Omit to list every tier.",
    },
    status: {
      type: "string",
      enum: ["valid", "invalid"],
      description: "Filter to themes in exactly this validation status. Omit to list both.",
    },
  },
} as const;

const LIST_FILES_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["themeId"],
  properties: {
    themeId: THEME_ID_PROPERTY,
    includeTrash: {
      type: "boolean",
      description:
        "Include files currently in this theme's trash (paths starting with '.trash/'), soft-deleted via theme_trash_file. Defaults to false — trashed files are hidden from the ordinary listing. Set true to see what can be restored with theme_restore_trashed_file.",
    },
  },
} as const;

const READ_FILE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["themeId", "path"],
  properties: {
    themeId: THEME_ID_PROPERTY,
    path: RELATIVE_PATH_PROPERTY,
    offset: {
      type: "integer", minimum: 0,
      description: "UTF-8 byte offset from nextOffset to continue a paged read; default zero. Keep startLine/lineCount unchanged when continuing a line window. Cannot be combined with find.",
    },
    startLine: {
      type: "integer", minimum: 1,
      description: "First line to return (1-based). Defaults to 1 when lineCount is given.",
    },
    lineCount: {
      type: "integer", minimum: 1, maximum: MAX_THEME_READ_LINES, default: MAX_THEME_READ_LINES,
      description: "Maximum lines in a window, or search range when find is given. Read windows default to 2000; search ranges extend to EOF when omitted.",
    },
    find: {
      type: "string", maxLength: 200,
      description: "Search text inside theme files with this case-sensitive plain substring. Optional startLine/lineCount limit the search and context to that range; omitted lineCount searches through EOF. Returns up to 50 matching lines with context, merging overlapping windows. Each window is capped at 2000 characters and all windows at 4000 characters per item; returned.truncated and returned.hint explain omitted text.",
    },
    context: {
      type: "integer", minimum: 0, maximum: MAX_THEME_READ_CONTEXT, default: 3,
      description: "Lines before and after each matching line when find is given. Defaults to 3; maximum 20. Larger integers are clamped to 20 with a result note; negatives and non-integers are refused.",
    },
  },
} as const;

const WRITE_FILE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["themeId", "path", "content"],
  properties: {
    themeId: THEME_ID_PROPERTY,
    path: RELATIVE_PATH_PROPERTY,
    content: {
      type: "string",
      maxLength: MAX_THEME_FILE_BYTES,
      description: `The file's complete new contents as UTF-8 text. This is an overwrite, not a patch — send the whole file. Up to ${MAX_THEME_FILE_BYTES} bytes. For a small change to a large file, theme_edit_file is usually cheaper and safer: it replaces one exact substring instead of requiring you to re-send the entire file.`,
    },
    overwriteOversized: {
      type: "boolean",
      description: `Set to true only to replace an EXISTING file larger than ${MAX_THEME_FILE_BYTES} bytes. theme_read_file cannot read a file that size, so without this flag the write is refused instead of discarding contents you never saw. Not needed for a new file or one within the limit.`,
    },
  },
} as const;

/**
 * `oldString`/`newString` share {@link WRITE_FILE_SCHEMA}'s own `content` ceiling: an edit's RESULT
 * still goes through `writeThemeFile`, which enforces {@link MAX_THEME_FILE_BYTES} on the file as a
 * whole regardless of how it was produced, so capping each half at the same bound is a schema-level
 * early rejection of an input that could never succeed, not a new limit.
 */
const EDIT_FILE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["themeId", "path", "oldString", "newString"],
  properties: {
    themeId: THEME_ID_PROPERTY,
    path: RELATIVE_PATH_PROPERTY,
    oldString: {
      type: "string",
      aliases: ["old_string"],
      minLength: 1,
      maxLength: MAX_THEME_FILE_BYTES,
      description:
        "The EXACT existing text to replace, byte-for-byte (including whitespace/indentation) — read the file first with theme_read_file to copy it precisely. Must appear in the file exactly once, unless replaceAll is true; zero matches or more than one match (with replaceAll left false) is refused rather than guessed at.",
    },
    newString: {
      type: "string",
      aliases: ["new_string"],
      maxLength: MAX_THEME_FILE_BYTES,
      description: "The text to put in oldString's place. May be an empty string to delete oldString outright. An edit that would leave the whole file empty (or whitespace-only) is refused unless intent is 'delete'.",
    },
    intent: {
      type: "string",
      enum: ["delete"],
      description: "Pass 'delete' only to confirm an edit that empties the WHOLE file. Not needed for ordinary deletions (an empty newString removing part of the file).",
    },
    replaceAll: {
      type: "boolean",
      description: "Replace every occurrence of oldString instead of requiring exactly one. Defaults to false.",
    },
  },
} as const;

const RENAME_FILE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["themeId", "path", "name"],
  properties: {
    themeId: THEME_ID_PROPERTY,
    path: RELATIVE_PATH_PROPERTY,
    name: {
      type: "string",
      minLength: 1,
      description:
        "The new bare FILENAME (not a path) — no '/' or '\\', and it stays in the same folder as path. Renaming also cannot change the file's extension (e.g. 'x.css' to 'y.css' is fine, 'x.css' to 'x.html' is refused): the extension decides how a browser serves the file, so it must survive a rename unchanged.",
    },
  },
} as const;

/** Trash, reset and copy validate the same theme and source path. */
const THEME_PATH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["themeId", "path"],
  properties: { themeId: THEME_ID_PROPERTY, path: RELATIVE_PATH_PROPERTY },
} as const;

const RESTORE_TRASHED_FILE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["themeId", "trashedPath"],
  properties: {
    themeId: THEME_ID_PROPERTY,
    trashedPath: {
      type: "string",
      minLength: 1,
      description:
        "The exact trashedPath a prior theme_trash_file call returned (or one seen via theme_list_files with includeTrash: true) — looks like '.trash/1730000000000/pages/about.html'.",
    },
    restoreTo: {
      type: "string",
      minLength: 1,
      description:
        "Where to put the file back. Omit to restore to its original path (recovered from trashedPath itself); pass this only to restore to a DIFFERENT path than where it was trashed from — e.g. if something else already occupies the original path.",
    },
  },
} as const;
function themeDiscoveryCatalog(): AgentToolDefinition[] {
  return [
    {
      name: "theme_list_page_publications",
      description:
        "List standalone page publication states in one static-tier theme to see which pages are publicly served.\n" +
        "Use when: checking whether standalone static-theme pages such as about or pricing are published before calling theme_set_page_published.\n" +
        "Don't use when: changing a page's published state (use theme_set_page_published instead), listing CMS pages (use content_read.page instead), or listing all files in a theme (use theme_list_files instead).\n" +
        "Arguments: themeId — required static theme id from content_read.theme/theme_list.\n" +
        "Returns: { pages: [{ themeId, page, published }] } sorted by page id (excludes index, 404, and declared template shells; undeclared publication defaults to false).\n" +
        "Side effects: None; reads fresh theme files from disk without modifying any state.\n" +
        "Fails when: caller lacks theme.set permission, or throws ToolInputError or ThemePathError if themeId is missing/unknown or the theme's tier is not 'static'.\n" +
        'Keywords: theme page visibility, static theme pages, published theme pages. Example requests: "Show which static pages are published in the studio theme"; "Check if the about page in my theme is public".',
      sideEffects: "none", authorization: { permission: THEME_READ_PERMISSION },
      inputExample: { themeId: "studio" },
      inputSchema: { type: "object", additionalProperties: false, required: ["themeId"], properties: { themeId: THEME_ID_PROPERTY } },
    },
    {
      name: "preview_reload",
      description:
        "Reload every open admin theme/site preview pane with fresh HTML, CSS, and JS, optionally navigating to a site-relative path.\n" +
        "Use when: refreshing open admin preview windows after theme or content edits, or jumping the preview to a specific page such as /about.\n" +
        "Don't use when: rescanning newly created theme folders from disk (use theme_rescan instead) or capturing a screenshot of a page (use web_screenshot_page instead).\n" +
        "Arguments: path — optional site-relative public URL starting with '/' (must not target a reserved preview path).\n" +
        "Returns: { reloaded: true, ... } with the preview refresh trigger details.\n" +
        "Side effects: Signals open admin preview windows to reload or navigate; writes a refresh trigger under themesDir. Does not change published content, theme files, or the active theme.\n" +
        "Fails when: caller lacks theme.set permission, or throws ToolInputError if path is malformed or targets a reserved preview path.\n" +
        'Keywords: reload preview, refresh theme preview, preview page. Example requests: "Reload the theme preview window"; "Open the pricing page in the admin preview".',
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: THEME_READ_PERMISSION },
      inputSchema: { type: "object", additionalProperties: false, properties: { path: { type: "string", description: "Optional site-relative public URL starting with /." } } },
    },
    {
      name: "theme_rescan",
      description:
        "Rescan the site's theme folders on disk and refresh the live in-memory theme registry.\n" +
        "Use when: a new theme folder was added or removed on disk after server boot, or an expected theme is missing from content_read.theme/theme_list.\n" +
        "Don't use when: listing already-discovered themes (use content_read.theme or theme_list instead) or reloading open preview windows (use preview_reload instead).\n" +
        "Arguments: Takes no arguments; pass an empty object {}.\n" +
        "Returns: { added, removed, invalid: [{ themeId, errors }] }; invalid themes remain discoverable with their validation errors.\n" +
        "Side effects: Replaces the live discovered-theme registry in memory from themesDir. Does not change the active theme selection or write theme files.\n" +
        "Fails when: caller lacks theme.set permission or malformed input throws ToolInputError.\n" +
        'Keywords: rescan themes, refresh theme list, discover new theme. Example requests: "Rescan the themes folder to pick up my new theme"; "Refresh the list of installed themes from disk".',
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: THEME_READ_PERMISSION },
      inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] },
    },
    {
      name: "theme_list",
      description:
        "List every discovered theme with its id, name, tier, validation status, validation errors, active flag, and the configured activeThemeId.\n" +
        "Use when: discovering valid themeIds for other theme tools, checking which theme is active, or inspecting theme validation errors.\n" +
        "Don't use when: listing files inside a specific theme (use theme_list_files instead) or listing quarantined import themes (use theme_list_held_back instead).\n" +
        "Arguments: tier — optional filter ('declarative', 'templated', 'handlebars', 'static', or 'code'); status — optional filter ('valid' or 'invalid'). Omit both to list all themes.\n" +
        "Returns: { themes: [{ ...themeView, active }], activeThemeId }; pass a theme's id into theme_list_files, theme_read_file, theme_write_file, or theme_set_active.\n" +
        "Side effects: None; read-only inspection (syncs the theme roster from disk before reading).\n" +
        "Fails when: caller lacks theme.set permission or invalid filter arguments throw ToolInputError.\n" +
        'Keywords: list themes, installed themes, active theme status. Example requests: "Show all installed themes and which one is active"; "List any invalid themes with validation errors".',
      sideEffects: "none",
      authorization: { permission: THEME_READ_PERMISSION },
      inputSchema: LIST_SCHEMA,
    },
    {
      name: "theme_list_files",
      description:
        "List every file path inside one theme's folder, relative to that theme directory, with optional inclusion of soft-deleted .trash/ files.\n" +
        "Use when: discovering what templates, styles, configs, or assets exist inside a theme before reading or editing, or finding .trash/ paths to restore.\n" +
        "Don't use when: reading or searching inside file contents (use theme_read_file with find instead) or listing files outside a theme folder (use fs_list_files instead).\n" +
        "Arguments: themeId — required theme id from content_read.theme/theme_list; includeTrash — optional boolean (default false; set true to include .trash/... files soft-deleted by theme_trash_file).\n" +
        "Returns: { themeId, files: string[] }; pass relative paths to theme_read_file, theme_edit_file, theme_write_file, or theme_restore_trashed_file.\n" +
        "Side effects: None; read-only directory listing inside the theme folder.\n" +
        "Fails when: caller lacks theme.set permission, or throws ToolInputError or ThemePathError if themeId is missing or unknown.\n" +
        'Keywords: list theme files, theme directory contents, inspect theme templates. Example requests: "List all files in the studio theme"; "Show trashed files inside my theme folder".',
      sideEffects: "none",
      authorization: { permission: THEME_READ_PERMISSION },
      inputExample: { themeId: "studio" },
      inputSchema: LIST_FILES_SCHEMA,
    }
  ];
}

function themeFileEditingCatalog(): AgentToolDefinition[] {
  return [
    {
      name: "theme_read_file",
      description:
        "Read raw UTF-8 text from one file inside a theme folder, with optional paging, line windows, or plain-substring search.\n" +
        "Use when: inspecting theme templates, CSS, JSON configs, or retained .trash/revisions files, or grepping text inside theme files using find.\n" +
        "Don't use when: listing available theme file paths (use theme_list_files instead), modifying a theme file (use theme_edit_file or theme_write_file instead), or reading files outside a theme folder (use fs_read_file instead).\n" +
        "Arguments: themeId — required theme id from content_read.theme/theme_list; path — required theme-relative path; offset — optional UTF-8 byte offset from nextOffset to continue a paged read (cannot combine with find); startLine — optional 1-based start line; lineCount — optional 1–2000 lines (defaults to 2000 for windows, EOF for find); find — optional case-sensitive substring up to 200 chars; context — optional 0–20 lines around matches (default 3, clamped to 20).\n" +
        "Returns: { themeId, path, content, truncated?, nextOffset? } (capped at 4000 UTF-8 bytes per full/window page; find caps at 50 matches, 2000 chars/window, 4000 chars/item), plus totalLines, totalBytes, and returned metadata for window/find reads.\n" +
        "Side effects: None; read-only file read.\n" +
        "Fails when: caller lacks theme.set permission, or throws ToolInputError or ThemePathError if themeId is unknown, path escapes the theme or is missing, the whole file exceeds 1 MB (MAX_THEME_FILE_BYTES), offset is combined with find or not a UTF-8 boundary, or line/context bounds are invalid.\n" +
        'Keywords: read theme file, grep theme code, inspect theme stylesheet. Example requests: "Read styles.css in the studio theme"; "Search for header links inside my theme templates".',
      sideEffects: "none",
      authorization: { permission: THEME_READ_PERMISSION },
      inputExample: { themeId: "studio", path: "styles.css" },
      inputSchema: READ_FILE_SCHEMA,
    },
    {
      name: "theme_write_file",
      description:
        "Create or fully overwrite one UTF-8 text file inside a theme folder, then immediately re-validate and reload the theme in place.\n" +
        "Use when: creating a new theme file or intentionally replacing a file's entire contents (max 1 MB)." + THEME_SCRIPT_CONSENT_GUIDANCE + "\n" +
        "Don't use when: making a small targeted change to an existing file (use theme_edit_file instead), writing binary fonts or images (use theme_import_file_from_url or theme_import_local_file instead), or starting a new theme folder (use theme_duplicate instead).\n" +
        "Arguments: themeId — required theme id from content_read.theme/theme_list; path — required theme-relative path; content — required full UTF-8 contents up to 1 MB; overwriteOversized — optional boolean (set true only to overwrite an existing file larger than 1 MB).\n" +
        "Returns: { themeId, path, bytesWritten, status, errors, theme, previousRevision?, warning? }; always inspect status ('valid' or 'invalid') and errors because an invalid write causes the live site to serve the fallback body until fixed.\n" +
        "Side effects: Writes the file to disk, reloads the theme into the live registry, and on replacement retains previous bytes in .trash/revisions (returned as previousRevision)." + THEME_FILE_REPLACEMENT_GUIDANCE + " Does not create a new theme folder (call theme_rescan if a new folder was added externally).\n" +
        "Fails when: caller lacks theme.edit permission, or throws ToolInputError, ThemePathError, or ThemeFileReadOnlyError if themeId is unknown, path escapes the theme or targets generated/trash/compiled-boundary files, raw external embeds are refused, content exceeds 1 MB, or an existing >1 MB file is overwritten without overwriteOversized: true.\n" +
        'Keywords: write theme file, overwrite template, create theme css. Example requests: "Create assets/custom.css in the studio theme"; "Replace templates/home.liquid with this updated markup".',
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: THEME_WRITE_PERMISSION },
      inputExample: { themeId: "studio", path: "assets/custom.css", content: "body { color: #212529; }" },
      inputSchema: WRITE_FILE_SCHEMA,
    },
    {
      name: "theme_edit_file",
      description:
        "Patch one existing UTF-8 text file inside a theme folder by replacing an exact byte-for-byte substring, then re-validate and reload the theme in place.\n" +
        "Use when: making a targeted edit or partial deletion inside an existing theme template, stylesheet, or JSON file after reading it with theme_read_file." + THEME_SCRIPT_CONSENT_GUIDANCE + "\n" +
        "Don't use when: creating a brand-new file or replacing the entire file (use theme_write_file instead), resetting a file to its installed original (use theme_reset_file instead), or editing binary assets (use theme_import_file_from_url or theme_import_local_file instead).\n" +
        "Arguments: themeId — required theme id from content_read.theme/theme_list; path — required existing theme-relative path; oldString — required exact existing substring (old_string alias accepted; must match once unless replaceAll is true); newString — required replacement text (new_string alias accepted; pass '' to delete text); replaceAll — optional boolean (default false); intent — optional 'delete' required only when the edit leaves the whole file empty or whitespace-only.\n" +
        "Returns: { themeId, path, occurrencesReplaced, bytesWritten, status, errors, theme, warning? }; always inspect status and errors.\n" +
        "Side effects: Rewrites the file on disk (retaining previous bytes in .trash/revisions) and reloads the live theme." + THEME_FILE_REPLACEMENT_GUIDANCE + " Does not touch other files.\n" +
        "Fails when: caller lacks theme.edit permission, or throws ToolInputError, ThemePathError, or ThemeFileReadOnlyError if themeId is unknown, path is missing/escaping/read-only/generated/trash, oldString matches zero times or multiple times with replaceAll false, the file would become empty without intent 'delete', raw external embeds or compiled-boundary checks fail, or result exceeds 1 MB.\n" +
        'Keywords: edit theme file, patch theme css, update theme template. Example requests: "Change the body text color in styles.css"; "Update the hero heading inside templates/home.liquid".',
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: THEME_WRITE_PERMISSION },
      inputExample: { themeId: "studio", path: "styles.css", oldString: "color: #000", newString: "color: #242424" },
      inputSchema: EDIT_FILE_SCHEMA,
    },
    {
      name: "theme_reset_file",
      description:
        "Reset one theme file byte-for-byte back to its pristine installed original from the theme's originals catalog and reload the theme.\n" +
        "Use when: discarding edits to a theme file and restoring the exact bytes captured when the theme was installed or duplicated.\n" +
        "Don't use when: recovering a recent pre-overwrite revision rather than the installed original (read .trash/revisions with theme_read_file and write back with theme_write_file instead) or restoring a soft-deleted file (use theme_restore_trashed_file instead).\n" +
        "Arguments: themeId — required theme id from content_read.theme/theme_list; path — required theme-relative path present in the theme's stored original.\n" +
        "Returns: { themeId, path, wasModified, bytesWritten, content, status, errors, theme } (wasModified is false and bytesWritten is 0 if bytes already match; content is null for files over 1 MB).\n" +
        "Side effects: Copies the original bytes over the live file when bytes differ (retaining prior bytes in .trash/revisions) and reloads the theme in place." + THEME_FILE_REPLACEMENT_GUIDANCE + " Does not reset other files or a compiled theme's generated tree.\n" +
        "Fails when: caller lacks theme.edit permission, or throws ToolInputError, ThemePathError, ThemeFileReadOnlyError, ThemeFileNoOriginalError (no stored original for this theme or file), or ThemeOriginalLayoutMismatchError (ORIGINAL_LAYOUT_MISMATCH).\n" +
        'Keywords: reset theme file, revert template to original, restore default stylesheet. Example requests: "Reset styles.css back to the original theme version"; "Revert my edits to templates/home.liquid".',
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: THEME_WRITE_PERMISSION },
      inputExample: { themeId: "studio", path: "styles.css" },
      inputSchema: THEME_PATH_SCHEMA,
    }
  ];
}

function themeFileManagementCatalog(): AgentToolDefinition[] {
  return [
    {
      name: "theme_rename_file",
      description:
        "Rename one file inside a theme folder while keeping it in the same directory and preserving its file extension, then reload the theme.\n" +
        "Use when: changing the filename of a page, partial, stylesheet, config, or asset inside a theme without changing its folder or extension.\n" +
        "Don't use when: duplicating a file to keep the original (use theme_copy_file instead), soft-deleting a file (use theme_trash_file instead), or restoring a file from .trash/ under a new path (use theme_restore_trashed_file with restoreTo instead).\n" +
        "Arguments: themeId — required theme id from content_read.theme/theme_list; path — required existing theme-relative file path (not inside .trash/); name — required bare filename (no '/' or '\\', same extension as path).\n" +
        "Returns: { themeId, path, renamedFrom, status, errors, theme }.\n" +
        "Side effects: Renames the file on disk (no-op if name is unchanged) and reloads the live theme. Does not update references to the old filename in other templates or CSS.\n" +
        "Fails when: caller lacks theme.edit permission, or throws ToolInputError, ThemePathError (file missing, inside .trash/, invalid name, destination exists, or extension changed), ThemeFileIdentityLockedError (required files such as index, theme.json, tokens.json, or script/other-group files), or ThemeFileReadOnlyError (built theme's generated tree).\n" +
        'Keywords: rename theme file, change asset filename, rename template. Example requests: "Rename assets/hero-old.jpg to hero.jpg in the studio theme"; "Change the filename of this partial inside my theme".',
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: THEME_WRITE_PERMISSION },
      inputExample: { themeId: "studio", path: "assets/hero-old.jpg", name: "hero.jpg" },
      inputSchema: RENAME_FILE_SCHEMA,
    },
    {
      name: "theme_copy_file",
      description:
        "Duplicate one file inside a theme folder byte-for-byte into the same directory under the next available numbered suffix (-1, -2, …), then reload the theme.\n" +
        "Use when: making a backup or experimental variant of a theme template, stylesheet, asset, or script before editing.\n" +
        "Don't use when: copying an entire theme into a new theme folder (use theme_duplicate instead) or renaming a file in place (use theme_rename_file instead).\n" +
        "Arguments: themeId — required theme id from content_read.theme/theme_list; path — required existing theme-relative source path (destination filename is always auto-computed).\n" +
        "Returns: { themeId, path, copiedFrom, status, errors, theme } with the generated copy path.\n" +
        "Side effects: Creates a new file copy in the same directory and reloads the live theme. Never modifies the source file.\n" +
        "Fails when: caller lacks theme.edit permission, or throws ToolInputError, ThemePathError (source missing or unsafe), or ThemeFileReadOnlyError (path inside .trash/ or a built theme's generated tree).\n" +
        'Keywords: copy theme file, duplicate template, clone theme asset. Example requests: "Make a copy of templates/home.liquid before I edit it"; "Duplicate styles.css inside the studio theme".',
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: THEME_WRITE_PERMISSION },
      inputExample: { themeId: "studio", path: "templates/home.liquid" },
      inputSchema: THEME_PATH_SCHEMA,
    },
    {
      name: "theme_trash_file",
      description:
        "Soft-delete one file inside a theme folder by moving it into that theme's .trash/ directory without erasing its bytes, then reload the theme.\n" +
        "Use when: removing an unused page, partial, stylesheet, or asset from a theme reversibly so it disappears from listings and rendering.\n" +
        "Don't use when: deleting an entire theme folder (use theme_trash instead), restoring a soft-deleted theme file (use theme_restore_trashed_file instead), or removing a Media Library asset (use media_trash_asset or trash_item instead).\n" +
        "Arguments: themeId — required theme id from content_read.theme/theme_list; path — required existing theme-relative path to soft-delete.\n" +
        "Returns: { trashed: true, cancelled: false, themeId, path, trashedPath, note, status, errors, theme }; keep trashedPath to restore with theme_restore_trashed_file.\n" +
        "Side effects: Moves the file into .trash/<timestamp>/<path> inside the theme folder and reloads the live theme. Does not permanently delete bytes (permanent removal is human-only in Explore).\n" +
        "Fails when: caller lacks theme.edit permission, or throws ToolInputError, ThemePathError (missing or unsafe path), ThemeFileIdentityLockedError (required files such as index, theme.json, tokens.json, or script/other-group files), or ThemeFileReadOnlyError (built theme's generated tree).\n" +
        'Keywords: delete theme file, trash theme asset, remove template file. Example requests: "Move assets/hero-old.jpg to the theme trash"; "Soft-delete the unused landing page file in my theme".',
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: THEME_WRITE_PERMISSION },
      inputExample: { themeId: "studio", path: "assets/hero-old.jpg" },
      inputSchema: THEME_PATH_SCHEMA,
    },
    {
      name: "theme_restore_trashed_file",
      description:
        "Restore one file previously soft-deleted with theme_trash_file out of the theme's .trash/ folder back to its original path or a chosen restoreTo path, then reload the theme.\n" +
        "Use when: recovering a soft-deleted theme file using the trashedPath returned by theme_trash_file or listed by theme_list_files with includeTrash: true.\n" +
        "Don't use when: restoring a whole trashed theme folder (use trash_restore_item with entityType 'theme' instead) or resetting an existing file to its installed original (use theme_reset_file instead).\n" +
        "Arguments: themeId — required theme id from content_read.theme/theme_list; trashedPath — required exact .trash/<number>/<original path> path; restoreTo — optional theme-relative path if restoring to a different location than the original.\n" +
        "Returns: { themeId, path, restoredFrom, status, errors, theme }.\n" +
        "Side effects: Moves the file out of .trash/ to its destination, prunes empty .trash ancestor directories, and reloads the live theme. Does not overwrite an existing file at the destination.\n" +
        "Fails when: caller lacks theme.edit permission, or throws ToolInputError, ThemePathError (malformed or missing trashedPath, or destination already exists), ThemeFileReadOnlyError (destination in .trash/ or generated tree), or ThemeFileIdentityLockedError (when restoreTo renames an identity-locked file).\n" +
        'Keywords: restore theme file, recover trashed template, undelete theme asset. Example requests: "Restore the deleted hero image from the studio theme trash"; "Put back the trashed template file into my theme".',
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: THEME_WRITE_PERMISSION },
      inputExample: { themeId: "studio", trashedPath: ".trash/assets/hero-old.jpg" },
      inputSchema: RESTORE_TRASHED_FILE_SCHEMA,
    }
  ];
}


/**
 * The Themes domain's fixed agent-tool catalog — see this file's header for the withheld operations
 * and why.
 *
 * @complexity O(1) — a fixed, statically-defined list.
 * @overallScore 100
 */
export function getThemesAgentToolCatalog(): AgentToolDefinition[] {
  return [
    ...themeDiscoveryCatalog(),
    ...themeFileEditingCatalog(),
    ...themeFileManagementCatalog(),
  ];
}
