import { loadPluginContributionsFromSource, type TrustedPluginPackage } from "#src/features/agent-plugins/lifecycle";
import { loadFormDestinationRegistry } from "../registry.js";

/** Source fixtures still pass through the installed registry's real contribution definition. */
export function sourceFormDestinationRegistry(
  { plugin }: { plugin: TrustedPluginPackage }, _optional: Record<string, never> = {},
) {
  return loadFormDestinationRegistry({ workspaceId: "source-fixture" }, {
    loadContributions: (required) => loadPluginContributionsFromSource({ plugin, definition: required.definition }),
  });
}
