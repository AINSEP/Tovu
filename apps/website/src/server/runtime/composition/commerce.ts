import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { ProviderConfigSource } from "@jini-ai/core/contracts/site/composition-provider-config-source";
import { formatErrorForLog, type ToolRegistration } from "@jini-ai/core";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import type { CommerceResolutionToolsRequired } from "@jini-ai/commerce/payments/tools";
import { withPaymentProviderChoice } from "./commerce-provider-choice.js";
import { tableExists, withKernelSessionLock, kernelSessionPoolMax, type KyselyKernel } from "@jini-ai/db/kernel";
import { acquireOwnerLock, PgliteOwnerLockedError } from "@jini-ai/db/pglite";
import type { Clock, HttpClientPort, IdGenerator } from "@jini-ai/core/primitives";
import type { SettingsRepoPort } from "@jini-ai/core/settings";
import { createCommerceModule, type CommerceModule, type CommerceModuleOptional, type CommerceRuntime as EngineCommerceRuntime } from "@jini-ai/commerce/host";
import { createKernelProviderRegistry, type KernelProviderRegistry } from "@jini-ai/commerce/payments/kernel";
import { runMigrations } from "@jini-ai/db/migrate";
import { COMMERCE_LEDGER_TABLE } from "#src/platform/db/migrations/index";
import { createAgentPluginEnabledReader } from "@jini-ai/agent-plugins/site/activation-effects";
import { agentPluginActivations } from "#src/features/agent-plugins/activation-effects";
import type { ProviderPluginPorts } from "./provider-plugins.js";
import type { CreateSiteRouteDepsOverrides } from "./site-deps/overrides.js";

/** The host keeps scope/configuration private; routes supply only the authenticated member and order. */
export interface CommerceRuntime extends EngineCommerceRuntime {
  toolRegistrations(required: { authorize: AuthorizeFn; askHuman: CommerceResolutionToolsRequired['askHuman'] }): ToolRegistration[];
  registerWebhooks?: CommerceModule["registerWebhooks"];
}

export interface ComposeCommerceRequired {
  kernel: KyselyKernel<unknown>; workerOwner: boolean; workerDirectory: string; workspaceId: string; siteId: string; workspaceRoot: string;
  settingsRepo: SettingsRepoPort; settingsReady: Promise<unknown>; providerConfig: ProviderConfigSource;
  providers: Pick<ProviderPluginPorts, 'paymentProviders' | 'installedPayments'>; httpClient: HttpClientPort; clock: Clock; idGen: IdGenerator;
}
/** Use the provider host's current guarded leases; duplicate claims are rejected by the domain registry. */
function providerRegistry({ providers }: Pick<ComposeCommerceRequired, 'providers'>): KernelProviderRegistry {
  const current = () => createKernelProviderRegistry({ items: providers.paymentProviders({}) });
  return { get: input => current().get(input), list: () => current().list() };
}

/** Compose lazily: commerce-off boot neither migrates nor queries catalog or payment tables.
 * @complexity O(1) per request plus existing bounded repository/provider work. */
interface ComposeCommerceOptional {
  warn?: (message: string) => void;
  reporter?: Pick<ErrorReporter, "record">;
  observability?: Pick<ObservabilityPort, "trackOperation">;
  settlementOwnership?: CommerceModuleOptional["ownership"];
  deferBackgroundWork?: CreateSiteRouteDepsOverrides["deferBackgroundWork"];
}

function acquireSettlementOwner({ directory, fileName }: { directory: string; fileName: string }) {
  try {
    return acquireOwnerLock({ dataDir: directory, lockFileName: fileName });
  } catch (error) {
    // Another process owns settlement while it holds this lock.
    if (error instanceof PgliteOwnerLockedError) return null;
    throw error;
  }
}

