import { describeErrorForLog, describeErrorParts } from "@jini-ai/core/model-facing-tool-errors";
import { redactLocalText } from "@jini-ai/observability/local-text";
import { redactedError } from "@jini-ai/observability/node";

import { TOVU_ERROR_REDACTION_OPTIONS } from "./secret-redaction.js";

/**
 * @file Tovu's wrapper over Jini's diagnostics redactors. Jini stays product-neutral, so it cannot know
 * the `tovu_ak_` application-key shape; every Tovu caller that logs or reports an error goes through
 * here so that shape is injected (`extraPatterns`) on every call instead of being remembered per call
 * site. The pattern itself is `TOVU_ERROR_REDACTION_OPTIONS`, the same one `formatErrorForLog` uses.
 */

// Child output mixes URLs and prose. The pinned collector covers query values but
// leaves path values intact. Keep the host adapter until the collector covers both.
const pathValue = /(\/(?:authorization|bearer|api[-_]?key|(?:access|refresh|id|auth)[-_]?token|(?:client|signing|webhook)[-_]?secret|password|passwd|pwd|secret|cookie|token|signature|credential)[/=])[^/]+/gi;

function pathEnd(path: string): number {
  let depth = 0;
  let paired = 0;
  for (let i = 0; i < path.length; i++) {
    if (path[i] === "(") depth++;
    if (path[i] === ")" && depth > 0) {
      paired = i + 1;
      depth--;
    }
  }
  let end = path.length;
  while (end > paired && /[),.;!]/.test(path[end - 1]!)) end--;
  return end;
}

export function maskDiagnosticPaths({ text }: { text: string }, _optional = {}): string {
  return text.replace(/(https?:\/\/[^/\s?#<>"'(),]+)(\/[^\s?#<>"']*)/gi,
    (url: string, host: string, path: string, offset: number) => {
      const delimiter = text[offset + url.length];
      const end = delimiter === "?" || delimiter === "#" ? path.length : pathEnd(path);
      return host + path.slice(0, end).replace(pathValue, "$1[REDACTED:url_credentials]") + path.slice(end);
    });
}

type LocalTextOptions = Omit<NonNullable<Parameters<typeof redactLocalText>[1]>, "extraPatterns">;

/**
 * `redactLocalText` (credentials + home paths in child/native output) plus Tovu's key shapes.
 * @complexity O(n) for n text characters.
 */
export function redactTovuLocalText({ text }: { text: string }, optional: LocalTextOptions = {}): string {
  return maskDiagnosticPaths({ text: redactLocalText({ text }, { ...optional, extraPatterns: TOVU_ERROR_REDACTION_OPTIONS.extraPatterns }) });
}

/**
 * `redactedError` (message + stack for error trackers) plus Tovu's key shapes.
 * @complexity O(n) in message + stack length.
 */
export function redactedTovuError({ error }: { error: unknown }, { exactSecrets }: { exactSecrets?: readonly string[] | undefined } = {}): Error {
  const redacted = redactedError({ error }, { exactSecrets, extraPatterns: TOVU_ERROR_REDACTION_OPTIONS.extraPatterns });
  // Jini preserves a read-only code in its sanitized error. Tovu diagnostics retain
  // only approved codes without changing Jini's redacted cause and aggregate members.
  const { code } = describeErrorParts({ err: error });
  const allowedCode = code !== undefined && !exactSecrets?.some(secret => secret.length > 0 && code.includes(secret)) ? code : undefined;
  const reportedCode = Object.getOwnPropertyDescriptor(redacted, "code")?.value;
  if (reportedCode === allowedCode) return redacted;

  const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(redacted);
  delete descriptors.code;
  if (allowedCode !== undefined) descriptors.code = { value: allowedCode };
  return Object.defineProperties(redacted instanceof AggregateError ? new AggregateError([]) : new Error(), descriptors);
}

/** Jini 0.7.5 deduplicates by thrown object. Independent work needs its own identity at the reporter. */
export function independentIncidentError({ error }: { error: unknown }, _optional = {}): unknown {
  try {
    if (error instanceof Error) {
      const copy = Object.assign(new Error(error.message, { cause: error.cause }), { name: error.name, stack: error.stack });
      const code = Object.getOwnPropertyDescriptor(error, "code");
      if (typeof code?.value === "string") Object.defineProperty(copy, "code", { value: code.value });
      return copy;
    }
    return structuredClone(error);
  } catch (copyError) {
    // An uncloneable thrown value still needs to settle this execution with its own incident.
    console.debug("Could not copy the thrown value for diagnostics", describeErrorForLog({ err: copyError }));
    return new Error("The thrown value could not be copied.", { cause: error });
  }
}
