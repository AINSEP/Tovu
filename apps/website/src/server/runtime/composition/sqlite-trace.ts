/** Host-only bindings for Jini's development trace. Site settings never select a file or driver. */
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, resolve } from "node:path";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import type { PluginContributionRegistry, PluginProviderHost, PluginProviderLease } from "@jini-ai/plugins/host";
import { createPluginModuleImporter, discoverPlugins, loadPlugin, siteEntryPath } from "@jini-ai/plugins/host/node";
import { resolveRuntimeMode } from "#src/contracts/core/runtime-mode";
import { pluginHostBinding } from "#src/features/plugin-runtime/host-binding";
import { openSqliteStatementDriver, sqliteTableNames } from "#src/platform/db/kernel/drivers/sqlite-statement-driver";
import { createLocalTraceDiagnostics } from "./local-trace-diagnostics.js";
import { diagnosticEnvironmentSecrets } from "./diagnostic-environment-secrets.js";
import { admittedDiagnosticAttributes } from "#src/server/inbound/shared/diagnostic-metadata";

const PLUGIN = "observability-sqlite-trace";
const ID = "sqlite_trace";
export const TRACE_PROVIDER = { pluginId: PLUGIN, id: ID } as const;
const SEPARATE_FILE = "Set TOVU_AI_TRACE_PATH to a separate trace file. Tovu cannot write traces to an application database.";
type Warn = (message: string) => void;

/** Check existing files read-only before the plugin can run its user_version migrations. */
function checkFile(path: string) {
  if (/^(content|content\.seed|chat|project|owner|routines|site-imports|database-journal|snapshot|share-snapshot|pre-migrations-.+|restore-point-.+|pre-compact-.+)\.db(?:-wal|-shm|-journal)?$/i.test(basename(path))) {
    throw new Error(SEPARATE_FILE);
  }
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1) throw new Error(SEPARATE_FILE);
  if (stat.size === 0) return;
  const present = sqliteTableNames({ path });
  // Later trace schemas add tables, and both providers open this file, so the second one sees them.
  if (!["runs", "turns", "tool_calls", "spans", "errors"].every(name => present.has(name))) throw new Error(SEPARATE_FILE);
}

