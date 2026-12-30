/**
 * What the site and the slim agent daemon agree on for the tool catalog.
 */

/** Jini's prefix for a connected tool server's tools. Named here because the daemon may not load
 * `@jini-ai/mcp/federation`, which alone exports it (ADR-070); a test keeps the two equal. */
export const FEDERATED_TOOL_ID_PREFIX = "mcp__";

/** The site's catalog narrowed to connected tool servers: small enough for a live run to poll. */
export const FEDERATED_TOOL_CATALOG_PATH = "/internal/tool-catalog-federated";

/** The daemon's local registrations shadow these same-named descriptors from the site. */
export const LOCAL_TOOL_IDS_HEADER = "x-tovu-local-tool-ids";
