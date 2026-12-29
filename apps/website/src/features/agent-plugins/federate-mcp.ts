/** Tovu compatibility shim (A8 seam, A9 move). The portable body lives in `@jini-ai/agent-plugins/connect`
 * and requires the host's projection pair, installed-package reads and trust rule; only these legacy
 * entries, whose frozen callers pass none of them, bind Tovu's owners: the pair via
 * `agentPluginMcpPortsOf`, the lifecycle reads below and `@jini-ai/agent-plugins/lifecycle`'s trust rule. A
 * caller that already carries projections keeps its own pair (same function and error identity). */
import { withAgentPluginMcpPorts, withOverrides } from "./mcp-host-bindings.js";
import {
  provisionAgentPluginMcpServers as provisionWithPorts,
  resolveAgentPluginMcpServers as resolveWithReads, resolveAgentPluginReadOnlyRemoteNames as readOnlyNamesWithReads,
  type AgentPluginInstalledMcpReads, type AgentPluginMcpFederationMessages, type AgentPluginMcpTrustClassifier,
  type ProvisionAgentPluginMcpServersInput as PortableProvisionInput, type ProvisionAgentPluginMcpServersResult,
} from "@jini-ai/agent-plugins/connect";
import { mcpServerTrustClassifier, readInstalledMcpServers } from "./lifecycle.js";
import { listInstalledPlugins, preferBundledAgentPluginDigests, readBundledAgentPluginDigests } from "./lifecycle.js";
import type { McpServerConfig } from "@jini-ai/agent-plugins/lifecycle";
import type { AgentPluginMcpContext, AgentPluginMcpPort } from "@jini-ai/agent-plugins/site/service-ports";

/** Tovu's lifecycle owner, adapted to the portable object-argument reads (same functions, same order). */
export const tovuInstalledMcpReads: AgentPluginInstalledMcpReads = {
  listInstalledPlugins,
  readBundledAgentPluginDigests,
  preferBundledAgentPluginDigests: ({ installed, bundled }) => preferBundledAgentPluginDigests(installed, bundled),
  readInstalledMcpServers,
};

// Extraction originally preserved Tovu's skip-reason copy (names Tovu's store). Bytes unchanged
// from the pre-move body. The engine now supplies the generic skip reasons.
/** Jini's message type requires both; it provisions sse and headers, so neither is shown today. */
export const tovuFederationMessages: AgentPluginMcpFederationMessages = {
  sseTransportUnsupported: () => "declares the legacy 'sse' transport, which could not be set up",
  headersUnsupported: () => "declares HTTP headers, which could not be saved",
};

type ProvisionAgentPluginMcpServersInput = Omit<PortableProvisionInput, "classifyTrust" | "messages"> & { readonly classifyTrust?: AgentPluginMcpTrustClassifier };

export function resolveAgentPluginMcpServers(input: Omit<Parameters<typeof resolveWithReads>[0], "lifecycle">, _optional = {}): Promise<Readonly<Record<string, McpServerConfig>>> {
  // Descriptor-preserving: a fixture's lazy layout getter is read only where the body reads it.
  return resolveWithReads(withOverrides({ target: input, overrides: { lifecycle: tovuInstalledMcpReads } }));
}

export function resolveAgentPluginReadOnlyRemoteNames(input: Omit<Parameters<typeof readOnlyNamesWithReads>[0], "lifecycle">, _optional = {}): Promise<ReadonlySet<string>> {
  return readOnlyNamesWithReads(withOverrides({ target: input, overrides: { lifecycle: tovuInstalledMcpReads } }));
}

export function provisionAgentPluginMcpServers(
  deps: AgentPluginMcpContext & Pick<AgentPluginMcpPort, "repo" | "saveServer"> & Partial<Pick<AgentPluginMcpPort, "notifyRosterChanged">>,
  input: ProvisionAgentPluginMcpServersInput,
  { report }: NonNullable<Parameters<typeof provisionWithPorts>[1]> = {},
): Promise<ProvisionAgentPluginMcpServersResult> {
  return provisionWithPorts(withOverrides({ target: input, overrides: { deps: withAgentPluginMcpPorts(deps), classifyTrust: input.classifyTrust ?? mcpServerTrustClassifier, messages: tovuFederationMessages } }), { report });
}
