import { toolMetadata as jiniServerLogs } from "@jini-ai/core/tool-metadata/server-logs";
import type { ToolMetadataById } from "@jini-ai/core";

const logs = jiniServerLogs.system_read_server_logs;

/** Jini's log reader plus the words for the status Tovu's `includeStatus` flag adds to it. Jini's shared
 * tool has no such flag, so its own search words cannot name module health or telemetry export. */
export const toolMetadata = {
  system_read_server_logs: {
    ...logs,
    search: { ...logs.search, keywords: `${logs.search.keywords} module modules health telemetry export status assistant daemon readiness` },
  },
} as const satisfies ToolMetadataById;
