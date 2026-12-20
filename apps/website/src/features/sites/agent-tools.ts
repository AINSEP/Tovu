import type { AgentToolDefinition } from "@jini-ai/core";
import { SITE_NAME_PATTERN } from "#src/platform/site-dir/index";
/**
 * @file The Sites domain's agent-tool catalog, instantiating SPEC-016 REQ-22's
 * naming/callability convention using Jini's shared tool definition contract.
 *
 * Purpose:
 * `sites_create_site` and `sites_switch_site` (2026-10-05) call `site-admin.ts`'s `createSiteForOwner` /
 * `activateSite`, the same functions the admin Sites screen's Create/Activate routes call.
 *
 * `sites_duplicate_site` — the assistant half of the "a designer/developer wants one site
 * per client" workflow `platform/site-dir/site-registry.ts`'s own `listSites`/`createSite` already
 * serve for the admin Sites screen (2026-09-04 sites-switcher decision). It maps 1:1 onto
 * `platform/site-dir/duplicate-site.ts`'s `duplicateSite`, the same function a future admin-HTTP
 * "Duplicate" button would call — there is no separate, tool-only implementation of what
 * "duplicate a site" means.
 *
 * Deliberately a NEW standalone domain (like `site-inspection`/`site-evidence`/
 * `custom-credentials` before it — see `server/runtime/composition/tool-catalog-manifest.ts`'s own
 * header for that precedent) rather than an addition to any existing catalog: multi-site management
 * is not part of any other domain's own subject matter.
 */

/**
 * Reused rather than invented: `system.write` is exactly what the admin Sites HTTP route already
 * gates Create/Activate on (`server/inbound/admin-http/routes/system/sites.ts`'s own header —
 * "Create/Activate are exactly the kind of system-process-affecting write `assistant-daemon.ts`'s
 * restart route already gates on `system.write`"). Duplicating a site is the same risk class: it
 * creates a new, real site directory on disk, exactly like Create does.
 */
export const SITES_WRITE_PERMISSION = "system.write";

const SITE_FOLDER_NAME_SCHEMA = { type: "string", minLength: 1, maxLength: 100, pattern: SITE_NAME_PATTERN.source } as const;

const DUPLICATE_SITE_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["sourceName", "targetName"],
  properties: {
    sourceName: {
      ...SITE_FOLDER_NAME_SCHEMA,
      description:
        "The EXISTING site's folder name under sites/ to duplicate (as listed by the admin Sites screen) — never a filesystem path. Lowercase letters, digits, and dashes only.",
    },
    targetName: {
      ...SITE_FOLDER_NAME_SCHEMA,
      description:
        "The NEW site's folder name under sites/. Must not already exist. Lowercase letters, digits, and dashes only — the same rule the admin Sites screen's own Create action (createSite) uses.",
    },
    displayName: {
      type: "string",
      minLength: 1,
      maxLength: 200,
      description: "The new site's display name (config.json.name). Defaults to targetName when omitted.",
    },
  },
} as const;

const CREATE_SITE_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name"],
  properties: {
    name: {
      ...SITE_FOLDER_NAME_SCHEMA,
      description: "The NEW site's folder name under sites/. Must not already exist. Lowercase letters, digits, and dashes only.",
    },
  },
} as const;

const SWITCH_SITE_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name"],
  properties: {
    name: {
      ...SITE_FOLDER_NAME_SCHEMA,
      description: "The folder name of an EXISTING registered site under sites/ (as returned by sites_list).",
    },
    restartNow: {
      type: "boolean",
      description: "Default true: under npm run dev, open or reuse the site's warm server and return its URL; a failed warm boot falls back to restarting. false = only save the choice.",
    },
  },
} as const;

/**
 * Every agent-callable tool this domain exposes. Wired 1-for-1 by `buildSitesRegistrations` — there
 * is no `unwiredToolIds` set here, which means any future catalog entry added without a handler is
 * a build failure.
 */
