import type { OperationAttributes } from "@jini-ai/core/contracts/observability";

/**
 * An operation name is a code label, never data: short words joined by `. : / - _`, such as
 * `site.share` or `routes/forms/_providers`. A word may hold two humps (`bodyRejection`, `a2ui`), so
 * a key, hash, id, disk path, URL or sentence cannot pass. A file name has the same shape as a label:
 * callers must pass literals. A list of names here silently turned each new boundary into the default.
 */
const OPERATION_NAME = /^[a-z]{1,20}(?:[A-Z0-9][a-z]{1,20}){0,2}\d{0,2}(?:(?:[.:_-]|\/_?)[a-z]{1,20}(?:[A-Z0-9][a-z]{1,20}){0,2}\d{0,2}){1,9}$/;
const MAX_OPERATION_LENGTH = 64;

const ID = /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const METHOD = /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE|OTHER)$/;
const ROUTE = /^(?:unmatched|\/(?:[a-zA-Z0-9_:-]+\/)*[a-zA-Z0-9_:-]*)$/;
const PROCESS = /^(?:server|daemon|desktop-main|renderer|GPU|Utility|Zygote|sandbox-helper|pepper-plugin|pepper-broker|unknown)$/;
const PROCESS_LOSS = /^(?:abnormal-exit|killed|crashed|oom|launch-failed|integrity-failure|unknown)$/;
const TRACE = /^[a-f0-9]{32}$/;
const SPAN = /^[a-f0-9]{16}$/;
const STARTUP_STAGE = /^(?:custom-instructions|attachment-preparation|site-tool-catalog|agent-plugin-preparation|tool-access-consent|session-binding|cli-launch|native-tool-policy|tool-gap-audit-subscription|runtime-preferences|shell-environment|cli-bridge-preparation|cli-execution)$/;

export function admittedOperation({ operation }: { operation?: string }, _optional = {}): string {
  return operation && operation.length <= MAX_OPERATION_LENGTH && OPERATION_NAME.test(operation) ? operation : "application.error";
}

const coordinates = { runId: UUID, batchId: UUID, requestId: UUID, principalId: UUID };
const hostLabels = { route: ROUTE, "http.route": ROUTE, method: METHOD, "http.method": METHOD, process: PROCESS, processLossReason: PROCESS_LOSS, target: /^site-session$/, exitSignal: /^SIG[A-Z0-9]{1,12}$/, scopeKey: TRACE, stage: STARTUP_STAGE, postId: UUID, settlementStage: /^(?:schema|binding|inbox|projection|reconcile|ownership)$/, retentionPolicy: /^(?:share-files|database-copies|temp-roots|media-bytes|db-free-pages)$/, executionId: UUID };
const wireLabels = { incidentId: ID, traceId: TRACE, spanId: SPAN };
const hostCoordinateLabels: Record<string, RegExp> = { ...coordinates, ...hostLabels };
const wireCoordinateLabels: Record<string, RegExp> = { ...coordinates, ...wireLabels };

function admittedNumericCoordinate({ key, value }: { key: string; value: number }): boolean {
  if (key === "exitCode") return Number.isInteger(value) && value >= 0 && value <= 255;
  return (key === "status" || key === "http.status_code") && Number.isInteger(value) && value >= 100 && value <= 599;
}

function admittedCoordinate(
  { key, value, labels, wire }: { key: string; value: unknown; labels: Readonly<Record<string, RegExp>>; wire: boolean },
  _optional = {},
): string | number | undefined {
  if (typeof value === "number") {
    if (!wire && admittedNumericCoordinate({ key, value })) return value;
    return undefined;
  }
  if (typeof value !== "string" || value.length > 128 || !Object.hasOwn(labels, key)) return undefined;
  return labels[key]!.test(value) ? value : undefined;
}

/** The RPC peer owns the incident coordinate. The accepting connection owns the site and process. */
export function admittedDiagnosticAttributes(
  { attributes }: { attributes?: OperationAttributes },
  { wire = false }: { wire?: boolean } = {},
): OperationAttributes {
  const labels = wire ? wireCoordinateLabels : hostCoordinateLabels;
  const accepted: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    const coordinate = admittedCoordinate({ key, value, labels, wire });
    if (coordinate !== undefined) accepted[key] = coordinate;
  }
  return accepted;
}
