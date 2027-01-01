/**
 * @file Tovu's binding of Jini's one incident path (`createErrorReporter`): Tovu's error-ID minter,
 * Tovu's redaction policy, and the adapter that turns core's `ErrorReport` into a `Tracker.error`
 * call a third-party provider may see.
 *
 * Why the adapter redacts, not core: core hands the ORIGINAL error to `observability.reportError`
 * (with the incident's exact secrets on `context.exactSecrets`), because only the host knows its own
 * secret shapes (`tovu_ak_…`). So `trackerReportPort` is the last point before data leaves the
 * process: it consumes the exact secrets, redacts, and forwards a clean, bounded view only.
 */
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { admittedDiagnosticAttributes, admittedOperation } from "#src/server/inbound/shared/diagnostic-metadata";
import { currentRequestOccurrence } from "#src/platform/observability/request-occurrence";
import { randomBytes } from "node:crypto";
import type { ErrorReport, ObservabilityPort, OperationAttributes } from "@jini-ai/core/contracts/observability";
import type { Tracker, TrackerErrorContext } from "@jini-ai/core/contracts/site/diagnostics-observability";
import { crashFacts } from "@jini-ai/core/errors/group";
import { createErrorCatalog } from "@jini-ai/core/errors/catalog";
import { mintToolErrorId } from "@jini-ai/core/errors/error-id";
import { createErrorReporter, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { Clock, Logger } from "@jini-ai/core/primitives";
import { exportSafeName } from "@jini-ai/core/redaction";
import { redactedTovuError } from "@tovu/contracts/diagnostics-redaction";
import { redactSecretShapes, TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";

export interface TovuErrorReporterPorts {
  readonly logger: Pick<Logger, "warn" | "error">;
  /** The site-scoped tracker; a multi-site daemon passes each site's own, never a shared one. */
  readonly tracker: Pick<Tracker, "error">;
  readonly clock: Clock;
  /** Resolved once by the host at startup. */
  readonly versions: { readonly app: string; readonly jini: string };
}

/** Provider dimensions are bounded so an attribute cannot smuggle a whole payload out. */
const MAX_ATTRIBUTES = 32;
const MAX_ATTRIBUTE_TEXT = 256;
const DEFAULT_OPERATION = "application.error";

/**
 * True when `text` is fit to leave the process verbatim: short, free of every exact secret, and
 * untouched by Tovu's secret-shape rules. Why drop rather than redact: attributes are dimensions a
 * provider indexes, and a half-blanked value is still an unbounded, user-derived dimension.
 */
function exportable({ text, secrets }: { text: string; secrets: readonly string[] }): boolean {
  if (text.length > MAX_ATTRIBUTE_TEXT) return false;
  if (secrets.some(secret => text.includes(secret))) return false;
  return redactSecretShapes({ text }).redactions === 0;
}

/**
 * Caller attributes that pass {@link exportable} (keys and string values), then the incident's own
 * fixed fields last, so a caller attribute can never spoof the incident ID.
 */
function boundedAttributes({ context, secrets }: { context: Omit<ErrorReport["context"], "exactSecrets">; secrets: readonly string[] }): OperationAttributes {
  const accepted = Object.entries(admittedDiagnosticAttributes({ attributes: context.attributes }))
    .filter(([key, value]) => exportable({ text: key, secrets }) && (typeof value === "number" || exportable({ text: value, secrets })))
    .slice(0, MAX_ATTRIBUTES);
  const fixed: Array<[string, string | undefined]> = [
    ["incidentId", context.incidentId], ["errorLabel", context.label], ["traceId", context.trace?.traceId], ["spanId", context.trace?.spanId],
  ];
  const canonical = admittedDiagnosticAttributes({ attributes: Object.fromEntries(fixed.filter((entry): entry is [string, string] => typeof entry[1] === "string")) }, { wire: true });
  const own = Object.entries(canonical).filter(([, value]) => typeof value === "string" && exportable({ text: value, secrets }));
  if (context.label && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(context.label) && exportable({ text: context.label, secrets })) {
    own.push(["errorLabel", context.label]);
  }
  return Object.fromEntries([...accepted, ...own]);
}

// Original contract before linked diagnostics
/**
 * A fresh `Error` holding only the redacted name, message and stack. Why a copy even when nothing was
 * redacted: provider SDKs serialize `cause` chains and enumerable own fields (a request body, a
 * header bag), none of which went through redaction; `redactedError` returns the original object
 * unchanged when message and stack were clean.
 */
/** Keep the original stack and append only the linked types and code locations. Provider SDKs
 * can serialize the entire cause graph, including custom fields and private messages. */
function diagnosticStack(error: Error): string | undefined {
  if (error.cause === undefined && !(error instanceof AggregateError)) return error.stack;
  // The input is already redacted. The engine also shortens file paths and bounds the graph.
  const facts = crashFacts(error, undefined, text => text).stack;
  const start = facts?.search(/\n(?:Caused by:|Member \d+:)/) ?? -1;
  if (!facts || start < 0) return error.stack;
  return (error.stack ?? error.name) + facts.slice(start);
}

/** Copy only the approved fields, even when the redactor returned the original error. */
function cleanErrorView({ error, secrets }: { error: Error; secrets: readonly string[] }): Error {
  const view = new Error(error.message);
  // Non-enumerable like `Error.prototype.name`, so the view carries no own enumerable field at all.
  // The package can hand back a name with a redaction marker. Provider class names must be labels.
  const label = exportSafeName(error.name, { exactSecrets: secrets });
  const name = label && exportable({ text: label, secrets }) ? label : "Error";
  Object.defineProperty(view, "name", { value: name, writable: true, configurable: true, enumerable: false });
  // The redactor has already admitted this code. Copy only its value so SQLite can index it.
  const code: unknown = Object.getOwnPropertyDescriptor(error, "code")?.value;
  if (typeof code === "string") Object.defineProperty(view, "code", { value: code });
  const stack = diagnosticStack(error);
  if (stack === undefined) delete view.stack;
  else view.stack = stack;
  return view;
}

function forwardReport({ tracker, report }: { tracker: Pick<Tracker, "error">; report: ErrorReport }): boolean {
  try {
    // Consumed first and kept local: the exact secrets are redaction input, never a forwarded field.
    const { exactSecrets, ...context } = report.context;
    const secrets = (exactSecrets ?? []).filter(secret => typeof secret === "string" && secret.length > 0);
    const error = cleanErrorView({ error: redactedTovuError({ error: report.error }, { exactSecrets: secrets }), secrets });
    const attributes = boundedAttributes({ context, secrets });
    const operation = exportable({ text: context.operation, secrets }) ? admittedOperation({ operation: context.operation }) : DEFAULT_OPERATION;
    const forwarded: TrackerErrorContext = {
      operation, ...(context.level === undefined ? {} : { level: context.level }), ...(Object.keys(attributes).length === 0 ? {} : { attributes }),
    };
    tracker.error({ error }, { context: forwarded });
    return true;
  } catch (error) {
    // The reporter already wrote the host record; a provider failure must not replace the incident.
    console.debug("Could not forward the incident to the tracker", describeErrorForLog({ err: error }));
    return false;
  }
}

/**
 * Core's `ObservabilityPort.reportError` over a Tovu tracker. Never throws; false when the tracker
 * refused or failed.
 * @complexity O(message + stack + attribute text) per report.
 */
export function trackerReportPort({ tracker }: { tracker: Pick<Tracker, "error"> }, _optional: Record<string, never> = {}): Pick<ObservabilityPort, "reportError"> {
  return { reportError: (report) => forwardReport({ tracker, report }) };
}

/**
 * The site's error reporter. Its catalog carries empty `admin`, `http` and `ipc` scopes because the
 * host already owns its refusals at those boundaries (C115 disk-space, auth); every other value the
 * reporter sees is an incident.
 * @param optional.createReporter / optional.createCatalog Core's factories, injected per house rule.
 *   Why it still matters: the PACKAGED desktop app ships this file in an esbuild bundle with
 *   `@jini-ai/*` inlined (Resources/website, open bug "Phase 2"), so its daemon throws a different
 *   `ClientFacingError` class than this copy; a reporter built from this copy would fail that
 *   `instanceof` and turn a 403 refusal into a 500 incident. The desktop passes its own factories.
 *   In dev and tests there is one copy since apps/desktop became a root workspace (2026-11-29).
 * @complexity O(1) to build; see `createErrorReporter` per call.
 */
export function createTovuErrorReporter(
  required: TovuErrorReporterPorts,
  optional: { createReporter?: typeof createErrorReporter; createCatalog?: typeof createErrorCatalog } = {},
): ErrorReporter {
  const { logger, tracker, clock, versions } = required;
  const { createReporter = createErrorReporter, createCatalog = createErrorCatalog } = optional;
  const catalog = createCatalog({ sentences: [], scopes: [{ scope: "admin", bindings: [] }, { scope: "http", bindings: [] }, { scope: "ipc", bindings: [] }] });
  const ids = { newId: () => mintToolErrorId({ randomHex: ({ bytes }) => randomBytes(bytes).toString("hex") }) };
  const reporter = createReporter(
    { ids, clock, logger, observability: trackerReportPort({ tracker }), catalog, versions },
    { redaction: TOVU_ERROR_REDACTION_OPTIONS },
  );
  return {
    record(input, options = {}) {
      const operation = admittedOperation(input);
      return reporter.record({ ...input, operation, step: operation === input.operation ? input.step : operation }, {
        ...options, ...requestOccurrence({ options }), attributes: admittedDiagnosticAttributes(options),
      });
    },
    describe(input, options = {}) {
      const operation = admittedOperation(input);
      return reporter.describe({ ...input, operation, step: operation === input.operation ? input.step : operation }, {
        ...options, ...requestOccurrence({ options }), attributes: admittedDiagnosticAttributes(options),
      });
    },
  };
}

/** Two reports of one error object inside one request share an incident; an explicit token wins. */
function requestOccurrence({ options }: { options: { readonly occurrence?: object } }): { occurrence?: object } {
  const occurrence = options.occurrence ?? currentRequestOccurrence();
  return occurrence === undefined ? {} : { occurrence };
}

/** A process has a local incident owner before a serving tracker is available. */
export function bindProcessIncidents(
  required: Omit<TovuErrorReporterPorts, "tracker">,
  _optional = {},
): {
  reporter: ErrorReporter;
  tracker: Pick<Tracker, "error">;
  admit(required: { tracker: Pick<Tracker, "error">; flush?: () => Promise<void> }): void;
  flush(): Promise<void>;
} {
  let current: { tracker: Pick<Tracker, "error">; flush?: () => Promise<void> } | undefined;
  const tracker: Pick<Tracker, "error"> = { error: (input, options) => current?.tracker.error(input, options) };
  return {
    tracker, reporter: createTovuErrorReporter({ ...required, tracker }),
    admit(binding) { current = binding; },
    async flush() { await current?.flush?.(); },
  };
}
