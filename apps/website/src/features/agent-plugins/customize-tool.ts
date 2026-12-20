/** Chat customization reuses Jini's package fork and the admin upload preview/install owner.
 * The fork itself (`prepareCustomizedAgentPluginArchive`) lives in `@jini-ai/agent-plugins/site/customize-tool`;
 * this host file keeps only the model-facing tool definition, whose copy names product plugins and tools. */
import type { AgentToolDefinition } from '@jini-ai/core';

const CUSTOMIZE_AGENT_PLUGIN_TOOL = 'agent_plugins_customize';
export const customizeAgentPluginCatalog: AgentToolDefinition = {
  name: CUSTOMIZE_AGENT_PLUGIN_TOOL,
  description:
    'Fork an installed Agent Plugin into a new site-local copy under a fresh plugin id with one exact text replacement applied.\n' +
    'Use when: the site owner asks to customize a bundled Agent Plugin (such as tovu-theme) instead of editing frozen package files or asking them to copy files manually.\n' +
    "Don't use when: editing a site theme in place (use theme_edit_file instead), installing an unmodified plugin (use agent_plugins_install instead), or updating an operator-installed plugin in place (use agent_plugins_update instead).\n" +
    'Arguments: pluginId — source installed Agent Plugin id from plugins_list; newId — unused fresh local plugin id (must differ from pluginId); path — existing package-relative text file (e.g. "skills/tovu-theme/SKILL.md"; read first); oldString — exact non-empty text matching once in that file; newString — replacement text.\n' +
    'Returns: Install result for the newly created site-local Agent Plugin copy (installed OFF with operator trust; enable via plugins_set_enabled with family "agent-plugin" if requested).\n' +
    'Side effects: Creates and installs a new disabled site-local Agent Plugin copy under newId; leaves the original plugin bytes, activation state, and existing ids completely untouched.\n' +
    'Fails when: denies callers lacking admin.plugins.enable, or refuses when pluginId is missing, newId already exists or equals pluginId, path does not exist, oldString does not match exactly once, or the customized archive exceeds size/validation rules.\n' +
    'Keywords: customize agent plugin, fork bundled plugin, edit plugin skill. Example requests: "Make a customized copy of tovu-theme with my brand palette"; "Fork this bundled agent plugin and tweak its skill instructions".',
  sideEffects: 'mutates-durable-state', authorization: { permission: 'admin.plugins.enable' },
  inputExample: { pluginId: "tovu-theme", newId: "studio-theme", path: "skills/tovu-theme/SKILL.md", oldString: "Use the default palette", newString: "Use the studio palette" },
  inputSchema: { type: 'object', additionalProperties: false, required: ['pluginId', 'newId', 'path', 'oldString', 'newString'], properties: {
    pluginId: { type: 'string', minLength: 1, description: 'Installed Agent Plugin source id from plugins_list.' },
    newId: { type: 'string', minLength: 1, description: 'Fresh local Agent Plugin name, e.g. my-theme. Must differ from source; existing ids are never overwritten.' },
    path: { type: 'string', minLength: 1, description: 'Existing package-relative text file, e.g. skills/tovu-theme/SKILL.md. plugin.json identity is managed automatically.' },
    oldString: { type: 'string', minLength: 1 }, newString: { type: 'string' },
  } },
};