export const sitesAgentToolCatalog: readonly AgentToolDefinition[] = [
  {
    name: "sites_duplicate_site",
    description:
      "Duplicate an existing local site's portable content, uploads, themes, plugins, skills, and settings into a brand-new site directory under sites/<targetName>/.\n" +
      "Use when: standing up a new client or preview site starting from an existing local site found via sites_list.\n" +
      "Don't use when: creating an empty starter site (use sites_create_site instead), copying a single post/form/media item (use content_duplicate instead), or switching the active site (use sites_switch_site instead).\n" +
      "Arguments: sourceName — existing site folder name from sites_list (1–100 lowercase letters, digits, dashes); targetName — new unused folder name matching the same pattern; displayName — optional display name (1–200 chars, defaults to targetName).\n" +
      "Returns: { name, dir, siteId, sourceName } with the new site's folder name, directory path, fresh siteId, and sourceName.\n" +
      "Side effects: Creates a new sites/<targetName>/ directory, database, and registry entry with a new siteId (never copies chat history, backups, journals, exports, custom domain, or fixed port); never overwrites an existing site.\n" +
      "Fails when: authorization denies callers lacking system.write, or throws SitesInputError, SiteSwitchingDisabledError, SiteBindingNotSwitchableError, SourceSiteNotFoundError, ValidationError, InitDirNotEmptyError, or SiteDirInvalidError.\n" +
      'Keywords: clone site, copy website, duplicate site. Example requests: "Clone my studio site into a new preview site"; "Make a full copy of an existing local site for a new client".',
    sideEffects: "mutates-durable-state",
    authorization: { permission: SITES_WRITE_PERMISSION },
    inputExample: { sourceName: "studio", targetName: "studio-preview" },
    inputSchema: DUPLICATE_SITE_INPUT_SCHEMA,
  },
  {
    name: "sites_create_site",
    description:
      "Create a brand-new empty local site under sites/<name>/ from the starter template without switching the currently serving site.\n" +
      "Use when: the user wants a fresh empty local site folder and database on a host where site switching is enabled.\n" +
      "Don't use when: copying an existing site's content and theme (use sites_duplicate_site instead) or switching to an already-created site (use sites_switch_site instead).\n" +
      "Arguments: name — required new folder name (1–100 lowercase letters, digits, and dashes only; must not already exist).\n" +
      "Returns: { name, dir, siteId } for the created site; pass name to sites_switch_site afterwards to serve it.\n" +
      "Side effects: Creates a new sites/<name>/ directory, starter database, and config on disk; does not switch the active site.\n" +
      "Fails when: authorization denies callers lacking system.write, or throws SitesInputError or SiteAdminRefusalError (codes VALIDATION_ERROR, SITE_ALREADY_EXISTS, SITE_SWITCHING_DISABLED, or binding not switchable).\n" +
      'Keywords: create website, new site, initialize site. Example requests: "Create a brand-new empty site called portfolio"; "Set up a fresh local website from scratch".',
    sideEffects: "mutates-durable-state",
    authorization: { permission: SITES_WRITE_PERMISSION },
    inputExample: { name: "studio-preview" },
    inputSchema: CREATE_SITE_INPUT_SCHEMA,
  },
  {
    name: "sites_switch_site",
    description:
      "Switch the active local site to another registered site, saving the next-launch choice and optionally opening a warm dev server.\n" +
      "Use when: the user asks to switch to or open another registered local site whose folder name you read from sites_list.\n" +
      "Don't use when: only reading data from another site without switching (pass the `site` parameter to a read tool instead), listing sites (use sites_list instead), or opening a tab in Tovu Desktop (use desktop site_open instead).\n" +
      "Arguments: name — required existing site folder name from sites_list (1–100 lowercase letters, digits, dashes); restartNow — optional boolean (defaults to true to start/reuse a warm server under npm run dev; false only saves the choice).\n" +
      "Returns: { activeSiteName, restartRequired, restartInstructions, restarting, url? }; share url or restartInstructions with the user.\n" +
      "Side effects: Persists the active site choice and may start a warm server or trigger a dev restart; keeps the current conversation on its original site.\n" +
      "Fails when: authorization denies callers lacking system.write, or throws SitesInputError or SiteAdminRefusalError (codes VALIDATION_ERROR, SITE_NOT_FOUND, SITE_SWITCHING_DISABLED, or binding not switchable).\n" +
      'Keywords: switch site, activate website, change active site. Example requests: "Switch to my studio-preview site"; "Activate another local website".',
    sideEffects: "mutates-durable-state",
    authorization: { permission: SITES_WRITE_PERMISSION },
    inputExample: { name: "studio-preview" },
    inputSchema: SWITCH_SITE_INPUT_SCHEMA,
  },
];

