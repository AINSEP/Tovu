/**
 * What the site and the slim agent daemon agree on for the tool catalog.
 */

/** The standalone tool ID entry keeps the catalog usable by the slim agent daemon. */
export { FEDERATED_TOOL_ID_PREFIX } from "@jini-ai/mcp/federated-tool-id";

/** The site's catalog narrowed to connected tool servers: small enough for a live run to poll. */
export const FEDERATED_TOOL_CATALOG_PATH = "/internal/tool-catalog-federated";

/** The daemon's local registrations shadow these same-named descriptors from the site. */
export const LOCAL_TOOL_IDS_HEADER = "x-tovu-local-tool-ids";
