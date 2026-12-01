import type { TrustedPluginPackage } from "@jini-ai/agent-plugins/lifecycle";
import { loadPluginContributionsFromSource } from "../../lifecycle.js";
import { loadSearchProviderContributions } from "../../search-provider-registry.js";

/** Source fixtures use the live definition without pretending their packages are installed. */
export function loadSourceSearchProviders(required: { plugin: TrustedPluginPackage }, _optional = {}) {
  return loadSearchProviderContributions({ workspaceId: "source-fixture" }, {
    loadContributions: input => loadPluginContributionsFromSource({ plugin: required.plugin, definition: input.definition }),
  });
}
