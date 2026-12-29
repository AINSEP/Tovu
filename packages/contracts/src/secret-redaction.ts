// Jini implementation: packages/diagnostics/src/core/secrets-only.ts
// Shared-vocabulary/CLI-isolation rationale: Jini/packages/core/src/redact.ts.
import {
  redactSecretShapes as redactDiagnosticSecrets,
  type RedactionPolicy,
  type SecretRedaction,
} from "@jini-ai/observability/redaction/secrets-only";

export { redactPageMessage } from "@jini-ai/observability/redaction/secrets-only";

/** Host policy shared by browser copy blocks and server diagnostics; keep public key IDs visible. */
export const TOVU_ERROR_REDACTION_OPTIONS = {
  extraPatterns: [{ name: "tovu_api_key", regex: /(?<=tovu_ak_[0-9a-f]{12}\.)[A-Za-z0-9_-]{20,}/g }],
} as const;

/** The legacy diagnostic adapter uses the same secret span as core's injected policy. */
const TOVU_SECRET_POLICY: RedactionPolicy = {
  additionalRules: [{
    kind: "tovu_api_key",
    pattern: TOVU_ERROR_REDACTION_OPTIONS.extraPatterns[0].regex,
    replacement: () => "[REDACTED:tovu_api_key]",
  }],
};

/**
 * Applies Jini's secret-only rules with Tovu's application-key policy. Pure; no logging or I/O.
 * @param required Arbitrary error or evidence text.
 * @param options `vendorOnly` skips contextual rules; `codeAware` scans code-file literals.
 * @returns Redacted text and replacement count; paths, addresses and ordinary prose remain visible.
 * Public key IDs remain visible; only the secret span of a Tovu application key is replaced.
 * Rule selection and idempotence belong to Jini's shared redactor (source linked above).
 * Behavior is pinned by `__tests__/secret-redaction.test.ts` and the website's
 * `src/contracts/core/__tests__/unit/secret-redaction.unit.test.ts`.
 * @complexity O(r*n) time and O(n) space for n characters and the fixed rule count r.
 * @example redactSecretShapes({ text: "password=hunter2hunter2" });
 */
export function redactSecretShapes({ text }: { text: string }, options: { codeAware?: boolean; vendorOnly?: boolean } = {}): SecretRedaction {
  return redactDiagnosticSecrets({ text, policy: { ...TOVU_SECRET_POLICY, codeAware: options.codeAware, vendorOnly: options.vendorOnly } });
}
