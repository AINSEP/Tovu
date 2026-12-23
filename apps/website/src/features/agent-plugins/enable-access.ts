import { previewAgentPluginEnableAccess as previewWithPorts, type AgentPluginEnableAccessMessages } from "@jini-ai/agent-plugins/connect";
import { withAgentPluginMcpPorts, withOverrides } from "./mcp-host-bindings.js";
import { mcpServerTrustClassifier } from "./lifecycle.js";
import type { AgentPluginMcpContext } from "@jini-ai/agent-plugins/site/service-ports";
import { tovuFederationMessages } from "./federate-mcp.js";
import { EXTERNAL_MCP_SCREEN } from "#src/contracts/core/external-mcp-screen";

/** Tovu's refusal copy (names Tovu's settings screen). Bytes unchanged from the pre-move body. */
export const tovuEnableAccessMessages: AgentPluginEnableAccessMessages = {
  ...tovuFederationMessages,
  combinedGrantRejected: ({ detail }) => `The plugin's combined tool grant cannot be saved: ${detail}. Review its tool selection with external_mcp_save before enabling it.`,
  sourceConfiguredSeparately: ({ connectionId }) => `The '${connectionId}' connection was configured separately or points somewhere else. Open ${EXTERNAL_MCP_SCREEN} and review this connection’s address before connecting the plugin again. Its saved sign-in was kept.`,
};

/** Bind Tovu trust, projections and refusal copy for callers of the host preview API. */
export function previewAgentPluginEnableAccess(
  input: Omit<Parameters<typeof previewWithPorts>[0], 'projections' | 'classifyError' | 'classifyTrust' | 'messages'> & AgentPluginMcpContext,
  _options = {},
): ReturnType<typeof previewWithPorts> {
  return previewWithPorts(withOverrides({ target: withAgentPluginMcpPorts(input), overrides: { classifyTrust: mcpServerTrustClassifier, messages: tovuEnableAccessMessages } }));
}
