import type { AgentPluginLayout } from "@jini-ai/core/contracts/headless/plugin-host";
import { agentPluginHostToolPorts } from "../../host-tool-ports.js";
import { withAgentPluginMcpPorts, withOverrides } from "../../mcp-host-bindings.js";
import { mcpServerTrustClassifier } from "../../lifecycle.js";
import { tovuEnableAccessMessages } from "../../enable-access.js";

/** Bind real host dependencies while fixtures call the portable tools directly. */
export function hostToolContext<T extends { readonly agentPluginLayout: AgentPluginLayout }>(required: T, _optional = {}) {
  return withOverrides({ target: required, overrides: {
    ports: agentPluginHostToolPorts({ agentPluginLayout: required.agentPluginLayout }),
  } });
}

/** Preserve projection identity and lazy getters in access-review fixtures. */
export function enableAccessContext<T extends Parameters<typeof withAgentPluginMcpPorts>[0]>(required: T, _optional = {}) {
  return withOverrides({ target: withAgentPluginMcpPorts(required), overrides: {
    classifyTrust: mcpServerTrustClassifier, messages: tovuEnableAccessMessages,
  } });
}
