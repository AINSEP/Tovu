import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
/** The site owns the durable repositories, provider plugins, migrations and outbox.
 * The daemon binds to the authenticated site before reading or changing any retained state. */
import path from "node:path";
import { getEffective, InMemorySettingsRepo, INSTRUCTIONS_NAMESPACE, type SettingsRepoPort } from "@jini-ai/core/settings";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import type { AiTraceSink } from "@jini-ai/core/contracts/ai-trace";
import { DaemonCoreError, type DaemonCoreSnapshot, type DaemonDurableRunStore } from "#src/assistant/daemon-core-protocol";
import { createDaemonCoreClient, type DaemonCoreClient } from "../../inbound/assistant/agent-daemon-core-client.js";

export interface AgentDaemonResource { close(): Promise<void> }
export interface AgentDaemonCoreDeps extends AgentDaemonResource, Pick<DaemonCoreClient, "agentSessions" | "conversationToolApprovals" | "toolAttemptAuditSink"> {
  readonly observability?: DaemonCoreClient["observability"];
  readonly settingsRepo: SettingsRepoPort;
  readonly workspaceId: string;
  readonly siteBinding: DaemonCoreSnapshot["siteBinding"];
  readonly siteStoragePaths: DaemonCoreSnapshot["siteStoragePaths"];
  readonly ownerPrincipalId: Promise<string>;
  readonly instructionsNamespace: string;
  readonly settingsUiTabsReady: Promise<void>;
  readonly siteTitleReady: Promise<void>;
  readonly getEffective: typeof getEffective;
  readonly chatRunLedger: { readonly durable: DaemonDurableRunStore };
  readonly tracker: Tracker;
  readonly aiTraceSink: AiTraceSink | undefined;
  readonly readToolConsentSnapshot: DaemonCoreClient["readToolConsentSnapshot"];
  readonly allowRunTools: DaemonCoreClient["allowRunTools"];
  getSessionForAttempt(input: { runId: string }, options?: Record<string, never>): Promise<string | null>;
  /** The site-resolved how-tovu-works playbook, or its pointer; read once per run launch. */
  readPlaybook(): Promise<string>;
  readonly readCliKeys: DaemonCoreClient["readCliKeys"];
  readonly persistPeer: DaemonCoreClient["persistPeer"];
}
export interface AgentDaemonCoreOptions {
  fetch?: typeof fetch;
  onResourceOpened?: (required: { resource: AgentDaemonResource }, optional?: Record<string, never>) => void;
}

/** Bind retained operations to the site after verifying the authenticated bootstrap.
 * @param required The daemon environment and separately held site RPC credential.
 * @param optional Transport seam and shutdown registration.
 * @returns Retained ports plus one idempotent telemetry drain.
 * @throws Refused bootstrap, workspace mismatch or shutdown-registration errors.
 * @complexity O(1) composition, one bounded site snapshot.
 */
export async function createAgentDaemonCoreDeps(required: { env: NodeJS.ProcessEnv; token: string }, optional: AgentDaemonCoreOptions = {}): Promise<AgentDaemonCoreDeps> {
  const { env, token } = required;
  const site = createDaemonCoreClient({ baseUrl: env.TOVU_SITE_CALLBACK_ORIGIN ?? env.TOVU_SITE_LISTENER_ORIGIN ?? "", token }, { fetch: optional.fetch });
  const snapshot = await site.bootstrap();
  assertSnapshotMatchesEnv({ env, snapshot });
  let closing: Promise<void> | undefined;
  // Shutdown and failed composition share one telemetry drain. The site retains its database
  // connections, so the daemon can close without owning a storage teardown.
  const close = (): Promise<void> => closing ??= site.close();
  try {
    const deps = {
      // The shared reader signature needs a repo argument. The RPC reader resolves it at the site.
      settingsRepo: new InMemorySettingsRepo(), getEffective: site.getEffective,
      agentSessions: site.agentSessions, conversationToolApprovals: site.conversationToolApprovals,
      toolAttemptAuditSink: site.toolAttemptAuditSink, workspaceId: snapshot.workspaceId, siteBinding: snapshot.siteBinding,
      siteStoragePaths: snapshot.siteStoragePaths, ownerPrincipalId: Promise.resolve(snapshot.ownerPrincipalId),
      instructionsNamespace: INSTRUCTIONS_NAMESPACE, settingsUiTabsReady: Promise.resolve(), siteTitleReady: Promise.resolve(),
      readToolConsentSnapshot: site.readToolConsentSnapshot, allowRunTools: site.allowRunTools,
      getSessionForAttempt: site.getSessionForAttempt, readPlaybook: site.readPlaybook, readCliKeys: site.readCliKeys, persistPeer: site.persistPeer,
      chatRunLedger: { durable: site.durable }, tracker: site.tracker, observability: snapshot.spanEnabled ? site.observability : undefined,
      aiTraceSink: snapshot.traceEnabled ? site.trace({ capture: snapshot.traceCapture }) : undefined,
      close,
    };
    optional.onResourceOpened?.({ resource: { close } });
    return deps;
  } catch (error) {
    // Preserve the composition error even if a failing server also refuses the final telemetry drain.
    await close().catch((cleanupError: unknown) => console.error("[agent-daemon] Could not close the failed composition", describeErrorForLog({ err: cleanupError })));
    throw error;
  }
}

/** Refuse a site server that answers for a different workspace or directory than this daemon's own. */
function assertSnapshotMatchesEnv({ env, snapshot }: { env: NodeJS.ProcessEnv; snapshot: DaemonCoreSnapshot }, _options = {}): void {
  if (env.TOVU_WORKSPACE && env.TOVU_WORKSPACE !== snapshot.workspaceId) throw new DaemonCoreError({ reason: "the daemon workspace does not match its site server" });
  if (env.TOVU_SITE_DIR && path.resolve(env.TOVU_SITE_DIR) !== path.resolve(snapshot.siteBinding.dir)) throw new DaemonCoreError({ reason: "the daemon directory does not match its site server" });
}
