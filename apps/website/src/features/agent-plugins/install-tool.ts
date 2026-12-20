import { createAgentPluginUpdateEffects } from "./update-effects.js";
import { requireUpdateMcpDeps } from '@jini-ai/agent-plugins/site/update-effects';
import { bindAgentPluginsInstallTools } from '@jini-ai/agent-plugins/site/install-tool';
import { agentPluginsToolMetadata as toolMetadata } from '../../contracts/core/tool-metadata/index.js';
import { createHash } from "node:crypto";
import { createAgentPluginsInstallCatalog } from "@jini-ai/agent-plugins/site/tool-catalog";
import { zipLocalFolder } from "@jini-ai/agent-plugins/folder-zip/node";
import { PLUGIN_INSTALL_SOURCE_SCHEMA } from "../../contracts/headless/plugin-install-source.js";
import { listInstalledPlugins, maxAgentPluginInstallArchiveBytes, preferBundledAgentPluginDigests, readBundledAgentPluginDigests, seedBundledAgentPlugins } from "./lifecycle.js";
import { previewUploadedAgentPlugin, installUploadedAgentPlugin } from "./install-upload.js";
import { agentPluginActivations } from "./activation-effects.js";
import { listBundledAgentPluginServers } from "./new-site-agent-plugin-tokens.js";
import { customizeAgentPluginCatalog } from './customize-tool.js';
import { prepareCustomizedAgentPluginArchive } from '@jini-ai/agent-plugins/site/customize-tool';
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "./identity-read-policy.js";

export const catalog = createAgentPluginsInstallCatalog({
  permission: "admin.plugins.enable",
  sourceSchema: PLUGIN_INSTALL_SOURCE_SCHEMA,
  installDescription:
    "Install an Agent Plugin (plugin.json) from a bundled Tovu plugin id, a local folder, or a ZIP archive/chat attachment, leaving it disabled until enabled.\n" +
    "Use when: installing a new Agent Plugin from kind 'bundled' (shipped with Tovu, e.g. 'ui-ux-design'), kind 'zip' (attachmentRef from chat_list_pending_attachments or absolute path), or kind 'folder' (local absolute path), or replacing a disabled operator-installed plugin with replace: true.\n" +
    "Don't use when: updating an already-enabled operator-installed plugin in place (use agent_plugins_update instead), editing a bundled plugin into a customized site copy (use agent_plugins_customize instead), enabling an installed plugin (use plugins_set_enabled with family 'agent-plugin' instead), or installing a site plugin (use plugins_install instead).\n" +
    "Arguments: source — { kind: 'bundled', bundledId } (no path/attachmentRef) | { kind: 'zip', path | attachmentRef } | { kind: 'folder', path }; optional replace (boolean, true to replace a disabled operator-installed version of the same id without downgrading).\n" +
    "Returns: Installation result with installed plugin metadata (plugin starts disabled; an already-installed bundled id is a no-op).\n" +
    "Side effects: Validates and unpacks the plugin package into the site's agent-plugins store (disabled by default); preserves memory when replacing an existing disabled plugin; never installs site plugins, themes, or standalone skills.\n" +
    "Fails when: authorization denies callers lacking admin.plugins.enable, or refuses invalid/oversized archives, downgrades, attempts to replace bundled or currently enabled plugins, or missing source paths/attachments.\n" +
    'Keywords: install agent plugin, add AI plugin, load bundled plugin. Example requests: "Install the bundled ui-ux-design agent plugin"; "Install the agent plugin ZIP I just uploaded in chat".',
  updateDescription:
    "Update an operator-installed Agent Plugin to a newer package of the same plugin id while keeping its enabled state and saved memory.\n" +
    "Use when: upgrading an existing non-bundled Agent Plugin from a local folder or ZIP archive/attachment after reading its current archiveDigest from plugins_list (family 'agent-plugin').\n" +
    "Don't use when: installing a plugin for the first time or from kind 'bundled' (use agent_plugins_install instead), or creating an edited copy of a bundled plugin (use agent_plugins_customize instead).\n" +
    "Arguments: pluginId — target installed plugin id; source — { kind: 'zip', path | attachmentRef } or { kind: 'folder', path }; expectedOldDigest — current archiveDigest from plugins_list (family 'agent-plugin') to guard against concurrent changes.\n" +
    "Returns: Update result with the updated plugin metadata and digest (or a no-change refusal if the installed digest drifted).\n" +
    "Side effects: Replaces the installed operator plugin package and re-provisions its MCP effects while preserving enabled state and memory; running chats keep prior guidance and in-flight MCP calls may fail; a failed update restores the previous package.\n" +
    "Fails when: authorization denies callers lacking admin.plugins.enable, or refuses bundled plugins, downgrades, packages with a different plugin id, mismatched expectedOldDigest, or invalid/oversized archives.\n" +
    'Keywords: update agent plugin, upgrade plugin ZIP, replace plugin version. Example requests: "Update my custom agent plugin from this new ZIP file"; "Upgrade the installed operator agent plugin to the newer version".',
  bundledIdDescription: "Id of a plugin shipped with Tovu (plugins_list shows installed ones). Only with kind:'bundled'; no path or attachmentRef.",
  customizeTool: customizeAgentPluginCatalog,
});

/** The assistant uses the same uploaded-package service as the Agent Plugins admin add tab.
 * Customization prepares a new package and enters this same install flow, without replacement.
 * No opt-in for this family: only bundled digests may run code. Preview verifies the full archive,
 * install verifies the pinned bytes again, and every fresh/replacement install remains disabled. */
export const { buildRegistrations, contributeAgentPluginsInstallTools } = bindAgentPluginsInstallTools({
  catalog,
  catalogModule: "features/agent-plugins/install-tool.ts",
  toolMetadata,
  installPermission: "admin.plugins.enable",
  zipLocalFolder,
  maxAgentPluginInstallArchiveBytes,
  listInstalledPlugins,
  seedBundledAgentPlugins,
  listBundledAgentPluginServers,
  agentPluginActivations,
  sha256: archive => createHash("sha256").update(archive).digest("hex"),
  installUploadedAgentPlugin,
  previewUploadedAgentPlugin,
  /** The MCP effects an update re-provisions through. Missing deps are a host wiring fault, so this
   *  throws a plain error (redacted to the model), not a caller-input error. @complexity O(1). */
  updateMcpEffects: ({ deps, actor }) => createAgentPluginUpdateEffects({ actor, deps: requireUpdateMcpDeps({ deps }) }),
  prepareCustomizedAgentPluginArchive: ({ deps, ctx }) => prepareCustomizedAgentPluginArchive({ deps, ctx, lifecycle: { listInstalledPlugins, readBundledAgentPluginDigests, preferBundledAgentPluginDigests, maxAgentPluginInstallArchiveBytes } }, TOVU_AGENT_PLUGIN_IDENTITY_READ),
});
