/**
 * What the site and the slim agent daemon agree on for connected tool servers.
 */

/** Jini's prefix for a connected tool server's tools. Named here because the daemon may not load
 * `@jini-ai/mcp/federation`, which alone exports it (ADR-070); a test keeps the two equal. */
export const FEDERATED_TOOL_ID_PREFIX = "mcp__";

/** The site's catalog narrowed to connected tool servers: small enough for a live run to poll. */
export const FEDERATED_TOOL_CATALOG_PATH = "/internal/tool-catalog-federated";
