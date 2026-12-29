import { applyPluginCredentialCard } from "../../../../contracts/core/plugin-credential-card.js";
import { saveExternalMcpServer } from "../../../external-mcp/external-mcp-store.js";
import { ExternalMcpSecretStoreUnconfiguredError, ExternalMcpValidationError, applyExternalMcpAccess } from "@jini-ai/mcp/federation/hosted";
import type { ExternalMcpStoreDeps } from "@jini-ai/core/contracts/hosted-mcp";
import { findPluginCredentialCard, loadPluginCredentialCardsSafely, type LoadPluginCredentialCards } from "@jini-ai/agent-plugins/connect";
import { probeCredentialConnection } from "../../../custom-credentials/credentialed-request.js";
import type { HttpClientPort } from "../../../../platform/http/index.js";
import type { AgentPluginMcpPort, PluginCredentialsPort } from "@jini-ai/agent-plugins/site/service-ports";

/** Bind the existing in-memory store/sealer fixtures through the consumer's production boundary. */
export function mcpTestPort(store: ExternalMcpStoreDeps, _options = {}): AgentPluginMcpPort {
  return {
    repo: store.repo,
    applyAccess: (input, _options = {}) => applyExternalMcpAccess({ ...input, repo: store.repo, clock: store.clock }),
    saveServer: (input, _options = {}) => saveExternalMcpServer(store, input),
    classifyError: ({ error }, _options = {}) => {
      if (error instanceof ExternalMcpValidationError) return "validation";
      return error instanceof ExternalMcpSecretStoreUnconfiguredError ? "unconfigured" : "other";
    },
    notifyRosterChanged: async (_input, _options = {}) => {},
  };
}

/** Preserve the real safe lookup and guarded probe while the test controls cards and vendor HTTP. */
export function credentialTestPort(input: { loadCards?: LoadPluginCredentialCards; httpClient?: HttpClientPort }, _options = {}): PluginCredentialsPort {
  return {
    apply: applyPluginCredentialCard,
    loadSafe: (request, _options = {}) => loadPluginCredentialCardsSafely({ ...request, loadCards: input.loadCards }),
    find: (request, _options = {}) => findPluginCredentialCard({ ...request, loadCards: input.loadCards }),
    probe: ({ probeUrl, token }, _options = {}) => {
      if (!input.httpClient) throw new Error("No vendor HTTP fixture supplied");
      return probeCredentialConnection({ connection: { token }, url: probeUrl, schemes: [] }, { httpClient: input.httpClient });
    },
  };
}

/** Connected tools join the next message's tool list; the current message must not reconnect. */
export const CONNECTED_TOOLS_NOTE = "Tools from this connection that are not in your tool list yet are available from your next message. Do not reconnect it.";
