import assert from "node:assert/strict";
import test from "node:test";

import { ADMIN_FAILURE_VOCABULARY } from "../admin-failure-copy.js";
import { ASSISTANT_CONTENT_EDIT_GUIDANCE } from "../assistant-content-guidance.js";
import { AGENT_DAEMON_EXIT_CODE, SITE_SLEEP_EXIT_CODE } from "../daemon-exit-codes.js";
import { FS_FOLDER_READ_RECOVERY } from "../fs-folder-recovery.js";
import { resolvePublishHistoryListLimit } from "../publish-history-list-limit.js";
import { REDIRECT_TABLES } from "../redirect-tables.js";
import { SHARE_LIMITS } from "../site-share-limits.js";
import { DESKTOP_AGENT_SERVICE_ENV, STARTUP_SECRET_KEYS } from "../startup-secret-keys.js";
import { WIDGET_REGION_BINDINGS_TABLE } from "../widget-tables.js";

// Copy is a public contract: technical route names must keep their approved user-facing nouns.
const approvedFailureNouns = {
  "chart-providers": { singular: "chart provider", plural: "chart providers" },
  "mcp-servers": { singular: "tool connection", plural: "tool connections" },
  policies: { singular: "policy", plural: "policies" },
  "project-keys": { singular: "project key", plural: "project keys" },
  roles: { singular: "role", plural: "roles" },
  "site-backups": { singular: "site backup", plural: "site backups" },
  "site-imports": { singular: "site import", plural: "site imports" },
  "site-shares": { singular: "site share", plural: "site shares" },
  telemetry: { singular: "diagnostic report", plural: "diagnostic reports" },
  "agent-plugins": { singular: "agent plugin", plural: "agent plugins" },
  analytics: { singular: "analytics report", plural: "analytics reports" },
  "api-keys": { singular: "API key", plural: "API keys" },
  assistant: { singular: "assistant task", plural: "assistant tasks" },
  auth: { singular: "sign-in", plural: "sign-in information" },
  "change-sets": { singular: "change set", plural: "change sets" },
  comments: { singular: "comment", plural: "comments" },
  commerce: { singular: "commerce setting", plural: "commerce settings" },
  consent: { singular: "consent setting", plural: "consent settings" },
  content: { singular: "content", plural: "content" },
  "content-types": { singular: "content type", plural: "content types" },
  database: { singular: "database", plural: "database information" },
  "database-recovery": { singular: "database recovery", plural: "database recovery information" },
  "email-templates": { singular: "email template", plural: "email templates" },
  entries: { singular: "entry", plural: "entries" },
  "external-mcp": { singular: "tool connection", plural: "tool connections" },
  forms: { singular: "form", plural: "forms" },
  submissions: { singular: "form submission", plural: "form submissions" },
  "fs-files": { singular: "file", plural: "files" },
  integrations: { singular: "integration", plural: "integrations" },
  "local-access": { singular: "local access setting", plural: "local access settings" },
  media: { singular: "media item", plural: "media" },
  members: { singular: "member", plural: "members" },
  menus: { singular: "menu", plural: "menus" },
  newsletter: { singular: "newsletter", plural: "newsletters" },
  pages: { singular: "page", plural: "pages" },
  plugins: { singular: "plugin", plural: "plugins" },
  posts: { singular: "post", plural: "posts" },
  presentation: { singular: "presentation setting", plural: "presentation settings" },
  "publish-content": { singular: "publishing", plural: "publishing information" },
  peers: { singular: "publishing destination", plural: "publishing destinations" },
  recovery: { singular: "recovery operation", plural: "recovery information" },
  redirects: { singular: "redirect", plural: "redirects" },
  seo: { singular: "search setting", plural: "search settings" },
  settings: { singular: "setting", plural: "settings" },
  "sign-in-handoffs": { singular: "sign-in handoff", plural: "sign-in handoffs" },
  site: { singular: "site", plural: "site information" },
  sites: { singular: "site", plural: "sites" },
  skills: { singular: "skill", plural: "skills" },
  system: { singular: "system setting", plural: "system information" },
  taxonomy: { singular: "taxonomy", plural: "taxonomies" },
  themes: { singular: "theme", plural: "themes" },
  trash: { singular: "trash item", plural: "trash" },
  users: { singular: "user", plural: "users" },
  widgets: { singular: "widget", plural: "widgets" },
  workspace: { singular: "workspace", plural: "workspace information" },
  workspaces: { singular: "workspace", plural: "workspaces" },
};