/** Catalog for the admin service exposed through this standalone contributor. */
export const sitesReadAgentToolCatalog: AgentToolDefinition[] = [{
  name: "sites_list",
  description:
    "List all local sites known to this server, the currently serving site, any queued next-launch site, and any trashed sites.\n" +
    "Use when: discovering valid local site folder names for sites_duplicate_site, sites_switch_site, cross-site read tools (`site` param), or trash IDs for sites_restore_site/sites_delete_trashed_site.\n" +
    "Don't use when: fetching details for one known site name (use sites_get_site instead) or listing sites tracked in the Electron desktop shell (use desktop list_sites instead).\n" +
    "Arguments: Takes no arguments; pass an empty object {}.\n" +
    "Returns: { switchingEnabled, sites, currentSite, persistedSiteName, trash? } including the currently served directory even if unregistered.\n" +
    "Side effects: None; read-only inspection of the site registry and trash list, available even when site switching is disabled.\n" +
    "Fails when: authorization denies callers lacking system.read or underlying site-listing services fail.\n" +
    'Keywords: list sites, local websites, find site names. Example requests: "List all local websites on this computer"; "Which site is currently running and what sites are in Trash?".',
  sideEffects: "none",
  authorization: { permission: "system.read" },
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
}, {
  name: "sites_get_site",
  description:
    "Read the registry card and serving context for a single named local site.\n" +
    "Use when: inspecting one specific local site's metadata, registration state, and serving status by its folder name.\n" +
    "Don't use when: listing all local sites or finding valid site names first (use sites_list or content_read.site without name instead).\n" +
    "Arguments: name — required non-empty folder name of the local site.\n" +
    "Returns: { switchingEnabled, sites: [site], currentSite, persistedSiteName } with the matching site entry.\n" +
    "Side effects: None; read-only lookup available even when site switching is disabled.\n" +
    "Fails when: authorization denies callers lacking system.read, or throws ToolInputError if name is missing or not found.\n" +
    'Keywords: get site info, site details, lookup local site. Example requests: "Show details for the studio-preview site"; "Check the registry info for my blog site".',
  sideEffects: "none", authorization: { permission: "system.read" },
  inputExample: { name: "studio-preview" },
  inputSchema: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", minLength: 1 } } },
}];

const SITE_ID_SCHEMA = { type: "string", minLength: 1, maxLength: 138 } as const;
const NAMED_SITE_INPUT = { type: "object", additionalProperties: false, required: ["name"], properties: { name: SITE_FOLDER_NAME_SCHEMA } } as const;
const TRASHED_SITE_INPUT = { type: "object", additionalProperties: false, required: ["id"], properties: { id: SITE_ID_SCHEMA } } as const;

