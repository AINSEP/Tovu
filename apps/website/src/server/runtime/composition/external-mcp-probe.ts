import { connectMcpHttpSession } from "#src/assistant/index";
import { createProbeExternalMcpServer } from "#src/features/external-mcp/external-mcp-host-copy";

/** The one saved-server probe the admin route and the assistant tools share, bound to Tovu's MCP
 *  client identity here in composition (features may not value-import `src/assistant`). */
export const probeExternalMcpServer = createProbeExternalMcpServer({ connectHttpSession: connectMcpHttpSession });
