import { readProcessServerLogs } from "#src/platform/server-logs/index";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import type { ServerLogSourcePort } from "@jini-ai/diagnostics/server-logs/read-server-logs";

/** This process's server log (the persisted file when configured, else the buffer) as a `ServerLogSourcePort`. */
export const processServerLogSource: ServerLogSourcePort = {
  read: () => {
    const { entries, capturing } = readProcessServerLogs();
    // Files can contain lines persisted before the current capture redactor was installed.
    return { capturing, entries: entries.map(entry => ({ ...entry, message: redactSecretShapes({ text: entry.message }).text })) };
  },
};
