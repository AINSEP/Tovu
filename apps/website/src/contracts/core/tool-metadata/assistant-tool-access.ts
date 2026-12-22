import type { ToolMetadataById } from '@jini-ai/core';

/** The chat's "this assistant needs access" card and its row. Its own id, because a row named after a
 * settings tool reads as the AI changing settings. */
export const ASSISTANT_TOOL_ACCESS_ID = 'assistant_tool_access';

/** Not a callable tool: a click may only answer the open card. */
export const toolMetadata = {
  [ASSISTANT_TOOL_ACCESS_ID]: { mcpUi: { redeemable: true, exchangeOnly: true } },
} satisfies ToolMetadataById;