function open({ path }: { path: string }) {
  checkFile(path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  return openSqliteStatementDriver({ path });
}

function commit() {
  return orFallbackSync({ work: () => execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(),
    fallback: "unknown", step: "Read the trace commit" });
}

export function tracePath({ env, warn }: { env: NodeJS.ProcessEnv; warn: Warn }, _optional = {}) {
  const path = env.TOVU_AI_TRACE_PATH?.trim();
  if (!path || resolveRuntimeMode({ env }) === "production" || env.NODE_ENV === "production" || env.TOVU_PACKAGED_DESKTOP === "1") return;
  const file = resolve(path);
  const usable = orFallbackSync({ work: () => { checkFile(file); return true; }, fallback: false, step: "Check the trace file" });
  if (usable) return file;
  warn(SEPARATE_FILE);
  return undefined;
}

function restoredTrace({ traceId, spanId }: { traceId: unknown; spanId: unknown }): { traceId: string; spanId: string } | undefined {
  return typeof traceId === "string" && typeof spanId === "string" ? { traceId, spanId } : undefined;
}

function restoredIncident({ context, incidentId }: { context: { incidentId?: unknown }; incidentId: unknown }): { incidentId?: string } {
  return !context.incidentId && typeof incidentId === "string" ? { incidentId } : {};
}

/** The tracker forwards sanitized incident coordinates as attributes. Restore them only for
 * SQLite, without sending raw exceptions or a second report to the other destinations. */
export function traceObservability({ port }: { port: ObservabilityPort }, _optional = {}): ObservabilityPort {
  return {
    ...port,
    reportError({ error, context }) {
      const { incidentId, traceId, spanId } = admittedDiagnosticAttributes(context, { wire: true });
      const trace = context.trace ?? restoredTrace({ traceId, spanId }) ?? port.activeTraceIds?.();
      // Background incidents can arrive outside any request or operation.
      const span = trace ? undefined : port.trackOperation({ name: context.operation });
      try {
        return port.reportError({ error, context: { ...context,
          ...restoredIncident({ context, incidentId }), trace: trace ?? span?.traceIds?.() } });
      } finally { span?.end({ outcome: "failed", failed: true }); }
    },
  };
}

/** Discover the package export, then let Jini check every manifest digest before import. */
async function register(registry: PluginContributionRegistry) {
  const manifestFile = createRequire(import.meta.url).resolve("@jini-ai/provider-plugins/observability-sqlite-trace");
  const version = basename(dirname(manifestFile));
  const installDir = resolve(dirname(manifestFile), "../..");
  const records = await discoverPlugins({ ...pluginHostBinding, builtIns: [], installDir }, { versions: new Map([[PLUGIN, version]]) });
  const record = records.find(item => item.id === PLUGIN && item.version === version);
  if (record?.status !== "valid" || !record.manifest) return false;
  const manifest = record.manifest;
  const unavailable = (): never => { throw new Error("The local trace has no site access."); };
  const loaded = await loadPlugin({ ...pluginHostBinding, record, manifest,
    entryPath: siteEntryPath({ installDir, id: PLUGIN, version }),
    importModule: createPluginModuleImporter({ manifest, source: "built-in" }),
    coreDeps: { getCurrentEntry: unavailable, writeExtField: unavailable, attachFilter: unavailable },
    providerContributions: { registry, isSelected: ({ pluginId }) => pluginId === PLUGIN },
  });
  return loaded.loaded;
}

export async function initializeTrace({ path, env, registry, host, warn, secrets, processRole = "server" }: {
  path: string; env: NodeJS.ProcessEnv; registry: PluginContributionRegistry; host: PluginProviderHost;
  processRole?: "server" | "daemon";
  warn: Warn; secrets: readonly string[];
}, _optional = {}) {
  const leases: PluginProviderLease[] = [];
  const traceData = createLocalTraceDiagnostics({ path, role: processRole === "daemon" ? "daemon" : "site-server" });
  const dispose = async () => {
    traceData.stop();
    await Promise.all(leases.map(lease => lease.dispose({})));
  };
  let warned = false;
  const onFailure = ({ error }: { error: unknown }) => {
    if (warned) return;
    warned = true;
    warn("Tovu could not write the AI trace. Check that TOVU_AI_TRACE_PATH points to a writable, separate trace file. Cause: " + describeErrorForLog({ err: error }));
  };
  try {
    if (!(await register(registry))) {
      warn("Tovu could not verify or load the SQLite trace plugin. Reinstall the locked Jini packages.");
      return;
    }
    const snapshot = registry.list({}).find(item => item.pluginId === PLUGIN);
    const input = { path, app: "tovu", scenario: env.TOVU_AI_TRACE_SCENARIO ?? "default", commit: traceData.commit ?? commit() };
    const factoryOptions = { open, exactSecrets: [...diagnosticEnvironmentSecrets({ env }), ...secrets], onFailure };
    const initialize = async (contract: "ai_trace" | "observability") => {
      // Host selection is by contract/id. Never lend a site-supplied factory the driver or secrets.
      const owner = registry.list({}).find(item => item.providers?.some(provider => provider.contract === contract && provider.id === ID));
      if (!snapshot || owner !== snapshot) throw new Error("The packaged SQLite trace provider is unavailable.");
      // The AI writer samples run boundaries. Only the observability writer records the process launch.
      const options = contract === "observability" ? { ...factoryOptions, ...traceData.factoryOptions }
        : { ...factoryOptions, resourceSampling: traceData.resourceSampling };
      const lease = await host.initialize({ contract, id: ID, input }, { factoryOptions: options });
      if (!lease) throw new Error("The SQLite trace provider was retired during startup.");
      leases.push(lease);
      return lease;
    };
    const ai = await initialize("ai_trace");
    const observability = await initialize("observability");
    traceData.start();
    // The generic provider gate exposes only methods of a noop port. Its trackOperation
    // fallback loses the daemon's span kind and trace ID. Keep the same SQLite lease
    // for finished spans and check retirement on every call.
    const runSpans: Pick<ObservabilityPort, "recordFinished"> = {
      recordFinished(span) {
        if (observability.isCurrent({})) (observability.port as ObservabilityPort).recordFinished?.(span);
      },
    };
    return { ai, observability, diagnostics: { ...traceData.diagnostics, runSpans }, dispose };
  } catch (error) {
    await dispose();
    onFailure({ error });
    return;
  }
}
