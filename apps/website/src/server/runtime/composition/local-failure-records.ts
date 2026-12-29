import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { openAppFailureRecord } from "@jini-ai/provider-plugins/observability-sqlite-trace/default";
import { resolveRuntimeMode } from "#src/contracts/core/runtime-mode";
import { admittedDiagnosticAttributes } from "#src/server/inbound/shared/diagnostic-metadata";
import { startupSecretEnvironment } from "#src/platform/secrets/startup-secrets";

type FailureRecordsInput = {
  dataDir: string; enabled: boolean; env: NodeJS.ProcessEnv;
};

// Keep the file name used by installed sites and desktop profiles so prior references still resolve.
const RECORD_NAME = "errors";

/** Compose just the existing incident ingress. Ordinary spans, AI traffic and analytics have no
 * write port to this file. Jini owns masking, the bounded queue, SQLite writes and pruning. */
export function openLocalFailureRecords({ dataDir, enabled, env }: FailureRecordsInput, { secrets = [] }: { secrets?: readonly string[] } = {}) {
  if (!enabled && !existsSync(join(dataDir, "failure-records", `${RECORD_NAME}.sqlite`))) return;
  const startup = startupSecretEnvironment({ env });
  const envSecrets = Object.entries(startup).flatMap(([key, value]) =>
    value && /(?:^|_)(?:KEY|SECRET|TOKEN|PASSWORD|DSN|DATABASE_URL|DESKTOP_LAUNCH_COOKIE)$/i.test(key) ? [value] : []);
  // Jini starts automatic retention on the first write with the low-level trace API. An idle or
  // opted-out launch can have old records too. Its age-limited clear uses bounded batches on the
  // same SQLite connection; the app recorder now also starts retention when it opens an old file.
  // The engine logs its own storage failures once. Forwarding them to the host logger would duplicate the warning.
  const record = openAppFailureRecord({ appName: RECORD_NAME, dataDir }, { exactSecrets: [...secrets, ...envSecrets] });
  const port: ObservabilityPort = {
    ...record.port,
    // No synthetic span is needed to retain a standalone incident.
    reportError: report => {
      // The desktop launch preference still governs admission even when an old file needs expiry.
      if (!enabled || report.context.selfTest) return false;
      const { attributes, ...context } = report.context;
      const { incidentId } = admittedDiagnosticAttributes({ attributes }, { wire: true });
      // Keep the reference used on the wire, without storing request or principal attributes alongside it.
      return record.port.reportError({ error: report.error, context: { ...context,
        incidentId: context.incidentId ?? (typeof incidentId === "string" ? incidentId : undefined) } });
    },
  };
  return { port, enabled, close: record.dispose };
}

/** Installed desktop copies and production servers: a failure there is otherwise only a log line. */
export function installedSiteFailureRecords({ dataDir, env }: {
  dataDir: string | undefined; env: NodeJS.ProcessEnv;
}, { secrets }: { secrets: readonly string[] }) {
  if (dataDir === undefined || (env.TOVU_PACKAGED_DESKTOP !== "1" && resolveRuntimeMode({ env }) !== "production")) return;
  return openLocalFailureRecords({ dataDir, env, enabled: env.TOVU_DESKTOP_FAILURE_RECORDS !== "0" }, { secrets });
}
