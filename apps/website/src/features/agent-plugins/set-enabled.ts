import { createSetAgentPluginEnabled } from "@jini-ai/agent-plugins/site/set-enabled";

/** Host wiring for Jini’s set-enabled owner. */

import { createTovuAgentPluginLifecycle } from "./lifecycle.js";
import { bindProviderFacePorts } from "@jini-ai/agent-plugins/site/provider-plugin-link";
import { AgentPluginLinkedError, providerFaceLifecycle } from "./provider-plugin-link.js";
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "./identity-read-policy.js";

export const setAgentPluginEnabled = createSetAgentPluginEnabled({
  createLifecycle: createTovuAgentPluginLifecycle,
  bindProviderFacePorts: required => bindProviderFacePorts({ ...required, ...providerFaceLifecycle }, TOVU_AGENT_PLUGIN_IDENTITY_READ),
  assertAgentPluginReady: async () => {},
  AgentPluginLinkedError,
});
