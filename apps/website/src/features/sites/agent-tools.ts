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
    description: [
      "Creates a full working copy of an EXISTING site (its content — posts/pages, workspace, settings — its uploads, themes, plugins, overrides, skills, and agent-plugins) under a brand-new site directory, for a staging or test copy, or to start a new site from an existing one.",
      "The copy gets a NEW identity: a fresh internal site id, and its own config.json (display name defaults to the new folder name; the source's custom domain and fixed port are never carried over, so the new site never silently claims the source's live domain).",
      "The copy carries only that portable content. It NEVER includes the source site's AI chat/conversation history, its database backups or restore-point snapshots, its operational journals, or its previously published/exported output — all of those are left behind unconditionally, not something you can opt into.",
      "Refuses if targetName already names an existing site directory (use a different targetName, or remove that directory first through other means — this tool never overwrites an existing site). Refuses if sourceName does not name a real, valid site.",
      "This is a real, disk-affecting write — a new sites/<targetName>/ directory and database are created. It is disabled entirely on deployments where site switching is off — the same flag that gates the admin Sites screen's own Create/Activate actions.",
    ].join(" "),
    sideEffects: "mutates-durable-state",
    authorization: { permission: SITES_WRITE_PERMISSION },
    inputExample: { sourceName: "studio", targetName: "studio-preview" },
    inputSchema: DUPLICATE_SITE_INPUT_SCHEMA,
  },
  {
    name: "sites_create_site",
    description: [
      "Creates a brand-new, empty site under sites/<name>/ from the starter template — the same thing the admin Sites screen's Create button and `tovu init` do.",
      "Does NOT switch to it: call sites_switch_site afterwards to serve it. To start from a copy of an existing site instead, use sites_duplicate_site.",
      "Refuses if name already names a site directory. Returns {name, dir, siteId}.",
      "A real, disk-affecting write. Disabled where site switching is off (the desktop app, where each site is its own window, and hosted sites).",
    ].join("\n\n"),
    sideEffects: "mutates-durable-state",
    authorization: { permission: SITES_WRITE_PERMISSION },
    inputExample: { name: "studio-preview" },
    inputSchema: CREATE_SITE_INPUT_SCHEMA,
  },
  {
    name: "sites_switch_site",
    description: [
      "Opens another existing local site — the same activation service the admin Sites screen uses.",
      "Saves the next-launch choice. With restartNow (default true) under npm run dev, starts or reuses that site's own warm server and returns url. Give the person that link; the current conversation stays on its original site.",
      "A failed warm boot can fall back to the existing restart switch. Without a dev supervisor, only the next-launch choice is saved. Returns {activeSiteName, restartRequired, restartInstructions, restarting, url?}; tell the person the returned instructions.",
      "Refuses if name is not a registered site (call sites_list first). Disabled where site switching is off (the desktop app, where each site is its own window, and hosted sites).",
    ].join(" "),
    sideEffects: "mutates-durable-state",
    authorization: { permission: SITES_WRITE_PERMISSION },
    inputExample: { name: "studio-preview" },
    inputSchema: SWITCH_SITE_INPUT_SCHEMA,
  },
];

/** Catalog for the admin service exposed through this standalone contributor. */
export const sitesReadAgentToolCatalog: AgentToolDefinition[] = [{
  name: "sites_list",
  description: "Lists local client sites on this computer and the site currently serving. Call before sites_duplicate_site to find a source name, or to distinguish the running site from a queued switch for next restart. Returns {sites, currentSite, persistedSiteName, switchingEnabled}; includes the served directory even when unregistered. Read-only and available when site switching is disabled. Does not create, switch or duplicate sites. Pass a site's name as `site` to any read tool to read that site. On hosts managing local sites, trash includes a bounded list of Trash IDs for restore or permanent removal; trashMore says when entries were left out.",
  sideEffects: "none",
  authorization: { permission: "system.read" },
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
}, {
  name: "sites_get_site",
  description: "Reads a local site's registry card by its folder name. Returns {sites:[site],currentSite,persistedSiteName,switchingEnabled} through the existing listing owner, preserving serving and queued-switch context. Use content_read.site without name to list valid sites. Missing names and denied system.read permission are refused; available when switching is disabled.",
  sideEffects: "none", authorization: { permission: "system.read" },
  inputExample: { name: "studio-preview" },
  inputSchema: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", minLength: 1 } } },
}];

