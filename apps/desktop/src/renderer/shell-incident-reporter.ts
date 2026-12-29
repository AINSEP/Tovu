import { createLocalIncidentReporter } from '@jini-ai/observability';
import { TOVU_ERROR_REDACTION_OPTIONS } from '@tovu/contracts/secret-redaction';

/** Own the incident in the renderer: an IPC failure cannot rely on IPC for its ID or log. */
export function createShellIncidentReporter({ prefix }: { prefix: string }, _optional = {}) {
  // Jini requires version strings. The local sink omits them because the renderer cannot rely on IPC.
  // Send only the shell adapter's fixed copy over telemetry, never this local diagnostic.
  return createLocalIncidentReporter({ prefix }, { redaction: { ...TOVU_ERROR_REDACTION_OPTIONS, redactPii: true } });
}

export const shellIncidentReporter = createShellIncidentReporter({ prefix: '[tovu-desktop]' });

/** The reporter already logged the redacted cause, so don't log the display copy too. */
export const ignoreIncidentCopy = (): void => {};
