/**
 * @file The storage domain's agent-tool catalog (ST-15c): `site_storage_report` (read-only) and
 * `site_storage_cleanup` (a dry run unless `dryRun: false`, and then only after the owner's card).
 * Wiring lives in `tool-registrations.ts`.
 */

const STORAGE_REPORT_TOOL_ID = "site_storage_report";
export const STORAGE_CLEANUP_TOOL_ID = "site_storage_cleanup";
const STORAGE_TOOL_PERMISSION = "storage.manage";

/** This domain's fixed catalog. @complexity O(1). */
export const storageAgentToolCatalog = [{
  name: STORAGE_REPORT_TOOL_ID,
  description:
    "Measure how much disk space this site uses by storage category and retention class, plus details of the last cleanup pass.\n" +
    "Use when: the site owner asks how much disk space the site is using or wants a breakdown of databases, uploads, themes, screenshots, shares, old copies, logs, and temp files before cleaning up.\n" +
    "Don't use when: previewing or running a storage cleanup (use site_storage_cleanup instead) or listing individual files on disk (use fs_list_files instead).\n" +
    "Arguments: Takes no arguments; pass an empty object {}.\n" +
    "Returns: Storage usage report grouped by category and retention class plus the last cleanup pass summary; never exposes filesystem paths.\n" +
    "Side effects: None; read-only disk usage measurement.\n" +
    "Fails when: authorization denies non-owner callers or callers lacking storage.manage, or throws ToolInputError if non-object input is supplied.\n" +
    'Keywords: disk usage, storage report, site size. Example requests: "How much disk space is my website using?"; "Show a breakdown of my site\'s storage".',
  sideEffects: "none" as const,
  authorization: { permission: STORAGE_TOOL_PERMISSION },
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
}, {
  name: STORAGE_CLEANUP_TOOL_ID,
  description:
    "Preview or clean up safe removable site storage (expired share files, old pre-migration copies beyond the newest five, and leftover temp folders) with owner confirmation.\n" +
    "Use when: the site owner wants to see how much reclaimable space can be freed (dryRun omitted or true) or actually free it (dryRun: false, which shows a confirmation card first).\n" +
    "Don't use when: viewing total disk usage across all categories (use site_storage_report instead) or permanently deleting site content like media, chats, revisions, or screenshots.\n" +
    "Arguments: dryRun — optional boolean (defaults to true for a read-only preview; false triggers an owner confirmation card); classes — optional array from ['cache', 'derived', 'old-copy'] (protected content classes are refused).\n" +
    "Returns: { cleaned, dryRun, pass } reporting bytes and items previewed or removed per policy.\n" +
    "Side effects: With dryRun true/omitted, none; with dryRun: false, shows a non-remembered confirmation card (errorCode SITE_STORAGE) and on approval removes only expired shares, old copies, and temp folders — never chats, revisions, screenshots, or media.\n" +
    "Fails when: authorization denies non-owner callers or callers lacking storage.manage, or throws ToolInputError on unexpected keys, non-boolean dryRun, invalid/protected classes, or if storage changed between preview and approval.\n" +
    'Keywords: clean up storage, free disk space, remove temp files. Example requests: "Preview how much disk space I can free up on my site"; "Clean up expired shares and temporary storage files".',
  sideEffects: "mutates-durable-state" as const,
  authorization: { permission: STORAGE_TOOL_PERMISSION },
  inputSchema: { type: "object", additionalProperties: false, properties: {
    dryRun: { type: "boolean", description: "Omit or true to only report what would be freed; false to clean up after the owner approves." },
    classes: { type: "array", items: { type: "string", enum: ["cache", "derived", "old-copy"] }, description: "Optional kinds of storage to include; content kinds are refused." },
  } },
}];
