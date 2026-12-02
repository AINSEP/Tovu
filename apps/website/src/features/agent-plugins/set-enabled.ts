import { createSetAgentPluginEnabled } from "@jini-ai/agent-plugins/site/set-enabled";

/** Host wiring for Jini’s set-enabled owner. */

import { createTovuAgentPluginLifecycle, explicitRootSoonCatalog } from "./lifecycle.js";
import { assertAgentPluginReady } from "@jini-ai/agent-plugins/site/soon-lock";
import { HOST_SOON_AGENT_PLUGINS } from "./bundled-catalog.js";
import { bindProviderFacePorts } from "@jini-ai/agent-plugins/site/provider-plugin-link";
import { AgentPluginLinkedError, providerFaceLifecycle } from "./provider-plugin-link.js";
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "./identity-read-policy.js";

export const setAgentPluginEnabled = createSetAgentPluginEnabled({
  createLifecycle: createTovuAgentPluginLifecycle,
  bindProviderFacePorts: required => bindProviderFacePorts({ ...required, ...providerFaceLifecycle }, TOVU_AGENT_PLUGIN_IDENTITY_READ),
  assertAgentPluginReady: required => assertAgentPluginReady({ ...required, catalog: explicitRootSoonCatalog, hostSoonPluginIds: HOST_SOON_AGENT_PLUGINS }, TOVU_AGENT_PLUGIN_IDENTITY_READ),
  AgentPluginLinkedError,
});
