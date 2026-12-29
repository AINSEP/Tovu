/**
 * @file The host's product copy for the plugin runtime's model-facing text, bound once.
 *
 * The catalogs, messages and capability card live in `@jini-ai/plugins/runtime/*` and name no
 * product; the product name, the site-plugin package format, the local-install switch, the
 * install-source schema, the plugin list tool and the Plugins admin path are this host's, so they are passed in here and
 * every tool binding and test reads the bound values from this module.
 */
import type { PluginHostCopy } from "@jini-ai/plugins/runtime/plugin-host-copy";
import { createPluginAgentToolCatalog } from "@jini-ai/plugins/runtime/agent-tools";
import { createPluginSourceAgentToolCatalog } from "@jini-ai/plugins/runtime/source-tool-catalog";
import { createInstallToolCatalog } from "@jini-ai/plugins/runtime/install-tool-catalog";
import { createPluginInstallMessages, createPluginToolMessages } from "@jini-ai/plugins/runtime/plugin-tool-messages";
import { createCapabilityCard } from "@jini-ai/plugins/runtime/capability-card";
import { PLUGIN_INSTALL_SOURCE_SCHEMA } from "#src/contracts/headless/index";

export const PLUGIN_HOST_COPY: PluginHostCopy = {
  productName: "Tovu",
  sitePluginFormat: ".tovu-plugin",
  localInstallEnv: "TOVU_PLUGIN_LOCAL_INSTALL",
  pluginListToolName: "content_read.plugin",
  pluginSetEnabledToolName: "plugins_set_enabled",
};

// The published descriptions state the authoring contract on only some tools, and an assistant may
// read just one of them before it writes a manifest, so each authoring tool states all of it.
const CONTRIBUTION_CONTRACT =
  "Plugin contributions: content filters, content types/fields, sdk.routes.add (capability http.route.register and " +
  "contributes.routes; routes mount at /api/p/<plugin-id><path>), sdk.tools.add (capability tools.register and contributes.tools), " +
  "and sdk.widgets.add (capability render.contribute and contributes.widgets).";

function withContributionContract<T extends { readonly description: string }>({ tool }: { tool: T }): T {
  return { ...tool, description: `${tool.description}\n${CONTRIBUTION_CONTRACT}` };
}

export const pluginAgentToolCatalog = createPluginAgentToolCatalog({ copy: PLUGIN_HOST_COPY }).map((tool) =>
  tool.name === "plugins_set_enabled" ? withContributionContract({ tool }) : tool);
export const pluginSourceAgentToolCatalog = createPluginSourceAgentToolCatalog({ copy: PLUGIN_HOST_COPY }).map((tool) =>
  withContributionContract({ tool }));
// The package text says a first install starts enabled unless the host turns that off. Install has no
// approval card here, so both server compositions do turn it off, and the model has to be told.
const INSTALL_STAYS_OFF =
  "This host has turned default activation off: a first install stays OFF and runs no plugin code " +
  "until plugins_set_enabled turns it on.";

export const pluginsInstallCatalog = createInstallToolCatalog({ copy: PLUGIN_HOST_COPY, installSourceSchema: PLUGIN_INSTALL_SOURCE_SCHEMA })
  .map((tool) => ({ ...tool, description: `${tool.description}\n${INSTALL_STAYS_OFF}` }));
export const pluginToolMessages = createPluginToolMessages({ copy: PLUGIN_HOST_COPY });
export const pluginInstallMessages = createPluginInstallMessages({ copy: PLUGIN_HOST_COPY });
export const capabilityCard = createCapabilityCard({ pluginsAdminHref: "/admin/addons/plugins", pluginListToolName: PLUGIN_HOST_COPY.pluginListToolName });
