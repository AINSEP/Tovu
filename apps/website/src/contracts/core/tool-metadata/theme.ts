import type { ToolMetadataById } from '@jini-ai/core';
import type { ToolApprovalPolicy } from '@jini-ai/core/contracts/site/tool-metadata-approval-policy';

const THEME_AUTHORING = "theme-authoring";

/** These tools share one content-replacement preflight, including when the caller passes items.
 * Revisions keep the old bytes in the bounded .trash/revisions store, so overwrites run directly.
 * Owner rule: only permanent deletes ask for confirmation; `edit` keeps new-file batches batchable. */
export const THEME_CONTENT_REPLACEMENT_TOOL_IDS = ['theme_write_file', 'theme_edit_file', 'theme_reset_file', 'theme_import_file_from_url', 'theme_import_local_file'] as const;

/** theme registration declarations; shared placement rationale is in ./index.ts. */
export const toolMetadata = {
  theme_plan_bundle: {
    search: {
      keywords: "theme bundle plugin requirements dependencies preview install plan",
      queries: [
        "Which plugins does this theme need?",
        "What will be installed if I turn on this theme?",
      ],
    },
    approval: { class: "read", confirmation: "direct" },
  },
  theme_list_held_back: {
    search: { keywords: "list held back quarantined import themes" },
    approval: { class: "read", confirmation: "direct" },
  },
  theme_check_held_back: {
    search: { keywords: "check validate held back quarantined theme digest restore plan" },
    approval: { class: "read", confirmation: "direct" },
  },
  theme_restore_held_back: {
    title: "Restore a held-back theme",
    summary: "Moves the checked version of a quarantined theme into the installed themes folder.",
    search: { keywords: "restore recover quarantined held back imported theme" },
    // Moving checked files out of quarantine changes the host trust boundary.
    approval: { class: "edit", confirmation: "direct" },
  },
  "theme_get_preview_switcher": {
    search: { keywords: "theme preview switcher banner demo installed choices read settings" },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "theme_update_preview_switcher": {
    search: { keywords: "theme preview switcher banner demo enable disable themes labels top static live settings" },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "theme_list_page_publications": {
    search: { keywords: "theme standalone page visibility publication published unpublished about pricing list" },
    approval: { class: 'read', confirmation: 'direct' },
  },

  "theme_copy_file": {
    guidanceCapabilities: [THEME_AUTHORING, "ui-design"],
    search: {
      keywords: "theme file copy duplicate clone branch variant new name",
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  // The only tool that creates a theme: copies one into a new folder (owner-approved 2026-10-08).
  "theme_duplicate": {
    title: "Copy a theme",
    summary: "This creates a new theme copy and can make it the site's active theme.",
    guidanceCapabilities: [THEME_AUTHORING, "ui-design"],
    search: {
      keywords: "theme duplicate copy clone fork new theme from existing create make start redesign variant based on scaffold",
      queries: [
        "Duplicate this theme.",
        "Copy the active theme into a new theme.",
        "Make a new theme from an existing one.",
        "Create a new theme based on tovu-theme called Roastery.",
        "Start a redesign without touching the live theme.",
      ],
    },
    // A private copy is reversible authoring; activating it changes the live site's appearance.
    approval: { class: 'edit', confirmation: 'policy', rule: 'theme-activation' },
  },
  "theme_edit_file": {
    guidanceCapabilities: [THEME_AUTHORING, "ui-design"],
    search: {
      keywords: "theme stylesheet css template edit change design code file one line small change patch replace single word snippet section footer copyright text font fonts typography color colors colour primary brand palette style styles look",
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  // URL binary import (2026-10-08); local imports share its validation and persistence.
  "theme_import_file_from_url": {
    guidanceCapabilities: [THEME_AUTHORING, "ui-design"],
    search: {
      keywords: "theme import download fetch font fonts woff woff2 ttf otf typeface webfont self-host image logo icon favicon binary asset file from url into theme folder",
      queries: [
        "Download the source site's font files into the new theme.",
        "Self-host this woff2 font in the theme.",
        "Save this logo image into the theme's assets folder.",
        "Import the favicon from that URL into the theme.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "theme_import_local_file": {
    guidanceCapabilities: [THEME_AUTHORING, "ui-design"],
    search: {
      keywords: "theme import local file folder drop tovuize font woff woff2 ttf otf image logo icon favicon binary asset copy",
      queries: [
        "Copy the dropped website's fonts into its theme.",
        "Import a local favicon into this theme.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "theme_list": {
    search: {
      keywords: "theme themes design appearance skin installed",
      queries: [
        "What themes do we have installed?",
        "Is our current theme valid, or does it have errors?",
        "Can you show me the theme id I need for other theme tools?",
        "What's the validation status of each theme?",
        "List every theme available on the site.",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "theme_list_files": {
    search: {
      keywords: "theme files templates stylesheets css list design",
      queries: [
        "What files does this theme actually have?",
        "Can you show me the folder structure of a theme?",
        "I want to see what templates exist before I edit one.",
        "What's inside the theme's templates folder?",
        "Can you list the files in a theme without guessing filenames?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "theme_read_file": {
    search: {
      keywords: "theme stylesheet css template view read design code file",
      queries: [
        "Can you show me the contents of this theme file?",
        "I want to read the home template's Liquid code.",
        "Can you open theme.json for this theme?",
        "Show me the raw text of one file inside the theme.",
        "Can I read a file from outside the theme's own folder?",
      ],
    },
    approval: { class: 'read', confirmation: 'direct' },
  },
  "theme_rename_file": {
    search: {
      keywords: "theme file rename renaming move name change filename css template stylesheet",
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  "theme_rescan": {
    search: {
      keywords: "rescan themes refresh themes new theme folder not showing reload themes",
      queries: [
        "Rescan themes after I added a folder.",
        "Refresh themes; my new theme folder is not showing.",
        "Reload themes from disk.",
        "Pick up my new theme folder without restarting.",
        "Scan for added, removed or invalid themes.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  // Prefer the dedicated copy tool; read+write remains a valid composition with pinned vocabulary.
  "theme_reset_file": {
    title: 'Restore the original theme file',
    summary: 'This replaces the customized theme file with its original contents.',
    guidanceCapabilities: [THEME_AUTHORING, "ui-design"],
    search: {
      keywords: "theme file reset restore revert original undo pristine default discard changes modified changed header footer template",
      queries: [
        "Undo my changes to the header template.",
        "Restore a theme file to its original version.",
        "Discard my stylesheet edits and reset it.",
        "Bring back the original footer template in my theme.",
        "Can you revert this theme file from its stored pristine copy?",
      ],
    },
    approval: { class: 'restore-over-existing', confirmation: 'direct' },
  },
  "theme_restore_trashed_file": {
    search: {
      keywords: "theme file bring back undelete recover",
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  // Switching the rendered theme is distinct from editing one theme's files (F7a).
  // Owner decision 2026-11-02 (YC demo): the chat switched the LIVE site to a theme it had just
  // rebuilt without asking. Activation changes what every visitor sees, so it is `publish` (the
  // action leaves this site's draft state) and goes through the confirmation card.
  "theme_set_active": {
    title: 'Switch the live site theme',
    summary: 'This changes the theme every visitor of the live site sees.',
    search: {
      keywords: "theme switch activate change active theme live site look design",
      queries: [
        "Switch my site to the Nordic theme.",
        "Activate an installed theme on my live site.",
        "Change which theme my site uses.",
        "Set the active theme to my existing design.",
        "Turn off the theme on my site.",
      ],
    },
    approval: { class: 'publish', confirmation: 'policy' },
  },
  "theme_set_page_published": {
    title: "Publish a standalone theme page",
    summary: "Makes the selected standalone theme page public.",
    search: {
      keywords: "static theme standalone about pricing visibility publishedPages allowlist",
      queries: [
        "Publish the about page supplied by this theme.",
        "Unpublish a standalone static theme page.",
        "Hide the pricing page in this theme.",
        "Show this theme page publicly again.",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
  // Whole-theme delete (owner-approved 2026-10-08): the folder goes to the Trash; refused for the active theme.
  "theme_trash": {
    search: {
      keywords: "theme themes delete remove trash get rid of uninstall whole theme old unused theme folder",
      queries: [
        "Delete this theme.",
        "Remove the old theme I'm not using.",
        "Get rid of the luvira theme.",
      ],
    },
    approval: { class: 'trash', confirmation: 'policy' },
  },
  "theme_trash_file": {
    search: {
      keywords: "theme file delete remove trash soft delete",
    },
    approval: { class: 'trash', confirmation: 'policy' },
  },
  "theme_write_file": {
    guidanceCapabilities: [THEME_AUTHORING, "ui-design"],
    search: {
      keywords: "theme stylesheet css template edit change design code file overwrite replace whole file copy duplicate clone font fonts typography color colors colour primary brand palette style styles look",
      queries: [
        "Can you update this theme template for me?",
        "How do I edit a theme file — does it check for errors after saving?",
        "I want to overwrite a template file completely, not patch it.",
        "What happens to the live site if I write invalid code to a theme file?",
        "Can you create a new file inside the theme folder?",
      ],
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },

  // --- theme ---------------------------------------------------------------------------------------
  // Read then write-to-a-new-path can copy a theme file safely: it has no row-scoped placement id
  // to orphan. Copy vocabulary remains pinned even alongside the dedicated copy tool.
  "preview_reload": {
    search: {
      keywords: "preview reload refresh hard cache theme css stylesheet template navigate page changes saved",
    },
    approval: { class: 'edit', confirmation: 'direct' },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
