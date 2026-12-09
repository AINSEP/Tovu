import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createErrorCatalog } from '@jini-ai/core/errors/catalog';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import { createErrorReporter } from '@jini-ai/core/errors/reporter';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { TOVU_ERROR_REDACTION_OPTIONS } from '@tovu/contracts/secret-redaction';

/** Own the incident in the renderer: an IPC failure cannot rely on IPC for its ID or log. */
export function createShellIncidentReporter({ prefix }: { prefix: string }, _optional = {}) {
  return createErrorReporter({
    ids: { newId: () => mintToolErrorId({
      randomHex: ({ bytes }) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)),
        (byte) => byte.toString(16).padStart(2, '0')).join(''),
    }) },
    clock: { nowMs: () => Date.now() },
    logger: createConsoleLogger({ prefix }),
    catalog: createErrorCatalog({ sentences: [], scopes: [] }),
    // Version metadata comes from main. Incident recording also works when that bridge is down.
    versions: { app: 'desktop-renderer', jini: 'unavailable' },
    // Send only the shell adapter's fixed copy over telemetry, never this local diagnostic.
    observability: createNoopObservabilityPort({}),
  }, { redaction: { ...TOVU_ERROR_REDACTION_OPTIONS, redactPii: true } });
}

export const shellIncidentReporter = createShellIncidentReporter({ prefix: '[tovu-desktop]' });

/** The reporter already logged the redacted cause, so don't log the display copy too. */
export const ignoreIncidentCopy = (): void => {};
