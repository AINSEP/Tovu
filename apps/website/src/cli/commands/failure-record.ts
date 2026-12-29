import { join } from "node:path";
import { createTraceObservabilityReader, TraceTimingError } from "@jini-ai/provider-plugins/observability-sqlite-trace/reader";
import { resolveDirectoryTarget } from "@jini-ai/platform/fs";

export async function readLocalFailureRecord({ dir, errorId }: { dir: string; errorId: string }, _optional = {}) {
  const path = join(resolveDirectoryTarget({ dirArg: dir }), "failure-records", "errors.sqlite");
  try {
    const { outcome, row } = await createTraceObservabilityReader({ path }).readError({ errorId });
    // The local command only needs the incident summary. Engine lookup also returns trace evidence.
    return { outcome, row: row && { errorId: row.errorId, at: row.at, operation: row.operation, code: row.code, message: row.message } };
  } catch (error) {
    // The store may be empty or unavailable at boot, so absence cannot establish why an ID is missing.
    if (error instanceof TraceTimingError && error.code === "sqlite_trace_file_not_found") return { outcome: "unknown", row: null };
    throw error;
  }
}
