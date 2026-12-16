import type { ToolMetadataById } from "@jini-ai/core";
import type { ToolApprovalPolicy } from "@jini-ai/core/contracts/site/tool-metadata-approval-policy";

/** local-files registration declarations; shared placement rationale is in ./index.ts. */
export const toolMetadata = {
  local_file_read: {
    search: {
      keywords: "read file by absolute path outside site root local computer machine home folder skill SKILL.md notes text open view contents page offset",
      queries: [
        "Read a file by absolute path outside the site root.",
        "Open a skill file from my home folder.",
        "Read ~/.codex/plugins/cache/.../SKILL.md on this computer.",
        "Show me a text file somewhere on my Mac.",
      ],
    },
    approval: { class: "read", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
