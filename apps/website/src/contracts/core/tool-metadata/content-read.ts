import type { HostReadVocabulary, ToolMetadataById } from '@jini-ai/core';
import type { ToolApprovalPolicy } from '@jini-ai/core/contracts/site/tool-metadata-approval-policy';

/** content-read registration declarations; shared placement rationale is in ./index.ts. */
// Keep this explicit, reviewed list independent of handler availability: new cards need policy review.
const DIRECT_READ_TOOL_IDS = [
  "content_read.comment",
  "content_read.term",
  "content_read.site",
  "content_read.theme_page_publication",
  "content_read.backup_restore_point",
  "content_read.collection_content_type",
  "content_read.collection_entry",
  "content_read.comment_moderation_queue",
  "content_read.content_post",
  "content_read.custom_credential",
  "content_read.database_pending_migration",
  "content_read.database_restore_point",
  "content_read.external_mcp",
  "content_read.form_definition",
  "content_read.identity_policy",
  "content_read.identity_role",
  "content_read.identity_user",
  "content_read.media_asset",
  "content_read.member",
  "content_read.menu",
  "content_read.newsletter_campaign",
  "content_read.newsletter_list",
  "content_read.plugin",
  "content_read.redirect",
  "content_read.seo_entry_meta",
  "content_read.setting_definition",
  "content_read.taxonomy",
  "content_read.theme",
  "content_read.webhook_subscription",
  "content_read.widget_instance",
  "content_read.widget_region",
  "content_read.workspace",
] as const;
const READ_APPROVAL = { class: 'read', confirmation: 'direct' } as const;
export const toolMetadata = Object.fromEntries(
  DIRECT_READ_TOOL_IDS.map(id => [id, { approval: READ_APPROVAL }]),
) satisfies ToolMetadataById<ToolApprovalPolicy>;

/**
 * How Tovu's model-facing CMS tool text names the read of an entity: the `content_read.<resource>`
 * card of `assistant/content-read-tool.ts`. `@jini-ai/cms` words its redirect, taxonomy and widget
 * refusals and field help through this port because the engine may not name a host tool id; the
 * text a model sees stays byte-identical to what the cms domains wrote before the port existed
 * (pinned by the tool-contract golden files and the term-card test).
 */
export const contentReadVocabulary: HostReadVocabulary = {
  readRef: ({ entity }) => `content_read.${entity}`,
};
