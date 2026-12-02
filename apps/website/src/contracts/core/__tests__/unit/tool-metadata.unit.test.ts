import assert from "node:assert/strict";
import test from "node:test";
import { contentReadVocabulary, toolMetadata as contentReads } from "../../tool-metadata/content-read.js";
import {
  agentPluginsToolMetadata, deployOpsToolMetadata, nativeToolMetadata,
  pluginRuntimeToolMetadata, siteBackupToolMetadata, siteGuideToolMetadata,
} from "../../tool-metadata/index.js";
import { toolMetadata as storage } from "../../tool-metadata/storage.js";

test("content-read declarations classify every published resource as a direct read", () => {
  assert.deepEqual(contentReads, {
    "content_read.comment": { approval: { class: "read", confirmation: "direct" } },
    "content_read.term": { approval: { class: "read", confirmation: "direct" } },
    "content_read.site": { approval: { class: "read", confirmation: "direct" } },
    "content_read.theme_page_publication": { approval: { class: "read", confirmation: "direct" } },
    "content_read.backup_restore_point": { approval: { class: "read", confirmation: "direct" } },
    "content_read.collection_content_type": { approval: { class: "read", confirmation: "direct" } },
    "content_read.collection_entry": { approval: { class: "read", confirmation: "direct" } },
    "content_read.comment_moderation_queue": { approval: { class: "read", confirmation: "direct" } },
    "content_read.content_post": { approval: { class: "read", confirmation: "direct" } },
    "content_read.custom_credential": { approval: { class: "read", confirmation: "direct" } },
    "content_read.database_pending_migration": { approval: { class: "read", confirmation: "direct" } },
    "content_read.database_restore_point": { approval: { class: "read", confirmation: "direct" } },
    "content_read.external_mcp": { approval: { class: "read", confirmation: "direct" } },
    "content_read.form_definition": { approval: { class: "read", confirmation: "direct" } },
    "content_read.identity_policy": { approval: { class: "read", confirmation: "direct" } },
    "content_read.identity_role": { approval: { class: "read", confirmation: "direct" } },
    "content_read.identity_user": { approval: { class: "read", confirmation: "direct" } },
    "content_read.media_asset": { approval: { class: "read", confirmation: "direct" } },
    "content_read.member": { approval: { class: "read", confirmation: "direct" } },
    "content_read.menu": { approval: { class: "read", confirmation: "direct" } },
    "content_read.newsletter_campaign": { approval: { class: "read", confirmation: "direct" } },
    "content_read.newsletter_list": { approval: { class: "read", confirmation: "direct" } },
    "content_read.plugin": { approval: { class: "read", confirmation: "direct" } },
    "content_read.post": { approval: { class: "read", confirmation: "direct" } },
    "content_read.redirect": { approval: { class: "read", confirmation: "direct" } },
    "content_read.seo_entry_meta": { approval: { class: "read", confirmation: "direct" } },
    "content_read.setting_definition": { approval: { class: "read", confirmation: "direct" } },
    "content_read.taxonomy": { approval: { class: "read", confirmation: "direct" } },
    "content_read.theme": { approval: { class: "read", confirmation: "direct" } },
    "content_read.webhook_subscription": { approval: { class: "read", confirmation: "direct" } },
    "content_read.widget_instance": { approval: { class: "read", confirmation: "direct" } },
    "content_read.widget_region": { approval: { class: "read", confirmation: "direct" } },
    "content_read.workspace": { approval: { class: "read", confirmation: "direct" } },
  });
});

test("content-read vocabulary names the requested entity without collapsing distinct resources", () => {
  assert.equal(contentReadVocabulary.readRef({ entity: "term" }), "content_read.term");
  assert.equal(contentReadVocabulary.readRef({ entity: "widget_instance" }, {}), "content_read.widget_instance");
  assert.equal(contentReadVocabulary.readRef({ entity: "seo_entry_meta" }), "content_read.seo_entry_meta");
});

test("agent-plugin customization advertises the bundled Tovu theme in the exported and projected declaration", () => {
  const expected = {
    search: { keywords: "edit customize change bundled agent plugin tovu-theme fork copy skills source EACCES PLUGIN_BUNDLED" },
    approval: { class: "edit", confirmation: "direct" },
  };
  assert.deepEqual(agentPluginsToolMetadata.agent_plugins_customize, expected);
  assert.deepEqual(nativeToolMetadata.byId.agent_plugins_customize, expected);
});

