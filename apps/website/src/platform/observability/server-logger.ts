import { describeErrorForLog, describeErrorParts } from "@jini-ai/core/model-facing-tool-errors";
import { describeLogMeta, type Logger, type LogDiagnosticRecord, type LogDiagnosticsSink } from "@jini-ai/core/primitives";

/** The host's JSON console sink for the shared logger port. */
export function createServerLogger(
  { event, prefix = "" }: { event: string; prefix?: string },
  { diagnostics }: { diagnostics?: LogDiagnosticsSink } = {},
): Logger {
  const write = (level: LogDiagnosticRecord["level"]): Logger["info"] =>
    ({ message }, optional = {}) => {
      const line = prefix ? `${prefix} ${message}` : message;
      console[level](formatServerLogRecord({ event, level, message: line, ...optional }));

      // The console record is already durable from the logger's perspective. An optional private
      // sink may reject an original diagnostic without replacing the console record or the caller's result.
      try {
        diagnostics?.({ level, message: line, ...optional });
      } catch (sinkError) {
        console.error(formatServerLogRecord({
          level: "error", event: "diagnostics.sink", message: "Diagnostics sink failed", error: sinkError,
        }));
      }
    };
  return { info: write("info"), warn: write("warn"), error: write("error") };
}

/** Project shared diagnostics to the records emitted by the host's console and file adapters. */
export function formatServerLogRecord(
  { event, level, message, meta, error }: LogDiagnosticRecord & { event: string },
  _optional: Record<string, never> = {},
): string {
  const safeMeta = meta === undefined ? undefined : describeLogMeta({ meta });
  const failure = error === undefined ? undefined : describeErrorForLog({ err: error });
  const errorCode = describeErrorParts({ err: error }).code ?? null;
  return JSON.stringify({ level, event, errorCode, message, meta: safeMeta, error: failure });
}