export const sitesAdminCatalog: readonly AgentToolDefinition[] = [
  { name: "sites_get_config", description:
    "Read the host's local Sites configuration, including the Sites home folder, site discovery roots, and database placement mode.\n" +
    "Use when: checking where new local sites are created, which folders are scanned for sites, or where SQLite databases are stored before changing Sites settings.\n" +
    "Don't use when: changing Sites configuration (use sites_update_config or sites_set_home instead) or listing individual sites (use sites_list instead).\n" +
    "Arguments: Takes no arguments; pass an empty object {}.\n" +
    "Returns: Current local Sites config object with sitesHome, siteRoots, and databases placement.\n" +
    "Side effects: None; read-only configuration lookup.\n" +
    "Fails when: authorization denies callers lacking system.read, or throws ToolInputError if local sites management is disabled or unexpected keys are passed.\n" +
    'Keywords: sites config, sites folder settings, database location. Example requests: "Where are my new local sites stored?"; "Show the current Sites home and discovery folders".',
    sideEffects: "none", authorization: { permission: "system.read" },
    inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "sites_update_config", description:
    "Update local Sites discovery roots, Sites home folder, or database placement mode after the human approves a confirmation card.\n" +
    "Use when: the administrator asks to change siteRoots, sitesHome, or databases ('inSite' or 'appData') for local site management.\n" +
    "Don't use when: only reading current Sites settings (use sites_get_config instead) or setting only the Sites home folder path directly (use sites_set_home instead).\n" +
    "Arguments: Supply at least one of sitesHome (non-empty string), siteRoots (array of non-empty path strings), or databases ('inSite' or 'appData').\n" +
    "Returns: { saved: true, ... } with the updated config after human approval, or { saved: false, ... } if declined.\n" +
    "Side effects: Displays a confirmation card (errorCode SITES_SETTINGS) and, on approval, persists the updated local Sites configuration.\n" +
    "Fails when: authorization denies callers lacking system.write, or throws ToolInputError if local sites management is disabled, no fields or unexpected keys are passed, or settings validation fails.\n" +
    'Keywords: update sites settings, change discovery roots, database placement. Example requests: "Add /srv/preview-sites to my site discovery roots"; "Change local site databases to appData".',
    sideEffects: "mutates-durable-state", authorization: { permission: SITES_WRITE_PERMISSION },
    inputExample: { siteRoots: ["/srv/preview-sites"] },
    inputSchema: { type: "object", additionalProperties: false, minProperties: 1, properties: {
      sitesHome: { type: "string", minLength: 1 }, siteRoots: { type: "array", items: { type: "string", minLength: 1 } },
      databases: { type: "string", enum: ["inSite", "appData"] },
    } } },
  { name: "sites_set_home", description:
    "Set the absolute folder where new local sites are created after the human approves a confirmation card.\n" +
    "Use when: the administrator asks to change the default Sites home directory for new local sites.\n" +
    "Don't use when: reading the current Sites home (use sites_get_config instead) or also editing siteRoots or database placement (use sites_update_config instead).\n" +
    "Arguments: path — required non-empty absolute directory path.\n" +
    "Returns: { saved: true, ... } after approval, or { saved: false, ... } if declined.\n" +
    "Side effects: Displays a confirmation card (errorCode SITES_SETTINGS) and, on approval, updates the host's configured Sites home folder; moves no existing sites.\n" +
    "Fails when: authorization denies callers lacking system.write, or throws ToolInputError if local sites management is disabled, path is missing/invalid, or unexpected keys are passed.\n" +
    'Keywords: set sites home, default site folder, new sites directory. Example requests: "Change my default folder for new sites to /srv/tovu-sites"; "Set the Sites home directory".',
    sideEffects: "mutates-durable-state", authorization: { permission: SITES_WRITE_PERMISSION },
    inputExample: { path: "/srv/tovu-sites" },
    inputSchema: { type: "object", additionalProperties: false, required: ["path"], properties: { path: { type: "string", minLength: 1 } } } },
  { name: "sites_start_site", description:
    "Start hosting a named local site via the local sites supervisor.\n" +
    "Use when: the administrator asks to start a stopped local site whose folder name appears in sites_list.\n" +
    "Don't use when: stopping a running site (use sites_stop_site instead), switching the active dev site (use sites_switch_site instead), or controlling a site via desktop MCP (use desktop site_power instead).\n" +
    "Arguments: name — required local site folder name from sites_list (1–100 lowercase letters, digits, dashes).\n" +
    "Returns: Lifecycle result from the site supervisor confirming the site start.\n" +
    "Side effects: Starts the named local site server process; modifies no site content.\n" +
    "Fails when: authorization denies callers lacking system.write, or throws ToolInputError if name is missing/unexpected keys are passed or the supervisor refuses to start the site.\n" +
    'Keywords: start local site, boot website, launch site server. Example requests: "Start hosting my studio-preview site"; "Boot up the local portfolio site".',
    sideEffects: "mutates-durable-state", authorization: { permission: SITES_WRITE_PERMISSION }, inputExample: { name: "studio-preview" }, inputSchema: NAMED_SITE_INPUT },
  { name: "sites_stop_site", description:
    "Stop hosting a running local site via the local sites supervisor.\n" +
    "Use when: the administrator asks to stop or shut down a running local site whose folder name appears in sites_list (for example before trashing it).\n" +
    "Don't use when: starting a stopped site (use sites_start_site instead) or moving a site to Trash (use sites_trash_site instead).\n" +
    "Arguments: name — required local site folder name from sites_list (1–100 lowercase letters, digits, dashes).\n" +
    "Returns: Lifecycle result from the site supervisor confirming the site stopped.\n" +
    "Side effects: Stops the named local site server process; deletes and modifies no site files.\n" +
    "Fails when: authorization denies callers lacking system.write, or throws ToolInputError if name is missing/unexpected keys are passed or the supervisor refuses to stop the site.\n" +
    'Keywords: stop local site, shut down website, halt site server. Example requests: "Stop the studio-preview site server"; "Shut down my running local website".',
    sideEffects: "mutates-durable-state", authorization: { permission: SITES_WRITE_PERMISSION }, inputExample: { name: "studio-preview" }, inputSchema: NAMED_SITE_INPUT },
  { name: "sites_trash_site", description:
    "Move a stopped local site into recoverable Trash so it can later be restored or permanently purged.\n" +
    "Use when: the administrator asks to remove or trash a stopped local site whose folder name appears in sites_list.\n" +
    "Don't use when: permanently deleting an already-trashed site (use sites_delete_trashed_site instead), restoring a trashed site (use sites_restore_site instead), or trashing a post/page/theme inside a site (use trash_item instead).\n" +
    "Arguments: name — required local site folder name from sites_list (1–100 lowercase letters, digits, dashes).\n" +
    "Returns: Lifecycle result with the trashed site's Trash ID (also visible in sites_list trash).\n" +
    "Side effects: Moves the stopped site folder into recoverable Trash; does not permanently delete files.\n" +
    "Fails when: authorization denies callers lacking system.write, or throws ToolInputError if name is missing/unexpected keys are passed, the site is still running, or it cannot be trashed.\n" +
    'Keywords: trash site, remove local website, move site to trash. Example requests: "Move the studio-preview site to Trash"; "Trash my old local website".',
    sideEffects: "mutates-durable-state", authorization: { permission: SITES_WRITE_PERMISSION }, inputExample: { name: "studio-preview" }, inputSchema: NAMED_SITE_INPUT },
  { name: "sites_restore_site", description:
    "Restore a previously trashed local site back from Trash by its Trash ID.\n" +
    "Use when: the administrator asks to recover a local site listed in sites_list's trash array.\n" +
    "Don't use when: trashing an active site (use sites_trash_site instead), permanently deleting a trashed site (use sites_delete_trashed_site instead), or restoring a trashed post/page (use trash_restore instead).\n" +
    "Arguments: id — required Trash ID (1–138 chars) from sites_list's trash entries.\n" +
    "Returns: Lifecycle result confirming the restored site.\n" +
    "Side effects: Moves the trashed site folder back to its original destination; refuses to overwrite an occupied destination.\n" +
    "Fails when: authorization denies callers lacking system.write, or throws ToolInputError if id is missing/not found, unexpected keys are passed, or the destination folder is occupied.\n" +
    'Keywords: restore site, recover trashed website, undo site delete. Example requests: "Restore my studio-preview site from Trash"; "Recover the deleted local website".',
    sideEffects: "mutates-durable-state", authorization: { permission: SITES_WRITE_PERMISSION }, inputExample: { id: "studio-preview--8e3515e8-591d-4dfa-8afd-77dfa5aca451" }, inputSchema: TRASHED_SITE_INPUT },
  { name: "sites_delete_trashed_site", description:
    "Permanently delete a single trashed local site folder and its unshared databases after chat-delete grant verification and human danger confirmation.\n" +
    "Use when: the administrator explicitly asks to permanently purge a site already in Trash using its Trash ID from sites_list.\n" +
    "Don't use when: moving a live/stopped site to Trash first (use sites_trash_site instead) or recovering a trashed site (use sites_restore_site instead).\n" +
    "Arguments: id — required Trash ID (1–138 chars) from sites_list's trash entries.\n" +
    "Returns: { removed: true, id } after confirmation and deletion, or { removed: false, ... } if declined.\n" +
    "Side effects: Displays a danger confirmation card (errorCode PERMANENT_DELETE) and, on confirmation, permanently and irreversibly deletes the site folder and its unshared databases.\n" +
    "Fails when: authorization denies callers lacking system.write, chat permanent-deletes policy refuses the grant, or throws ToolInputError if id is missing/not found or unexpected keys are passed.\n" +
    'Keywords: permanently delete site, purge trashed website, erase site folder. Example requests: "Permanently delete the studio-preview site from Trash"; "Purge that trashed local website forever".',
    sideEffects: "deletes-durable-state", authorization: { permission: SITES_WRITE_PERMISSION }, inputExample: { id: "studio-preview--8e3515e8-591d-4dfa-8afd-77dfa5aca451" }, inputSchema: TRASHED_SITE_INPUT },
];
