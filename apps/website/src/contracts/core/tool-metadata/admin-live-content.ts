import type { ToolMetadataById } from "@jini-ai/core";
import type { ToolApprovalPolicy } from "@jini-ai/core/contracts/site/tool-metadata-approval-policy";

export const adminLiveContentMetadata = {
  agent_plugin_memory_read: { approval: { class: "read", confirmation: "direct" } },
  site_transfer_context: { approval: { class: "read", confirmation: "direct" } },
  site_transfer_update: { approval: { class: "edit", confirmation: "direct" } },
  get_page_context: { approval: { class: "read", confirmation: "direct" } },
  content_locate: { approval: { class: "read", confirmation: "direct" } },
  content_draft_state: { approval: { class: "read", confirmation: "direct" } },
  content_draft_resolve: { approval: { class: "edit", confirmation: "direct" } },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
