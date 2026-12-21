import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import * as filesystem from "node:fs/promises";
import path from "node:path";
import { bindAgentPluginMemoryHost } from "@jini-ai/agent-plugins/site/plugin-memory";
import { withFileLock } from "@jini-ai/platform/fs/file-lock";
import { processIncidentReporter } from "#src/platform/observability/process-incident-reporter";
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "./identity-read-policy.js";

/** Host ports only; memory, migration, lock policy and diagnostics are owned by Jini. */
export const {
  pluginMemory, migrateAgentPluginLayout, withAgentPluginWorkspaceLock, appendPluginNotes,
  assertOwnedPluginPath, withAgentPluginStateLock, migrateSiteAgentPluginLayouts, migrateSiblingAgentPluginLayouts,
} = bindAgentPluginMemoryHost({
  filesystem, withFileLock,
  workspaceDirectory: ({ layout }) => path.join(layout.root, "ws"),
  warn: ({ message }) => console.warn(message),
  formatError: ({ error }) => formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS),
  reporter: processIncidentReporter,
}, TOVU_AGENT_PLUGIN_IDENTITY_READ);