test("deployment secrets advertise TOVU_SITE_KEY and keep writes behind the secret plan", () => {
  const list = {
    search: {
      keywords: "list secrets environment variables env vars which secrets are set on my app server host names digests",
      queries: ["Which secrets are set on my hosted app?", "List the environment variables on the server.", "Is TOVU_SITE_KEY set in production?", "Show my app's secrets."],
    },
    approval: { class: "read", confirmation: "direct" },
  };
  const write = {
    title: "Set this hosting secret",
    summary: "This adds or replaces the selected secret on the hosted app.",
    search: {
      keywords: "set secret API_KEY on my app add environment variable env var copy site key to host server rename secret copy secret stage",
      queries: ["Set TOVU_SITE_KEY on my host from my site key.", "Copy the site key to the production server.", "Add a secret to my hosted app.", "Copy one secret to a new name on the host."],
    },
    approval: { class: "replace-secret", confirmation: "plan" },
    mcpUi: { secretField: { secret: true } },
  };
  assert.deepEqual(deployOpsToolMetadata.deployment_ops_list_secrets, list);
  assert.deepEqual(nativeToolMetadata.byId.deployment_ops_list_secrets, list);
  assert.deepEqual(deployOpsToolMetadata.deployment_ops_set_secret, write);
  assert.deepEqual(nativeToolMetadata.byId.deployment_ops_set_secret, write);
});

test("portable backup discovery advertises Tovu ZIP imports and exports", () => {
  const imports = {
    search: { keywords: "install import site share url link zip new separate restore", queries: ["Install the site at this link", "Import a Tovu ZIP"] },
    approval: { class: "edit", confirmation: "direct" },
  };
  const exports = {
    search: { keywords: "share export site zip portable link download drafts", queries: ["Share this site", "Export this site as a Tovu ZIP"] },
    approval: { class: "edit", confirmation: "direct" },
  };
  assert.deepEqual(siteBackupToolMetadata.site_import_backup, imports);
  assert.deepEqual(nativeToolMetadata.byId.site_import_backup, imports);
  assert.deepEqual(siteBackupToolMetadata.site_share_create, exports);
  assert.deepEqual(nativeToolMetadata.byId.site_share_create, exports);
});

test("site plugin installation discovery uses the Tovu plugin package term", () => {
  const expected = {
    search: { keywords: "plugin plugins install add new upload folder zip attachment local package upgrade replace version site plugin tovu-plugin extension addon add-on" },
    approval: { class: "edit", confirmation: "direct" },
  };
  assert.deepEqual(pluginRuntimeToolMetadata.plugins_install, expected);
  assert.deepEqual(nativeToolMetadata.byId.plugins_install, expected);
});

test("the site guide advertises the hosting product through a direct read declaration", () => {
  const expected = {
    search: {
      keywords: "how tovu works site guide learn building blocks forms widgets markers themes members SEO deploy plugins Tovu",
      queries: ["How does Tovu work?", "Design a planner directory site."],
    },
    approval: { class: "read", confirmation: "direct" },
  };
  assert.deepEqual(siteGuideToolMetadata.site_guide, expected);
  assert.deepEqual(nativeToolMetadata.byId.site_guide, expected);
});

test("storage discovery distinguishes a direct report from a permanent cleanup plan", () => {
  assert.deepEqual(storage, {
    site_storage_report: {
      search: {
        keywords: "storage disk space usage size bytes how much room databases uploads screenshots shares old copies logs cleanup report",
        queries: ["How much disk space is my site using?", "What is taking up storage on this site?"],
      },
      approval: { class: "read", confirmation: "direct" },
    },
    site_storage_cleanup: {
      title: "Clean up site storage",
      summary: "This permanently removes expired share files, old pre-migration copies beyond the newest five and leftover temporary folders. Chats, revisions, screenshots and media are never touched.",
      search: {
        keywords: "storage cleanup clean up free disk space delete old copies expired shares temporary files reclaim bytes prune",
        queries: ["Free up some disk space on my site.", "Clean up old copies and temporary files."],
      },
      approval: { class: "delete", confirmation: "plan" },
    },
  });
});