const SITE_ID_SCHEMA = { type: "string", minLength: 1, maxLength: 138 } as const;
const NAMED_SITE_INPUT = { type: "object", additionalProperties: false, required: ["name"], properties: { name: SITE_FOLDER_NAME_SCHEMA } } as const;
const TRASHED_SITE_INPUT = { type: "object", additionalProperties: false, required: ["id"], properties: { id: SITE_ID_SCHEMA } } as const;

export const sitesAdminCatalog: readonly AgentToolDefinition[] = [
  { name: "sites_get_config", description: "Read the local Sites configuration, including the home, discovery roots and database placement.",
    sideEffects: "none", authorization: { permission: "system.read" },
    inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "sites_update_config", description: "Change which folders the app searches for local sites, where it creates new sites, or where it stores their databases.",
    sideEffects: "mutates-durable-state", authorization: { permission: SITES_WRITE_PERMISSION },
    inputExample: { siteRoots: ["/srv/preview-sites"] },
    inputSchema: { type: "object", additionalProperties: false, minProperties: 1, properties: {
      sitesHome: { type: "string", minLength: 1 }, siteRoots: { type: "array", items: { type: "string", minLength: 1 } },
      databases: { type: "string", enum: ["inSite", "appData"] },
    } } },
  { name: "sites_set_home", description: "Choose the absolute folder where new local sites are created.",
    sideEffects: "mutates-durable-state", authorization: { permission: SITES_WRITE_PERMISSION },
    inputExample: { path: "/srv/tovu-sites" },
    inputSchema: { type: "object", additionalProperties: false, required: ["path"], properties: { path: { type: "string", minLength: 1 } } } },
  { name: "sites_start_site", description: "Start hosting the named local site from sites_list.",
    sideEffects: "mutates-durable-state", authorization: { permission: SITES_WRITE_PERMISSION }, inputExample: { name: "studio-preview" }, inputSchema: NAMED_SITE_INPUT },
  { name: "sites_stop_site", description: "Stop serving a named local site on this computer. Use sites_list to find its name.",
    sideEffects: "mutates-durable-state", authorization: { permission: SITES_WRITE_PERMISSION }, inputExample: { name: "studio-preview" }, inputSchema: NAMED_SITE_INPUT },
  { name: "sites_trash_site", description: "Move a stopped local site to recoverable Trash. Use sites_list to find its name.",
    sideEffects: "mutates-durable-state", authorization: { permission: SITES_WRITE_PERMISSION }, inputExample: { name: "studio-preview" }, inputSchema: NAMED_SITE_INPUT },
  { name: "sites_restore_site", description: "Restore a site from Trash by its ID from sites_list. Refuses an occupied destination.",
    sideEffects: "mutates-durable-state", authorization: { permission: SITES_WRITE_PERMISSION }, inputExample: { id: "studio-preview--8e3515e8-591d-4dfa-8afd-77dfa5aca451" }, inputSchema: TRASHED_SITE_INPUT },
  { name: "sites_delete_trashed_site", description: "Permanently delete one site by its Trash ID from sites_list. Requires the owner's grant and approval of that exact site.",
    sideEffects: "deletes-durable-state", authorization: { permission: SITES_WRITE_PERMISSION }, inputExample: { id: "studio-preview--8e3515e8-591d-4dfa-8afd-77dfa5aca451" }, inputSchema: TRASHED_SITE_INPUT },
];
