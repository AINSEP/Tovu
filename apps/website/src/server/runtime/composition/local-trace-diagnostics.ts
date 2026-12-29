import { randomUUID } from "node:crypto";
import { loadavg } from "node:os";
import { createCpuShareReader, type FatalCrashReporter, type ObservabilitySignalSink } from "@jini-ai/core/contracts/observability-module";
import { createTraceObservabilityReader, type OpenTraceReadConnection } from "@jini-ai/provider-plugins/observability-sqlite-trace/reader";
import { resolveProductRoot } from "#src/platform/site-dir/product-root";
import { openSqliteDatabase } from "#src/platform/db/kernel/drivers/sqlite-driver";
import { readBuildCommit, readProductVersion } from "./build-release.js";

type TraceRole = "site-server" | "daemon";
type CrashInput = { error: unknown; reason: NodeJS.UncaughtExceptionOrigin };

/** The generic statement signature keeps the reader's variadic SQLite bindings available. */
const openReports: OpenTraceReadConnection = ({ path }) => {
  const db = openSqliteDatabase(path, { readonly: true, fileMustExist: true });
  return { exec: sql => db.exec(sql), prepare: sql => db.prepare<unknown[], unknown>(sql), close: () => db.close() };
};

/** The reader and fatal writer belong to the existing opt-in trace and use its SQLite driver. */
export function createLocalTraceDiagnostics({ path, role }: { path: string; role: TraceRole }, _optional = {}) {
  const appRoot = resolveProductRoot({});
  const appVersion = readProductVersion({ productRoot: appRoot });
  const commit = readBuildCommit({ productRoot: appRoot });
  const reader = createTraceObservabilityReader({ path, open: openReports });
  const readCpuCores = createCpuShareReader({ host: { cpuUsage: () => process.cpuUsage(), monotonicNow: () => performance.now() } });
  let fatal: FatalCrashReporter | undefined;
  function reportCrash({ error, reason }: CrashInput, _options = {}) {
    return fatal?.reportFatal({ error, crash: { kind: "process_crash", crashId: randomUUID(), at: Date.now(), role,
      launchId: null, appVersion: appVersion ?? null, reason, exitCode: null } });
  }
  // Monitor leaves exit and existing error reporting with the process owner.
  const onFatal = (error: unknown, reason: NodeJS.UncaughtExceptionOrigin) => { reportCrash({ error, reason }); };
  const factoryOptions = {
    appRoot,
    launch: { appVersion, role },
    onFatalReporter(reporter: FatalCrashReporter) { fatal = reporter; },
    onSignalSink(sink: ObservabilitySignalSink) {
      // Short-lived runs can finish before the idle sampling interval first fires.
      sink.record({ kind: "resource_sample", at: Date.now(), role, pid: process.pid,
        ...process.memoryUsage(), cpuCores: readCpuCores() });
    },
  };
  const resourceSampling = { role, pid: process.pid, readCpuCores, readMachineLoad1: () => loadavg()[0] };
  return { commit, factoryOptions, resourceSampling, diagnostics: { reader, reportCrash },
    start() { process.on("uncaughtExceptionMonitor", onFatal); },
    stop() { process.off("uncaughtExceptionMonitor", onFatal); fatal = undefined; },
  };
}
