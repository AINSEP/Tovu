/**
 * @file The agent a chat runs under when none was chosen. Kept free of imports so composition modules can
 * read it without loading the daemon scope, and so core code never names an AI provider itself.
 */
export const DEFAULT_AGENT_ID = "claude";
