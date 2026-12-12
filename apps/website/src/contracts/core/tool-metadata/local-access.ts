import type { ToolMetadataById } from "@jini-ai/core";
import type { ToolApprovalPolicy } from "@jini-ai/core/contracts/site/tool-metadata-approval-policy";

export const LOCAL_ACCESS_GET = "settings.local_access.get";
export const LOCAL_ACCESS_SET = "settings.local_access.set";

export const toolMetadata = {
  [LOCAL_ACCESS_GET]: {
    approval: { class: "read", confirmation: "direct" },
    search: { keywords: "local access desktop privacy MCP mode", queries: ["Is Tovu locked?"] },
  },
  [LOCAL_ACCESS_SET]: {
    approval: { class: "edit", confirmation: "direct" },
    search: { keywords: "local access desktop privacy lock unlock MCP", queries: ["Lock Tovu.", "Open local access."] },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;

export const LOCAL_ACCESS_TOOL_IDS: ReadonlySet<string> = new Set(Object.keys(toolMetadata));