// Execution failures need history checks before repetition because a write may already have happened.
const approvedFailureOperations = {
  "GET fs-files/folder-picker": {
    message: "The folder chooser’s availability could not be checked.",
    action: "Reload the chat to check again. Copy details and report this problem if it still fails.",
    step: "Check folder chooser",
  },
  "POST fs-files/folder-picker": {
    message: "The folder chooser could not be opened.",
    action: "Try opening the chooser again. Copy details and report this problem if it still fails.",
    step: "Open folder chooser",
  },
  "GET fs-files/custom-root": {
    message: "The current file access folder could not be loaded.",
    action: "Try loading the folder setting again. Copy details and report this problem if it still fails.",
    step: "Load file access folder",
  },
  "PUT fs-files/custom-root": {
    message: "The file access folder could not be saved.",
    action: "Check the current folder setting before saving again. Copy details and report this problem if it still fails.",
    step: "Save file access folder",
  },
  "DELETE fs-files/custom-root": {
    message: "Clearing the file access folder could not be confirmed.",
    action: "Check the current folder setting before clearing it again. Copy details and report this problem if it still fails.",
    step: "Clear file access folder",
  },
  // fed1d41826: the browser sign-in GET starts the OAuth connect operation, so it is approved with that copy.
  "GET mcp-servers/:serverId/oauth/sign-in": {
    message: "The tool connection operation could not be completed.",
    action: "Check the result before repeating this operation. Copy details and report this problem.",
    step: "tool connection operation",
  },
  "POST restore/plan": {
    message: "Restore preparation could not be completed.",
    action: "Try preparing the restore again. Copy details and report this problem if it still fails.",
    step: "Prepare restore",
  },
  "POST restore/confirm": {
    message: "The restore confirmation could not be completed.",
    action: "Check recovery status before confirming the restore again. Copy details and report this problem.",
    step: "Confirm restore",
  },
  "POST restore/execute": {
    message: "The restore result could not be confirmed.",
    action: "Check recovery status before starting another restore. Copy details and report this problem.",
    step: "Execute restore",
  },
  "POST import/plan": {
    message: "Content import preparation could not be completed.",
    action: "Try preparing the import again. Copy details and report this problem if it still fails.",
    step: "Prepare content import",
  },
  "POST import/confirm": {
    message: "The content import confirmation could not be completed.",
    action: "Check import history before confirming again. Copy details and report this problem.",
    step: "Confirm content import",
  },
  "POST import/execute": {
    message: "The content import result could not be confirmed.",
    action: "Content may already have changed. Check publishing and import history before repeating the import. Copy details and report this problem.",
    step: "Execute content import",
  },
  "POST push/plan": {
    message: "Publishing preparation could not be completed.",
    action: "Check publishing history before preparing another push. Copy details and report this problem.",
    step: "Prepare publishing push",
  },
  "POST push/confirm": {
    message: "The publishing confirmation could not be completed.",
    action: "Check publishing history before confirming again. Copy details and report this problem.",
    step: "Confirm publishing push",
  },
  "POST push/execute": {
    message: "The publishing push result could not be confirmed.",
    action: "Content may already have changed. Check publishing and import history before repeating the push. Copy details and report this problem.",
    step: "Execute publishing push",
  },
  "POST backstop": {
    message: "The manual publishing result could not be confirmed.",
    action: "Content may already have changed. Check publishing and import history before sending again. Copy details and report this problem.",
    step: "Send manual publishing",
  },
  "POST undo-backstop": {
    message: "The manual publishing undo result could not be confirmed.",
    action: "Content may already have changed. Check publishing and import history before repeating the undo. Copy details and report this problem.",
    step: "Undo manual publishing",
  },
};

