import type { ToolMetadataById } from "@jini-ai/core";
import type { ToolApprovalPolicy } from "@jini-ai/core/contracts/site/tool-metadata-approval-policy";

export const adminLiveContentMetadata = {
  "admin.set_agent_personal_mcp": {
    search: { keywords: "personal tool servers switch toggle turn enable disable local CLI agent permissions" },
    approval: { class: "edit", confirmation: "direct" },
  },
  agent_plugin_memory_read: { approval: { class: "read", confirmation: "direct" } },
  site_transfer_context: { approval: { class: "read", confirmation: "direct" } },
  site_transfer_update: { approval: { class: "edit", confirmation: "direct" } },
  get_page_context: { approval: { class: "read", confirmation: "direct" } },
  content_locate: { approval: { class: "read", confirmation: "direct" } },
  content_draft_state: { approval: { class: "read", confirmation: "direct" } },
  content_autosave_read: {
    search: { keywords: "read post page editor parked draft autosave recovery", queries: ["Is there a recovered draft for this post?"] },
    approval: { class: "read", confirmation: "direct" },
  },
  content_autosave_write: {
    search: { keywords: "park write editor unsaved draft autosave recovery", queries: ["Park this draft so I can recover it later."] },
    approval: { class: "edit", confirmation: "direct" },
  },
  content_autosave_clear: {
    title: "Discard recovered draft",
    summary: "Discards the parked autosave for the selected post or page.",
    search: { keywords: "discard clear delete recovered editor autosave", queries: ["Discard the recovered draft for this post."] },
    approval: { class: "delete", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
  content_draft_resolve: { approval: { class: "edit", confirmation: "direct" } },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
