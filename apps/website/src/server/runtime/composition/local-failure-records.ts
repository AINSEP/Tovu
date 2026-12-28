import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createNoopObservabilityPort, type ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { openDefaultLocalTrace } from "@jini-ai/provider-plugins/observability-sqlite-trace/default";
import { resolveRuntimeMode } from "#src/contracts/core/runtime-mode";
import { admittedDiagnosticAttributes } from "#src/server/inbound/shared/diagnostic-metadata";
import { startupSecretEnvironment } from "#src/platform/secrets/startup-secrets";

const LOCAL_FAILURE_RETENTION_MS = 60 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 32 * 1024 * 1024;
const MAINTENANCE_INTERVAL_MS = 60 * 60 * 1000;

type FailureRecordsInput = {
  dataDir: string; enabled: boolean; env: NodeJS.ProcessEnv; warn: (message: string) => void;
};
type LocalTrace = NonNullable<ReturnType<typeof openDefaultLocalTrace>>;

function failureRecordsWarning({ warn }: Pick<FailureRecordsInput, "warn">, _optional = {}) {
  let reported = false;
  return ({ error }: { error: unknown }) => {
    if (reported) return;
    reported = true;
    warn("Tovu could not write or expire local failure records. Check that its data folder is writable and has free space. " +
      describeErrorForLog({ err: error }));
  };
}

function expireWhileOpen({ trace, path, onFailure }: { trace: LocalTrace; path: string; onFailure: ReturnType<typeof failureRecordsWarning> }, _optional = {}) {
  let active: Promise<unknown> | undefined;
  const expire = () => {
    if (active || !existsSync(path)) return;
    // Jini starts automatic retention on the first write. An idle or opted-out launch can have
    // old records too. Its age-limited clear uses bounded batches on the same SQLite connection.
    active = trace.clear({ before: Date.now() - LOCAL_FAILURE_RETENTION_MS }).catch(error => onFailure({ error }))
      .finally(() => { active = undefined; });
  };
  expire();
  const timer = setInterval(expire, MAINTENANCE_INTERVAL_MS);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await active;
    await trace.close();
  };
}

/** Compose just the existing incident ingress. Ordinary spans, AI traffic and analytics have no
 * write port to this file. Jini owns masking, the bounded queue, SQLite writes and pruning. */
export function openLocalFailureRecords({ dataDir, enabled, env, warn }: FailureRecordsInput, { secrets = [] }: { secrets?: readonly string[] } = {}) {
  const path = join(dataDir, "failure-records", "errors.sqlite");
  if (!enabled && !existsSync(path)) return;
  const onFailure = failureRecordsWarning({ warn });
  const startup = startupSecretEnvironment({ env });
  const envSecrets = Object.entries(startup).flatMap(([key, value]) =>
    value && /(?:^|_)(?:KEY|SECRET|TOKEN|PASSWORD|DSN|DATABASE_URL|DESKTOP_LAUNCH_COOKIE)$/i.test(key) ? [value] : []);
  const exactSecrets = [...secrets, ...envSecrets];
  const trace = openDefaultLocalTrace({ appName: "tovu", dataDir }, {
    path, onFailure, exactSecrets, homeDir: homedir(), capture: "metadata", errorText: "redacted",
    retention: { maxAgeMs: LOCAL_FAILURE_RETENTION_MS, maxBytes: MAX_BYTES },
  });
  if (!trace) return;
  const port: ObservabilityPort = {
    ...createNoopObservabilityPort({}),
    // No synthetic span is needed to retain a standalone incident.
    reportError: report => {
      if (!enabled || report.context.level === "warning" || report.context.selfTest) return false;
      const { incidentId } = admittedDiagnosticAttributes(report.context, { wire: true });
      return trace.observability.reportError({ ...report, context: { ...report.context,
        incidentId: report.context.incidentId ?? (typeof incidentId === "string" ? incidentId : undefined) } });
    },
  };
  return { port, enabled, close: expireWhileOpen({ trace, path, onFailure }) };
}

/** Installed desktop copies and production servers: a failure there is otherwise only a log line. */
export function installedSiteFailureRecords({ dataDir, env, warn }: {
  dataDir: string | undefined; env: NodeJS.ProcessEnv; warn: FailureRecordsInput["warn"];
}, { secrets }: { secrets: readonly string[] }) {
  if (dataDir === undefined || (env.TOVU_PACKAGED_DESKTOP !== "1" && resolveRuntimeMode({ env }) !== "production")) return;
  return openLocalFailureRecords({ dataDir, env, warn, enabled: env.TOVU_DESKTOP_FAILURE_RECORDS !== "0" }, { secrets });
}
