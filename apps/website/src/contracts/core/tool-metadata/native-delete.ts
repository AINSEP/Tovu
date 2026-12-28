import type { ToolMetadataById } from '@jini-ai/core';

/** Jini's card before the CLI deletes files on this computer. Not a callable tool: a click may only
 * answer the open card. */
export const toolMetadata = {
  native__delete: { mcpUi: { redeemable: true, exchangeOnly: true } },
} satisfies ToolMetadataById;