export function composeCommerce(required: ComposeCommerceRequired, optional: ComposeCommerceOptional = {}) {
  const warn = optional.warn ?? (message => console.warn(`[commerce] ${message}`));
  const isActive = createCommerceActivation(required, warn);
  const { kernel, workspaceId, siteId, workerOwner, workerDirectory } = required;
  // Public URLs are owner-configured HTTPS, never inferred from Host or return query parameters.
  // Preparation follows an enabled configuration change; disabled commerce performs no DDL.
  const engine = createCommerceModule({
    kernel, scope: { workspaceId, siteId }, providerConfig: required.providerConfig,
    httpClient: required.httpClient, clock: required.clock, idGen: required.idGen,
    database: {
      // Probe only these two tables in either activation mode, including removed settings after restart.
      tableExists: ({ table }) => tableExists({ kernel, table }),
      sessionPoolMax: () => kernelSessionPoolMax({ kernel }),
      withSessionLock: ({ key, run }) => withKernelSessionLock({ kernel, key, run }),
      acquireLockFile: acquireSettlementOwner,
    },
    settings: { repo: required.settingsRepo, ready: required.settingsReady }, isEnabled: isActive,
    paymentProviders: () => required.providers.paymentProviders({}),
    migrations: { run: runMigrations, catalogLedgerTable: COMMERCE_LEDGER_TABLE },
    // Inbox application and durable projection need no currently selected merchant configuration.
    // Only a provider retrieval delegates to the existing scoped context resolver.
    // Refresh original-scope drain selection even when there is no provider I/O.
    worker: { owner: workerOwner, lockDirectory: workerDirectory },
  }, {
    // The engine keeps the alert de-duplication cache bounded: drops the entry that has been there longest.
    logger: commerceLogger(warn),
    reporter: optional.reporter, trackOperation: optional.observability?.trackOperation,
    ownership: optional.settlementOwnership, deferBackgroundWork: optional.deferBackgroundWork,
  });
  const providers = providerRegistry(required);
  // In the shared settlement worker, acknowledgement follows durable failure evidence; thrown storage/alert faults redeliver.
  // A publish acknowledgement may fail after the insert; the same message keeps one record.
  /**
   * Commerce's operator attention list: this site's unknown payments and unresolved quarantine,
   * as order references, read on demand from the payments ledger. Previously split out of
   * `commerce.ts`, which binds it into the commerce runtime's `needsAttention`, the reader now
   * comes from the shared module.
   */
  const commerce: CommerceRuntime = {
    // One request keeps origin, admission and action on one merchant binding; no shared cache.
    // Disabled storefront admission reads only plugin activation; operator status keeps drain details.
    // Current checkout admission and merchant binding, without operator attention scans. O(1) reads.
    ...engine.runtime, registerWebhooks: engine.registerWebhooks,
    /** This site's unknown-payment references, paging past other sites' rows so they cannot use up the ten-row budget. */
    // The former host used four bounded scans on demand, plus at most twenty quarantined-payment lookups; it never polled.
    // The module still reads on demand and pages quarantine too. Only this host's projection quarantine carries a trusted site identity.
    status: async () => {
      const status = await engine.runtime.status();
      const unreadable = isActive.unreadableReason();
      return !status.active && unreadable ? { ...status, ready: false, reason: unreadable } : status;
    },
    toolRegistrations: (ports) => engine.toolRegistrations(ports).map(registration => registration.descriptor.id === "commerce_get_status"
      ? withPaymentProviderChoice({ ...required, registration, providers, installedPayments: required.providers.installedPayments, warn }, { unreadableActivation: isActive.unreadableReason })
      : registration),
  };
  // Schema failures are reported by the operation that started migration; close only waits for it.
  // In-flight reconciliation still resolves its payment context while the worker drains; mark closed after.
  return { commerce, commerceCatalog: engine.catalog, close: engine.close };
}

/** Keeps engine incidents in the existing host log format and redacts their causes. */
function commerceLogger(warn: (message: string) => void): NonNullable<CommerceModuleOptional["logger"]> {
  return {
    info: ({ message }) => warn(message),
    error: ({ message }) => warn(message),
    warn: ({ message }, detail) => {
      // The two readiness diagnostics use the host's structured error log.
      if (message === "Commerce status could not be read; checkout remains unavailable."
        || message === "Commerce configuration could not be read; checkout remains unavailable.") {
        console.warn(`[commerce] ${message}`, describeErrorForLog({ err: detail?.error }));
        return;
      }
      warn(detail?.error === undefined ? message : `${message} Cause: ${formatErrorForLog({ error: detail.error }, TOVU_ERROR_REDACTION_OPTIONS)}`);
    },
  };
}

function createCommerceActivation(required: ComposeCommerceRequired, warn: (message: string) => void) {
  const enabled = createAgentPluginEnabledReader({ workspaceRoot: required.workspaceRoot, resolveAgentPluginActivation: agentPluginActivations.resolveAgentPluginActivation });
  let activationUnreadable = false;
  async function isActive(): Promise<boolean> {
    try { const active = await enabled('commerce'); activationUnreadable = false; return active; }
    catch (error) {
      if (!activationUnreadable) warn(`Commerce activation cannot be confirmed. Checkout is paused; existing payments continue draining. Re-enable Commerce through plugin settings once activation storage is available. Cause: ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}`);
      activationUnreadable = true; return false;
    }
  }
  /** "Off" and "could not be read" both pause checkout, but the owner fixes them differently. */
  const unreadableReason = (): string | null => activationUnreadable
    ? 'The Commerce on/off setting could not be read, so checkout is paused. Re-enable Commerce in plugin settings; the server log has the cause.' : null;
  return Object.assign(isActive, { unreadableReason });
}
