import type { ToolMetadataById } from "@jini-ai/core";
import type { ToolApprovalPolicy } from "@jini-ai/core/contracts/site/tool-metadata-approval-policy";

/** The prelaunch consent and setup cards shown before an assistant run starts. They are not
 * settings writes: each is a principal-bound exchange answered from its own card, opened in Jini
 * by `requestRunToolConsent` (`@jini-ai/daemon`). This id is the card's binding and callback name,
 * not a registered tool. */
export const ASSISTANT_TOOL_CONSENT_TOOL_ID = "assistant_tool_consent";

/** Run tool-access cards; shared placement rationale is in ./index.ts. */
export const toolMetadata = {
  [ASSISTANT_TOOL_CONSENT_TOOL_ID]: {
    title: "Allow tools for the assistant",
    summary: "Asks the owner to allow the tools the selected assistant needs before a message runs.",
    approval: { class: "escalation", confirmation: "plan" },
    mcpUi: { redeemable: true, exchangeOnly: true },
  },
} as const satisfies ToolMetadataById<ToolApprovalPolicy>;