test("admin failure nouns preserve approved singular and plural copy for each resource", () => {
  assert.deepEqual(ADMIN_FAILURE_VOCABULARY.nouns, approvedFailureNouns);
});

test("admin failure operations preserve phase-specific messages, recovery actions and step labels", () => {
  assert.deepEqual(ADMIN_FAILURE_VOCABULARY.operations, approvedFailureOperations);
});

test("content-edit guidance protects concurrent edits and requires consent-aware script declarations", () => {
  assert.match(ASSISTANT_CONTENT_EDIT_GUIDANCE, /Check its format before choosing a writer\./);
  assert.match(ASSISTANT_CONTENT_EDIT_GUIDANCE, /Send the version you read\. On conflict, read again and retry only if the affected content is unchanged\. If it changed, show the overlap and ask which edit to keep\./);
  assert.match(ASSISTANT_CONTENT_EDIT_GUIDANCE, /Load latest discards unsaved edits\./);
  assert.match(ASSISTANT_CONTENT_EDIT_GUIDANCE, /\{src, consent:\[category\]\} rather than pasting executable tracker tags/);
  assert.match(ASSISTANT_CONTENT_EDIT_GUIDANCE, /several categories must all be allowed\. Use window\.jiniConsent\.allows\(\{consent:\[\.\.\.\]\}\)/);
  assert.match(ASSISTANT_CONTENT_EDIT_GUIDANCE, /adding a declaration does not disable the old tag\./);
});

test("folder recovery requires owner selection before reading the custom root and offers attachment import", () => {
  assert.match(FS_FOLDER_READ_RECOVERY, /^Ask the owner to pick that folder with the chat composer folder button .* then call fs_list_files with root:"custom" and media_import_local_file with root:"custom" and the file path relative to that folder\./);
  assert.match(FS_FOLDER_READ_RECOVERY, /ask the owner to attach the file to this chat, then use media_promote_chat_attachment\.$/);
});

test("the parent-child exit protocol distinguishes occupied ports, daemon parking and site sleeping", () => {
  assert.deepEqual(AGENT_DAEMON_EXIT_CODE, { PORT_IN_USE: 87, IDLE_PARK: 88 });
  assert.equal(SITE_SLEEP_EXIT_CODE, 89);
});

test("installed launchers still hand over the same startup-only credential names and control mode switch", () => {
  assert.deepEqual([...STARTUP_SECRET_KEYS].sort(), [
    "JINI_DESKTOP_RENDER_TOKEN", "TOVU_ADMIN_PASSWORD", "TOVU_AGENT_DAEMON_TOKEN", "TOVU_DESKTOP_LAUNCH_COOKIE",
    "TOVU_DESKTOP_MCP_HANDOFF_TOKEN", "TOVU_DESKTOP_MCP_TOKEN", "TOVU_TOOL_EXEC_TOKEN",
  ]);
  assert.equal(DESKTOP_AGENT_SERVICE_ENV, "TOVU_DESKTOP_AGENT_SERVICE");
});

test("persisted widget and redirect table names stay compatible with existing site backups", () => {
  assert.deepEqual(REDIRECT_TABLES, { redirects: "redirects", revisions: "redirect_revisions", hits: "redirect_hits" });
  assert.equal(WIDGET_REGION_BINDINGS_TABLE, "widget_region_bindings");
});

test("share import and export keep the approved independent resource budgets", () => {
  assert.deepEqual(SHARE_LIMITS, {
    maxArchiveBytes: 314_572_800, maxExpandedBytes: 314_572_800, maxFiles: 10_000,
    maxFileBytes: 104_857_600, maxManifestBytes: 8_388_608, maxPathSegments: 32,
  });
});

test("publish history defaults for missing or NaN limits, truncates fractions and clamps out-of-range limits", () => {
  const cases: ReadonlyArray<readonly [number | undefined, number]> =
    [[undefined, 50], [NaN, 50], [-Infinity, 1], [-7, 1], [0, 1], [1, 1],
      [32.9, 32], [199, 199], [200, 200], [201, 200], [Infinity, 200]];
  for (const [requested, expected] of cases) assert.equal(resolvePublishHistoryListLimit({ requested }), expected, String(requested));
});
