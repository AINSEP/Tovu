import { openSqliteDatabase } from "#src/platform/db/kernel/drivers/sqlite-driver";
import { readTraceTimeline } from "@jini-ai/provider-plugins/observability-sqlite-trace/reader";

/** Reopen only after provider disposal, so the assertions cover the durable trace. */
export async function readTestTrace({ path, incidentId }: { path: string; incidentId?: string }, _optional = {}) {
  const file = openSqliteDatabase(path, { readonly: true, fileMustExist: true });
  try {
    const db: Parameters<typeof readTraceTimeline>[0]["db"] = {
      query: ({ sql, params = [] }) => file.prepare<unknown[], Record<string, unknown>>(sql).all(...params),
    };
    const by = incidentId ? { incidentId } : file.prepare<[], { runId: string }>("SELECT run_id AS runId FROM runs").get();
    if (!by) throw new Error("The assistant turn did not write a run.");
    return await readTraceTimeline({ db, by });
  } finally { file.close(); }
}
